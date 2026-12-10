import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
	backfillContentBylineMetadata,
	installContentBylineMetadataTriggers,
	removeContentBylineMetadataTriggers,
} from "../../../src/database/content-byline-metadata.js";
import * as migration102 from "../../../src/database/migrations/102_content_byline_metadata.js";
import { createMigrator } from "../../../src/database/migrations/runner.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	describeEachDialect,
	createForDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const CONTENT = "ec_post";
const CREDITS = "_emdash_content_bylines";

describeEachDialect("content byline metadata", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function content(id: string, values: Partial<Record<string, string | null>> = {}) {
		const now = values.created_at ?? "2024-01-01T00:00:00.000Z";
		await sql`
			INSERT INTO ${sql.ref(CONTENT)}
			(id, slug, status, locale, translation_group, created_at, updated_at, published_at, deleted_at)
			VALUES (${id}, ${id}, ${values.status ?? "published"}, ${values.locale ?? "EN-us"}, ${id},
				${now}, ${now}, ${values.published_at ?? now}, ${values.deleted_at ?? null})
		`.execute(ctx.db);
	}

	async function credit(
		id: string,
		contentId: string,
		values: Partial<Record<string, string | number | null>> = {},
	) {
		await ctx.db
			.insertInto("_emdash_content_bylines")
			.values({
				id,
				collection_slug: (values.collection_slug as string | undefined) ?? "post",
				content_id: contentId,
				byline_id: "ada",
				sort_order: 0,
				role_label: null,
				created_at: (values.created_at as string | undefined) ?? "2020-01-01T00:00:00.000Z",
			})
			.execute();
	}

	async function metadata(id: string) {
		return ctx.db
			.selectFrom("_emdash_content_bylines")
			.select([
				"content_status",
				"content_deleted_at",
				"content_locale",
				"content_published_at",
				"content_created_at",
				"created_at",
			])
			.where("id", "=", id)
			.executeTakeFirstOrThrow();
	}

	it("backfills populated old rows and can retry migration 102", async () => {
		await content("entry-1", { status: "draft", deleted_at: "2024-02-01T00:00:00Z" });
		await credit("credit-1", "entry-1", { created_at: "2019-01-01T00:00:00Z" });
		await ctx.db
			.updateTable("_emdash_content_bylines")
			.set({
				content_status: null,
				content_deleted_at: null,
				content_locale: null,
				content_published_at: null,
				content_created_at: null,
			})
			.where("id", "=", "credit-1")
			.execute();

		await migration102.up(ctx.db);
		await migration102.up(ctx.db);

		expect(await metadata("credit-1")).toEqual({
			content_status: "draft",
			content_deleted_at: "2024-02-01T00:00:00Z",
			content_locale: "EN-us",
			content_published_at: "2024-01-01T00:00:00.000Z",
			content_created_at: "2024-01-01T00:00:00.000Z",
			created_at: "2019-01-01T00:00:00Z",
		});
	});

	it("tracks content changes and credits inserted before or after content", async () => {
		await credit("before", "late-entry");
		expect((await metadata("before")).content_status).toBeNull();
		await content("late-entry");
		expect((await metadata("before")).content_status).toBe("published");

		await content("early-entry", { status: "draft" });
		await credit("after", "early-entry");
		expect((await metadata("after")).content_status).toBe("draft");

		await ctx.db
			.updateTable(CONTENT as never)
			.set({
				status: "published",
				deleted_at: "2024-03-01T00:00:00Z",
				locale: "FR",
				published_at: "2024-04-01T00:00:00Z",
				created_at: "2023-01-01T00:00:00Z",
			})
			.where("id" as never, "=", "early-entry")
			.execute();
		expect(await metadata("after")).toMatchObject({
			content_status: "published",
			content_deleted_at: "2024-03-01T00:00:00Z",
			content_locale: "FR",
			content_published_at: "2024-04-01T00:00:00Z",
			content_created_at: "2023-01-01T00:00:00Z",
		});

		await ctx.db
			.updateTable(CONTENT as never)
			.set({ deleted_at: null })
			.where("id" as never, "=", "early-entry")
			.execute();
		expect((await metadata("after")).content_deleted_at).toBeNull();
	});

	it("refreshes metadata when a credit is reassigned and leaves orphans null", async () => {
		await content("one", { status: "draft" });
		await content("two", { status: "published" });
		await credit("moving", "one");
		await ctx.db
			.updateTable(CREDITS)
			.set({ content_id: "two" })
			.where("id", "=", "moving")
			.execute();
		expect((await metadata("moving")).content_status).toBe("published");

		await ctx.db
			.updateTable(CREDITS)
			.set({ content_id: "missing" })
			.where("id", "=", "moving")
			.execute();
		expect(await metadata("moving")).toMatchObject({
			content_status: null,
			content_deleted_at: null,
			content_locale: null,
		});

		await credit("orphan", "missing-too");
		expect(await metadata("orphan")).toMatchObject({
			content_status: null,
			content_deleted_at: null,
			content_locale: null,
		});
	});

	it("cleans credit triggers when a collection is deleted and recreated", async () => {
		const registry = new SchemaRegistry(ctx.db);
		await content("old");
		await credit("old-credit", "old");
		await registry.deleteCollection("post", { force: true });
		await credit("after-delete", "missing-entry", { collection_slug: "page" });
		await registry.createCollection({ slug: "post", label: "Posts", labelSingular: "Post" });
		await content("new");
		await credit("new-credit", "new");
		expect((await metadata("new-credit")).content_status).toBe("published");

		await removeContentBylineMetadataTriggers(ctx.db, "post");
		await installContentBylineMetadataTriggers(ctx.db, "post");
		await backfillContentBylineMetadata(ctx.db, "post");
	});

	it("installs and backfills triggers when registering an orphaned table", async () => {
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({ slug: "orphan", label: "Orphan", labelSingular: "Orphan" });
		await removeContentBylineMetadataTriggers(ctx.db, "orphan");
		await ctx.db.deleteFrom("_emdash_collections").where("slug", "=", "orphan").execute();
		await sql`
			INSERT INTO ec_orphan
			(id, slug, status, locale, translation_group, created_at, updated_at, published_at, deleted_at)
			VALUES ('orphan-entry', 'orphan-entry', 'published', 'en', 'orphan-entry',
				'2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z',
				'2024-01-01T00:00:00.000Z', NULL)
		`.execute(ctx.db);
		await credit("orphan-credit", "orphan-entry", { collection_slug: "orphan" });
		await ctx.db
			.updateTable(CREDITS)
			.set({
				content_status: null,
				content_locale: null,
				content_published_at: null,
				content_created_at: null,
			})
			.where("id", "=", "orphan-credit")
			.execute();

		await registry.registerOrphanedTable("orphan");

		expect((await metadata("orphan-credit")).content_status).toBe("published");
	});
});

