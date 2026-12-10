import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	createMigrator,
	getExactMigrationStatus,
	MIGRATION_NAMES,
	MigrationRowLimitError,
	runMigrations,
} from "../../../src/database/migrations/runner.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	createForDialect,
	describeEachDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const NAIVE = "2012-09-12T18:00:00";

describeEachDialect("content row limit for runtime migrations", (dialect) => {
	let ctx: DialectTestContext;

	function run(contentRowLimit: number) {
		return runMigrations(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
			contentRowLimit,
		});
	}

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("applies every migration to an empty database under a zero limit", async () => {
		ctx = await createForDialect(dialect);

		const { applied } = await run(0);

		expect(applied).toEqual(MIGRATION_NAMES);
	});

	describe("upgrading a site with content through datetime normalization", () => {
		beforeEach(async () => {
			ctx = await createForDialect(dialect);
			const { error } = await createMigrator(ctx.db, {
				migrationTableSchema: ctx.pgCtx?.schemaName,
			}).migrateTo("078_menu_item_translation_groups");
			if (error) throw error;

			const registry = new SchemaRegistry(ctx.db);
			for (const slug of ["posts", "pages"]) {
				await registry.createCollection({
					slug,
					label: slug,
					labelSingular: slug,
					supports: ["revisions"],
				});
				await sql`
					INSERT INTO ${sql.ref(`ec_${slug}`)} (
						id, slug, status, created_at, updated_at, version, locale, translation_group
					) VALUES (${slug}, ${slug}, 'draft', ${NAIVE}, ${NAIVE}, 1, 'en', ${slug})
				`.execute(ctx.db);
			}
			await ctx.db
				.insertInto("revisions")
				.values({
					id: "revision-1",
					collection: "posts",
					entry_id: "posts",
					data: JSON.stringify({ title: "Post" }),
					author_id: null,
					created_at: NAIVE,
				})
				.execute();
		});

		async function postCreatedAt(): Promise<unknown> {
			const row = await ctx.db
				.selectFrom("ec_posts" as never)
				.select("created_at" as never)
				.executeTakeFirstOrThrow();
			return (row as { created_at: unknown }).created_at;
		}

		it("refuses before applying anything when entries and revisions exceed the limit", async () => {
			const result = run(2);

			await expect(result).rejects.toBeInstanceOf(MigrationRowLimitError);
			await expect(result).rejects.toMatchObject({
				migrations: [
					"079_datetime_normalization",
					"092_plugin_kv_options",
					"102_content_byline_metadata",
				],
				rowLimit: 2,
			});
			const status = await getExactMigrationStatus(ctx.db, {
				migrationTableSchema: ctx.pgCtx?.schemaName,
			});
			expect(status.pending[0]).toBe("079_datetime_normalization");
			expect(status.pending).toHaveLength(
				MIGRATION_NAMES.length - MIGRATION_NAMES.indexOf("079_datetime_normalization"),
			);
			expect(await postCreatedAt()).toBe(NAIVE);
		});

		it("applies the pending migrations when entries and revisions fit the limit", async () => {
			const { applied } = await run(5);

			expect(applied).toEqual(
				MIGRATION_NAMES.slice(MIGRATION_NAMES.indexOf("079_datetime_normalization")),
			);
			expect(await postCreatedAt()).toBe("2012-09-12T18:00:00.000Z");
		});

		async function insertRevisions(collection: string, count: number) {
			await ctx.db
				.insertInto("revisions")
				.values(
					Array.from({ length: count }, (_, index) => ({
						id: `${collection}-revision-${index}`,
						collection,
						entry_id: collection,
						data: JSON.stringify({}),
						author_id: null,
						created_at: NAIVE,
					})),
				)
				.execute();
		}

		it("counts revisions it only reads at a fraction of a row", async () => {
			await insertRevisions("pages", 15);

			const { applied } = await run(5);

			expect(applied[0]).toBe("079_datetime_normalization");
		});

		it("counts every revision of a collection with datetime fields", async () => {
			await new SchemaRegistry(ctx.db).createField("posts", {
				slug: "starts_at",
				label: "Starts at",
				type: "datetime",
			});
			await insertRevisions("posts", 1);

			await expect(run(3)).rejects.toBeInstanceOf(MigrationRowLimitError);
		});

		it("still refuses when a collection's table is missing", async () => {
			await ctx.db.schema.dropTable("ec_pages").execute();

			await expect(run(1)).rejects.toBeInstanceOf(MigrationRowLimitError);
		});
	});
});

