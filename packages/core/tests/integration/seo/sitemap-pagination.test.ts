import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { handleSitemapData, handleSitemapIndexData } from "../../../src/api/handlers/seo.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { SeoRepository } from "../../../src/database/repositories/seo.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("sitemap pagination", (dialect) => {
	let ctx: DialectTestContext;
	let repo: ContentRepository;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		repo = new ContentRepository(ctx.db);
		await new SchemaRegistry(ctx.db).createCollection({
			slug: "post",
			label: "Posts",
			labelSingular: "Post",
		});
		await ctx.db
			.updateTable("_emdash_collections")
			.set({ has_seo: 1 })
			.where("slug", "=", "post")
			.execute();
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("splits a collection into pages ordered by ID", async () => {
		const ids: string[] = [];
		for (const slug of ["one", "two", "three"]) {
			const item = await repo.create({ type: "post", slug, data: {}, status: "published" });
			ids.push(item.id);
		}
		ids.sort();

		const pageIds = async (page: number) => {
			const result = await handleSitemapData(ctx.db, "post", { page, pageSize: 2 });
			expect(result.success).toBe(true);
			return result.data!.collections.flatMap((c) => c.entries.map((e) => e.id));
		};

		expect(await pageIds(1)).toEqual(ids.slice(0, 2));
		expect(await pageIds(2)).toEqual(ids.slice(2));
		expect(await pageIds(3)).toEqual([]);
	});

	it("returns translations that sit on another page", async () => {
		const en = await repo.create({
			type: "post",
			slug: "hello",
			data: {},
			status: "published",
			locale: "en",
		});
		const fr = await repo.create({
			type: "post",
			slug: "bonjour",
			data: {},
			status: "published",
			locale: "fr",
			translationOf: en.id,
		});
		const [first, second] = [en.id, fr.id].toSorted();
		const seo = new SeoRepository(ctx.db);
		await seo.upsert("post", en.id, { image: "/en.png" });
		await seo.upsert("post", fr.id, { image: "/fr.png" });
		const images: string[] = [];
		const measured = ctx.db.withPlugin({
			transformQuery: ({ node }) => node,
			async transformResult({ result }) {
				for (const row of result.rows)
					if (typeof row.seo_image === "string") images.push(row.seo_image);
				return result;
			},
		});
		const resolved = await handleSitemapData(measured, "post", {
			pageSize: 1,
			urls: { siteUrl: "https://example.com" },
		});
		expect(resolved.data?.collections[0]?.translations[0]?.id).toBe(second);
		expect(images).toEqual([first === en.id ? "/en.png" : "/fr.png"]);

		for (const [page, onPage, sibling] of [
			[1, first, second],
			[2, second, first],
		] as const) {
			const result = await handleSitemapData(ctx.db, "post", { page, pageSize: 1 });
			const col = result.data!.collections[0]!;
			expect(col.entries.map((e) => e.id)).toEqual([onPage]);
			expect(col.translations.map((e) => e.id)).toEqual([sibling]);
		}
	});

	it("keeps sitemap metadata separate when a draft in another collection shares the post ID", async () => {
		await new SchemaRegistry(ctx.db).createCollection({
			slug: "page",
			label: "Pages",
			labelSingular: "Page",
			hasSeo: true,
		});
		await sql`INSERT INTO ec_post (id, slug, status, locale, updated_at)
			VALUES ('shared', 'story', 'published', 'en', '2025-01-01')`.execute(ctx.db);
		await sql`INSERT INTO ec_page (id, slug, status, locale)
			VALUES ('shared', 'draft', 'draft', 'en')`.execute(ctx.db);
		await sql`INSERT INTO _emdash_seo (collection, content_id, seo_image, updated_at)
			VALUES ('page', 'shared', '/draft.png', '2025-02-01')`.execute(ctx.db);

		const urls = { siteUrl: "https://example.com" };
		const child = await handleSitemapData(ctx.db, "post", { urls });
		expect(child.data?.collections[0]?.entries).toEqual([
			expect.objectContaining({ id: "shared", image: null, updatedAt: "2025-01-01T00:00:00.000Z" }),
		]);

		await new SeoRepository(ctx.db).upsert("post", "shared", { canonical: "/elsewhere" });
		await sql`INSERT INTO ec_post (id, slug, status, locale, updated_at)
			VALUES ('visible', 'news', 'published', 'en', '2025-03-01')`.execute(ctx.db);
		const index = await handleSitemapIndexData(ctx.db, 1, urls);
		expect(index.data?.sitemaps).toEqual([
			{ collection: "post", page: 2, lastmod: "2025-03-01T00:00:00.000Z" },
		]);
		const filtered = await handleSitemapData(ctx.db, "post", { urls });
		expect(filtered.data?.collections[0]?.entries.map((entry) => entry.id)).toEqual(["visible"]);
	});

	it("keeps the page number and latest eligible timestamp across canonical overrides", async () => {
		await sql`INSERT INTO ec_post (id, slug, status, locale, updated_at) VALUES
			('a', 'one', 'published', 'en', '2025-01-01'),
			('b', 'two', 'published', 'en', '2025-02-01'),
			('c', 'three', 'published', 'en', '2025-03-01'),
			('d', 'four', 'published', 'en', '2025-04-01')`.execute(ctx.db);
		await sql`INSERT INTO _emdash_seo (collection, content_id, seo_canonical, updated_at) VALUES
			('post', 'a', '/elsewhere', '2099-01-01'),
			('post', 'b', '/elsewhere', '2099-01-01'),
			('post', 'c', '/post/three', '2025-05-01')`.execute(ctx.db);
		const result = await handleSitemapIndexData(ctx.db, 2, { siteUrl: "https://example.com" });
		expect(result.data?.sitemaps).toEqual([
			{ collection: "post", page: 2, lastmod: "2025-05-01T00:00:00.000Z" },
		]);
	});

	it.each(["index", "child"])(
		"keeps the next unread entry when a previous row becomes noindex during the %s scan",
		async (surface) => {
			await sql`INSERT INTO ec_post (id, slug, status, locale) VALUES
			('a', 'one', 'published', 'en'), ('b', 'two', 'published', 'en'), ('c', 'three', 'published', 'en')`.execute(
				ctx.db,
			);
			const foreign = `https://other.example/${"x".repeat(5_999_600)}`;
			await sql`INSERT INTO _emdash_seo (collection, content_id, seo_canonical) VALUES
			('post', 'a', ${foreign}), ('post', 'b', '/post/two'), ('post', 'c', '/elsewhere')`.execute(
				ctx.db,
			);
			let changed = false;
			const db = ctx.db.withPlugin({
				transformQuery: ({ node }) => node,
				async transformResult({ result }) {
					if (!changed && result.rows.some((row) => row.id === "a")) {
						changed = true;
						await new SeoRepository(ctx.db).upsert("post", "a", { noIndex: true });
					}
					return result;
				},
			});
			const urls = { siteUrl: "https://example.com" };
			if (surface === "index") {
				const result = await handleSitemapIndexData(db, 10, urls);
				expect(result.data?.sitemaps.map((s) => s.page)).toEqual([1]);
			} else {
				const result = await handleSitemapData(db, "post", { urls });
				expect(result.data?.collections[0]?.entries.map((e) => e.id)).toEqual(["b"]);
			}
			expect(changed).toBe(true);
		},
	);

	it("keeps scanning past oversized images and canonical overrides", async () => {
		await sql`INSERT INTO ec_post (id, slug, status, locale) VALUES
			('a', 'one', 'published', 'en'),
			('b', 'two', 'published', 'en'),
			('c', 'three', 'published', 'en')`.execute(ctx.db);
		const oversized = "x".repeat(6_000_001);
		await sql`INSERT INTO _emdash_seo (collection, content_id, seo_image, seo_canonical) VALUES
			('post', 'a', ${`/image/${oversized}`}, NULL),
			('post', 'b', NULL, ${`https://other.example/${oversized}`}),
			('post', 'c', NULL, ${`https://example.com/post/three#${oversized}`})`.execute(ctx.db);
		const urls = { siteUrl: "https://example.com" };
		const sizes: number[] = [];
		const bounded = ctx.db.withPlugin({
			transformQuery: ({ node }) => node,
			async transformResult({ result }) {
				sizes.push(JSON.stringify(result.rows).length);
				return result;
			},
		});
		const child = await handleSitemapData(bounded, "post", { urls });
		const index = await handleSitemapIndexData(bounded, 1, urls);
		expect(Math.max(...sizes)).toBeLessThan(2000);
		expect.soft(child.data?.collections[0]?.entries.map(({ id, image }) => [id, image])).toEqual([
			["a", null],
			["c", null],
		]);
		expect(index.data?.sitemaps.map(({ page }) => page)).toEqual([1, 3]);
	});

	it("lists one index entry per page with that page's latest update", async () => {
		const items = [];
		for (const slug of ["one", "two", "three"]) {
			items.push(await repo.create({ type: "post", slug, data: {}, status: "published" }));
		}
		const hidden = await repo.create({
			type: "post",
			slug: "hidden",
			data: {},
			status: "published",
		});
		await new SeoRepository(ctx.db).upsert("post", hidden.id, { noIndex: true });

		const sorted = items.toSorted((a, b) => (a.id < b.id ? -1 : 1));
		const stamps = ["2026-01-01 00:00:00", "2026-03-01 00:00:00", "2026-02-01 00:00:00"];
		for (const [i, item] of sorted.entries()) {
			await sql`UPDATE ec_post SET updated_at = ${stamps[i]} WHERE id = ${item.id}`.execute(ctx.db);
		}

		const result = await handleSitemapIndexData(ctx.db, 2);

		expect(result.success).toBe(true);
		expect(result.data!.sitemaps).toEqual([
			{ collection: "post", page: 1, lastmod: "2026-03-01T00:00:00.000Z" },
			{ collection: "post", page: 2, lastmod: "2026-02-01T00:00:00.000Z" },
		]);
	});
});
