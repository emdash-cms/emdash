import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	enableReadOnly,
	getReadOnlyStatus,
	type ReadOnlyStatus,
} from "../../../src/api/handlers/read-only.js";
import type { ApiResult } from "../../../src/api/types.js";
import { isReadOnlyGuardError } from "../../../src/database/read-only-guard.js";
import type { Database } from "../../../src/database/types.js";
import { parseReadOnlyState, READ_ONLY_OPTION } from "../../../src/read-only.js";
import {
	hasPgTestDatabase,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const ADMIN = { id: "admin-1" };

function expectData(result: ApiResult<ReadOnlyStatus>): ReadOnlyStatus {
	if (!result.success) throw new Error(`${result.error.code}: ${result.error.message}`);
	return result.data;
}

async function settled(db: Kysely<Database>): Promise<boolean> {
	return expectData(await getReadOnlyStatus(db)).settled;
}

/**
 * Snapshot bounds cover the whole server, so a write transaction from another
 * test that started before the switch can still be ending.
 */
async function eventuallySettled(db: Kysely<Database>): Promise<boolean> {
	const deadline = Date.now() + 20_000;
	while (Date.now() < deadline) {
		if (await settled(db)) return true;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return settled(db);
}

/** A transaction that has written a row and stays open until `release()`. */
async function openWriteTransaction(db: Kysely<Database>) {
	let release!: () => void;
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	let wrote!: () => void;
	const written = new Promise<void>((resolve) => {
		wrote = resolve;
	});
	let committedAt = 0;
	const done = (async () => {
		await db.transaction().execute(async (trx) => {
			await sql`UPDATE ec_post SET title = 'in flight' WHERE id = 'post-1'`.execute(trx);
			wrote();
			await released;
		});
		committedAt = performance.now();
	})();
	await written;
	return {
		release,
		done,
		committedAt: () => committedAt,
	};
}

async function waitForActiveQuery(db: Kysely<Database>, marker: string): Promise<void> {
	const deadline = Date.now() + 5000;
	while (Date.now() < deadline) {
		const result = await sql<{ active: number }>`
			SELECT count(*)::int AS active FROM pg_stat_activity
			WHERE state = 'active' AND pid <> pg_backend_pid() AND position(${marker} in query) > 0
		`.execute(db);
		if ((result.rows[0]?.active ?? 0) > 0) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error(`Query ${marker} never started`);
}

describe.runIf(hasPgTestDatabase)("read-only settle wait [postgres]", { timeout: 30_000 }, () => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections("postgres");
		await sql`INSERT INTO ec_post (id, slug, title) VALUES ('post-1', 'first', 'First')`.execute(
			ctx.db,
		);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("waits for a write transaction that is open across the switch", async () => {
		const open = await openWriteTransaction(ctx.db);
		setTimeout(open.release, 400);

		const status = expectData(await enableReadOnly(ctx.db, ADMIN, null, { timeoutMs: 25_000 }));
		const returnedAt = performance.now();
		await open.done;

		expect(status.settled).toBe(true);
		expect(open.committedAt()).toBeGreaterThan(0);
		expect(open.committedAt()).toBeLessThanOrEqual(returnedAt);
	});

	it("reports unsettled while a transaction older than the switch outlives the wait", async () => {
		const open = await openWriteTransaction(ctx.db);
		try {
			const status = expectData(await enableReadOnly(ctx.db, ADMIN, null, { timeoutMs: 200 }));
			expect(status.settled).toBe(false);
			expect(await settled(ctx.db)).toBe(false);
		} finally {
			open.release();
			await open.done;
		}
		expect(await eventuallySettled(ctx.db)).toBe(true);
	});

	it("waits for or refuses a slow update that started before the switch", async () => {
		const marker = "slow_update_marker";
		let updateFinishedAt = 0;
		const update = sql`
			UPDATE ec_post /* slow_update_marker */ SET title = 'slow'
			WHERE id = 'post-1' AND pg_sleep(0.8) IS NOT NULL
		`
			.execute(ctx.db)
			.then(
				() => {
					updateFinishedAt = performance.now();
					return null;
				},
				(error: unknown) => error,
			);
		await waitForActiveQuery(ctx.db, marker);

		const status = expectData(await enableReadOnly(ctx.db, ADMIN, null, { timeoutMs: 25_000 }));
		const returnedAt = performance.now();
		const updateError = await update;

		expect(status.settled).toBe(true);
		if (updateError === null) {
			expect(updateFinishedAt).toBeLessThanOrEqual(returnedAt);
		} else {
			expect(isReadOnlyGuardError(updateError)).toBe(true);
		}
	});

	it("reports unsettled until a later switch records the transaction ID", async () => {
		await sql`
			INSERT INTO options (name, value)
			VALUES (${READ_ONLY_OPTION}, ${JSON.stringify({ message: "m", enabledAt: "2026-01-01T00:00:00.000Z", enabledBy: ADMIN.id })})
		`.execute(ctx.db);
		expect(await settled(ctx.db)).toBe(false);

		const status = expectData(await enableReadOnly(ctx.db, ADMIN, "m", { timeoutMs: 25_000 }));
		expect(status).toMatchObject({ settled: true, enabledAt: "2026-01-01T00:00:00.000Z" });
		const row = await ctx.db
			.selectFrom("options")
			.select("value")
			.where("name", "=", READ_ONLY_OPTION)
			.executeTakeFirstOrThrow();
		expect(parseReadOnlyState(row.value)?.settleXid).toMatch(/^\d+$/);
	});

	it("reports settled for a transaction ID above this server's next one, as after a restore elsewhere", async () => {
		const next = await sql<{ xid: string }>`
			SELECT txid_snapshot_xmax(txid_current_snapshot())::text AS xid
		`.execute(ctx.db);
		const ahead = (BigInt(next.rows[0]!.xid) + 1_000_000n).toString();
		await sql`
			INSERT INTO options (name, value)
			VALUES (${READ_ONLY_OPTION}, ${JSON.stringify({ message: null, enabledAt: "2026-01-01T00:00:00.000Z", enabledBy: ADMIN.id, settleXid: ahead })})
		`.execute(ctx.db);

		await expect(
			sql`UPDATE ec_post SET title = 'x' WHERE id = 'post-1'`.execute(ctx.db),
		).rejects.toSatisfy(isReadOnlyGuardError);
		expect(await settled(ctx.db)).toBe(true);
	});
});
