import { env } from "cloudflare:test";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { clearMigrationLock, readMigrationLock } from "../../src/database/migration-lock.js";
import {
	ConcurrentMigrationTimeoutError,
	MIGRATION_NAMES,
	MigrationLockHeldError,
	MigrationRowLimitError,
	createMigrator,
	getExactMigrationStatus,
	runMigrations,
} from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

let db: Kysely<Database>;

function connect(): Kysely<Database> {
	return new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
}

async function migrateThrough(name: string): Promise<void> {
	const { error } = await createMigrator(db).migrateTo(name);
	if (error) throw error;
}

async function holdLock(heldSince: number): Promise<void> {
	await sql`UPDATE _emdash_migrations_lock SET is_locked = ${heldSince}`.execute(db);
}

/** Hold the lock as a run of this build whose lease was last renewed `renewedAgoMs` ago. */
async function holdLockWithLease(heldSince: number, renewedAgoMs: number): Promise<void> {
	await holdLock(heldSince);
	await sql`
		INSERT INTO _emdash_migrations_lock (id, is_locked)
		VALUES (${`migration_lock_lease:${heldSince}`}, ${Date.now() - renewedAgoMs})
	`.execute(db);
}

async function lockRowIds(): Promise<string[]> {
	const { rows } = await sql<{ id: string }>`
		SELECT id FROM _emdash_migrations_lock ORDER BY id
	`.execute(db);
	return rows.map((row) => row.id);
}

// 004 creates its tables without IF NOT EXISTS, so a second run inside it fails
// on the first CREATE, before any bookkeeping row exists.
const UNGUARDED_MIGRATION = "004_plugins";
const BEFORE_UNGUARDED = "003_schema_registry";

beforeAll(() => {
	db = connect();
});

beforeEach(async () => {
	await resetD1Schema(db);
});

afterAll(async () => {
	await db.destroy();
});