describeEachDialect("byline metadata migration row limit", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await createForDialect(dialect);
		const { error } = await createMigrator(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
		}).migrateTo("101_verify_setup_owner_email");
		if (error) throw error;
		await ctx.db
			.insertInto("_emdash_collections")
			.values({
				id: "upgrade-collection",
				slug: "upgrade",
				label: "Upgrade",
				label_singular: "Upgrade",
			})
			.execute();
		await sql`
			CREATE TABLE ec_upgrade (
				id TEXT PRIMARY KEY,
				status TEXT NOT NULL,
				locale TEXT NOT NULL,
				deleted_at TEXT,
				published_at TEXT,
				created_at TEXT NOT NULL
			)
		`.execute(ctx.db);
		await sql`
			INSERT INTO ec_upgrade (id, status, locale, deleted_at, published_at, created_at)
			VALUES ('upgrade-entry', 'published', 'en', NULL, '2024-02-01T00:00:00Z', '2024-01-01T00:00:00Z')
		`.execute(ctx.db);
		await ctx.db
			.insertInto("_emdash_content_bylines")
			.values({
				id: "upgrade-credit",
				collection_slug: "upgrade",
				content_id: "upgrade-entry",
				byline_id: "upgrade-byline",
				sort_order: 0,
				role_label: null,
				created_at: "2019-01-01T00:00:00Z",
			})
			.execute();
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("counts five rows per credit plus content rows before migration 102 DDL", async () => {
		await expect(
			runMigrations(ctx.db, {
				migrationTableSchema: ctx.pgCtx?.schemaName,
				contentRowLimit: 5,
			}),
		).rejects.toMatchObject({ migrations: ["102_content_byline_metadata"], rowLimit: 5 });
		await expect(
			sql`SELECT content_status FROM _emdash_content_bylines`.execute(ctx.db),
		).rejects.toThrow();

		const { applied } = await runMigrations(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
			contentRowLimit: 6,
		});
		expect(applied[0]).toBe("102_content_byline_metadata");
		const row = await sql<{ content_status: string }>`
			SELECT content_status FROM _emdash_content_bylines WHERE id = 'upgrade-credit'
		`.execute(ctx.db);
		expect(row.rows).toEqual([{ content_status: "published" }]);
	});
});

describeEachDialect("content byline metadata migration with missing collections", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await createForDialect(dialect);
		const { error } = await createMigrator(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
		}).migrateTo("101_verify_setup_owner_email");
		if (error) throw error;
		await ctx.db
			.insertInto("_emdash_collections")
			.values([
				{
					id: "missing-collection",
					slug: "missing",
					label: "Missing",
					label_singular: "Missing",
				},
				{
					id: "later-collection",
					slug: "later",
					label: "Later",
					label_singular: "Later",
				},
			])
			.execute();
		await sql`
			CREATE TABLE ec_later (
				id TEXT PRIMARY KEY,
				status TEXT NOT NULL,
				locale TEXT NOT NULL,
				deleted_at TEXT,
				published_at TEXT,
				created_at TEXT NOT NULL
			)
		`.execute(ctx.db);
		await sql`
			INSERT INTO ec_later (id, status, locale, deleted_at, published_at, created_at)
			VALUES
				('later-1', 'published', 'en', NULL, '2024-02-03T00:00:00Z', '2024-01-03T00:00:00Z'),
				('later-2', 'published', 'en', NULL, '2024-02-02T00:00:00Z', '2024-01-02T00:00:00Z'),
				('later-3', 'published', 'en', NULL, '2024-02-01T00:00:00Z', '2024-01-01T00:00:00Z')
		`.execute(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("counts registered tables after a missing table", async () => {
		await expect(
			runMigrations(ctx.db, {
				migrationTableSchema: ctx.pgCtx?.schemaName,
				contentRowLimit: 2,
			}),
		).rejects.toMatchObject({ migrations: ["102_content_byline_metadata"], rowLimit: 2 });
		await expect(
			sql`SELECT 1 FROM _emdash_content_byline_metadata`.execute(ctx.db),
		).rejects.toThrow();

		const { applied } = await runMigrations(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
			contentRowLimit: 3,
		});
		expect(applied[0]).toBe("102_content_byline_metadata");
		const metadata = await sql<{ collection_slug: string; content_id: string }>`
			SELECT collection_slug, content_id
			FROM _emdash_content_byline_metadata
			ORDER BY content_id
		`.execute(ctx.db);
		expect(metadata.rows).toEqual([
			{ collection_slug: "later", content_id: "later-1" },
			{ collection_slug: "later", content_id: "later-2" },
			{ collection_slug: "later", content_id: "later-3" },
		]);
	});
});

