/**
 * Byline field-definitions cache — dirty-version bypass and
 * concurrent-collapse defense (#1174 review BUG 1 and follow-up).
 * Tests poke the version row directly to reproduce crash and race
 * states without orchestrating a real process crash.
 */

import { Kysely, SqliteDialect, sql } from "kysely";
import { ulid } from "ulidx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import {
	getBylineFieldDefs,
	primeBylineFieldDefs,
	resetBylineFieldDefsCacheForTests,
	setBylineFieldDefsReclaimDeadlineForTests,
} from "../../../src/bylines/field-defs-cache.js";
import { runMigrations } from "../../../src/database/migrations/runner.js";
import type { Database as EmDashDatabase } from "../../../src/database/types.js";
import { runWithContext } from "../../../src/request-context.js";
import { BylineSchemaRegistry } from "../../../src/schema/byline-registry.js";

const VERSION_KEY = "byline_fields_version";

async function setVersion(db: Kysely<EmDashDatabase>, value: number): Promise<void> {
	await sql`
		INSERT INTO options (name, value)
		VALUES (${VERSION_KEY}, ${String(value)})
		ON CONFLICT(name) DO UPDATE SET value = ${String(value)}
	`.execute(db);
}

async function insertFieldDirect(
	db: Kysely<EmDashDatabase>,
	slug: string,
	label = slug,
): Promise<void> {
	await db
		.insertInto("_emdash_byline_fields")
		.values({
			id: ulid(),
			slug,
			label,
			type: "string",
			required: 0,
			translatable: 1,
			validation: null,
			sort_order: 0,
		})
		.execute();
}