describeEachDialect("content byline metadata migration upgrade", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await createForDialect(dialect);
		const { error } = await createMigrator(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
		}).migrateTo("101_verify_setup_owner_email");
		if (error) throw error;
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("upgrades an old database, including a partially-added column, idempotently", async () => {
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
			INSERT INTO _emdash_collections (id, slug, label, label_singular)
			VALUES ('upgrade-collection', 'upgrade', 'Upgrade', 'Upgrade')
		`.execute(ctx.db);
		await sql`
			INSERT INTO _emdash_bylines (id, slug, display_name)
			VALUES ('upgrade-byline', 'upgrade-byline', 'Upgrade Byline')
		`.execute(ctx.db);
		await sql`
			INSERT INTO ec_upgrade
				(id, status, locale, deleted_at, published_at, created_at)
			VALUES ('upgrade-entry', 'draft', 'en', NULL, '2024-02-01T00:00:00Z', '2024-01-01T00:00:00Z')
		`.execute(ctx.db);
		for (let offset = 0; offset < 100; offset += 20) {
			await ctx.db
				.insertInto("_emdash_content_bylines")
				.values(
					Array.from({ length: 20 }, (_, index) => ({
						id: `upgrade-credit-${offset + index}`,
						collection_slug: "upgrade",
						content_id: "upgrade-entry",
						byline_id: `upgrade-byline-${offset + index}`,
						sort_order: index,
						role_label: null,
						created_at: "2019-01-01T00:00:00Z",
					})),
				)
				.execute();
		}

		await sql`
			ALTER TABLE _emdash_content_bylines ADD COLUMN content_status TEXT
		`.execute(ctx.db);
		await migration102.up(ctx.db);
		await migration102.up(ctx.db);

		const row = await sql<{
			content_status: string | null;
			content_deleted_at: string | null;
			content_locale: string | null;
			content_published_at: string | null;
			content_created_at: string | null;
			created_at: string;
		}>`
			SELECT content_status, content_deleted_at, content_locale,
				content_published_at, content_created_at, created_at
			FROM _emdash_content_bylines
			WHERE id = 'upgrade-credit-0'
		`.execute(ctx.db);
		expect(row.rows[0]).toEqual({
			content_status: "draft",
			content_deleted_at: null,
			content_locale: "en",
			content_published_at: "2024-02-01T00:00:00Z",
			content_created_at: "2024-01-01T00:00:00Z",
			created_at: "2019-01-01T00:00:00Z",
		});
		const backfilled = await sql<{ count: number }>`
			SELECT COUNT(*) AS count
			FROM _emdash_content_bylines
			WHERE collection_slug = 'upgrade' AND content_status = 'draft'
		`.execute(ctx.db);
		expect(Number(backfilled.rows[0]?.count)).toBe(100);

		await sql`
			UPDATE ec_upgrade SET status = 'published', locale = 'fr'
			WHERE id = 'upgrade-entry'
		`.execute(ctx.db);
		const updated = await sql<{ content_status: string; content_locale: string }>`
			SELECT content_status, content_locale
			FROM _emdash_content_bylines
			WHERE collection_slug = 'upgrade'
				AND content_status = 'published' AND content_locale = 'fr'
				AND content_deleted_at IS NULL
			ORDER BY content_published_at DESC, content_id DESC
			LIMIT 1
		`.execute(ctx.db);
		expect(updated.rows).toEqual([{ content_status: "published", content_locale: "fr" }]);
	});
});
