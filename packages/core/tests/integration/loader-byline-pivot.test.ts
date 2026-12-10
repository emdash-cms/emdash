import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { handleContentCreate } from "../../src/api/index.js";
import { BylineRepository } from "../../src/database/repositories/byline.js";
import { TaxonomyRepository } from "../../src/database/repositories/taxonomy.js";
import type { Database } from "../../src/database/types.js";
import { setI18nConfig } from "../../src/i18n/config.js";
import { emdashLoader, FOLDED_TERMS } from "../../src/loader.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectName,
	type DialectTestContext,
} from "../utils/test-db.js";

describeEachDialect("byline pivot collection loading", (dialect: DialectName) => {
	let ctx: DialectTestContext;
	let db: Kysely<Database>;
	let creditSeq: number;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		db = ctx.db;
		creditSeq = 0;
		await db
			.updateTable("_emdash_taxonomy_def_groups")
			.set({ collections: JSON.stringify(["post"]) })
			.where("name", "in", ["category", "tag"])
			.execute();
		const registry = new SchemaRegistry(db);
		await registry.createField("post", {
			slug: "rank",
			label: "Rank",
			type: "number",
		});
		await registry.createField("post", {
			slug: "featured",
			label: "Featured",
			type: "boolean",
		});
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function createPost(
		title: string,
		options: {
			byline?: string;
			publishedAt?: string | null;
			createdAt?: string;
			rank?: number;
			locale?: string;
		} = {},
	) {
		const result = await handleContentCreate(db, "post", {
			data: { title, rank: options.rank ?? null, featured: title === "hydrated" },
			status: "published",
			locale: options.locale,
			publishedAt: options.publishedAt,
			createdAt: options.createdAt,
		});
		if (!result.success) throw new Error("Failed to create post");
		const post = result.data!.item;
		if (options.byline) await credit(post.id, options.byline);
		return post;
	}

	async function credit(contentId: string, bylineId: string, sortOrder = 0) {
		await db
			.insertInto("_emdash_content_bylines" as never)
			.values({
				id: `credit_${creditSeq++}`,
				collection_slug: "post",
				content_id: contentId,
				byline_id: bylineId,
				sort_order: sortOrder,
			} as never)
			.execute();
	}

	async function load(filter: Record<string, unknown>) {
		return runWithContext({ editMode: false, db }, () =>
			emdashLoader().loadCollection!({ filter: { type: "post", ...filter } as never }),
		);
	}

	async function titles(filter: Record<string, unknown>) {
		const result = await load(filter);
		if (result.error) throw result.error;
		return result.entries.map((entry) => entry.data.title as string);
	}

	it("pages every nullable published_at result in both directions", async () => {
		for (const direction of ["asc", "desc"] as const) {
			const wanted = [
				await createPost("undated", { byline: direction, publishedAt: null }),
				await createPost("early", { byline: direction, publishedAt: "2024-01-01T00:00:00.000Z" }),
				await createPost("tied-a", { byline: direction, publishedAt: "2024-01-02T00:00:00.000Z" }),
				await createPost("tied-b", { byline: direction, publishedAt: "2024-01-02T00:00:00.000Z" }),
			];
			const seen: string[] = [];
			let cursor: string | undefined;
			do {
				const result = await load({
					where: { byline: direction },
					orderBy: { published_at: direction },
					limit: 2,
					...(cursor ? { cursor } : {}),
				});
				if (result.error) throw result.error;
				seen.push(...result.entries.map((entry) => entry.data.title as string));
				cursor = result.nextCursor;
			} while (cursor);
			expect(seen).toHaveLength(wanted.length);
			expect(new Set(seen)).toEqual(new Set(wanted.map((post) => post.data.title as string)));
			const ascending =
				dialect === "postgres"
					? ["early", "tied-a", "tied-b", "undated"]
					: ["undated", "early", "tied-a", "tied-b"];
			expect(seen).toEqual(direction === "asc" ? ascending : ascending.toReversed());
		}
	});

	it("uses the cursor correctly for tied created_at values", async () => {
		for (const title of ["one", "two", "three"]) {
			await createPost(title, {
				byline: "writer",
				createdAt: "2024-03-01T00:00:00.000Z",
			});
		}
		const first = await load({
			where: { byline: "writer" },
			orderBy: { created_at: "asc" },
			limit: 1,
		});
		if (first.error) throw first.error;
		const second = await load({
			where: { byline: "writer" },
			orderBy: { created_at: "asc" },
			limit: 2,
			cursor: first.nextCursor,
		});
		if (second.error) throw second.error;
		expect(second.entries).toHaveLength(2);
		expect(new Set(second.entries.map((entry) => entry.data.title))).toEqual(
			new Set(["two", "three"]),
		);
	});

	it("supports offset and limit on a byline result", async () => {
		for (let i = 0; i < 5; i++) await createPost(`post-${i}`, { byline: "writer", rank: i });
		expect(
			await titles({ where: { byline: "writer" }, orderBy: { rank: "asc" }, offset: 2, limit: 2 }),
		).toEqual(["post-2", "post-3"]);
	});

	it("deduplicates multiple requested bylines, including duplicate input groups", async () => {
		await createPost("both", { byline: "alice" });
		const both = await db
			.selectFrom("ec_post")
			.select("id")
			.where("title", "=", "both")
			.executeTakeFirstOrThrow();
		await credit(both.id, "bob", 1);
		await createPost("alice-only", { byline: "alice" });
		expect(
			await titles({ where: { byline: ["alice", "bob", "alice"] }, orderBy: { title: "asc" } }),
		).toEqual(["alice-only", "both"]);
	});

	it("pages overlapping bylines with indexed dates and duplicate groups", async () => {
		const entries: Array<{ id: string }> = [];
		entries.push(
			await createPost("published-latest", {
				byline: "alice",
				publishedAt: "2024-04-01T00:00:00.000Z",
				createdAt: "2024-01-01T00:00:00.000Z",
			}),
		);
		entries.push(
			await createPost("created-latest", {
				byline: "alice",
				publishedAt: "2024-03-01T00:00:00.000Z",
				createdAt: "2024-04-01T00:00:00.000Z",
			}),
		);
		entries.push(
			await createPost("created-null", {
				byline: "bob",
				publishedAt: "2024-02-01T00:00:00.000Z",
				createdAt: "2024-05-01T00:00:00.000Z",
			}),
		);
		entries.push(
			await createPost("published-old", {
				byline: "alice",
				publishedAt: "2024-01-01T00:00:00.000Z",
				createdAt: "2024-03-01T00:00:00.000Z",
			}),
		);
		entries.push(
			await createPost("published-null", {
				byline: "bob",
				publishedAt: null,
				createdAt: "2024-02-01T00:00:00.000Z",
			}),
		);
		entries.push(
			await createPost("both-credits", {
				byline: "alice",
				publishedAt: "2023-12-01T00:00:00.000Z",
				createdAt: "2024-06-01T00:00:00.000Z",
			}),
		);
		await credit(entries[1]!.id, "bob", 1);
		await credit(entries[5]!.id, "bob", 1);
		for (const field of ["published_at", "created_at"] as const) {
			const seen: string[] = [];
			let cursor: string | undefined;
			do {
				const result = await load({
					where: { byline: ["alice", "bob", "alice"] },
					orderBy: { [field]: "desc" },
					limit: 2,
					...(cursor ? { cursor } : {}),
				});
				if (result.error) throw result.error;
				seen.push(...result.entries.map((entry) => entry.data.title as string));
				cursor = result.nextCursor;
			} while (cursor);

			const expected =
				field === "published_at"
					? [
							"published-latest",
							"created-latest",
							"created-null",
							"published-old",
							"both-credits",
							"published-null",
						]
					: [
							"both-credits",
							"created-null",
							"created-latest",
							"published-old",
							"published-null",
							"published-latest",
						];
			if (field === "published_at" && dialect === "postgres") expected.unshift(expected.pop()!);
			expect(seen).toEqual(expected);
			expect(new Set(seen).size).toBe(expected.length);
		}
	});

	it("excludes unpublished, deleted, and other-locale rows after direct visibility changes", async () => {
		const keep = await createPost("keep", { byline: "writer" });
		const hidden = await createPost("hidden", { byline: "writer" });
		const deleted = await createPost("deleted", { byline: "writer" });
		const french = await createPost("french", { byline: "writer", locale: "fr" });
		await db.updateTable("ec_post").set({ status: "draft" }).where("id", "=", hidden.id).execute();
		await db
			.updateTable("ec_post")
			.set({ deleted_at: "2024-01-01" })
			.where("id", "=", deleted.id)
			.execute();
		await db.updateTable("ec_post").set({ locale: "fr" }).where("id", "=", french.id).execute();
		expect(await titles({ where: { byline: "writer" }, locale: "en" })).toEqual([
			keep.data.title as string,
		]);
	});

	it("matches canonical and legacy locale codes when a locale has aliases", async () => {
		const canonical = await createPost("canonical", { byline: "writer", locale: "en" });
		const legacy = await createPost("legacy", { byline: "writer", locale: "en" });
		await db.updateTable("ec_post").set({ locale: "en-US" }).where("id", "=", legacy.id).execute();
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"], localeAliases: { "en-US": "en" } });
		try {
			expect(
				await titles({ where: { byline: "writer" }, locale: "en", orderBy: { created_at: "asc" } }),
			).toEqual([canonical.data.title, legacy.data.title]);
		} finally {
			setI18nConfig(null);
		}
	});

	it("hydrates matching bylines, taxonomies, and boolean fields", async () => {
		const bylines = new BylineRepository(db);
		const author = await bylines.create({ displayName: "Ada Lovelace", slug: "ada" });
		const post = await createPost("hydrated");
		await credit(post.id, author.translationGroup ?? author.id);
		const taxonomy = await new TaxonomyRepository(db).create({
			name: "category",
			slug: "news",
			label: "News",
			locale: "en",
		});
		await new TaxonomyRepository(db).attachToEntry("post", post.id, taxonomy.id);
		const result = await load({ where: { byline: author.translationGroup ?? author.id } });
		if (result.error) throw result.error;
		expect(result.entries[0]?.data.bylines?.[0]?.byline.displayName).toBe("Ada Lovelace");
		expect((result.entries[0]!.data[FOLDED_TERMS] as Array<{ slug: string }>)[0]?.slug).toBe(
			"news",
		);
		expect(result.entries[0]?.data.featured).toBe(true);
	});

	it("does not include credits from another collection", async () => {
		const post = await createPost("post result", { byline: "writer" });
		await db
			.insertInto("_emdash_content_bylines" as never)
			.values({
				id: "other_collection_credit",
				collection_slug: "other",
				content_id: post.id,
				byline_id: "writer",
				sort_order: 0,
			} as never)
			.execute();
		expect(await titles({ where: { byline: "writer" } })).toEqual(["post result"]);
	});

	it("matches a byline in a large requested group set", async () => {
		const post = await createPost("long byline filter", { byline: "many-groups" });
		const result = await load({
			where: { byline: ["many-groups", ...Array.from({ length: 49 }, (_, i) => `unused-${i}`)] },
		});
		if (result.error) throw result.error;
		expect(result.entries.map((entry) => entry.data.title)).toEqual([post.data.title]);
	});

	it("loads credits from an old-style table without per-content metadata triggers", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "legacy", label: "Legacy" });
		await db.schema.dropTable("ec_legacy").execute();
		await sql`
			CREATE TABLE ec_legacy (
				id TEXT PRIMARY KEY, slug TEXT NOT NULL, status TEXT NOT NULL,
				author_id TEXT, primary_byline_id TEXT, created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL, published_at TEXT, scheduled_at TEXT,
				deleted_at TEXT, version INTEGER NOT NULL DEFAULT 1,
				live_revision_id TEXT, draft_revision_id TEXT, locale TEXT NOT NULL,
				translation_group TEXT
			)
		`.execute(db);
		await sql`
			INSERT INTO ec_legacy
				(id, slug, status, created_at, updated_at, published_at, locale, translation_group)
			VALUES
				('legacy-old', 'legacy-old', 'published', '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z', 'en', 'legacy-old'),
				('legacy-new', 'legacy-new', 'published', '2024-02-01T00:00:00Z', '2024-02-01T00:00:00Z', '2024-02-01T00:00:00Z', 'en', 'legacy-new')
		`.execute(db);
		// An older drop can leave metadata for a row ID reused by a new table.
		await db
			.insertInto("_emdash_content_byline_metadata")
			.values({
				collection_slug: "legacy",
				content_id: "legacy-new",
				status: "draft",
			})
			.execute();
		await db
			.insertInto("_emdash_content_bylines" as never)
			.values([
				{
					id: "legacy-credit-old",
					collection_slug: "legacy",
					content_id: "legacy-old",
					byline_id: "legacy-writer",
					sort_order: 0,
				},
				{
					id: "legacy-credit-new",
					collection_slug: "legacy",
					content_id: "legacy-new",
					byline_id: "legacy-writer",
					sort_order: 0,
				},
			] as never)
			.execute();
		expect(
			await db
				.selectFrom("_emdash_content_bylines")
				.select("content_status")
				.where("collection_slug", "=", "legacy")
				.execute(),
		).toEqual([{ content_status: null }, { content_status: null }]);
		const result = await load({
			type: "legacy",
			where: { byline: "legacy-writer" },
			orderBy: { published_at: "desc" },
		});
		if (result.error) throw result.error;
		expect(result.entries.map((entry) => entry.id)).toEqual(["legacy-new", "legacy-old"]);
	});

	it("does not return rows when the requested sort field is missing", async () => {
		const result = await load({ where: { byline: "writer" }, orderBy: { missing_field: "asc" } });
		expect(result.entries).toEqual([]);
	});

	it("paginates updated_at and multi-column custom ordering", async () => {
		const b = await createPost("b", { byline: "writer", rank: 1 });
		const a = await createPost("a", { byline: "writer", rank: 1 });
		const c = await createPost("c", { byline: "writer", rank: 2 });
		await db
			.updateTable("ec_post")
			.set({ updated_at: "2024-05-01T00:00:00.000Z" })
			.where("id", "in", [a.id, b.id])
			.execute();
		await db
			.updateTable("ec_post")
			.set({ updated_at: "2024-04-01T00:00:00.000Z" })
			.where("id", "=", c.id)
			.execute();
		const first = await load({
			where: { byline: "writer" },
			orderBy: { updated_at: "desc", rank: "asc" },
			limit: 2,
		});
		if (first.error) throw first.error;
		const second = await load({
			where: { byline: "writer" },
			orderBy: { updated_at: "desc", rank: "asc" },
			limit: 2,
			cursor: first.nextCursor,
		});
		if (second.error) throw second.error;
		expect(first.entries).toHaveLength(2);
		expect(second.entries.map((entry) => entry.data.title)).toEqual(["c"]);
		expect(
			new Set([
				...first.entries.map((entry) => entry.data.title as string),
				...second.entries.map((entry) => entry.data.title as string),
			]),
		).toEqual(new Set(["a", "b", "c"]));
	});
});
