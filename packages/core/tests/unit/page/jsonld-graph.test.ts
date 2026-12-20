import { describe, expect, it, vi } from "vitest";

import type {
	BylineSummary,
	ContentBylineCredit,
} from "../../../src/database/repositories/types.js";
import { createPublicPageContext, sanitizePublicAuthor } from "../../../src/page/context.js";
import {
	applyJsonLdNodeContributions,
	buildCorePageGraph,
	formatIsoDateWithTimezone,
	graphId,
} from "../../../src/page/jsonld-graph.js";
import { resolvePageMetadata } from "../../../src/page/metadata.js";
import type {
	BylineInfo,
	PageMetadataContribution,
	PublicPageContext,
} from "../../../src/plugins/types.js";

function makeAuthor(overrides: Partial<BylineInfo> = {}): BylineInfo {
	return {
		id: "byline-1",
		slug: "ada-lovelace",
		displayName: "Ada Lovelace",
		bio: "Mathematician and writer.",
		websiteUrl: "https://ada.example",
		avatarMediaId: null,
		locale: "en",
		translationGroup: "tg-ada",
		jobTitle: "Chief Analyst",
		profileLinks: [
			{ platform: "github", value: "https://github.com/ada", sameAs: true, relMe: true },
			{ platform: "website", value: "http://insecure.example", sameAs: true },
			{ platform: "mastodon", value: "https://mastodon.social/@ada", sameAs: false },
		],
		...overrides,
	};
}

function makePage(overrides: Partial<PublicPageContext> = {}): PublicPageContext {
	return {
		url: "https://example.com/posts/hello-world?utm_source=test",
		path: "/posts/hello-world",
		locale: "en",
		kind: "content",
		pageType: "article",
		title: "Hello World | My Site",
		pageTitle: "Hello World",
		description: "Post summary.",
		canonical: "https://example.com/posts/hello-world",
		image: "https://example.com/hero.jpg",
		siteName: "My Site",
		siteUrl: "https://example.com",
		articleMeta: {
			publishedTime: "2026-04-15T10:30:00Z",
			modifiedTime: "2026-04-16T12:00:00Z",
		},
		...overrides,
	};
}

describe("createPublicPageContext author sanitization", () => {
	it("strips userId, isGuest, and customFields from BylineSummary and ContentBylineCredit inputs", () => {
		const summary: BylineSummary = {
			id: "b1",
			slug: "ada",
			displayName: "Ada",
			bio: "Bio",
			avatarMediaId: "m1",
			websiteUrl: "https://ada.example",
			userId: "user-secret-123",
			isGuest: false,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
			locale: "en",
			translationGroup: "tg-1",
			customFields: { internal_note: "private" },
		};
		const credit: ContentBylineCredit = {
			byline: summary,
			sortOrder: 0,
			roleLabel: "Author",
			source: "explicit",
		};

		const ctx = createPublicPageContext({
			url: "https://example.com/posts/hello",
			kind: "content",
			authors: [credit, summary],
			canonicalQueryParams: ["cursor"],
		});

		expect(ctx.canonicalQueryParams).toEqual(["cursor"]);
		expect(ctx.authors).toHaveLength(2);
		for (const author of ctx.authors ?? []) {
			expect(author).toEqual({
				id: "b1",
				slug: "ada",
				displayName: "Ada",
				bio: "Bio",
				websiteUrl: "https://ada.example",
				avatarMediaId: "m1",
				locale: "en",
				translationGroup: "tg-1",
			});
			expect("userId" in author).toBe(false);
			expect("isGuest" in author).toBe(false);
			expect("customFields" in author).toBe(false);
		}
	});

	it("preserves jobTitle and profileLinks when present on author input", () => {
		const sanitized = sanitizePublicAuthor(makeAuthor());
		expect(sanitized.jobTitle).toBe("Chief Analyst");
		expect(sanitized.profileLinks).toHaveLength(3);
	});
});

describe("formatIsoDateWithTimezone", () => {
	it("formats UTC timestamps into the configured site timezone with offset", () => {
		expect(formatIsoDateWithTimezone("2026-07-01T10:00:00Z", "Europe/Zurich")).toBe(
			"2026-07-01T12:00:00+02:00",
		);
		expect(formatIsoDateWithTimezone("2026-01-15T10:00:00Z", "UTC")).toBe(
			"2026-01-15T10:00:00+00:00",
		);
	});

	it("preserves timestamps that already carry an explicit offset", () => {
		expect(formatIsoDateWithTimezone("2026-07-01T12:00:00+02:00", "America/New_York")).toBe(
			"2026-07-01T12:00:00+02:00",
		);
	});
});