describeEachDialect("plugin KV options migration row limit", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await createForDialect(dialect);
		const { error } = await createMigrator(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
		}).migrateTo("091_redirect_artifacts");
		if (error) throw error;

		const qualifyingIds = [
			"one",
			"two",
			"SETTINGS:uppercase",
			...Array.from({ length: 30 }, (_, index) => `padding-${index}`),
		];
		for (let offset = 0; offset < qualifyingIds.length; offset += 10) {
			await ctx.db
				.insertInto("_plugin_storage")
				.values(
					qualifyingIds.slice(offset, offset + 10).map((id, index) => ({
						plugin_id: "plugin",
						collection: "__kv",
						id,
						data: JSON.stringify({ value: offset + index + 1 }),
						revision: `revision-${offset + index + 1}`,
					})),
				)
				.execute();
		}
		await ctx.db
			.insertInto("_plugin_storage")
			.values([
				{
					plugin_id: "plugin",
					collection: "__kv",
					id: "settings:ignored",
					data: '{"value":34}',
					revision: "revision-34",
				},
				{
					plugin_id: "plugin",
					collection: "other",
					id: "ignored",
					data: '{"value":35}',
					revision: "revision-35",
				},
			])
			.execute();
		await ctx.db
			.insertInto("options")
			.values({ name: "plugin:plugin:one", value: '{"old":true}', revision: "existing" })
			.execute();
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("allows more than 5,000 KV rows under the runtime limit", async () => {
		for (let offset = 33; offset < 5001; offset += 10) {
			await ctx.db
				.insertInto("_plugin_storage")
				.values(
					Array.from({ length: Math.min(10, 5001 - offset) }, (_, index) => ({
						plugin_id: "plugin",
						collection: "__kv",
						id: `large-${offset + index}`,
						data: JSON.stringify({ value: offset + index }),
						revision: `large-revision-${offset + index}`,
					})),
				)
				.execute();
		}

		const { applied } = await runMigrations(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
			contentRowLimit: 5000,
		});
		expect(applied[0]).toBe("092_plugin_kv_options");
	});

	it("accepts one batch at two statement units and skips excluded rows", async () => {
		const { applied } = await runMigrations(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
			contentRowLimit: 2,
		});

		expect(applied[0]).toBe("092_plugin_kv_options");
		const count = await ctx.db
			.selectFrom("options")
			.select(({ fn }) => fn.countAll<number>().as("count"))
			.where("name", "like", "plugin:plugin:%")
			.executeTakeFirstOrThrow();
		expect(Number(count.count)).toBe(33);
	});

	it("refuses at the next batch boundary", async () => {
		await ctx.db
			.insertInto("_plugin_storage")
			.values({
				plugin_id: "plugin",
				collection: "__kv",
				id: "padding-30-extra",
				data: '{"value":36}',
				revision: "revision-36",
			})
			.execute();

		await expect(
			runMigrations(ctx.db, {
				migrationTableSchema: ctx.pgCtx?.schemaName,
				contentRowLimit: 2,
			}),
		).rejects.toBeInstanceOf(MigrationRowLimitError);
		expect(
			await ctx.db
				.selectFrom("options")
				.selectAll()
				.where("name", "like", "plugin:plugin:%")
				.execute(),
		).toEqual([{ name: "plugin:plugin:one", value: '{"old":true}', revision: "existing" }]);
	});

	it("counts rows with existing conflicts and migrates only the KV rows", async () => {
		const { applied } = await runMigrations(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
			contentRowLimit: 2,
		});

		expect(applied[0]).toBe("092_plugin_kv_options");
		const migrated = await ctx.db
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