describe("getBylineFieldDefs — dirty-version bypass (#1174 BUG 1)", () => {
	let db: Kysely<EmDashDatabase>;

	beforeEach(async () => {
		const sqlite = new Database(":memory:");
		db = new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: sqlite }) });
		await runMigrations(db);
		// Holder lives on globalThis; reset so siblings don't leak state.
		resetBylineFieldDefsCacheForTests();
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await db.destroy();
	});

	it("coalesces concurrent cold global reads onto a single query", async () => {
		await insertFieldDirect(db, "shared_field");

		const original = BylineSchemaRegistry.prototype.listFields;
		let calls = 0;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});

		vi.spyOn(BylineSchemaRegistry.prototype, "listFields").mockImplementation(
			async function (this: BylineSchemaRegistry) {
				calls += 1;
				await gate;
				return original.call(this);
			},
		);

		const first = getBylineFieldDefs(db);
		const second = getBylineFieldDefs(db);

		release();
		const results = await Promise.all([first, second]);

		expect(calls).toBe(1);
		expect(results[0].map((f) => f.slug)).toEqual(["shared_field"]);
		expect(results[1].map((f) => f.slug)).toEqual(["shared_field"]);
	});

	it("a stranded owner (cancelled request) does not poison later byline hydrations", async () => {
		// Regression for the isolate-poisoning class (companion to
		// #1489): the old global holder cached the in-flight *promise*, so a
		// first reader whose request was cancelled mid-query left a
		// never-settling promise that every later byline hydration on the
		// isolate awaited forever (524 at the 100s wall). The value+lock
		// cache must let a later reader reclaim and recover instead.
		await insertFieldDirect(db, "f1");
		// Short reclaim window so the stranded-owner path is exercised fast.
		setBylineFieldDefsReclaimDeadlineForTests(100);

		const original = BylineSchemaRegistry.prototype.listFields;
		let calls = 0;
		vi.spyOn(BylineSchemaRegistry.prototype, "listFields").mockImplementation(
			async function (this: BylineSchemaRegistry) {
				calls += 1;
				if (calls === 1) {
					// Owner A's request is cancelled mid-query: on workerd the
					// continuation never runs, so this promise never settles.
					await new Promise(() => {});
				}
				return original.call(this);
			},
		);

		// Owner A claims the lock and strands. Its request is gone, so nobody
		// awaits its result.
		const stranded = getBylineFieldDefs(db);
		void stranded.catch(() => {});

		// Let A claim before B arrives.
		await new Promise((resolve) => setTimeout(resolve, 10));

		// Reader B must recover by reclaiming the stale lock, not hang on A's
		// dead promise. With the old promise-caching holder this awaited
		// forever and the test would time out.
		const recovered = await getBylineFieldDefs(db);
		expect(recovered.map((f) => f.slug)).toEqual(["f1"]);
		expect(calls).toBeGreaterThanOrEqual(2);
	});

	it("returns fresh defs when the global cache was primed under the same odd version", async () => {
		// Reproduces BUG 1: cache primed at odd version V with pre-insert
		// defs, then the insert lands but V never advances — readers
		// pinned on V would see stale defs forever without bypass.
		await setVersion(db, 11);
		const beforeInsert = await getBylineFieldDefs(db);
		expect(beforeInsert).toHaveLength(0);

		// Insert lands but the second bump doesn't.
		await insertFieldDirect(db, "ghost_field");

		// Without bypass the cache returns []; with it, odd forces a DB read.
		const afterInsert = await getBylineFieldDefs(db);
		expect(afterInsert.map((f) => f.slug)).toContain("ghost_field");
	});

	it("does not write the global holder while the version is odd", async () => {
		await setVersion(db, 0);
		await getBylineFieldDefs(db);

		await setVersion(db, 1);
		await insertFieldDirect(db, "in_flight_field");
		await getBylineFieldDefs(db);

		await setVersion(db, 2);
		await insertFieldDirect(db, "after_clean_field");

		const final = await getBylineFieldDefs(db);
		expect(final.map((f) => f.slug).toSorted()).toEqual(["after_clean_field", "in_flight_field"]);
	});

	it("a second concurrent mutator's markClean still advances the version (no concurrent-collapse)", async () => {
		// Reproduces the concurrent-collapse race by interleaving raw
		// bookend SQL. Without always-advance markClean, B's clean would
		// no-op on the already-even version, leaving the cache pinned on
		// A's snapshot indefinitely.
		await setVersion(db, 0);
		resetBylineFieldDefsCacheForTests();
		expect(await getBylineFieldDefs(db)).toHaveLength(0);

		// A markDirty.
		await sql`
			UPDATE options SET value = '1' WHERE name = ${VERSION_KEY}
		`.execute(db);
		// B markDirty (idempotent — no change).
		await sql`
			UPDATE options SET value = CASE WHEN CAST(value AS INTEGER) % 2 = 0
				THEN CAST(CAST(value AS INTEGER) + 1 AS TEXT)
				ELSE value END
			WHERE name = ${VERSION_KEY}
		`.execute(db);
		expect(await new BylineSchemaRegistry(db).getVersion()).toBe(1);

		// A inserts + clean (1 → 2). Reader caches [a] at cachedVersion=2.
		await insertFieldDirect(db, "field_a");
		await sql`
			UPDATE options SET value = '2' WHERE name = ${VERSION_KEY}
		`.execute(db);
		expect((await getBylineFieldDefs(db)).map((f) => f.slug)).toEqual(["field_a"]);

		// B inserts. B's markClean uses the production always-advance CASE.
		await insertFieldDirect(db, "field_b");
		await sql`
			UPDATE options SET value = CASE WHEN CAST(value AS INTEGER) % 2 = 0
				THEN CAST(CAST(value AS INTEGER) + 2 AS TEXT)
				ELSE CAST(CAST(value AS INTEGER) + 1 AS TEXT) END
			WHERE name = ${VERSION_KEY}
		`.execute(db);

		expect((await getBylineFieldDefs(db)).map((f) => f.slug).toSorted()).toEqual([
			"field_a",
			"field_b",
		]);
	});

	it("missing version row: production markVersionDirty path initialises the row and busts the cache", async () => {
		// Drives invalidation through the registry helper, not the local
		// `setVersion`, which would upsert the row regardless. Skipping
		// `markVersionClean` keeps a bare-UPDATE regression in
		// `markVersionDirty` from being masked by clean's own upsert.
		await db.deleteFrom("options").where("name", "=", VERSION_KEY).execute();
		expect(await getBylineFieldDefs(db)).toHaveLength(0);

		const registry = new BylineSchemaRegistry(db);
		const r = registry as unknown as { markVersionDirty(): Promise<void> };
		await r.markVersionDirty();
		await insertFieldDirect(db, "first_field");

		// Odd version → cache bypasses the global holder and re-reads.
		expect(await registry.getVersion()).toBe(1);
		expect((await getBylineFieldDefs(db)).map((f) => f.slug)).toContain("first_field");
	});

	it("listFieldsWithVersion returns version and fields from a single snapshot even when empty", async () => {
		const registry = new BylineSchemaRegistry(db);
		expect(await registry.listFieldsWithVersion()).toEqual({ version: 0, fields: [] });

		await setVersion(db, 4);
		await insertFieldDirect(db, "bio_url");
		const snapshot = await registry.listFieldsWithVersion();
		expect(snapshot.version).toBe(4);
		expect(snapshot.fields.map((f) => f.slug)).toEqual(["bio_url"]);
	});

	it("listFieldsWithVersion preserves rows whose timestamps are null", async () => {
		const registry = new BylineSchemaRegistry(db);
		await sql`
			INSERT INTO _emdash_byline_fields
				(id, slug, label, type, required, translatable, validation, sort_order, created_at, updated_at)
			VALUES
				('field-null-ts', 'legacy_bio', 'Legacy Bio', 'string', 0, 1, NULL, 0, NULL, NULL)
		`.execute(db);

		const snapshot = await registry.listFieldsWithVersion();
		expect(snapshot.fields.map((f) => f.slug)).toEqual(["legacy_bio"]);
	});

	it("primeBylineFieldDefs serves cold reads from cache without querying _emdash_byline_fields", async () => {
		const registry = new BylineSchemaRegistry(db);
		const snapshot = await registry.listFieldsWithVersion();
		primeBylineFieldDefs(snapshot.version, snapshot.fields);

		const listSpy = vi.spyOn(BylineSchemaRegistry.prototype, "listFields");
		try {
			expect(await getBylineFieldDefs(db)).toEqual([]);
			expect(listSpy).not.toHaveBeenCalled();
		} finally {
			listSpy.mockRestore();
		}
	});

	it("primeBylineFieldDefs ignores dirty versions, isolated contexts, and stale snapshots", async () => {
		await setVersion(db, 2);
		await insertFieldDirect(db, "current_field");
		const currentSnapshot = await new BylineSchemaRegistry(db).listFieldsWithVersion();

		runWithContext({ editMode: false, dbIsIsolated: true }, () => {
			primeBylineFieldDefs(2, []);
		});

		const listSpy = vi.spyOn(BylineSchemaRegistry.prototype, "listFields");
		try {
			expect((await getBylineFieldDefs(db)).map((f) => f.slug)).toEqual(["current_field"]);
			expect(listSpy).toHaveBeenCalledTimes(1);

			primeBylineFieldDefs(3, []);
			expect((await getBylineFieldDefs(db)).map((f) => f.slug)).toEqual(["current_field"]);
			expect(listSpy).toHaveBeenCalledTimes(1);

			primeBylineFieldDefs(0, []);
			expect((await getBylineFieldDefs(db)).map((f) => f.slug)).toEqual(["current_field"]);
			expect(listSpy).toHaveBeenCalledTimes(1);

			resetBylineFieldDefsCacheForTests();
			primeBylineFieldDefs(currentSnapshot.version, currentSnapshot.fields);
			expect((await getBylineFieldDefs(db)).map((f) => f.slug)).toEqual(["current_field"]);
			expect(listSpy).toHaveBeenCalledTimes(1);
		} finally {
			listSpy.mockRestore();
		}
	});
});
