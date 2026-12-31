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

	it("deduplicates same-group entries and off-page siblings", async () => {
		const records = [];
		for (const locale of ["en", "fr", "de"]) {
			records.push(
				await repo.create({
					type: "post",
					slug: locale,
					data: {},
					status: "published",
					locale,
				}),
			);
		}
		const sorted = records.toSorted((a, b) => (a.id < b.id ? -1 : 1));
		const group = "shared-translation-group";
		for (const record of sorted) {
			await sql`UPDATE ec_post SET translation_group = ${group} WHERE id = ${record.id}`.execute(
				ctx.db,
			);
		}

		const result = await handleSitemapData(ctx.db, "post", { page: 1, pageSize: 2 });
		const collection = result.data!.collections[0]!;
		const entryIds = collection.entries.map((entry) => entry.id);
		const translationIds = collection.translations.map((entry) => entry.id);
		expect(entryIds).toEqual(sorted.slice(0, 2).map((entry) => entry.id));
		expect(translationIds).toEqual([sorted[2]!.id]);
	});

	it("filters invalid off-page siblings and ignores ungrouped rows", async () => {
		const definitions = [
			["page", "en", "published"],
			["valid", "fr", "published"],
			["draft", "de", "draft"],
			["deleted", "es", "published"],
			["noindex", "it", "published"],
			["null-slug", "pt", "published"],
			["blank-slug", "ja", "published"],
		] as const;
		const records = [];
		for (const [slug, locale, status] of definitions) {
			records.push(await repo.create({ type: "post", slug, data: {}, status, locale }));
		}
		const group = "filterable-translation-group";
		for (const record of records) {
			await sql`UPDATE ec_post SET translation_group = ${group} WHERE id = ${record.id}`.execute(
				ctx.db,
			);
		}
		await sql`UPDATE ec_post SET deleted_at = '2026-01-01 00:00:00' WHERE slug = 'deleted'`.execute(
			ctx.db,
		);
		await sql`UPDATE ec_post SET slug = NULL WHERE slug = 'null-slug'`.execute(ctx.db);
		await sql`UPDATE ec_post SET slug = '   ' WHERE slug = 'blank-slug'`.execute(ctx.db);
		await new SeoRepository(ctx.db).upsert("post", records[4]!.id, { noIndex: true });

		const indexable = records.slice(0, 2).toSorted((a, b) => (a.id < b.id ? -1 : 1));
		const result = await handleSitemapData(ctx.db, "post", { page: 1, pageSize: 1 });
		const collection = result.data!.collections[0]!;
		expect(collection.entries.map((entry) => entry.id)).toEqual([indexable[0].id]);
		expect(collection.translations.map((entry) => entry.id)).toEqual([indexable[1].id]);

		await sql`UPDATE ec_post SET translation_group = NULL`.execute(ctx.db);
		const ungrouped = await handleSitemapData(ctx.db, "post", { pageSize: 1 });
		expect(ungrouped.data!.collections[0].entries.map((entry) => entry.id)).toEqual([
			indexable[0].id,
		]);
		expect(ungrouped.data!.collections[0].translations).toEqual([]);
	});

	it("returns page entries without translations when opted out", async () => {
		const first = await repo.create({
			type: "post",
			slug: "hello",
			data: {},
			status: "published",
			locale: "en",
		});
		const second = await repo.create({
			type: "post",
			slug: "bonjour",
			data: {},
			status: "published",
			locale: "fr",
			translationOf: first.id,
		});
		const pageIds = [first.id, second.id].toSorted();

		const result = await handleSitemapData(ctx.db, "post", {
			page: 1,
			pageSize: 1,
			includeTranslations: false,
		});
		const collection = result.data!.collections[0]!;
		expect(collection.entries.map((entry) => entry.id)).toEqual([pageIds[0]]);
		expect(collection.translations).toEqual([]);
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