describe("graphId", () => {
	it("produces stable @id values for site, page, and author nodes", () => {
		const ctx = {
			siteUrl: "https://example.com/",
			canonical: "https://example.com/posts/hello",
			authorArchiveUrls: { "tg-ada": "https://example.com/authors/ada-lovelace/" },
		};
		expect(graphId("publisher", ctx)).toBe("https://example.com/#organization");
		expect(graphId("publisher", { ...ctx, publisherType: "Person" })).toBe(
			"https://example.com/#person",
		);
		expect(graphId("logo", ctx)).toBe("https://example.com/#logo");
		expect(graphId("website", ctx)).toBe("https://example.com/#website");
		expect(graphId("webpage", ctx)).toBe("https://example.com/posts/hello#webpage");
		expect(graphId("article", ctx)).toBe("https://example.com/posts/hello#article");
		expect(graphId("primaryimage", ctx)).toBe("https://example.com/posts/hello#primaryimage");
		expect(graphId("breadcrumb", ctx)).toBe("https://example.com/posts/hello#breadcrumb");
		expect(graphId("author:tg-ada", ctx)).toBe("https://example.com/authors/ada-lovelace/#person");
		expect(graphId("author:tg-other", ctx)).toBe("https://example.com/#/schema/person/tg-other");
	});
});

