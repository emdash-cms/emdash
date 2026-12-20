/**
 * End-to-end tests for the per-collection sitemap route.
 *
 * Exercises the actual route handler (XML output, hreflang alternates,
 * urlset namespace) with EmDash i18n configured. The `astro:i18n`
 * virtual module isn't available in vitest, so `localizePath` falls
 * back to its manual prefix path -- which is also what most sites
 * with default routing will produce.
 */

import type { APIContext } from "astro";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SITEMAP_PAGE_SIZE } from "../../../src/api/handlers/seo.js";
import { GET as getSitemap } from "../../../src/astro/routes/sitemap-[collection].xml.js";
import { GET as getSitemapIndex } from "../../../src/astro/routes/sitemap.xml.js";
import { createDatabase } from "../../../src/database/connection.js";
import { runMigrations } from "../../../src/database/migrations/runner.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { SeoRepository } from "../../../src/database/repositories/seo.js";
import type { Database } from "../../../src/database/types.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import { _resetAstroI18nCacheForTests } from "../../../src/i18n/resolve.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { setSiteSettings } from "../../../src/settings/index.js";

interface MockContextOpts {
	collectionSlug: string | undefined;
	db: Kysely<Database> | null;
	url?: string;
}

function mockContext(opts: MockContextOpts): Parameters<typeof getSitemap>[0] {
	const url = new URL(opts.url ?? "http://localhost:4321/sitemap-post.xml");
	return {
		params: { collection: opts.collectionSlug },
		locals: {
			emdash: opts.db ? { db: opts.db, config: undefined } : undefined,
		},
		url,
	} as unknown as APIContext;
}

