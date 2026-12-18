import { it, expect, beforeEach, afterEach } from "vitest";

import { handleContentCreate } from "../../src/api/index.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { SeoRepository } from "../../src/database/repositories/seo.js";
import { emdashLoader } from "../../src/loader.js";
import { getEntryHeadMetadata, peekEntryHeadMetadata } from "../../src/page/entry-head-metadata.js";
import { peekSeoPanel } from "../../src/page/seo-panel.js";
import { runWithContext } from "../../src/request-context.js";
import { getSeoMeta } from "../../src/seo/index.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../utils/test-db.js";

/**
 * Regression test for #1270: SEO fields (noindex toggle, canonical URL) set in
 * the admin had no effect on rendered pages because the content loader never
 * surfaced the `_emdash_seo` row. The loader now folds that row into the
 * single-entry query as an aggregated JSON column and attaches the expanded
 * result to `entry.data.seo`, which `getSeoMeta()` reads.
 *
 * Run on both dialects, since the JSON aggregation SQL is dialect-sensitive
 * (`json_object` on SQLite, `json_build_object` on Postgres).
 */
describeEachDialect("Loader SEO hydration (#1270)", (dialect) => {
	let ctx: DialectTestContext;
	let seoRepo: SeoRepository;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		seoRepo = new SeoRepository(ctx.db);
		// Enable SEO on the `post` collection (page stays without SEO).
		await ctx.db
			.updateTable("_emdash_collections")
			.set({ has_seo: 1 })
			.where("slug", "=", "post")
			.execute();
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function createPublishedPost(title: string) {
		const result = await handleContentCreate(ctx.db, "post", {
			data: { title },
			status: "published",
		});
		if (!result.success) throw new Error("Failed to create post");
		return result.data!.item;
	}

	function load(idOrSlug: string) {
		const loader = emdashLoader();
		return runWithContext({ db: ctx.db }, () =>
			loader.loadEntry!({ filter: { type: "post", id: idOrSlug } }),
		);
	}

	it("attaches noindex + canonical from _emdash_seo to entry.data.seo", async () => {
		const post = await createPublishedPost("Hidden Post");
		await seoRepo.upsert("post", post.id, {
			noIndex: true,
			canonical: "https://example.com/canonical",
			title: "SEO Title",
		});

		const result = await load(post.slug!);
		const data = (result as { data: Record<string, unknown> }).data;
		const seo = data.seo as Record<string, unknown>;

		expect(seo).toBeDefined();
		expect(seo.noIndex).toBe(true);
		expect(seo.canonical).toBe("https://example.com/canonical");
		expect(seo.title).toBe("SEO Title");
	});

	it("does not attach data.seo when no SEO row exists", async () => {
		const post = await createPublishedPost("Plain Post");

		const result = await load(post.slug!);
		const data = (result as { data: Record<string, unknown> }).data;

		expect(data.seo).toBeUndefined();
	});

	it("reflects noIndex=false as a present-but-false seo object once a row exists", async () => {
		const post = await createPublishedPost("Indexed Post");
		// A row exists (e.g. only a canonical was set), noIndex defaults false.
		await seoRepo.upsert("post", post.id, { canonical: "https://example.com/x" });

		const result = await load(post.slug!);
		const data = (result as { data: Record<string, unknown> }).data;
		const seo = data.seo as Record<string, unknown>;

		expect(seo).toBeDefined();
		expect(seo.noIndex).toBe(false);
		expect(seo.canonical).toBe("https://example.com/x");
	});

	it("does not leak raw seo_* columns as flat data fields", async () => {
		const post = await createPublishedPost("No Leak");
		await seoRepo.upsert("post", post.id, { noIndex: true });

		const result = await load(post.slug!);
		const data = (result as { data: Record<string, unknown> }).data;

		expect(data.seo_no_index).toBeUndefined();
		expect(data.seo_title).toBeUndefined();
		expect(data.seo_canonical).toBeUndefined();
		// Aliased join columns must not leak either.
		expect(data._emdash_seo_no_index).toBeUndefined();
		expect(data._emdash_seo_title).toBeUndefined();
	});

	it("does not shadow a user field named seo_title with the joined SEO column", async () => {
		// A collection is free to define a `seo_title` field (it's a valid,
		// non-reserved slug). The join must not clobber it.
		const { SchemaRegistry } = await import("../../src/schema/registry.js");
		const registry = new SchemaRegistry(ctx.db);
		await registry.createField("post", { slug: "seo_title", label: "SEO Title", type: "string" });

		const result = await handleContentCreate(ctx.db, "post", {
			data: { title: "Has SEO Field", seo_title: "user-defined value" },
			status: "published",
		});
		if (!result.success) throw new Error("create failed");
		const post = result.data!.item;
		await seoRepo.upsert("post", post.id, { title: "panel value", noIndex: true });

		const loaded = await load(post.slug!);
		const data = (loaded as { data: Record<string, unknown> }).data;

		// The user's field value survives.
		expect(data.seo_title).toBe("user-defined value");
		// The SEO panel value lands on the nested object, distinct from the field.
		expect((data.seo as Record<string, unknown>).title).toBe("panel value");
		expect((data.seo as Record<string, unknown>).noIndex).toBe(true);
	});

	it("primes the request-scoped SEO panel cache keyed by the content-row id", async () => {
		const post = await createPublishedPost("Primed Post");
		await seoRepo.upsert("post", post.id, {
			title: "Panel Title",
			canonical: "/elsewhere",
		});

		// Load and peek within ONE request context — exactly the shape of a
		// page render, where the template's getEmDashEntry() call and the
		// <EmDashHead> overlay share the request.
		const loader = emdashLoader();
		await runWithContext({ db: ctx.db }, async () => {
			await loader.loadEntry!({ filter: { type: "post", id: post.slug! } });

			const panel = await peekSeoPanel("post", post.id);
			expect(panel).toMatchObject({ title: "Panel Title", canonical: "/elsewhere" });
		});
	});

	it("falls back to the collection's titleField for the getSeoMeta title", async () => {
		const { SchemaRegistry } = await import("../../src/schema/registry.js");
		const registry = new SchemaRegistry(ctx.db);
		await registry.createField("post", { slug: "headline", label: "Headline", type: "string" });
		await registry.updateCollection("post", { titleField: "headline" });
		const created = await handleContentCreate(ctx.db, "post", {
			data: { title: "Senior Engineer", headline: "Ada Lovelace" },
			status: "published",
		});
		if (!created.success) throw new Error("create failed");
		const post = created.data!.item;
		const staged = await new ContentRepository(ctx.db).updateDraftAware("post", post.id, {
			data: { headline: "Ada King" },
		});
		const revisionId = staged.draftRevisionId;
		if (!revisionId) throw new Error("Expected a draft revision");

		const published = await load(post.slug!);
		const preview = await runWithContext({ db: ctx.db }, () =>
			emdashLoader().loadEntry!({ filter: { type: "post", id: post.id, revisionId } }),
		);

		expect(getSeoMeta(published as { data: Record<string, unknown> }).title).toBe("Ada Lovelace");
		expect(getSeoMeta(preview as { data: Record<string, unknown> }).title).toBe("Ada King");
	});

	it("primes nothing when the entry has no SEO row", async () => {
		const post = await createPublishedPost("Unprimed Post");

		const loader = emdashLoader();
		await runWithContext({ db: ctx.db }, async () => {
			await loader.loadEntry!({ filter: { type: "post", id: post.slug! } });

			expect(await peekSeoPanel("post", post.id)).toBeNull();
		});
	});

	it("folds collection url_pattern, routable, and admin.seo.schemaType into entry head metadata", async () => {
		const { SchemaRegistry } = await import("../../src/schema/registry.js");
		const registry = new SchemaRegistry(ctx.db);
		await registry.updateCollection("post", {
			urlPattern: "/articles/{year}/{slug}/",
			routable: true,
			admin: { seo: { schemaType: "NewsArticle" } },
		});

		const post = await createPublishedPost("Folded Head Meta");
		const loader = emdashLoader();

		await runWithContext({ db: ctx.db }, async () => {
			const loaded = await loader.loadEntry!({ filter: { type: "post", id: post.slug! } });
			const data = (loaded as { data: Record<string, unknown> }).data;

			const primed = await peekEntryHeadMetadata("post", post.id);
			const attached = getEntryHeadMetadata(data);
			expect(primed).toMatchObject({
				collection: "post",
				id: post.id,
				slug: post.slug,
				status: "published",
				locale: "en",
				urlPattern: "/articles/{year}/{slug}/",
				routable: true,
				schemaType: "NewsArticle",
			});
			expect(attached).toEqual(primed);
		});
	});
});
