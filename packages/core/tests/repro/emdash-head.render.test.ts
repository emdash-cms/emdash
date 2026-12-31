import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { Kysely, SqliteDialect, sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getSitemap } from "../../src/astro/routes/sitemap-[collection].xml.js";
import { GET as getSitemapIndex } from "../../src/astro/routes/sitemap.xml.js";
import EmDashBodyEnd from "../../src/components/EmDashBodyEnd.astro";
import EmDashBodyStart from "../../src/components/EmDashBodyStart.astro";
import EmDashHead from "../../src/components/EmDashHead.astro";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { SeoRepository } from "../../src/database/repositories/seo.js";
import type { Database } from "../../src/database/types.js";
import { openNodeSqliteDatabase } from "../../src/db/node-sqlite-compat.js";
import { setI18nConfig } from "../../src/i18n/config.js";
import { _resetAstroI18nCacheForTests } from "../../src/i18n/resolve.js";
import { createPublicPageContext } from "../../src/page/context.js";
import { primeEntryHeadMetadata } from "../../src/page/entry-head-metadata.js";
import { primeSeoPanel } from "../../src/page/seo-panel.js";
import { createContentAccess } from "../../src/plugins/content-access.js";
import { createSiteInfo } from "../../src/plugins/context.js";
import { HOOK_DECLARATIONS } from "../../src/plugins/hook-declarations.js";
import type { PageMetadataContribution, PublicPageContext } from "../../src/plugins/types.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { getSiteSettings } from "../../src/settings/index.js";
import type { SiteSettings } from "../../src/settings/types.js";
import { createSandboxTestRuntime } from "../utils/sandbox-runtime.js";

const virtualConfig = vi.hoisted((): Record<string, unknown> => ({}));

vi.mock("../../src/settings/index.js", () => ({
	getSiteSettings: vi.fn(),
	peekLoadedSiteSettings: async () => null,
	getSiteSettingsWithDb: () => ({ url: virtualConfig.storedUrl ?? "https://example.com" }),
}));
vi.mock("virtual:emdash/build", () => ({ devServer: false }));
vi.mock("virtual:emdash/object-cache", () => ({
	objectCacheConfig: {},
	createObjectCache: undefined,
}));
vi.mock("virtual:emdash/config", () => ({ default: virtualConfig }));
vi.mock("../../src/version.js", () => ({ VERSION: "1.6.2", COMMIT: "dev" }));

const page: PublicPageContext = {
	url: "https://example.com/",
	path: "/",
	locale: "en",
	kind: "custom",
	pageType: "website",
	title: "A Blog",
	description: "A test blog",
	canonical: "https://example.com/",
	image: null,
	siteName: "A Blog",
	siteUrl: "https://example.com",
};

const contentPage: PublicPageContext = {
	...page,
	url: "https://example.com/blog/post",
	path: "/blog/post",
	kind: "content",
	pageType: "article",
	content: { collection: "post", id: "post-en", slug: "post" },
};

function runtimeWithPluginMetadata(contributions: PageMetadataContribution[]) {
	return {
		collectPageMetadata: async () => contributions,
		collectPageFragments: async () => [],
	};
}

const author = {
	id: "jane-en",
	slug: "jane",
	displayName: "Jane Doe",
	locale: "en",
	translationGroup: "jane",
	bio: null,
	websiteUrl: null,
	avatarMediaId: null,
};