describe("migration lock on D1", () => {
	it("lets only one of two runs that start on the same unguarded migration apply it", async () => {
		await migrateThrough(BEFORE_UNGUARDED);
		const remaining = MIGRATION_NAMES.slice(MIGRATION_NAMES.indexOf(UNGUARDED_MIGRATION));
		const first = connect();
		const second = connect();
		try {
			const results = await Promise.allSettled([runMigrations(first), runMigrations(second)]);

			expect(
				results.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : [])),
			).toEqual([]);
			const applied = results.map((result) =>
				result.status === "fulfilled" ? result.value.applied : [],
			);
			expect(applied.toSorted((a, b) => a.length - b.length)).toEqual([[], remaining]);
			expect((await getExactMigrationStatus(db)).pending).toEqual([]);
			expect(await readMigrationLock(db)).toBeNull();
		} finally {
			await first.destroy();
			await second.destroy();
		}
	});

	it("fails without migrating or waiting when a lock without a lease was left long ago", async () => {
		await migrateThrough(BEFORE_UNGUARDED);
		const heldSince = Date.now() - 10 * 60_000;
		await holdLock(heldSince);

		const run = runMigrations(db);

		await expect(run).rejects.toBeInstanceOf(MigrationLockHeldError);
		await expect(run).rejects.toThrow(new Date(heldSince).toISOString());
		expect((await getExactMigrationStatus(db)).pending[0]).toBe(UNGUARDED_MIGRATION);
		expect(await readMigrationLock(db)).toBe(heldSince);
	});

	it("takes over a lock whose holder stopped renewing its lease and applies the pending migrations", async () => {
		await migrateThrough(BEFORE_UNGUARDED);
		const heldSince = Date.now() - 10 * 60_000;
		await holdLockWithLease(heldSince, 2 * 60_000);

		const { applied } = await runMigrations(db);

		expect(applied).toEqual(MIGRATION_NAMES.slice(MIGRATION_NAMES.indexOf(UNGUARDED_MIGRATION)));
		expect(await readMigrationLock(db)).toBeNull();
		expect(await lockRowIds()).toEqual(["migration_lock"]);
	});

	it("leaves an expired lease to a person when the cut-off migration cannot run twice safely", async () => {
		await migrateThrough("018_seo");
		// The run that stopped had dropped ec_posts and not yet renamed its
		// rebuilt copy, which now holds the only copy of the posts.
		await sql`
			CREATE TABLE ec_posts_i18n_tmp (
				id TEXT PRIMARY KEY, slug TEXT, locale TEXT NOT NULL DEFAULT 'en',
				translation_group TEXT, UNIQUE (slug, locale)
			)
		`.execute(db);
		await sql`
			INSERT INTO ec_posts_i18n_tmp (id, slug, translation_group)
			VALUES ('post-1', 'hello', 'post-1'), ('post-2', 'world', 'post-2')
		`.execute(db);
		const heldSince = Date.now() - 10 * 60_000;
		await holdLockWithLease(heldSince, 2 * 60_000);

		await expect(runMigrations(db)).rejects.toBeInstanceOf(MigrationLockHeldError);

		expect(await readMigrationLock(db)).toBe(heldSince);
		expect((await getExactMigrationStatus(db)).pending[0]).toBe("019_i18n");
		const { rows } = await sql<{ id: string }>`
			SELECT id FROM ec_posts_i18n_tmp ORDER BY id
		`.execute(db);
		expect(rows.map((row) => row.id)).toEqual(["post-1", "post-2"]);
	});

	it("lets only one of two runs take over the same expired lease", async () => {
		await migrateThrough(BEFORE_UNGUARDED);
		await holdLockWithLease(Date.now() - 10 * 60_000, 2 * 60_000);
		const remaining = MIGRATION_NAMES.slice(MIGRATION_NAMES.indexOf(UNGUARDED_MIGRATION));
		const first = connect();
		const second = connect();
		try {
			const results = await Promise.allSettled([runMigrations(first), runMigrations(second)]);

			expect(
				results.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : [])),
			).toEqual([]);
			const applied = results.map((result) =>
				result.status === "fulfilled" ? result.value.applied : [],
			);
			expect(applied.toSorted((a, b) => a.length - b.length)).toEqual([[], remaining]);
			expect(await readMigrationLock(db)).toBeNull();
		} finally {
			await first.destroy();
			await second.destroy();
		}
	});

	it("leaves a lock whose lease is still renewed to its holder", async () => {
		await migrateThrough(BEFORE_UNGUARDED);
		const heldSince = Date.now() - 10 * 60_000;
		await holdLockWithLease(heldSince, 5_000);

		await expect(runMigrations(db)).rejects.toBeInstanceOf(MigrationLockHeldError);

		expect((await getExactMigrationStatus(db)).pending[0]).toBe(UNGUARDED_MIGRATION);
		expect(await readMigrationLock(db)).toBe(heldSince);
		expect(await lockRowIds()).toEqual(["migration_lock", `migration_lock_lease:${heldSince}`]);
	});

	it("takes over an expired lease but stops at a cut-off migration that cannot run twice", async () => {
		await migrateThrough(BEFORE_UNGUARDED);
		// The run that stopped had created 004's first table.
		await sql`CREATE TABLE _plugin_storage (id TEXT)`.execute(db);
		await holdLockWithLease(Date.now() - 10 * 60_000, 2 * 60_000);

		await expect(runMigrations(db)).rejects.toThrow(/Migration failed.*004_plugins/);

		expect(await readMigrationLock(db)).toBeNull();
		expect((await getExactMigrationStatus(db)).pending[0]).toBe(UNGUARDED_MIGRATION);
	});

	it("waits on a recent lock and leaves it to its holder", async () => {
		await migrateThrough(BEFORE_UNGUARDED);
		const heldSince = Date.now();
		await holdLock(heldSince);

		await expect(runMigrations(db, { raceWaitMs: 200 })).rejects.toBeInstanceOf(
			ConcurrentMigrationTimeoutError,
		);

		expect((await getExactMigrationStatus(db)).pending[0]).toBe(UNGUARDED_MIGRATION);
		expect(await readMigrationLock(db)).toBe(heldSince);
	});

	it("releases the lock when a migration fails", async () => {
		await migrateThrough(BEFORE_UNGUARDED);
		await sql`CREATE TABLE _plugin_storage (id TEXT)`.execute(db);

		await expect(runMigrations(db)).rejects.toThrow(/Migration failed.*004_plugins/);

		expect(await readMigrationLock(db)).toBeNull();
	});

	it("clears a lock and its lease only while it still has the confirmed value", async () => {
		await migrateThrough(BEFORE_UNGUARDED);
		const heldSince = Date.now() - 10 * 60_000;
		await holdLockWithLease(heldSince, 5_000);

		await expect(clearMigrationLock(db, heldSince + 1)).resolves.toBe(false);
		expect(await readMigrationLock(db)).toBe(heldSince);
		expect(await lockRowIds()).toEqual(["migration_lock", `migration_lock_lease:${heldSince}`]);

		await expect(clearMigrationLock(db, heldSince)).resolves.toBe(true);
		expect(await readMigrationLock(db)).toBeNull();
		expect(await lockRowIds()).toEqual(["migration_lock"]);
	});
});