describe("buildCorePageGraph", () => {
	it("uses the supplied base for relative canonicals and page IDs", () => {
		const graph = buildCorePageGraph(
			makePage({ siteUrl: "https://example.com", canonical: "/posts/a" }),
			{ basePath: "/blog" },
		);
		expect(graph.canonical).toBe("https://example.com/blog/posts/a");
		expect(graph.ids.get("webpage")).toBe("https://example.com/blog/posts/a#webpage");
	});

	it.each([42, "/authors/", "/authors/{slug}/../", "authors/{id}", "/authors/?name={slug}"])(
		"keeps authors distinct for an invalid stored archive pattern %j",
		(authorUrlPattern) => {
			const authors = [
				makeAuthor(),
				makeAuthor({ id: "b2", slug: "grace", translationGroup: "tg-grace", websiteUrl: null }),
			];
			const graph = buildCorePageGraph(makePage({ authors }), {
				siteSettings: {
					seo: {
						// @ts-expect-error Stored settings can predate input validation.
						authorUrlPattern,
					},
				},
			});
			expect(graph.nodes.get("article")?.author).toEqual([
				{ "@id": "https://example.com/#/schema/person/tg-ada" },
				{ "@id": "https://example.com/#/schema/person/tg-grace" },
			]);
			expect(graph.nodes.get("author:tg-ada")?.url).toBe("https://ada.example");
			expect(graph.nodes.get("author:tg-grace")?.url).toBeUndefined();
		},
	);

	it.each([
		["UCabcdefghijklmnopqrstuv", "https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv"],
		["@UCabcdefghijklmnopqrstuv", "https://www.youtube.com/@UCabcdefghijklmnopqrstuv"],
		["creator", "https://www.youtube.com/@creator"],
		["@creator", "https://www.youtube.com/@creator"],
		["https://youtu.be/example", "https://youtu.be/example"],
	])("keeps valid YouTube profiles %s", (youtube, expected) => {
		const graph = buildCorePageGraph(makePage(), { siteSettings: { social: { youtube } } });
		expect(graph.nodes.get("publisher")?.sameAs).toEqual([expected]);
	});

	it("falls back to UTC for malformed timezone settings", () => {
		const graph = buildCorePageGraph(makePage(), {
			trailingSlash: "always",
			// @ts-expect-error Legacy settings may contain a non-string timezone.
			siteSettings: { timezone: 42 },
		});
		expect(graph.nodes.get("article")?.datePublished).toMatch(
			/^2026-04-15T10:30:00(?:\.000)?(?:Z|\+00:00)$/,
		);
	});

	it("uses the new permalink for a final breadcrumb pointing at the current request path", () => {
		const graph = buildCorePageGraph(
			makePage({
				canonical: "https://example.com/2026/04/hello-world/",
				breadcrumbs: [
					{ name: "Posts", url: "/posts" },
					{ name: "Hello World", url: "/posts/hello-world" },
				],
			}),
		);
		expect(graph.nodes.get("breadcrumb")?.itemListElement).toMatchObject([
			{ item: "https://example.com/posts" },
			{ item: "https://example.com/2026/04/hello-world/" },
		]);
	});

	it("aligns only the current breadcrumb with the canonical slash form", () => {
		const graph = buildCorePageGraph(
			makePage({
				canonical: "https://example.com/posts/a/",
				breadcrumbs: [
					{ name: "Posts", url: "/posts" },
					{ name: "A", url: "/posts/a" },
				],
			}),
			{ trailingSlash: "always" },
		);
		expect(graph.nodes.get("breadcrumb")?.itemListElement).toMatchObject([
			{ item: "https://example.com/posts" },
			{ item: "https://example.com/posts/a/" },
		]);
	});

	it("omits insecure YouTube links", () => {
		const graph = buildCorePageGraph(makePage(), {
			siteSettings: { social: { youtube: "http://youtube.com/c/example" } },
		});
		expect(graph.nodes.get("publisher")).not.toHaveProperty("sameAs");
	});

	it.each([".", "..", "bad\\id"])("isolates an invalid author group %s", (translationGroup) => {
		const graph = buildCorePageGraph(
			makePage({ authors: [makeAuthor({ translationGroup }), makeAuthor()] }),
		);
		expect(graph.nodes.has(`author:${translationGroup}`)).toBe(false);
		expect(graph.nodes.has("publisher")).toBe(true);
		expect(graph.nodes.has("website")).toBe(true);
		expect(graph.nodes.get("article")?.author).toEqual({
			"@id": "https://example.com/#/schema/person/tg-ada",
		});
	});

	it("assembles a connected @graph for an article with publisher, logo, author, image, and breadcrumbs", () => {
		const page = makePage({
			authors: [makeAuthor()],
			breadcrumbs: [
				{ name: "Home", url: "/" },
				{ name: "Posts", url: "/posts" },
				{ name: "Hello World", url: "/posts/hello-world" },
			],
			access: { free: false, selector: ".paywall" },
		});

		const core = buildCorePageGraph(page, {
			schemaType: "NewsArticle",
			siteSettings: {
				title: "My Site",
				tagline: "Fresh stories",
				url: "https://example.com",
				timezone: "Europe/Zurich",
				logo: {
					mediaId: "m-logo",
					url: "/_emdash/api/media/file/logo.png",
					width: 512,
					height: 512,
					alt: "My Site Logo",
				},
				social: {
					github: "myorg",
					twitter: "@myorg",
				},
				seo: {
					authorUrlPattern: "/authors/{slug}/",
				},
			},
		});

		const doc = applyJsonLdNodeContributions(core, []) as {
			"@context": string;
			"@graph": Array<Record<string, unknown>>;
		};

		expect(doc["@context"]).toBe("https://schema.org");
		const byId = new Map(doc["@graph"].map((n) => [String(n["@id"]), n]));

		const publisher = byId.get("https://example.com/#organization");
		expect(publisher).toMatchObject({
			"@type": "Organization",
			name: "My Site",
			logo: { "@id": "https://example.com/#logo" },
			sameAs: ["https://github.com/myorg", "https://x.com/myorg"],
		});

		const website = byId.get("https://example.com/#website");
		expect(website).toMatchObject({
			"@type": "WebSite",
			publisher: { "@id": "https://example.com/#organization" },
		});
		expect(website?.sameAs).toBeUndefined();

		const author = byId.get("https://example.com/authors/ada-lovelace/#person");
		expect(author).toMatchObject({
			"@type": "Person",
			name: "Ada Lovelace",
			jobTitle: "Chief Analyst",
			url: "https://example.com/authors/ada-lovelace/",
			sameAs: ["https://github.com/ada"],
		});

		const article = byId.get("https://example.com/posts/hello-world#article");
		expect(article).toMatchObject({
			"@type": "NewsArticle",
			headline: "Hello World",
			datePublished: "2026-04-15T12:30:00+02:00",
			dateModified: "2026-04-16T14:00:00+02:00",
			image: { "@id": "https://example.com/posts/hello-world#primaryimage" },
			author: { "@id": "https://example.com/authors/ada-lovelace/#person" },
			publisher: { "@id": "https://example.com/#organization" },
			mainEntityOfPage: { "@id": "https://example.com/posts/hello-world#webpage" },
			isAccessibleForFree: false,
			hasPart: {
				"@type": "WebPageElement",
				isAccessibleForFree: false,
				cssSelector: ".paywall",
			},
		});

		const breadcrumb = byId.get("https://example.com/posts/hello-world#breadcrumb");
		expect(breadcrumb).toMatchObject({
			"@type": "BreadcrumbList",
			itemListElement: [
				{ "@type": "ListItem", position: 1, name: "Home", item: "https://example.com/" },
				{ "@type": "ListItem", position: 2, name: "Posts", item: "https://example.com/posts" },
				{
					"@type": "ListItem",
					position: 3,
					name: "Hello World",
					item: "https://example.com/posts/hello-world",
				},
			],
		});
	});

	it("omits the article node when schemaType is WebPage and supports ProfilePage / CollectionPage", () => {
		const landing = buildCorePageGraph(makePage({ authors: [makeAuthor()] }), {
			schemaType: "WebPage",
		});
		expect(landing.nodes.has("author:tg-ada")).toBe(false);
		expect(landing.ids.has("author:tg-ada")).toBe(false);
		expect(landing.nodes.has("article")).toBe(false);
		expect(landing.nodes.get("webpage")?.["@type"]).toBe("WebPage");

		const archive = buildCorePageGraph(
			makePage({ pageType: "archive", canonical: "https://example.com/posts" }),
		);
		expect(archive.nodes.get("webpage")?.["@type"]).toBe("CollectionPage");

		const profile = buildCorePageGraph(
			makePage({
				pageType: "author",
				canonical: "https://example.com/authors/ada-lovelace",
				authors: [makeAuthor()],
			}),
		);
		expect(profile.nodes.get("webpage")).toMatchObject({
			"@type": "ProfilePage",
			mainEntity: { "@id": "https://example.com/#/schema/person/tg-ada" },
		});
		expect(profile.nodes.get("webpage")).not.toHaveProperty("dateCreated");
		expect(profile.nodes.get("webpage")).not.toHaveProperty("dateModified");
		expect(profile.nodes.get("webpage")).not.toHaveProperty("datePublished");
	});

	it.each(["author", "profile"])("uses the subject's byline dates for %s pages", (pageType) => {
		const summary: BylineSummary = {
			...makeAuthor(),
			userId: "private-id",
			isGuest: false,
			customFields: { note: "private-note" },
			createdAt: "2025-01-01 08:00:00",
			updatedAt: "2025-06-10 10:00:00",
		};
		const page = createPublicPageContext({
			url: "https://example.com/authors/ada",
			kind: "custom",
			pageType,
			authors: [
				pageType === "author"
					? summary
					: { byline: summary, source: "explicit", roleLabel: null, sortOrder: 0 },
			],
			articleMeta: makePage().articleMeta,
		});
		expect(JSON.stringify(page)).not.toMatch(/private-id|private-note|isGuest/);
		expect(page.authors?.map(sanitizePublicAuthor)).toEqual([makeAuthor()]);
		const graph = buildCorePageGraph(page, {
			siteSettings: { title: "Site", timezone: "Europe/Zurich" },
		});
		const profile = graph.nodes.get("webpage");
		expect(profile).toMatchObject({
			"@type": "ProfilePage",
			dateCreated: "2025-01-01T09:00:00+01:00",
			dateModified: "2025-06-10T12:00:00+02:00",
		});
		expect(profile).not.toHaveProperty("datePublished");
		expect(graph.nodes.has("article")).toBe(false);
	});

	it("omits paywall sections without a paid selector", () => {
		for (const access of [undefined, { free: true, selector: ".ignored" }, { free: false }]) {
			const article = buildCorePageGraph(makePage({ access })).nodes.get("article");
			expect(article).toBeDefined();
			expect(article).not.toHaveProperty("hasPart");
			if (access) expect(article?.isAccessibleForFree).toBe(access.free);
			else expect(article).not.toHaveProperty("isAccessibleForFree");
		}
	});

	it.each(["/über", "/%C3%BCber"])("does not repeat %s on graph paths", (prefix) => {
		const graph = buildCorePageGraph(
			makePage({
				authors: [makeAuthor()],
				breadcrumbs: [
					{ name: "Posts", url: `${prefix}/posts` },
					{ name: "Other", url: "/überall" },
					{ name: "Home", url: `${prefix}?page=2` },
				],
			}),
			{
				basePath: "/über",
				siteSettings: { title: "Site", seo: { authorUrlPattern: `${prefix}/authors/{slug}` } },
			},
		);
		expect(graph.nodes.get("breadcrumb")?.itemListElement).toMatchObject([
			{ item: "https://example.com/%C3%BCber/posts" },
			{ item: "https://example.com/%C3%BCber/%C3%BCberall" },
			{ item: "https://example.com/%C3%BCber?page=2" },
		]);
		expect(graph.nodes.get("author:tg-ada")?.url).toBe(
			"https://example.com/%C3%BCber/authors/ada-lovelace",
		);
	});

	it("falls back to articleMeta.author when page.authors is absent", () => {
		const core = buildCorePageGraph(
			makePage({
				authors: undefined,
				articleMeta: { publishedTime: "2026-04-15T10:00:00Z", author: "Grace Hopper" },
			}),
		);
		expect(core.nodes.get("article")?.author).toEqual({
			"@type": "Person",
			name: "Grace Hopper",
		});
	});
});

