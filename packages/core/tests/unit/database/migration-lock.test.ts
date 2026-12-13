import type { DialectAdapter, KyselyPlugin, QueryId } from "kysely";
import { CreateTableNode, Kysely, SqliteDialect, sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import {
	allowExpiredLeaseTakeOver,
	LockingSqliteAdapter,
	readMigrationLock,
} from "../../../src/database/migration-lock.js";
import {
	ConcurrentMigrationTimeoutError,
	MIGRATION_NAMES,
	runMigrations,
} from "../../../src/database/migrations/runner.js";
import type { Database as EmDashDatabase } from "../../../src/database/types.js";

class LockingSqliteDialect extends SqliteDialect {
	override createAdapter(): DialectAdapter {
		return new LockingSqliteAdapter();
	}
}

const LOCK_WRITE = /^update "_emdash_migrations_lock" set "is_locked" = \?/i;
const LOCK_OPTIONS = { lockTable: "_emdash_migrations_lock", lockRowId: "migration_lock" };

afterEach(() => {
	vi.useRealTimers();
});

/** Runs `pause` after the statement that creates `table` and before the next one starts. */
function pauseAfterCreating(table: string, pause: () => Promise<void>): KyselyPlugin {
	const creates = new WeakSet<QueryId>();
	return {
		transformQuery({ node, queryId }) {
			if (CreateTableNode.is(node) && node.table.table.identifier.name === table) {
				creates.add(queryId);
			}
			return node;
		},
		async transformResult({ queryId, result }) {
			if (creates.has(queryId)) await pause();
			return result;
		},
	};
}

describe("LockingSqliteAdapter", () => {
	it("releases the lock after a successful run when the first release write fails", async () => {
		const sqlite = new Database(":memory:");
		const prepare = sqlite.prepare.bind(sqlite);
		let lockWrites = 0;
		sqlite.prepare = ((source: string) => {
			if (LOCK_WRITE.test(source) && ++lockWrites === 2) {
				throw new Error("D1_ERROR: Network connection lost.");
			}
			return prepare(source);
		}) as typeof sqlite.prepare;
		const db = new Kysely<EmDashDatabase>({
			dialect: new LockingSqliteDialect({ database: sqlite }),
		});
		try {
			await expect(runMigrations(db)).resolves.toEqual({ applied: [...MIGRATION_NAMES] });
			expect(await readMigrationLock(db)).toBeNull();
		} finally {
			await db.destroy();
		}
	});

	it("renews its lease while it holds the lock and removes it on release", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const sqlite = new Database(":memory:");
		sqlite.exec(`
			CREATE TABLE _emdash_migrations_lock (id TEXT PRIMARY KEY, is_locked INTEGER NOT NULL DEFAULT 0);
			INSERT INTO _emdash_migrations_lock (id, is_locked) VALUES ('migration_lock', 0);
		`);
		const db = new Kysely<EmDashDatabase>({
			dialect: new LockingSqliteDialect({ database: sqlite }),
		});
		const adapter = db.getExecutor().adapter as LockingSqliteAdapter;
		const leases = async () =>
			(
				await sql<{ id: string; is_locked: number }>`
					SELECT id, is_locked FROM _emdash_migrations_lock WHERE id != 'migration_lock'
				`.execute(db)
			).rows;
		try {
			await adapter.acquireMigrationLock(db, LOCK_OPTIONS);
			const heldSince = await readMigrationLock(db);
			expect(await leases()).toEqual([
				{ id: `migration_lock_lease:${heldSince}`, is_locked: expect.any(Number) },
			]);

			await sql`UPDATE _emdash_migrations_lock SET is_locked = 0 WHERE id != 'migration_lock'`.execute(
				db,
			);
			await vi.advanceTimersByTimeAsync(10_000);
			const [renewed] = await leases();
			expect(renewed?.is_locked).toBeGreaterThan(Date.now() - 5_000);

			await adapter.releaseMigrationLock(db, LOCK_OPTIONS);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(await readMigrationLock(db)).toBeNull();
			expect(await leases()).toEqual([]);
		} finally {
			await db.destroy();
		}
	});

	it("stops a run whose lock was taken over before it records its migration or starts the next", async () => {
		const sqlite = new Database(":memory:");
		const rows = async (query: string) =>
			(await sql.raw<{ id: string }>(query).execute(stale)).rows;
		const taker = new Kysely<EmDashDatabase>({
			dialect: new LockingSqliteDialect({ database: sqlite }),
		});
		const takerAdapter = taker.getExecutor().adapter as LockingSqliteAdapter;
		allowExpiredLeaseTakeOver(taker, async () => true);
		let takenOverAs: number | null = null;
		// The stale run is suspended inside 004 for longer than its lease, and
		// another run takes the lock over meanwhile.
		const stale: Kysely<EmDashDatabase> = new Kysely<EmDashDatabase>({
			dialect: new LockingSqliteDialect({ database: sqlite }),
			plugins: [
				pauseAfterCreating("_plugin_storage", async () => {
					await sql`UPDATE _emdash_migrations_lock SET is_locked = 0 WHERE id != 'migration_lock'`.execute(
						taker,
					);
					await takerAdapter.acquireMigrationLock(taker, LOCK_OPTIONS);
					takenOverAs = await readMigrationLock(taker);
				}),
			],
		});
		try {
			await expect(runMigrations(stale, { raceWaitMs: 50 })).rejects.toBeInstanceOf(
				ConcurrentMigrationTimeoutError,
			);

			expect(
				(await rows("SELECT name AS id FROM _emdash_migrations")).map((row) => row.id),
			).toEqual(MIGRATION_NAMES.slice(0, MIGRATION_NAMES.indexOf("004_plugins")));
			expect(
				await rows("SELECT name AS id FROM sqlite_master WHERE name = '_emdash_menus'"),
			).toEqual([]);
			const heldSince = await readMigrationLock(stale);
			expect(heldSince).not.toBeNull();
			expect(heldSince).toBe(takenOverAs);
			expect(
				(await rows("SELECT id FROM _emdash_migrations_lock ORDER BY id")).map((row) => row.id),
			).toEqual(["migration_lock", `migration_lock_lease:${heldSince}`]);
		} finally {
			await takerAdapter.releaseMigrationLock(taker, LOCK_OPTIONS);
			await stale.destroy();
			await taker.destroy();
		}
	});
});
