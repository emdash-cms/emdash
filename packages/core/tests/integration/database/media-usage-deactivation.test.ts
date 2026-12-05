import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { handleMediaUsageDeactivation } from "../../../src/api/handlers/media-usage-activation.js";
import { handleMediaUsageProgressAdvance } from "../../../src/api/handlers/media-usage.js";
import type { Database } from "../../../src/database/types.js";
import {
	activateMediaUsageCapture,
	beginMediaUsageActivation,
} from "../../../src/media/usage/activation.js";
import {
	beginMediaUsageDeactivation,
	continueMediaUsageDeactivation,
} from "../../../src/media/usage/deactivation.js";
import { runMediaUsageMaintenanceStep } from "../../../src/media/usage/maintenance-engine.js";
import {
	readMediaUsageStepFailure,
	recordMediaUsageStepFailure,
} from "../../../src/media/usage/step-failure.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("turning media usage tracking off and on", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		const registry = new SchemaRegistry(ctx.db);
		for (const slug of ["articles", "pages"]) {
			await registry.createCollection({ slug, label: slug });
			await registry.createField(slug, { slug: "hero", label: "Hero", type: "image" });
		}
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function turnOn() {
		await activateMediaUsageCapture(ctx.db, { writersDrained: true });
		await drainMaintenance(ctx.db);
		expect(await activationState(ctx.db)).toBe("active");
	}

	it("turns tracking off without failing content writes and removes its records", async () => {
		await turnOn();
		await insertEntry(ctx.db, "articles", "entry-1", "media-1");
		await drainMaintenance(ctx.db);
		expect(await countRows(ctx.db, "_emdash_media_usage_sources")).toBeGreaterThan(0);
		expect(await countCaptureTriggers(ctx.db)).toBe(6);

		await expect(beginMediaUsageDeactivation(ctx.db)).resolves.toEqual({ outcome: "deactivating" });
		await insertEntry(ctx.db, "articles", "entry-2", "media-2");
		await expect(continueMediaUsageDeactivation(ctx.db)).resolves.toBe("progress");
		await insertEntry(ctx.db, "pages", "entry-3", "media-3");
		let finished = false;
		for (let step = 0; step < 20 && !finished; step++) {
			finished = (await continueMediaUsageDeactivation(ctx.db)) === "finished";
		}

		expect(finished).toBe(true);
		expect(await activationState(ctx.db)).toBe("expanded");
		expect(await countCaptureTriggers(ctx.db)).toBe(0);
		for (const table of [
			"_emdash_media_usage_work",
			"_emdash_media_usage_reconciliations",
			"_emdash_media_usage_sources",
			"_emdash_media_usage",
		]) {
			expect(await countRows(ctx.db, table)).toBe(0);
		}
		const statuses = await ctx.db
			.selectFrom("_emdash_media_usage_index_status")
			.select(["capture_state", "status", "reconciliation_required"])
			.where("scope_type", "=", "collection")
			.execute();
		expect(statuses.length).toBeGreaterThan(0);
		for (const status of statuses) {
			expect(status).toEqual({ capture_state: null, status: "never", reconciliation_required: 0 });
		}
		await insertEntry(ctx.db, "pages", "entry-4", "media-4");
	});

	it("advances turning off from the maintenance step", async () => {
		await turnOn();
		await beginMediaUsageDeactivation(ctx.db);

		await expect(runMediaUsageMaintenanceStep(ctx.db)).resolves.toEqual({
			state: "progress",
			continuation: { kind: "immediate" },
		});
		await drainMaintenance(ctx.db);

		expect(await activationState(ctx.db)).toBe("expanded");
	});

	it("can turn tracking back on after turning it off", async () => {
		await turnOn();
		await beginMediaUsageDeactivation(ctx.db);
		await drainMaintenance(ctx.db);
		expect(await activationState(ctx.db)).toBe("expanded");

		await turnOn();
		await insertEntry(ctx.db, "articles", "entry-1", "media-1");

		expect(await countCaptureTriggers(ctx.db)).toBe(6);
		expect(await countRows(ctx.db, "_emdash_media_usage_work")).toBe(1);
	});

	async function insertDeletion(state: "pending" | "failed", phase: "fence" | "table" | "work") {
		await ctx.db
			.insertInto("_emdash_media_usage_collection_deletions")
			.values({
				collection_id: "deleted-collection",
				collection_slug: "deleted",
				force_delete: 1,
				state,
				phase,
				next_attempt_at: "2000-01-01T00:00:00.000Z",
			})
			.execute();
	}

	it("waits for a deletion that is still changing a collection's table", async () => {
		await turnOn();
		await insertDeletion("pending", "table");

		await expect(beginMediaUsageDeactivation(ctx.db)).resolves.toEqual({
			outcome: "busy",
			reason: "collection_cleanup",
		});
		expect(await activationState(ctx.db)).toBe("active");
	});

	it("asks for a failed deletion that still changes a table to be retried first", async () => {
		await turnOn();
		await insertDeletion("failed", "fence");

		await expect(beginMediaUsageDeactivation(ctx.db)).resolves.toEqual({
			outcome: "busy",
			reason: "collection_cleanup_failed",
		});
	});

	it("finishes a failed deletion's record cleanup while turning off", async () => {
		await turnOn();
		await new SchemaRegistry(ctx.db).deleteCollection("pages", { force: true });
		await ctx.db
			.updateTable("_emdash_media_usage_collection_deletions")
			.set({ state: "failed" })
			.execute();
		expect(await countRows(ctx.db, "_emdash_media_usage_collection_deletions")).toBe(1);

		await expect(beginMediaUsageDeactivation(ctx.db)).resolves.toEqual({ outcome: "deactivating" });
		await drainMaintenance(ctx.db);

		expect(await activationState(ctx.db)).toBe("expanded");
		expect(await countRows(ctx.db, "_emdash_media_usage_collection_deletions")).toBe(0);
		const pages = await ctx.db
			.selectFrom("_emdash_media_usage_index_status")
			.select("scope_key")
			.where("scope_key", "=", "pages")
			.execute();
		expect(pages).toEqual([]);
	});

	it("deletes a collection while tracking is turning off", async () => {
		await turnOn();
		await beginMediaUsageDeactivation(ctx.db);

		await new SchemaRegistry(ctx.db).deleteCollection("pages", { force: true });
		await drainMaintenance(ctx.db);

		expect(await activationState(ctx.db)).toBe("expanded");
		expect(await countCaptureTriggers(ctx.db)).toBe(0);
		expect(await countRows(ctx.db, "_emdash_media_usage_collection_deletions")).toBe(0);
	});

	it("keeps site setting writes in progress while removing content records", async () => {
		await turnOn();
		await ctx.db
			.insertInto("_emdash_media_usage_generation_writes")
			.values([
				{
					source_key: "site_setting:logo",
					generation: "1",
					lease_token: "site-setting-lease",
					expires_at: "2999-01-01T00:00:00.000Z",
				},
				{
					source_key: "content:collection:entry:columns",
					generation: "1",
					lease_token: "content-lease",
					expires_at: "2999-01-01T00:00:00.000Z",
				},
			])
			.execute();

		await beginMediaUsageDeactivation(ctx.db);
		await drainMaintenance(ctx.db);

		const leases = await ctx.db
			.selectFrom("_emdash_media_usage_generation_writes")
			.select("lease_token")
			.execute();
		expect(leases).toEqual([{ lease_token: "site-setting-lease" }]);
	});

	it("clears an earlier failure once tracking starts turning off", async () => {
		await turnOn();
		await recordMediaUsageStepFailure(ctx.db, "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR");

		await expect(handleMediaUsageDeactivation(ctx.db)).resolves.toMatchObject({
			success: true,
			data: { state: "deactivating" },
		});

		expect(await readMediaUsageStepFailure(ctx.db)).toBeNull();
	});

	it("reports the step that finishes turning off as a success", async () => {
		await turnOn();
		await beginMediaUsageDeactivation(ctx.db);

		let last: Awaited<ReturnType<typeof handleMediaUsageProgressAdvance>> | undefined;
		for (let step = 0; step < 20; step++) {
			last = await handleMediaUsageProgressAdvance(ctx.db);
			if (!last.success || last.data.activation.state === "expanded") break;
		}

		expect(last).toMatchObject({
			success: true,
			data: { activation: { state: "expanded" }, progress: null, nextRequestInMs: null },
		});
		await expect(handleMediaUsageProgressAdvance(ctx.db)).resolves.toMatchObject({
			success: false,
			error: { code: "MEDIA_USAGE_PROGRESS_NOT_ACTIVE" },
		});
	});

	it("refuses to turn off during setup", async () => {
		await beginMediaUsageActivation(ctx.db);

		await expect(beginMediaUsageDeactivation(ctx.db)).resolves.toEqual({
			outcome: "busy",
			reason: "activating",
		});
	});

	it("pauses saves and waits for saves under way before setting up", async () => {
		await expect(beginMediaUsageActivation(ctx.db)).resolves.toEqual({
			outcome: "activating",
			processedCollections: 0,
			collectionCursor: null,
		});
		expect(await activationState(ctx.db)).toBe("activating");

		await expect(runMediaUsageMaintenanceStep(ctx.db)).resolves.toEqual({
			state: "blocked",
			continuation: { kind: "delayed", delaySeconds: 30 },
		});
		expect(await countCaptureTriggers(ctx.db)).toBe(0);

		await ctx.db
			.updateTable("_emdash_media_usage_activation")
			.set({ drain_confirmed_at: "2000-01-01T00:00:00.000Z" })
			.execute();
		await drainMaintenance(ctx.db);

		expect(await activationState(ctx.db)).toBe("active");
		expect(await countCaptureTriggers(ctx.db)).toBe(6);
	});
});