describe("jsonld-node contributions in resolvePageMetadata", () => {
	it("supports replace, merge, remove (pruning references), and adding new nodes", () => {
		const core = buildCorePageGraph(
			makePage({
				authors: [makeAuthor()],
				breadcrumbs: [{ name: "Home", url: "/" }],
			}),
		);

		const contributions: PageMetadataContribution[] = [
			{
				kind: "jsonld-node",
				id: "article",
				mode: "merge",
				node: { wordCount: 842 },
			},
			// Second merge for the same key loses (first-wins).
			{
				kind: "jsonld-node",
				id: "article",
				mode: "merge",
				node: { wordCount: 9999 },
			},
			{
				kind: "jsonld-node",
				id: "publisher",
				mode: "replace",
				node: { "@type": "Person", name: "Solo Creator" },
			},
			{
				kind: "jsonld-node",
				id: "breadcrumb",
				mode: "remove",
			},
			{
				kind: "jsonld-node",
				id: "service",
				mode: "replace",
				node: {
					"@type": "Service",
					"@id": "https://example.com/#service",
					name: "Consulting",
					provider: { "@id": "https://example.com/#organization" },
				},
			},
		];

		const resolved = resolvePageMetadata(contributions, { coreGraph: core });
		expect(resolved.jsonld).toHaveLength(1);
		const parsed = JSON.parse(resolved.jsonld[0]!.json) as {
			"@graph": Array<Record<string, unknown>>;
		};
		const byId = new Map(parsed["@graph"].map((n) => [String(n["@id"]), n]));

		expect(byId.get("https://example.com/posts/hello-world#article")?.wordCount).toBe(842);
		// Publisher replaced, core @id preserved.
		expect(byId.get("https://example.com/#organization")).toEqual({
			"@type": "Person",
			"@id": "https://example.com/#organization",
			name: "Solo Creator",
		});
		// Breadcrumb removed and reference pruned from webpage.
		expect(byId.has("https://example.com/posts/hello-world#breadcrumb")).toBe(false);
		expect(byId.get("https://example.com/posts/hello-world#webpage")?.breadcrumb).toBeUndefined();
		// Added Service node present.
		expect(byId.get("https://example.com/#service")).toMatchObject({
			"@type": "Service",
			name: "Consulting",
		});
	});

	it.each(["nested arrays", "nested objects", "wide arrays"])(
		"discards oversized %s before pruning and accepts a later valid merge",
		(shape) => {
			const core = buildCorePageGraph(makePage());
			let value: unknown = "extra";
			for (let i = 0; i < 100; i++) {
				value = shape === "nested arrays" ? [value] : { child: value };
			}
			if (shape === "wide arrays") value = Array.from({ length: 12_000 }).fill("extra");

			const resolved = resolvePageMetadata(
				[
					{ kind: "jsonld-node", id: "publisher", mode: "remove" },
					{ kind: "jsonld-node", id: "article", mode: "merge", node: { extra: value } },
					{ kind: "jsonld-node", id: "article", mode: "merge", node: { wordCount: 42 } },
				],
				{ coreGraph: core },
			);

			const json = resolved.jsonld[0]!.json;
			expect(json).toContain('"wordCount":42');
			expect(json).not.toContain('"extra"');
			expect(json).not.toContain("#organization");
			expect(json).toContain("#website");
		},
	);

	it("limits traversal across many contributions without losing the core article", () => {
		const core = buildCorePageGraph(makePage());
		const parts = Array.from({ length: 1000 }).fill("part");
		const contributions = Array.from(
			{ length: 60 },
			(_, i): PageMetadataContribution => ({
				kind: "jsonld-node",
				id: `service-${i}`,
				mode: "replace",
				node: { name: `service-${i}`, parts },
			}),
		);
		const json = resolvePageMetadata(contributions, { coreGraph: core }).jsonld[0]!.json;
		expect(json).toContain('"service-0"');
		expect(json).not.toContain('"service-59"');
		expect(json).toContain("#article");
	});

	it("restores the unchanged core graph when applying contributions throws", () => {
		const core = buildCorePageGraph(makePage());
		const expected = resolvePageMetadata([], { coreGraph: core });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const result = resolvePageMetadata(
				[
					{ kind: "jsonld-node", id: "publisher", mode: "remove" },
					{
						kind: "jsonld-node",
						id: "service",
						mode: "replace",
						get node(): never {
							throw new Error("Unavailable node");
						},
					},
				],
				{ coreGraph: core },
			);
			expect(result.jsonld).toEqual(expected.jsonld);
		} finally {
			warn.mockRestore();
		}
	});

	it("drops only an unserializable jsonld-node contribution and preserves the core graph and other valid nodes", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const core = buildCorePageGraph(
				makePage({
					authors: [makeAuthor()],
					breadcrumbs: [{ name: "Home", url: "/" }],
				}),
			);
			const contributions: PageMetadataContribution[] = [
				{
					kind: "jsonld-node",
					id: "article",
					mode: "merge",
					// BigInt passes Zod record validation but fails JSON.stringify.
					node: { wordCount: 842n },
				},
				{
					kind: "jsonld-node",
					id: "service",
					mode: "replace",
					node: {
						"@type": "Service",
						"@id": "https://example.com/#service",
						name: "Editorial Audit",
					},
				},
			];

			const resolved = resolvePageMetadata(contributions, { coreGraph: core });
			expect(resolved.jsonld).toHaveLength(1);
			const parsed = JSON.parse(resolved.jsonld[0]!.json) as {
				"@graph": Array<Record<string, unknown>>;
			};
			const byId = new Map(parsed["@graph"].map((n) => [String(n["@id"]), n]));
			expect(byId.has("https://example.com/#organization")).toBe(true);
			expect(byId.has("https://example.com/#website")).toBe(true);
			expect(byId.has("https://example.com/posts/hello-world#webpage")).toBe(true);
			expect(byId.get("https://example.com/posts/hello-world#article")?.wordCount).toBeUndefined();
			expect(byId.get("https://example.com/#service")).toMatchObject({
				"@type": "Service",
				name: "Editorial Audit",
			});
			expect(warn).toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	it("drops cyclic jsonld-node contributions safely without discarding the core graph", () => {
		const core = buildCorePageGraph(makePage());
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const cyclic: Record<string, unknown> = { name: "Loop" };
			cyclic.self = cyclic;
			const throwingGetterNode = Object.defineProperty({}, "bad", {
				enumerable: true,
				get() {
					throw new Error("getter boom");
				},
			}) as Record<string, unknown>;
			const resolved = resolvePageMetadata(
				[
					{
						kind: "jsonld-node",
						id: "article",
						mode: "merge",
						node: cyclic,
					},
					{
						kind: "jsonld-node",
						id: "service",
						mode: "replace",
						node: throwingGetterNode,
					},
				],
				{ coreGraph: core },
			);
			expect(resolved.jsonld).toHaveLength(1);
			const parsed = JSON.parse(resolved.jsonld[0]!.json) as {
				"@graph": Array<Record<string, unknown>>;
			};
			expect(parsed["@graph"].some((n) => n["@type"] === "BlogPosting")).toBe(true);
			expect(parsed["@graph"].some((n) => n["@type"] === "Service")).toBe(false);
			expect(warn).toHaveBeenCalledTimes(2);
		} finally {
			warn.mockRestore();
		}
	});

	it.each(["merge", "replace"] as const)(
		"skips a new %s node with a non-string ID without claiming its key",
		(mode) => {
			const core = buildCorePageGraph(makePage());
			const service = { "@type": "Service", "@id": "https://example.com/#service" };
			const resolved = resolvePageMetadata(
				[
					{ kind: "jsonld-node", id: "service", mode, node: { "@type": "Service", "@id": 42 } },
					{ kind: "jsonld-node", id: "service", mode, node: service },
				],
				{ coreGraph: core },
			);
			const parsed = JSON.parse(resolved.jsonld[0]!.json) as {
				"@graph": Array<Record<string, unknown>>;
			};
			expect(parsed["@graph"].filter((node) => node["@type"] === "Service")).toEqual([service]);
			expect(parsed["@graph"]).toContainEqual(core.nodes.get("publisher"));
		},
	);

	it.each(["merge", "replace"] as const)(
		"ignores an oversized %s ID without claiming the key",
		(mode) => {
			const core = buildCorePageGraph(makePage());
			const resolved = resolvePageMetadata(
				[
					{
						kind: "jsonld-node",
						id: "publisher",
						mode,
						node: { "@id": "é".repeat(1025), name: "Dropped" },
					},
					{ kind: "jsonld-node", id: "publisher", mode: "merge", node: { name: "Accepted" } },
				],
				{ coreGraph: core },
			);
			const parsed = JSON.parse(resolved.jsonld[0]!.json) as {
				"@graph": Array<Record<string, unknown>>;
			};
			expect(parsed["@graph"]).toContainEqual({
				...core.nodes.get("publisher"),
				name: "Accepted",
			});
		},
	);

	it("keeps the canonical even when an alternate uses the same key", () => {
		const result = resolvePageMetadata([
			{ kind: "link", rel: "alternate", key: "canonical", href: "https://example.com/fr" },
			{ kind: "link", rel: "canonical", href: "https://example.com/" },
		]);
		expect(result.links.map((link) => link.rel)).toEqual(["alternate", "canonical"]);
	});

	it.each(["", "   "])("ignores a blank replacement ID %j", (id) => {
		const core = buildCorePageGraph(makePage());
		const graph = applyJsonLdNodeContributions(core, [
			{ kind: "jsonld-node", id: "publisher", mode: "merge", node: { "@id": id, name: "Dropped" } },
		]);
		expect(graph?.["@graph"]).toContainEqual(core.nodes.get("publisher"));
		expect(graph?.["@graph"]).toContainEqual(core.nodes.get("website"));
	});

	it("bounds rewritten IDs across nodes and keeps unrelated contributions and core references", () => {
		const core = buildCorePageGraph(makePage());
		const refs = (key: string) => Array.from({ length: 80 }, () => ({ "@id": core.ids.get(key) }));
		const publisherId = "p".repeat(2048);
		const resolved = resolvePageMetadata(
			[
				{ kind: "jsonld-node", id: "publisher", mode: "replace", node: { "@id": publisherId } },
				{
					kind: "jsonld-node",
					id: "website",
					mode: "merge",
					node: { "@id": "w".repeat(2048), name: "Dropped" },
				},
				{
					kind: "jsonld-node",
					id: "service",
					mode: "merge",
					node: { providers: refs("publisher"), sites: refs("website") },
				},
				{ kind: "jsonld-node", id: "article", mode: "merge", node: { wordCount: 42 } },
			],
			{ coreGraph: core },
		);
		const { "@graph": nodes } = JSON.parse(resolved.jsonld[0]!.json) as {
			"@graph": Array<Record<string, unknown>>;
		};
		expect(nodes).toContainEqual({
			...core.nodes.get("website"),
			publisher: { "@id": publisherId },
		});
		expect(nodes.find((node) => node["@type"] === "BlogPosting")?.wordCount).toBe(42);
		expect(nodes.find((node) => node.sites)?.sites).toEqual(refs("website"));
	});

	it("rewrites references across the graph when a jsonld-node contribution changes a core node @id", () => {
		const core = buildCorePageGraph(makePage());
		const assembled = applyJsonLdNodeContributions(core, [
			{
				kind: "jsonld-node",
				id: "publisher",
				mode: "replace",
				node: {
					"@type": "Organization",
					"@id": "https://example.com/#custom-org",
					name: "Custom Org",
				},
			},
		]);
		const graphNodes = (assembled?.["@graph"] as Array<Record<string, unknown>>) ?? [];
		const website = graphNodes.find((n) => n["@type"] === "WebSite");
		const article = graphNodes.find((n) => n["@type"] === "BlogPosting");
		expect(website?.publisher).toEqual({ "@id": "https://example.com/#custom-org" });
		expect(article?.publisher).toEqual({ "@id": "https://example.com/#custom-org" });
	});

	it("lets graphId() look up core node @ids from page.graphIds including base paths and author archive patterns", () => {
		const graph = buildCorePageGraph(
			makePage({
				url: "https://example.com/blog/posts/hello-world",
				path: "/blog/posts/hello-world",
				canonical: "https://example.com/blog/posts/hello-world",
				siteUrl: "https://example.com",
				authors: [makeAuthor()],
			}),
			{
				basePath: "/blog",
				trailingSlash: "never",
				siteSettings: {
					title: "My Blog",
					url: "https://example.com",
					seo: { authorUrlPattern: "/authors/{slug}/" },
				},
			},
		);
		const hookPage: PublicPageContext = makePage({
			siteUrl: graph.siteUrl,
			canonical: graph.canonical,
			graphIds: Object.fromEntries(graph.ids),
		});

		expect(graphId("publisher", hookPage)).toBe("https://example.com/#organization");
		expect(graph.nodes.get("publisher")?.url).toBe("https://example.com/blog");
		expect(graph.nodes.get("article")?.publisher).toEqual({
			"@id": "https://example.com/#organization",
		});
		expect(graphId("website", hookPage)).toBe("https://example.com/blog/#website");
		expect(graphId("article", hookPage)).toBe("https://example.com/blog/posts/hello-world#article");
		expect(graphId("author:tg-ada", hookPage)).toBe(
			"https://example.com/blog/authors/ada-lovelace#person",
		);
	});

	it("still lets { kind: 'jsonld', id: 'primary' } replace the entire core graph", () => {
		const core = buildCorePageGraph(makePage());
		const contributions: PageMetadataContribution[] = [
			{
				kind: "jsonld",
				id: "primary",
				graph: { "@context": "https://schema.org", "@type": "CustomThing", name: "Override" },
			},
		];
		const resolved = resolvePageMetadata(contributions, { coreGraph: core });
		expect(resolved.jsonld).toHaveLength(1);
		expect(JSON.parse(resolved.jsonld[0]!.json)).toEqual({
			"@context": "https://schema.org",
			"@type": "CustomThing",
			name: "Override",
		});
	});

	it("preserves subpath basePath in site, author archive, and breadcrumb URLs and supports {id}-only author patterns", () => {
		const authorWithoutSlug = makeAuthor({
			id: "by-id-42",
			slug: "",
			translationGroup: "tg-42",
		});
		const graph = buildCorePageGraph(
			makePage({
				url: "https://example.com/blog/posts/hello-world",
				path: "/blog/posts/hello-world",
				canonical: "https://example.com/blog/posts/hello-world",
				image: "/_emdash/api/media/file/hero.webp",
				siteUrl: "https://example.com",
				authors: [authorWithoutSlug],
				breadcrumbs: [
					{ name: "Home", url: "/" },
					{ name: "Posts", url: "/posts" },
					{ name: "Hello World", url: "/blog/posts/hello-world" },
				],
			}),
			{
				basePath: "/blog",
				trailingSlash: "never",
				siteSettings: {
					title: "My Blog",
					url: "https://example.com",
					seo: { authorUrlPattern: "/authors/{id}/" },
				},
			},
		);

		expect(graph.siteUrl).toBe("https://example.com/blog");
		expect(graph.nodes.get("website")?.url).toBe("https://example.com/blog");
		expect(graph.nodes.get("publisher")?.url).toBe("https://example.com/blog");
		// Media API routes stay at site origin rather than being prefixed with basePath.
		expect(graph.nodes.get("primaryimage")?.url).toBe(
			"https://example.com/_emdash/api/media/file/hero.webp",
		);
		expect(graph.nodes.get("author:tg-42")).toMatchObject({
			"@id": "https://example.com/blog/authors/by-id-42#person",
			url: "https://example.com/blog/authors/by-id-42",
		});
		expect(graph.nodes.get("breadcrumb")?.itemListElement).toEqual([
			{ "@type": "ListItem", position: 1, name: "Home", item: "https://example.com/blog" },
			{ "@type": "ListItem", position: 2, name: "Posts", item: "https://example.com/blog/posts" },
			{
				"@type": "ListItem",
				position: 3,
				name: "Hello World",
				item: "https://example.com/blog/posts/hello-world",
			},
		]);

		// A siteSettings.url that itself contains a subpath keeps that subpath on
		// site, publisher, author archive, and breadcrumb URLs.
		const subpathSiteGraph = buildCorePageGraph(
			makePage({
				url: "https://example.com/docs/posts/hello-world",
				path: "/docs/posts/hello-world",
				canonical: "https://example.com/docs/posts/hello-world",
				siteUrl: undefined,
				authors: [makeAuthor()],
				breadcrumbs: [{ name: "Home", url: "/" }],
			}),
			{
				trailingSlash: "never",
				siteSettings: {
					title: "Docs",
					url: "https://example.com/docs",
					seo: { authorUrlPattern: "/authors/{slug}/" },
				},
			},
		);
		expect(subpathSiteGraph.siteUrl).toBe("https://example.com/docs");
		expect(subpathSiteGraph.nodes.get("website")?.url).toBe("https://example.com/docs");
		expect(subpathSiteGraph.nodes.get("author:tg-ada")?.url).toBe(
			"https://example.com/docs/authors/ada-lovelace",
		);
		expect(subpathSiteGraph.nodes.get("breadcrumb")?.itemListElement).toEqual([
			{ "@type": "ListItem", position: 1, name: "Home", item: "https://example.com/docs" },
		]);
	});

	it("ignores inherited Object.prototype properties when reading graphIds", () => {
		const page = makePage({
			graphIds: {
				publisher: "https://example.com/#organization",
			},
		});
		expect(graphId("constructor", page)).toBe("https://example.com/posts/hello-world#constructor");
		expect(graphId("toString", page)).toBe("https://example.com/posts/hello-world#toString");
		expect(graphId("publisher", page)).toBe("https://example.com/#organization");
	});
});