async function renderPublicPage(
	context: PublicPageContext,
	expectedUrl: string,
	type: string,
	contributions: PageMetadataContribution[] = [],
) {
	const runtime = runtimeWithPluginMetadata(
		HOOK_DECLARATIONS["page:metadata"].result.parse([
			{ kind: "link", rel: "me", href: "https://plugin.test/claim" },
			{ kind: "meta", name: "plugin-marker", content: "present" },
			...contributions,
		]) ?? [],
	);
	const html = await render(
		{
			url:
				typeof virtualConfig.storedUrl === "string"
					? virtualConfig.storedUrl
					: "https://example.com",
			seo: { authorUrlPattern: "/authors/{slug}" },
		},
		runtime,
		context,
	);
	expect(html).toContain('name="plugin-marker"');
	expect(html).not.toContain("https://plugin.test/claim");
	expect(html).toContain(`<link rel="canonical" href="${expectedUrl}">`);
	expect(html).toContain(`<meta property="og:url" content="${expectedUrl}">`);
	const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
	const parsed = JSON.parse(match![1]!) as { "@graph": Array<Record<string, unknown>> };
	expect(parsed["@graph"]).toContainEqual(
		expect.objectContaining({ "@type": type, "@id": `${expectedUrl}#webpage`, url: expectedUrl }),
	);
	return parsed["@graph"];
}

let frId: string;
let db: Kysely<Database>;
let executedSql: string[];

async function render(
	settings: Partial<SiteSettings>,
	emdash?: unknown,
	pageContext: PublicPageContext = page,
) {
	vi.mocked(getSiteSettings).mockResolvedValue(settings);
	const container = await AstroContainer.create();
	return container.renderToString(EmDashHead, {
		props: { page: pageContext },
		locals: emdash ? { emdash } : {},
	});
}

async function renderContent(contributions: PageMetadataContribution[] = []) {
	executedSql = [];
	return runWithContext({ db, editMode: false }, () =>
		render({ url: "https://example.com" }, runtimeWithPluginMetadata(contributions), contentPage),
	);
}

const alternate = (hreflang: string, href: string, key?: string): PageMetadataContribution => ({
	kind: "link",
	rel: "alternate",
	hreflang,
	href,
	...(key ? { key } : {}),
});

beforeEach(async () => {
	executedSql = [];
	const sqlite = openNodeSqliteDatabase(":memory:");
	db = new Kysely<Database>({
		dialect: new SqliteDialect({ database: sqlite }),
		log(event) {
			if (event.level === "query") executedSql.push(event.query.sql);
		},
	});
	await runMigrations(db);
	await new SchemaRegistry(db).createCollection({
		slug: "post",
		label: "Posts",
		labelSingular: "Post",
		urlPattern: "/blog/{slug}",
		hasSeo: true,
	});
	const repository = new ContentRepository(db);
	const en = await repository.create({
		type: "post",
		slug: "post",
		locale: "en",
		status: "published",
		data: {},
	});
	contentPage.content!.id = en.id;
	const fr = await repository.create({
		type: "post",
		slug: "post-fr",
		locale: "fr",
		translationOf: en.id,
		status: "published",
		data: {},
	});
	frId = fr.id;
	executedSql = [];
});

afterEach(async () => {
	vi.doUnmock("astro:config/server");
	_resetAstroI18nCacheForTests();
	await db.destroy();
});