async function drainMaintenance(db: Kysely<Database>): Promise<void> {
	for (let step = 0; step < 50; step++) {
		const result = await runMediaUsageMaintenanceStep(db);
		if (result.state !== "progress") return;
	}
	throw new Error("Media usage maintenance did not settle");
}

async function activationState(db: Kysely<Database>): Promise<string> {
	const row = await db
		.selectFrom("_emdash_media_usage_activation")
		.select("state")
		.where("task_key", "=", "incremental_capture")
		.executeTakeFirstOrThrow();
	return row.state;
}

async function insertEntry(
	db: Kysely<Database>,
	collection: string,
	contentId: string,
	mediaId: string,
): Promise<void> {
	await sql`
		INSERT INTO ${sql.ref(`ec_${collection}`)} (id, slug, status, hero)
		VALUES (
			${contentId},
			${contentId},
			'published',
			${JSON.stringify({ id: mediaId, provider: "local", mimeType: "image/webp" })}
		)
	`.execute(db);
}

async function countRows(db: Kysely<Database>, table: string): Promise<number> {
	const result = await sql<{ count: number | string }>`
		SELECT COUNT(*) AS count FROM ${sql.ref(table)}
	`.execute(db);
	return Number(result.rows[0]?.count ?? 0);
}

async function countCaptureTriggers(db: Kysely<Database>): Promise<number> {
	const result =
		db.getExecutor().adapter.constructor.name === "PostgresAdapter"
			? await sql<{ count: number | string }>`
				SELECT COUNT(*) AS count FROM pg_trigger
				WHERE NOT tgisinternal AND left(tgname, 10) = 'emdash_mu_'
			`.execute(db)
			: await sql<{ count: number | string }>`
				SELECT COUNT(*) AS count FROM sqlite_master
				WHERE type = 'trigger' AND substr(name, 1, 10) = 'emdash_mu_'
			`.execute(db);
	return Number(result.rows[0]?.count ?? 0);
}
