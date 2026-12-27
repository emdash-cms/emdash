import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { Kysely, SqliteDialect, sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import EmDashHead from "../../src/components/EmDashHead.astro";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import type { Database } from "../../src/database/types.js";
import { openNodeSqliteDatabase } from "../../src/db/node-sqlite-compat.js";
import { setI18nConfig } from "../../src/i18n/config.js";
import type { PageMetadataContribution, PublicPageContext } from "../../src/plugins/types.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { getSiteSettings } from "../../src/settings/index.js";
import type { SiteSettings } from "../../src/settings/types.js";

const virtualConfig = vi.hoisted((): Record<string, unknown> => ({}));

vi.mock("../../src/settings/index.js", () => ({ getSiteSettings: vi.fn() }));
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

let db: Kysely<Database>;
let executedSql: string[];

async function render(
	settings: Partial<SiteSettings>,
	emdash?: unknown,
	pageOverride?: Partial<PublicPageContext>,
) {
	vi.mocked(getSiteSettings).mockResolvedValue(settings);
	const container = await AstroContainer.create();
	return container.renderToString(EmDashHead, {
		props: { page: pageOverride ? { ...page, ...pageOverride } : page },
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
	await repository.create({
		type: "post",
		slug: "post-fr",
		locale: "fr",
		translationOf: en.id,
		status: "published",
		data: {},
	});
	executedSql = [];
});

afterEach(async () => {
	await db.destroy();
});

describe("EmDashHead", () => {
	afterEach(() => {
		vi.mocked(getSiteSettings).mockReset();
		for (const key of Object.keys(virtualConfig)) delete virtualConfig[key];
		setI18nConfig(null);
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

	it('renders verified rel="me" links without changing JSON-LD output', async () => {
		const html = await render(
			{
				identity: {
					type: "Organization",
					links: [
						{
							id: "mastodon",
							platform: "mastodon",
							label: "Mastodon",
							value: "https://mastodon.social/@alice",
							sameAs: true,
							relMe: true,
						},
						{
							id: "github",
							platform: "github",
							label: "GitHub",
							value: "https://github.com/alice",
							sameAs: true,
							relMe: true,
						},
						{
							id: "internal",
							platform: "custom",
							label: "Internal",
							value: "https://example.com/alice",
							sameAs: false,
							relMe: false,
						},
					],
				},
			},
			runtimeWithPluginMetadata([]),
			{
				pageType: "article",
			},
		);

		expect(html).toContain('<link rel="me" href="https://mastodon.social/@alice">');
		expect(html).toContain('<link rel="me" href="https://github.com/alice">');
		expect(html).not.toContain('<link rel="me" href="https://example.com/alice">');
		expect(html).not.toContain('"sameAs"');
		expect(html).not.toContain('"https://example.com/alice"');
	});

	it('never emits rel="me" or sameAs for non-http values or unverified links', async () => {
		const html = await render(
			{
				identity: {
					type: "Organization",
					links: [
						{
							id: "bad-url",
							platform: "custom",
							label: "Bad URL",
							value: "javascript:alert(1)",
							sameAs: true,
							relMe: true,
						},
						{
							id: "unverified",
							platform: "custom",
							label: "Unverified Profile",
							value: "https://example.com/unverified",
							sameAs: true,
							relMe: false,
						},
					],
				},
			},
			runtimeWithPluginMetadata([]),
		);

		expect(html).not.toContain('rel="me"');
		expect(html).not.toContain('"sameAs"');
	});

	it('renders rel="me" links from site:identity.links for verified links', async () => {
		const html = await render(
			{
				identity: {
					type: "Organization",
					name: "Acme Corp",
					links: [
						{
							id: "gh",
							platform: "github",
							value: "acme",
							relMe: true,
							sameAs: true,
						},
						{
							id: "bsky",
							platform: "bluesky",
							value: "acme.bsky.social",
							relMe: true,
							sameAs: true,
						},
						{
							id: "unverified",
							platform: "twitter",
							value: "acme",
							relMe: false,
							sameAs: true,
						},
					],
				},
			},
			runtimeWithPluginMetadata([]),
		);

		expect(html).toContain('<link rel="me" href="https://github.com/acme">');
		expect(html).toContain('<link rel="me" href="https://bsky.app/profile/acme.bsky.social">');
		expect(html).not.toContain("https://x.com/acme");
	});

	it('renders author archive rel="me" links from the authors context', async () => {
		const html = await render({}, runtimeWithPluginMetadata([]), {
			pageType: "author",
			authors: [
				{
					id: "alice",
					slug: "alice",
					displayName: "Alice",
					bio: null,
					websiteUrl: null,
					avatarMediaId: null,
					locale: "en",
					translationGroup: "alice",
					profileLinks: [
						{ id: "author-gh", platform: "github", value: "alice-dev", relMe: true },
						{
							id: "author-masto",
							platform: "mastodon",
							value: "https://mastodon.social/@alice",
							relMe: true,
						},
						{ id: "not-me", platform: "twitter", value: "alice", relMe: false },
					],
				},
			],
		});

		expect(html).toContain('<link rel="me" href="https://github.com/alice-dev">');
		expect(html).toContain('<link rel="me" href="https://mastodon.social/@alice">');
		expect(html).not.toContain("https://x.com/alice");
	});

	it('cannot inject rel="me" through plugin page metadata contributions', async () => {
		const html = await render(
			{},
			runtimeWithPluginMetadata([
				{ kind: "link", rel: "me", href: "https://mastodon.social/@attacker" },
			] as unknown as PageMetadataContribution[]),
		);

		expect(html).not.toContain('rel="me"');
	});
});