describe("EmDashHead", () => {
	afterEach(() => {
		vi.mocked(getSiteSettings).mockReset();
		for (const key of Object.keys(virtualConfig)) delete virtualConfig[key];
		setI18nConfig(null);
	});

	it.each([
		["en", "post", "/blog/post/"],
		["fr", "post-fr", "/fr/blog/post-fr/"],
	])("matches the %s article head to its public sitemap location", async (locale, slug, path) => {
		const i18n = { defaultLocale: "en", locales: ["en", "fr"] };
		vi.doMock("astro:config/server", () => ({ i18n }));
		setI18nConfig(i18n);
		virtualConfig.trailingSlash = "always";
		const id = locale === "en" ? contentPage.content!.id : frId;
		const content = { collection: "post", id, slug };
		const publicSiteUrl = locale === "fr" ? "https://example.com/legacy" : "https://example.com";
		virtualConfig.storedUrl = publicSiteUrl;
		const expectedUrl = `${publicSiteUrl}${path}`;
		const site = createSiteInfo({
			siteName: "A Blog",
			siteUrl: "https://example.com",
			publicSiteUrl,
			locale: "en",
			trailingSlash: "always",
		});
		expect(site.url).toBe("https://example.com");
		const access = createContentAccess(db, { site });
		expect(await access.getPublicUrl("post", id)).toBe(expectedUrl);
		const response = await getSitemap({
			params: { collection: "post" },
			locals: { emdash: { db } },
			url: new URL("https://preview.test/sitemap-post.xml"),
		} as unknown as Parameters<typeof getSitemap>[0]);
		expect(response.status).toBe(200);
		expect(await response.text()).toContain(`<loc>${expectedUrl}</loc>`);
		await runWithContext({ db, editMode: false }, async () => {
			primeEntryHeadMetadata("post", id, {
				...content,
				locale,
				status: "published",
				publishedAt: null,
				urlPattern: "/blog/{slug}",
				routable: true,
			});
			const graph = await renderPublicPage(
				createPublicPageContext({
					kind: "content",
					url: "https://preview.test/alias?ref=abc",
					locale,
					content,
					authors: [author],
					articleMeta: {
						publishedTime: "2026-04-15T10:30:00.000Z",
						modifiedTime: "2026-05-20T12:15:00.000Z",
					},
					title: "Article",
				}),
				expectedUrl,
				"WebPage",
			);
			expect(graph).toContainEqual(
				expect.objectContaining({
					"@type": "BlogPosting",
					"@id": `${expectedUrl}#article`,
					url: expectedUrl,
					inLanguage: locale,
					datePublished: "2026-04-15T10:30:00+00:00",
					dateModified: "2026-05-20T12:15:00+00:00",
					author: { "@id": `${publicSiteUrl}/authors/jane/#person` },
				}),
			);
		});
	});

	it("drops pattern fragments but keeps encoded hashes and query parameters across public URLs", async () => {
		const urlPattern = "/blog/{slug}?topic=a%23b#details";
		await new SchemaRegistry(db).updateCollection("post", { urlPattern });
		const i18n = { defaultLocale: "en", locales: ["en", "fr"] };
		vi.doMock("astro:config/server", () => ({ i18n }));
		setI18nConfig(i18n);
		const siteUrl = "https://example.com";
		const expected = `${siteUrl}/blog/post?topic=a%23b`;
		const frenchUrl = `${siteUrl}/fr/blog/post-fr?topic=a%23b`;
		const content = contentPage.content!;
		const panel = await new SeoRepository(db).upsert("post", content.id, { canonical: "#details" });
		const index = await getSitemapIndex({
			locals: { emdash: { db } },
			url: new URL(`${siteUrl}/sitemap.xml`),
		} as unknown as Parameters<typeof getSitemapIndex>[0]);
		expect(await index.text()).toContain(`<loc>${siteUrl}/sitemap-post.xml</loc>`);
		const access = createContentAccess(db, { site: createSiteInfo({ siteUrl }) });
		expect(await access.getPublicUrl("post", content.id)).toBe(expected);
		const response = await getSitemap({
			params: { collection: "post" },
			locals: { emdash: { db } },
			url: new URL(`${siteUrl}/sitemap-post.xml`),
		} as unknown as Parameters<typeof getSitemap>[0]);
		const xml = await response.text();
		expect(xml).toContain(`<loc>${expected}</loc>`);
		expect(xml).toContain(`hreflang="fr" href="${frenchUrl}"`);
		expect(xml).not.toContain("#details");
		await runWithContext({ db, editMode: false }, async () => {
			primeSeoPanel("post", content.id, panel);
			primeEntryHeadMetadata("post", content.id, {
				...content,
				status: "published",
				locale: "en",
				publishedAt: null,
				urlPattern,
				routable: true,
			});
			const html = await render({ url: siteUrl }, runtimeWithPluginMetadata([]), {
				...contentPage,
				canonical: null,
			});
			expect(html).toContain(`<link rel="canonical" href="${expected}">`);
			expect(html).toContain(`<meta property="og:url" content="${expected}">`);
			expect(html).toContain(`href="${frenchUrl}" hreflang="fr"`);
			expect(html).toContain(`${expected}#webpage`);
			expect(html).not.toContain("#details");
		});
	});

	it("keeps the home entry at the site root rather than its slug or the preview host", async () => {
		const content = { collection: "pages", id: "home-id", slug: "home" };
		await runWithContext({ db, editMode: false }, async () => {
			primeEntryHeadMetadata("pages", content.id, {
				...content,
				status: "published",
				locale: "en",
				publishedAt: null,
				urlPattern: "/{slug}",
				routable: true,
			});
			await renderPublicPage(
				createPublicPageContext({
					kind: "content",
					pageType: "website",
					content,
					url: "https://preview.test/",
					canonical: "/",
				}),
				"https://example.com/",
				"WebPage",
			);
		});
	});

	it("connects an author archive to its public profile without a lookup", async () => {
		const url = "https://example.com/authors/jane";
		const graph = await runWithContext({ db, editMode: false }, () =>
			renderPublicPage(
				createPublicPageContext({
					kind: "custom",
					pageType: "author",
					url: "https://preview.test/authors/jane?ref=abc",
					authors: [author],
				}),
				url,
				"ProfilePage",
			),
		);
		expect(graph).toContainEqual(
			expect.objectContaining({ "@id": `${url}#webpage`, mainEntity: { "@id": `${url}#person` } }),
		);
		expect(graph).toContainEqual(
			expect.objectContaining({ "@type": "Person", "@id": `${url}#person`, url }),
		);
		expect(executedSql).toEqual([]);
	});

	it.each(["/about", "/about/"])(
		"normalizes custom route %s on the configured host",
		async (path) => {
			virtualConfig.trailingSlash = "never";
			await renderPublicPage(
				createPublicPageContext({ kind: "custom", url: `https://preview.test${path}?ref=abc` }),
				"https://example.com/about",
				"WebPage",
			);
		},
	);

	it("resolves a relative canonical against the configured origin without a runtime", async () => {
		virtualConfig.siteUrl = "https://example.com";
		const html = await render(
			{},
			undefined,
			createPublicPageContext({
				kind: "custom",
				url: "https://preview.test/alias",
				canonical: "/original#section",
			}),
		);
		expect(html).toContain('<link rel="canonical" href="https://example.com/original">');
		expect(html).toContain('<meta property="og:url" content="https://example.com/original">');
		expect(html).toContain('"@id":"https://example.com/original#webpage"');
		expect(executedSql).toEqual([]);
	});

	it("uses the first valid plugin canonical for default Open Graph and graph URLs", async () => {
		const graph = await renderPublicPage(page, "https://syndicated.test/story", "WebPage", [
			{ kind: "link", rel: "canonical", href: "javascript:void(0)" },
			{ kind: "link", rel: "canonical", href: "https://syndicated.test/story" },
			{ kind: "link", rel: "canonical", href: "https://later.test/story" },
			{ kind: "jsonld-node", id: "webpage", mode: "merge", node: { alternateName: "Story" } },
		]);
		expect(graph).toContainEqual(
			expect.objectContaining({
				"@id": "https://syndicated.test/story#webpage",
				alternateName: "Story",
			}),
		);
		expect(executedSql).toEqual([]);
	});

	it.each([
		["start", EmDashBodyStart],
		["end", EmDashBodyEnd],
	] as const)("shares the default image ID when body %s renders first", async (_, component) => {
		const settings = {
			url: "https://example.com",
			seo: { defaultOgImage: { mediaId: "photo", url: "/photo.jpg" } },
		};
		vi.mocked(getSiteSettings).mockResolvedValue(settings);
		const context = createPublicPageContext({ kind: "custom", url: "https://preview.test/alias" });
		const fragments = vi.fn(async (hookPage: PublicPageContext) =>
			(["body:start", "body:end"] as const).map((placement) => ({
				kind: "html" as const,
				placement,
				html: hookPage.graphIds?.primaryimage ?? "missing",
			})),
		);
		const metadata = vi.fn(async (_page: PublicPageContext) => []);
		const runtime = { collectPageMetadata: metadata, collectPageFragments: fragments };
		await runWithContext({ db, editMode: false }, async () => {
			const container = await AstroContainer.create();
			const body = await container.renderToString(component, {
				props: { page: context },
				locals: { emdash: runtime },
			});
			const html = await render(settings, runtime, context);
			const id = "https://example.com/alias#primaryimage";
			expect(body).toContain(id);
			expect(metadata.mock.calls[0]![0]).toBe(fragments.mock.calls[0]![0]);
			expect(html).toContain(`"@id":"${id}"`);
		});
	});

	it.each([
		[false, "https://syndicated.test/story"],
		[true, "https://syndicated.test/story"],
		[true, null],
	] as const)(
		"connects hook references to the final graph (cold body first: %s, canonical: %s)",
		async (bodyFirst, canonical) => {
			const handler = vi.fn(
				async (event: { page: PublicPageContext }): Promise<PageMetadataContribution[]> => {
					const ids = event.page.graphIds!;
					return [
						{
							kind: "jsonld-node",
							id: "service",
							mode: "merge",
							node: {
								"@type": "Service",
								subjectOf: [{ "@id": ids.webpage }, { "@id": ids.article }],
								provider: { "@id": ids.publisher },
								image: { "@id": ids.primaryimage },
							},
						},
						...(canonical ? [{ kind: "link", rel: "canonical", href: canonical } as const] : []),
						{
							kind: "jsonld-node",
							id: "article",
							mode: "merge",
							node: { "@id": "https://custom.test/article" },
						},
						{ kind: "jsonld-node", id: "primaryimage", mode: "remove" },
					];
				},
			);
			const { runtime } = createSandboxTestRuntime(db, {
				plugins: [
					{
						id: "page-test",
						version: "1.0.0",
						capabilities: [],
						allowedHosts: [],
						storage: {},
						admin: { pages: [], widgets: [] },
						routes: {},
						hooks: {
							"page:metadata": {
								pluginId: "page-test",
								handler,
								priority: 100,
								timeout: 5000,
								dependencies: [],
								errorPolicy: "continue",
								exclusive: false,
							},
						},
					},
				],
			});
			const context = createPublicPageContext({
				kind: "custom",
				pageType: "article",
				url: "https://preview.test/alias",
				image: "/photo.jpg",
			});
			vi.mocked(getSiteSettings).mockResolvedValue({ url: "https://example.com" });
			const html = await runWithContext({ db, editMode: false }, async () => {
				if (bodyFirst) {
					const container = await AstroContainer.create();
					await container.renderToString(EmDashBodyStart, {
						props: { page: context },
						locals: { emdash: runtime },
					});
				}
				return render({ url: "https://example.com" }, runtime, context);
			});
			expect(handler).toHaveBeenCalledOnce();
			expect(executedSql).toEqual([]);
			const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
			const parsed = JSON.parse(match![1]!) as { "@graph": Array<Record<string, unknown>> };
			const webpage = `${canonical ?? "https://example.com/alias"}#webpage`;
			expect(parsed["@graph"]).toContainEqual(expect.objectContaining({ "@id": webpage }));
			expect(parsed["@graph"]).toContainEqual(
				expect.objectContaining({ "@id": "https://custom.test/article" }),
			);
			expect(parsed["@graph"].find((node) => node["@type"] === "Service")).toEqual({
				"@type": "Service",
				subjectOf: [{ "@id": webpage }, { "@id": "https://custom.test/article" }],
				provider: { "@id": "https://example.com/#organization" },
			});
		},
	);

	it("keeps explicit plugin Open Graph and primary graph contributions ahead of defaults", async () => {
		const html = await render(
			{},
			runtimeWithPluginMetadata([
				{ kind: "link", rel: "canonical", href: "https://syndicated.test/story" },
				{ kind: "property", property: "og:url", content: "https://social.test/post" },
				{ kind: "jsonld", id: "primary", graph: { "@type": "Product" } },
			]),
		);
		expect(html).toContain('<meta property="og:url" content="https://social.test/post">');
		expect(html.match(/property="og:url"/g)).toHaveLength(1);
		expect(html).toContain('"@type":"Product"');
		expect(html).not.toContain('"@graph"');
	});

	it("renders JSON-LD as a structured data script", async () => {
		const html = await render({});

		expect(html).toContain('<script type="application/ld+json">');
		expect(html).toContain('"@type":"WebSite"');
		expect(html).toContain('"url":"https://example.com"');
	});

	it("renders a single noindex robots tag over plugin robots metadata while staging", async () => {
		const html = await render(
			{ staging: true },
			runtimeWithPluginMetadata([{ kind: "meta", name: "robots", content: "index, follow" }]),
		);

		expect(html.match(/<meta name="robots"/g)).toHaveLength(1);
		expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
	});

	it("keeps plugin robots metadata once the site is live", async () => {
		const html = await render(
			{ staging: false },
			runtimeWithPluginMetadata([{ kind: "meta", name: "robots", content: "index, follow" }]),
		);

		expect(html).toContain('<meta name="robots" content="index, follow">');
		expect(html).not.toContain("noindex");
	});

	it.each([
		["without a runtime", undefined],
		["with a runtime", runtimeWithPluginMetadata([])],
	])("names EmDash and its major version in a generator tag by default %s", async (_, emdash) => {
		const html = await render({}, emdash);

		expect(html).toContain('<meta name="generator" content="EmDash 1">');
	});

	it.each([
		["without a runtime", undefined],
		["with a runtime", runtimeWithPluginMetadata([])],
	])("renders no generator tag when the site turns it off %s", async (_, emdash) => {
		virtualConfig.generator = false;

		const html = await render({}, emdash);

		expect(html).not.toContain('name="generator"');
	});

	it("keeps the EmDash generator tag next to a plugin's own", async () => {
		const html = await render(
			{},
			runtimeWithPluginMetadata([{ kind: "meta", name: "generator", content: "Some Plugin" }]),
		);

		expect(html).toContain('<meta name="generator" content="EmDash 1">');
		expect(html).toContain('<meta name="generator" content="Some Plugin">');
	});

	it("does not query alternates when the plugin safely supplies every locale and x-default", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		const html = await renderContent([
			alternate("en", "https://theme.test/en/post"),
			alternate("fr", "https://theme.test/fr/post", "fr"),
			alternate("x-default", "https://theme.test/post"),
		]);

		expect(html).toContain(
			'<link rel="alternate" href="https://theme.test/en/post" hreflang="en">',
		);
		expect(html).toContain(
			'<link rel="alternate" href="https://theme.test/fr/post" hreflang="fr">',
		);
		expect(html).toContain(
			'<link rel="alternate" href="https://theme.test/post" hreflang="x-default">',
		);
		expect(executedSql).toEqual([]);
	});

	it("queries and renders core alternates when the plugin supplies none", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		const html = await renderContent();

		expect(html).toContain(
			'<link rel="alternate" href="https://example.com/blog/post" hreflang="en">',
		);
		expect(html).toContain(
			'<link rel="alternate" href="https://example.com/blog/post-fr" hreflang="fr">',
		);
		expect(html).toContain(
			'<link rel="alternate" href="https://example.com/blog/post" hreflang="x-default">',
		);
		expect(executedSql).toHaveLength(4);
	});

	it("keeps a plugin locale and fills missing locales from core", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		const html = await renderContent([alternate("en", "https://theme.test/custom")]);

		expect(html).toContain('<link rel="alternate" href="https://theme.test/custom" hreflang="en">');
		expect(html).toContain(
			'<link rel="alternate" href="https://example.com/blog/post-fr" hreflang="fr">',
		);
		expect(html).toContain(
			'<link rel="alternate" href="https://example.com/blog/post" hreflang="x-default">',
		);
		expect(executedSql).toHaveLength(4);
	});

	it("queries when x-default is missing", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		const html = await renderContent([
			alternate("en", "https://theme.test/en/post"),
			alternate("fr", "https://theme.test/fr/post"),
		]);

		expect(html).toContain(
			'<link rel="alternate" href="https://example.com/blog/post" hreflang="x-default">',
		);
		expect(executedSql).toHaveLength(4);
	});

	it.each([
		["unsafe href", alternate("fr", "javascript:alert(1)")],
		["custom key", alternate("fr", "https://theme.test/fr/post", "custom-fr")],
	])("does not let a plugin %s suppress a core locale", async (_name, contribution) => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		const html = await renderContent([
			alternate("en", "https://theme.test/en/post"),
			contribution,
			alternate("x-default", "https://theme.test/post"),
		]);

		expect(html).toContain(
			'<link rel="alternate" href="https://example.com/blog/post-fr" hreflang="fr">',
		);
		expect(executedSql).toHaveLength(4);
	});

	it("fills a legacy locale alias unless the plugin overrides it too", async () => {
		setI18nConfig({
			defaultLocale: "en",
			locales: ["en", "fr"],
			localeAliases: { "fr-FR": "fr" },
		});
		await sql`UPDATE ec_post SET locale = ${"fr-FR"} WHERE slug = ${"post-fr"}`.execute(db);
		const contributions = [
			alternate("en", "https://theme.test/en/post"),
			alternate("fr", "https://theme.test/fr/post"),
			alternate("x-default", "https://theme.test/post"),
		];
		const html = await renderContent(contributions);
		expect(html).toContain(
			'<link rel="alternate" href="https://example.com/blog/post-fr" hreflang="fr-FR">',
		);
		expect(executedSql).toHaveLength(4);

		const overridden = await renderContent([
			...contributions,
			alternate("fr-FR", "https://theme.test/fr-FR/post"),
		]);
		expect(overridden).toContain(
			'<link rel="alternate" href="https://theme.test/fr-FR/post" hreflang="fr-FR">',
		);
		expect(executedSql).toHaveLength(0);
	});

	it("skips alternate queries when i18n is disabled or the page has no content", async () => {
		setI18nConfig(null);
		await renderContent();
		expect(executedSql).toHaveLength(0);

		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		await renderContent([]);
		expect(executedSql).toHaveLength(4);
		executedSql = [];
		await render({ url: "https://example.com" }, runtimeWithPluginMetadata([]));
		expect(executedSql).toHaveLength(0);
	});

	it("emits a connected @graph, strips tracking params, keeps canonicalQueryParams, and applies jsonld-node contributions with zero extra queries", async () => {
		setI18nConfig(null);
		const archivePage: PublicPageContext = {
			...page,
			url: "https://example.com/posts?utm_source=x&cursor=next123",
			path: "/posts",
			pageType: "archive",
			canonical: null,
			canonicalQueryParams: ["cursor"],
		};
		executedSql = [];
		const graph = await runWithContext({ db, editMode: false }, () =>
			renderPublicPage(archivePage, "https://example.com/posts?cursor=next123", "CollectionPage", [
				{ kind: "jsonld-node", id: "website", mode: "merge", node: { alternateName: "BlogAlt" } },
			]),
		);
		expect(executedSql).toHaveLength(0);
		expect(graph).toContainEqual(
			expect.objectContaining({
				"@type": "WebSite",
				"@id": "https://example.com/#website",
				alternateName: "BlogAlt",
			}),
		);
	});
});