describe("sitemap-[collection].xml route", () => {
	let db: Kysely<Database>;
	let repo: ContentRepository;
	let registry: SchemaRegistry;

	beforeEach(async () => {
		db = createDatabase({ url: ":memory:" });
		await runMigrations(db);
		repo = new ContentRepository(db);
		registry = new SchemaRegistry(db);

		await registry.createCollection({
			slug: "post",
			label: "Posts",
			labelSingular: "Post",
		});
		await registry.createField("post", { slug: "title", label: "Title", type: "string" });
		await db
			.updateTable("_emdash_collections")
			.set({ has_seo: 1, url_pattern: "/blog/{slug}" })
			.where("slug", "=", "post")
			.execute();
	});

	afterEach(async () => {
		setI18nConfig(null);
		_resetAstroI18nCacheForTests();
		vi.unstubAllEnvs();
		await db.destroy();
	});

	it("returns a 500 when emdash is not configured", async () => {
		const res = await getSitemap(mockContext({ collectionSlug: "post", db: null }));
		expect(res.status).toBe(500);
	});

	// 64 is one past the collection slug cap; 129 is past validateIdentifier's cap.
	const invalidSlugs = ["0", "1a", "Post", "_post", "po.st", "a".repeat(64), "a".repeat(129)];

	it("still returns a 500 without a runtime for a valid 63-character slug", async () => {
		const res = await getSitemap(mockContext({ collectionSlug: "a".repeat(63), db: null }));
		expect(res.status).toBe(500);
	});

	it.each(invalidSlugs)(
		"returns a 404 for %s without a runtime, since it cannot be a collection slug",
		async (collectionSlug) => {
			const res = await getSitemap(mockContext({ collectionSlug, db: null }));
			expect(res.status).toBe(404);
		},
	);

	it.each(invalidSlugs)("returns a 404 for %s with a runtime", async (collectionSlug) => {
		const res = await getSitemap(mockContext({ collectionSlug, db }));
		expect(res.status).toBe(404);
	});

	it("returns a 404 when the collection has no published content", async () => {
		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(404);
	});

	it("keeps distinct sitemap URLs when the stored site URL has a query and fragment", async () => {
		await setSiteSettings({ url: "https://example.com/site/?source=legacy#top" }, db);
		for (const slug of ["hello", "world"]) {
			await repo.create({ type: "post", slug, data: { title: slug }, status: "published" });
		}
		const index = await (
			await getSitemapIndex(mockContext({ collectionSlug: undefined, db }))
		).text();
		const xml = await (await getSitemap(mockContext({ collectionSlug: "post", db }))).text();
		expect(index).toContain("<loc>https://example.com/site/sitemap-post.xml</loc>");
		expect(xml).toContain("<loc>https://example.com/site/blog/hello</loc>");
		expect(xml).toContain("<loc>https://example.com/site/blog/world</loc>");
	});

	it.each(["/field-notes", "/field-notes/"])(
		"prefixes index, content, and hreflang URLs with Astro base %s",
		async (base) => {
			vi.stubEnv("BASE_URL", base);
			setI18nConfig({
				defaultLocale: "en",
				locales: ["en", "fr"],
				prefixDefaultLocale: false,
			});
			const en = await repo.create({
				type: "post",
				slug: "hello",
				data: { title: "Hello" },
				status: "published",
				locale: "en",
			});
			await repo.create({
				type: "post",
				slug: "bonjour",
				data: { title: "Bonjour" },
				status: "published",
				locale: "fr",
				translationOf: en.id,
			});

			const index = await (
				await getSitemapIndex(mockContext({ collectionSlug: undefined, db }))
			).text();
			expect(index).toContain("<loc>http://localhost:4321/field-notes/sitemap-post.xml</loc>");

			const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
			expect(res.status).toBe(200);
			const xml = await res.text();
			expect(xml).toContain("<loc>http://localhost:4321/field-notes/blog/hello</loc>");
			expect(xml).toContain("<loc>http://localhost:4321/field-notes/fr/blog/bonjour</loc>");
			expect(xml).toContain(
				'<xhtml:link rel="alternate" hreflang="en" href="http://localhost:4321/field-notes/blog/hello" />',
			);
			expect(xml).toContain(
				'<xhtml:link rel="alternate" hreflang="fr" href="http://localhost:4321/field-notes/fr/blog/bonjour" />',
			);
			expect(xml).toContain(
				'<xhtml:link rel="alternate" hreflang="x-default" href="http://localhost:4321/field-notes/blog/hello" />',
			);
		},
	);

	it("does not duplicate the base when the stored site URL already contains it", async () => {
		vi.stubEnv("BASE_URL", "/field-notes");
		await setSiteSettings({ url: "https://example.com/field-notes" }, db);
		await repo.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			status: "published",
		});

		const index = await (
			await getSitemapIndex(mockContext({ collectionSlug: undefined, db }))
		).text();
		expect(index).toContain("<loc>https://example.com/field-notes/sitemap-post.xml</loc>");
		expect(index).not.toContain("/field-notes/field-notes/");
	});

	it("does not advertise non-routable collections", async () => {
		await registry.updateCollection("post", { routable: false });
		await repo.create({
			type: "post",
			slug: "internal",
			data: { title: "Internal" },
			status: "published",
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(404);
	});

	it("does not advertise legacy published entries without a slug", async () => {
		await repo.create({
			type: "post",
			slug: null,
			data: { title: "Legacy" },
			status: "published",
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(404);
	});

	it.each(["   ", "\t", "\u00a0"])("does not advertise a whitespace-only slug %j", async (slug) => {
		await repo.create({
			type: "post",
			slug,
			data: { title: "Legacy" },
			status: "published",
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(404);
		const index = await getSitemapIndex(mockContext({ collectionSlug: undefined, db }));
		expect(await index.text()).not.toContain("sitemap-post.xml");
	});

	it("renders a non-i18n sitemap with one <url> per row", async () => {
		setI18nConfig(null);
		await repo.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			status: "published",
		});
		await repo.create({
			type: "post",
			slug: "world",
			data: { title: "World" },
			status: "published",
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(200);
		const xml = await res.text();

		// Sitemap + image namespaces declared; no xhtml when i18n is off.
		expect(xml).toContain('xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"');
		expect(xml).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"');
		expect(xml).not.toContain("xmlns:xhtml");
		expect(xml).not.toContain("xhtml:link");

		expect(xml).toContain("<loc>http://localhost:4321/blog/hello</loc>");
		expect(xml).toContain("<loc>http://localhost:4321/blog/world</loc>");
	});

	it("emits an <image:image> entry for rows with an SEO image", async () => {
		setI18nConfig(null);
		const post = await repo.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			status: "published",
		});
		// SEO panel stores seo_image as a root-relative media API path.
		await db
			.insertInto("_emdash_seo")
			.values({
				collection: "post",
				content_id: post.id,
				seo_title: null,
				seo_description: null,
				seo_image: "/_emdash/api/media/file/01ABCDEF.webp",
				seo_canonical: null,
				seo_no_index: 0,
			})
			.execute();

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(200);
		const xml = await res.text();

		// image namespace declared + absolute <image:loc> emitted.
		expect(xml).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"');
		expect(xml).toContain(
			"<image:loc>http://localhost:4321/_emdash/api/media/file/01ABCDEF.webp</image:loc>",
		);
	});

	it.each([
		["01ABCDEF.webp", "https://example.com/_emdash/api/media/file/01ABCDEF.webp"],
		[
			"/_emdash/api/media/file/01ABCDEF.webp",
			"https://example.com/_emdash/api/media/file/01ABCDEF.webp",
		],
		["/uploads/photo.webp", "https://example.com/uploads/photo.webp"],
		["https://cdn.example.com/photo.webp", "https://cdn.example.com/photo.webp"],
		[
			"//cdn.example.com/été.webp?a=1&b=2",
			"https://cdn.example.com/%C3%A9t%C3%A9.webp?a=1&amp;b=2",
		],
	])("keeps image %s independent of the public page base", async (image, expected) => {
		vi.stubEnv("BASE_URL", "/field-notes/");
		await setSiteSettings({ url: "https://example.com/field-notes/" }, db);
		const post = await repo.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			status: "published",
		});
		await db
			.insertInto("_emdash_seo")
			.values({
				collection: "post",
				content_id: post.id,
				seo_image: image,
				seo_no_index: 0,
			})
			.execute();
		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(200);
		const xml = await res.text();
		expect(xml).toContain("<loc>https://example.com/field-notes/blog/hello</loc>");
		expect(xml).toContain(`<image:loc>${expected}</image:loc>`);
	});

	it.each([
		["/", "https://example.com/legacy/", "https://example.com/legacy/blog/hello"],
		[
			"/über",
			"https://example.com/legacy/%C3%BCber",
			"https://example.com/legacy/%C3%BCber/blog/hello",
		],
		[
			"/field-notes/",
			"https://example.com/legacy",
			"https://example.com/legacy/field-notes/blog/hello",
		],
		[
			"/field-notes",
			"https://example.com/legacy/field-notes/",
			"https://example.com/legacy/field-notes/blog/hello",
		],
	])(
		"serves core media at the origin with base %s and site URL %s",
		async (base, storedUrl, pageUrl) => {
			vi.stubEnv("BASE_URL", base);
			await setSiteSettings({ url: storedUrl }, db);
			const post = await repo.create({
				type: "post",
				slug: "hello",
				data: { title: "Hello" },
				status: "published",
			});
			await db
				.insertInto("_emdash_seo")
				.values({
					collection: "post",
					content_id: post.id,
					seo_image: "01ABCDEF.webp",
					seo_no_index: 0,
				})
				.execute();
			const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
			expect(res.status).toBe(200);
			const xml = await res.text();
			expect(xml).toContain(`<loc>${pageUrl}</loc>`);
			expect(xml).toContain(
				"<image:loc>https://example.com/_emdash/api/media/file/01ABCDEF.webp</image:loc>",
			);
		},
	);

	it("omits invalid or non-HTTP image locations without dropping the page", async () => {
		const refs = [
			"javascript:alert(1)",
			"data:image/png;base64,YQ==",
			"https://",
			"bad path",
			"https://cdn.example/before.png\u0000after",
			"https://user:pass@cdn.example/a",
		];
		for (const [i, image] of refs.entries()) {
			const post = await repo.create({
				type: "post",
				slug: `img-${i}`,
				data: {},
				status: "published",
			});
			await db
				.insertInto("_emdash_seo")
				.values({ collection: "post", content_id: post.id, seo_image: image, seo_no_index: 0 })
				.execute();
		}
		const xml = await (await getSitemap(mockContext({ collectionSlug: "post", db }))).text();
		expect(xml.match(/<url>/g)).toHaveLength(refs.length);
		expect(xml).not.toContain("<image:image>");
	});

	it("omits <image:image> for rows without an SEO image", async () => {
		setI18nConfig(null);
		await repo.create({
			type: "post",
			slug: "no-image",
			data: { title: "No image" },
			status: "published",
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(200);
		const xml = await res.text();

		expect(xml).toContain("<loc>http://localhost:4321/blog/no-image</loc>");
		expect(xml).not.toContain("<image:image>");
	});

	it("emits hreflang alternates for translation siblings when i18n is enabled", async () => {
		setI18nConfig({
			defaultLocale: "en",
			locales: ["en", "fr"],
			prefixDefaultLocale: false,
		});

		const en = await repo.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			status: "published",
			locale: "en",
		});
		await repo.create({
			type: "post",
			slug: "bonjour",
			data: { title: "Bonjour" },
			status: "published",
			locale: "fr",
			translationOf: en.id,
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(200);
		const xml = await res.text();

		// xhtml namespace declared on urlset.
		expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');

		// Default-locale row sits at /blog/hello (no prefix); French row
		// has its own slug ("bonjour") and is prefixed with /fr.
		expect(xml).toContain("<loc>http://localhost:4321/blog/hello</loc>");
		expect(xml).toContain("<loc>http://localhost:4321/fr/blog/bonjour</loc>");

		// Each <url> declares both siblings + x-default pointing at the
		// default-locale variant.
		const enUrlMatch = xml.match(
			/<url>(?:(?!<\/url>)[\s\S])*<loc>http:\/\/localhost:4321\/blog\/hello<\/loc>[\s\S]*?<\/url>/,
		);
		expect(enUrlMatch).not.toBeNull();
		const enUrlBlock = enUrlMatch![0];
		expect(enUrlBlock).toContain(
			'<xhtml:link rel="alternate" hreflang="en" href="http://localhost:4321/blog/hello" />',
		);
		expect(enUrlBlock).toContain(
			'<xhtml:link rel="alternate" hreflang="fr" href="http://localhost:4321/fr/blog/bonjour" />',
		);
		expect(enUrlBlock).toContain(
			'<xhtml:link rel="alternate" hreflang="x-default" href="http://localhost:4321/blog/hello" />',
		);
	});

	it("prefixes every locale when prefixDefaultLocale is true", async () => {
		setI18nConfig({
			defaultLocale: "en",
			locales: ["en", "fr"],
			prefixDefaultLocale: true,
		});

		await repo.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			status: "published",
			locale: "en",
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(200);
		const xml = await res.text();

		expect(xml).toContain("<loc>http://localhost:4321/en/blog/hello</loc>");
		expect(xml).not.toContain("<loc>http://localhost:4321/blog/hello</loc>");
	});

	it("emits self and x-default alternates for rows without siblings", async () => {
		setI18nConfig({
			defaultLocale: "en",
			locales: ["en", "fr"],
			prefixDefaultLocale: false,
		});

		await repo.create({
			type: "post",
			slug: "solo",
			data: { title: "Solo" },
			status: "published",
			locale: "en",
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(200);
		const xml = await res.text();

		// Single-row translation_group still advertises its own locale and fallback.
		expect(xml).toContain("<loc>http://localhost:4321/blog/solo</loc>");
		expect(xml).toContain(
			'<xhtml:link rel="alternate" hreflang="en" href="http://localhost:4321/blog/solo" />',
		);
		expect(xml).toContain(
			'<xhtml:link rel="alternate" hreflang="x-default" href="http://localhost:4321/blog/solo" />',
		);
	});

	it("drops rows whose locale isn't in the configured i18n.locales list", async () => {
		setI18nConfig({
			defaultLocale: "en",
			locales: ["en", "fr"],
			prefixDefaultLocale: false,
		});

		await repo.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			status: "published",
			locale: "en",
		});
		// `de` isn't a configured locale -- the site has no /de/ route.
		// Better to drop the entry than to publish a sitemap link that
		// 404s.
		await repo.create({
			type: "post",
			slug: "hallo",
			data: { title: "Hallo" },
			status: "published",
			locale: "de",
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(200);
		const xml = await res.text();

		expect(xml).toContain("<loc>http://localhost:4321/blog/hello</loc>");
		expect(xml).not.toContain("/de/");
		expect(xml).not.toContain('hreflang="de"');
		expect(xml).not.toContain("hallo");
	});

	it("omits unroutable siblings from hreflang alternates", async () => {
		setI18nConfig({
			defaultLocale: "en",
			locales: ["en", "fr"],
			prefixDefaultLocale: false,
		});

		// English source + French translation (routable) + German
		// translation (locale not configured -- unroutable).
		const en = await repo.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			status: "published",
			locale: "en",
		});
		await repo.create({
			type: "post",
			slug: "bonjour",
			data: { title: "Bonjour" },
			status: "published",
			locale: "fr",
			translationOf: en.id,
		});
		await repo.create({
			type: "post",
			slug: "hallo",
			data: { title: "Hallo" },
			status: "published",
			locale: "de",
			translationOf: en.id,
		});

		const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
		expect(res.status).toBe(200);
		const xml = await res.text();

		// French + English routable rows present.
		expect(xml).toContain("<loc>http://localhost:4321/blog/hello</loc>");
		expect(xml).toContain("<loc>http://localhost:4321/fr/blog/bonjour</loc>");

		// German row dropped, and no German hreflang on remaining rows.
		expect(xml).not.toContain("/de/");
		expect(xml).not.toContain('hreflang="de"');
		expect(xml).not.toContain("hallo");

		// English row still lists French as an alternate (and x-default).
		expect(xml).toContain(
			'<xhtml:link rel="alternate" hreflang="fr" href="http://localhost:4321/fr/blog/bonjour" />',
		);
		expect(xml).toContain(
			'<xhtml:link rel="alternate" hreflang="x-default" href="http://localhost:4321/blog/hello" />',
		);
	});

	describe("pagination", () => {
		/** Published rows whose IDs sort before any ULID, so they fill page 1 first. */
		async function insertFiller(count: number) {
			const rows = Array.from({ length: count }, (_, i) => `000000${String(i).padStart(6, "0")}`);
			for (let i = 0; i < rows.length; i += 200) {
				const values = rows
					.slice(i, i + 200)
					.map((id) => sql`(${id}, ${`filler-${id}`}, 'published', 'en', ${id})`);
				await sql`
					INSERT INTO ec_post (id, slug, status, locale, translation_group)
					VALUES ${sql.join(values)}
				`.execute(db);
			}
		}

		it("rejects an explicit first-page suffix and malformed names", async () => {
			await repo.create({ type: "post", slug: "hello", data: {}, status: "published" });

			for (const param of ["post-1", "post-02", "post-", "post-x", "post-1000000"]) {
				const res = await getSitemap(mockContext({ collectionSlug: param, db }));
				expect(res.status, param).toBe(404);
			}
		});

		it("continues on the next page and keeps cross-page hreflang alternates", async () => {
			setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"], prefixDefaultLocale: false });
			await insertFiller(SITEMAP_PAGE_SIZE - 1);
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
			const enLoc = "http://localhost:4321/blog/hello";
			const frLoc = "http://localhost:4321/fr/blog/bonjour";
			const [firstLoc, secondLoc] = en.id < fr.id ? [enLoc, frLoc] : [frLoc, enLoc];

			const first = await (await getSitemap(mockContext({ collectionSlug: "post", db }))).text();
			const secondRes = await getSitemap(mockContext({ collectionSlug: "post-2", db }));
			expect(secondRes.status).toBe(200);
			const second = await secondRes.text();

			expect(first.match(/<url>/g)).toHaveLength(SITEMAP_PAGE_SIZE);
			expect(first).toContain(`<loc>${firstLoc}</loc>`);
			expect(first).not.toContain(`<loc>${secondLoc}</loc>`);
			expect(second.match(/<url>/g)).toHaveLength(1);
			expect(second).toContain(`<loc>${secondLoc}</loc>`);

			for (const xml of [first, second]) {
				expect(xml).toContain(`<xhtml:link rel="alternate" hreflang="en" href="${enLoc}" />`);
				expect(xml).toContain(`<xhtml:link rel="alternate" hreflang="fr" href="${frLoc}" />`);
				expect(xml).toContain(
					`<xhtml:link rel="alternate" hreflang="x-default" href="${enLoc}" />`,
				);
			}

			const third = await getSitemap(mockContext({ collectionSlug: "post-3", db }));
			expect(third.status).toBe(404);

			const index = await (
				await getSitemapIndex(mockContext({ collectionSlug: undefined, db }))
			).text();
			expect(index).toContain("<loc>http://localhost:4321/sitemap-post.xml</loc>");
			expect(index).toContain("<loc>http://localhost:4321/sitemap-post-2.xml</loc>");
			expect(index).not.toContain("sitemap-post-3.xml");
		});

		it("skips a foreign-only shard without renumbering its self-canonical translation", async () => {
			setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"], prefixDefaultLocale: false });
			await insertFiller(SITEMAP_PAGE_SIZE);
			await sql`
				INSERT INTO _emdash_seo (collection, content_id, seo_canonical, seo_no_index)
				SELECT 'post', id, 'https://other.example/article', 0 FROM ec_post
			`.execute(db);
			await sql`
				INSERT INTO ec_post (id, slug, status, locale, translation_group)
				VALUES ('next', 'bonjour', 'published', 'fr', '000000000000')
			`.execute(db);
			await new SeoRepository(db).upsert("post", "next", { canonical: "/fr/blog/bonjour/" });

			const index = await (
				await getSitemapIndex(mockContext({ collectionSlug: undefined, db }))
			).text();
			expect(index).not.toContain("sitemap-post.xml");
			expect(index).toContain("<loc>http://localhost:4321/sitemap-post-2.xml</loc>");
			expect((await getSitemap(mockContext({ collectionSlug: "post", db }))).status).toBe(404);
			const second = await getSitemap(mockContext({ collectionSlug: "post-2", db }));
			expect(second.status).toBe(200);
			const xml = await second.text();
			expect(xml).toContain("<loc>http://localhost:4321/fr/blog/bonjour</loc>");
			expect(xml).toContain('hreflang="fr" href="http://localhost:4321/fr/blog/bonjour"');
			expect(xml).toContain('hreflang="x-default" href="http://localhost:4321/fr/blog/bonjour"');
			expect(xml).not.toContain('hreflang="en"');
			expect(xml).not.toContain("filler-");
		});

		it("excludes entries whose SEO canonical points at another URL, while keeping self-canonical entries", async () => {
			await setSiteSettings({ url: "https://example.com" }, db);
			const seoRepo = new SeoRepository(db);
			const kept = await repo.create({
				type: "post",
				slug: "self-canon",
				data: { title: "Self" },
				status: "published",
			});
			const keptSlashDiff = await repo.create({
				type: "post",
				slug: "self-canon-slash",
				data: { title: "Self Slash" },
				status: "published",
			});
			const syndicated = await repo.create({
				type: "post",
				slug: "syndicated",
				data: { title: "Syndicated" },
				status: "published",
			});
			await seoRepo.upsert("post", kept.id, {
				canonical: "https://example.com/blog/self-canon",
			});
			await seoRepo.upsert("post", keptSlashDiff.id, {
				canonical: "https://example.com/blog/self-canon-slash/",
			});
			await seoRepo.upsert("post", syndicated.id, {
				canonical: "https://origin.example/articles/syndicated",
			});
			await sql`UPDATE _emdash_seo SET updated_at = '2099-01-01' WHERE content_id = ${syndicated.id}`.execute(
				db,
			);
			const index = await (
				await getSitemapIndex(mockContext({ collectionSlug: undefined, db }))
			).text();
			expect(index).toContain("<loc>https://example.com/sitemap-post.xml</loc>");
			expect(index).not.toContain("2099-01-01");

			const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
			expect(res.status).toBe(200);
			const xml = await res.text();
			expect(xml).toContain("<loc>https://example.com/blog/self-canon</loc>");
			expect(xml).toContain("<loc>https://example.com/blog/self-canon-slash</loc>");
			expect(xml).not.toContain("<loc>https://example.com/blog/syndicated</loc>");
		});

		it("omits a legacy canonical outside Astro's base from both sitemaps", async () => {
			vi.stubEnv("BASE_URL", "/field-notes/");
			await setSiteSettings({ url: "https://example.com" }, db);
			const entry = await repo.create({
				type: "post",
				slug: "hello",
				data: { title: "Hello" },
				status: "published",
			});
			await new SeoRepository(db).upsert("post", entry.id, { canonical: "/blog/hello" });
			const index = await getSitemapIndex(mockContext({ collectionSlug: undefined, db }));
			expect(await index.text()).not.toContain("sitemap-post.xml");
			expect((await getSitemap(mockContext({ collectionSlug: "post", db }))).status).toBe(404);
		});

		it.each(["/field-notes", "/über", "/my blog"])(
			"keeps self-canonical entries under %s",
			async (base) => {
				vi.stubEnv("BASE_URL", base);
				await setSiteSettings({ url: "https://example.com" }, db);
				const seoRepo = new SeoRepository(db);
				const kept = await repo.create({
					type: "post",
					slug: "base-qualified",
					data: { title: "Base Qualified" },
					status: "published",
				});
				const external = await repo.create({
					type: "post",
					slug: "other-target",
					data: { title: "Other Target" },
					status: "published",
				});
				await seoRepo.upsert("post", kept.id, {
					canonical: `${base}/blog/base-qualified`,
				});
				await seoRepo.upsert("post", external.id, {
					canonical: `${base}/blog/different-post`,
				});

				const res = await getSitemap(mockContext({ collectionSlug: "post", db }));
				expect(res.status).toBe(200);
				const xml = await res.text();
				const encodedBase = encodeURI(base);
				expect(xml).toContain(`<loc>https://example.com${encodedBase}/blog/base-qualified</loc>`);
				const index = await (
					await getSitemapIndex(mockContext({ collectionSlug: undefined, db }))
				).text();
				expect(index).toContain(`<loc>https://example.com${encodedBase}/sitemap-post.xml</loc>`);
				expect(xml).not.toContain(`${encodedBase}${encodedBase}/`);
				expect(xml).not.toContain("/blog/other-target");
			},
		);
	});
});