describe("content row limit on D1", () => {
	beforeEach(async () => {
		await migrateThrough("078_menu_item_translation_groups");
		await new SchemaRegistry(db).createCollection({ slug: "posts", label: "Posts" });
		for (const id of ["post-1", "post-2", "post-3"]) {
			await sql`
				INSERT INTO ec_posts (id, slug, status, created_at, updated_at, version, locale, translation_group)
				VALUES (${id}, ${id}, 'draft', '2012-09-12T18:00:00', '2012-09-12T18:00:00', 1, 'en', ${id})
			`.execute(db);
		}
	});

	it("refuses before it reaches the migration lock when the content exceeds the limit", async () => {
		const heldSince = Date.now() - 10 * 60_000;
		await holdLock(heldSince);

		await expect(runMigrations(db, { contentRowLimit: 2 })).rejects.toBeInstanceOf(
			MigrationRowLimitError,
		);

		expect(await readMigrationLock(db)).toBe(heldSince);
		expect((await getExactMigrationStatus(db)).pending[0]).toBe("079_datetime_normalization");
	});

	it("applies and releases the lock when the content fits the limit", async () => {
		const { applied } = await runMigrations(db, { contentRowLimit: 3 });

		expect(applied[0]).toBe("079_datetime_normalization");
		expect((await getExactMigrationStatus(db)).pending).toEqual([]);
		expect(await readMigrationLock(db)).toBeNull();
	});
});

describe("plugin KV options row limit on D1", () => {
	beforeEach(async () => {
		await resetD1Schema(db);
		await migrateThrough("091_redirect_artifacts");
		const qualifyingIds = [
			"one",
			"two",
			"SETTINGS:uppercase",
			...Array.from({ length: 30 }, (_, index) => `padding-${index}`),
		];
		for (let offset = 0; offset < qualifyingIds.length; offset += 10) {
			const values = qualifyingIds
				.slice(offset, offset + 10)
				.map(
					(id, index) =>
						sql`('plugin', '__kv', ${id}, ${JSON.stringify({ value: offset + index + 1 })}, ${`revision-${offset + index + 1}`})`,
				);
			await sql`
				INSERT INTO _plugin_storage (plugin_id, collection, id, data, revision)
				VALUES ${sql.join(values)}
			`.execute(db);
		}
		await sql`
			INSERT INTO _plugin_storage (plugin_id, collection, id, data, revision)
			VALUES
				('plugin', '__kv', 'settings:ignored', '{"value":34}', 'revision-34'),
				('plugin', 'other', 'ignored', '{"value":35}', 'revision-35')
		`.execute(db);
		await sql`
			INSERT INTO options (name, value, revision)
			VALUES ('plugin:plugin:one', '{"old":true}', 'existing')
		`.execute(db);
	});

	it("accepts one batch at two statement units and skips excluded rows", async () => {
		const { applied } = await runMigrations(db, { contentRowLimit: 2 });

		expect(applied[0]).toBe("092_plugin_kv_options");
		const migrated = await db
			.selectFrom("options")
			.select(["name", "value"])
			.where("name", "like", "plugin:plugin:%")
			.execute();
		expect(migrated).toHaveLength(33);
		expect(migrated).toContainEqual({
			name: "plugin:plugin:SETTINGS:uppercase",
			value: '{"value":3}',
		});
	});

	it("refuses at the next batch boundary before the lock or writes", async () => {
		await sql`
			INSERT INTO _plugin_storage (plugin_id, collection, id, data, revision)
			VALUES ('plugin', '__kv', 'padding-30-extra', '{"value":36}', 'revision-36')
		`.execute(db);
		const heldSince = Date.now() - 10 * 60_000;
		await holdLock(heldSince);

		await expect(runMigrations(db, { contentRowLimit: 2 })).rejects.toBeInstanceOf(
			MigrationRowLimitError,
		);
		expect(await readMigrationLock(db)).toBe(heldSince);
		expect((await getExactMigrationStatus(db)).pending[0]).toBe("092_plugin_kv_options");
		expect(
			await db.selectFrom("options").selectAll().where("name", "like", "plugin:plugin:%").execute(),
		).toEqual([{ name: "plugin:plugin:one", value: '{"old":true}', revision: "existing" }]);
	});

	it("counts conflicts and migrates the qualifying KV rows at the limit", async () => {
		const { applied } = await runMigrations(db, { contentRowLimit: 2 });

		expect(applied[0]).toBe("092_plugin_kv_options");
		const migrated = await db
			.selectFrom("options")
			.select(["name", "value"])
			.where("name", "like", "plugin:plugin:%")
			.execute();
		expect(migrated).toHaveLength(33);
		expect(migrated).toContainEqual({
			name: "plugin:plugin:SETTINGS:uppercase",
			value: '{"value":3}',
		});
		expect(migrated).toContainEqual({ name: "plugin:plugin:one", value: '{"old":true}' });
	});
});
