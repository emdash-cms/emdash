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
		const landing = buildCorePageGraph(makePage(), { schemaType: "WebPage" });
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

		expect(graphId("publisher", hookPage)).toBe("https://example.com/blog/#organization");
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
