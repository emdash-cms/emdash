/**
 * generateSiteSeoContributions() Tests
 *
 * Bug context: SiteSettings.seo.googleVerification and bingVerification are
 * stored in the database and editable in the admin UI, but were never emitted
 * as <meta> tags into <head>. This left Google Search Console and Bing
 * Webmaster Tools verification impossible via meta-tag method.
 *
 * Fix: A new pure function generates the verification meta contributions from
 * site SEO settings, and EmDashHead.astro loads settings and includes them.
 */

import { describe, it, expect } from "vitest";

import type { ContentSeo } from "../../../src/database/repositories/types.js";
import { buildBlogPostingJsonLd } from "../../../src/page/jsonld.js";
import {
	applySeoPanelToPageContext,
	generateBaseSeoContributions,
	generateSiteSeoContributions,
} from "../../../src/page/seo-contributions.js";
import { peekSeoPanel, primeSeoPanel } from "../../../src/page/seo-panel.js";
import type { PublicPageContext } from "../../../src/plugins/types.js";
import { runWithContext } from "../../../src/request-context.js";

describe("generateSiteSeoContributions", () => {
	it("returns empty array when no settings provided", () => {
		const result = generateSiteSeoContributions(undefined);
		expect(result).toEqual([]);
	});

	it("returns empty array when seo settings are empty", () => {
		const result = generateSiteSeoContributions({});
		expect(result).toEqual([]);
	});

	it("emits google-site-verification meta when googleVerification is set", () => {
		const result = generateSiteSeoContributions({
			googleVerification: "abc123",
		});

		expect(result).toContainEqual({
			kind: "meta",
			name: "google-site-verification",
			content: "abc123",
		});
	});

	it("emits msvalidate.01 meta when bingVerification is set", () => {
		const result = generateSiteSeoContributions({
			bingVerification: "xyz789",
		});

		expect(result).toContainEqual({
			kind: "meta",
			name: "msvalidate.01",
			content: "xyz789",
		});
	});

	it("emits both verification tags when both are set", () => {
		const result = generateSiteSeoContributions({
			googleVerification: "g-token",
			bingVerification: "b-token",
		});

		expect(result).toHaveLength(2);
		expect(result).toContainEqual({
			kind: "meta",
			name: "google-site-verification",
			content: "g-token",
		});
		expect(result).toContainEqual({
			kind: "meta",
			name: "msvalidate.01",
			content: "b-token",
		});
	});

	it("ignores empty string values", () => {
		const result = generateSiteSeoContributions({
			googleVerification: "",
			bingVerification: "",
		});

		expect(result).toEqual([]);
	});

	it("ignores unrelated seo settings without crashing", () => {
		const result = generateSiteSeoContributions({
			titleSeparator: " | ",
			robotsTxt: "User-agent: *\nAllow: /",
		});

		expect(result).toEqual([]);
	});
});

describe("applySeoPanelToPageContext", () => {
	const emptySeo: ContentSeo = {
		title: null,
		description: null,
		image: null,
		canonical: null,
		noIndex: false,
	};

	function createPage(overrides: Partial<PublicPageContext> = {}): PublicPageContext {
		return {
			url: "https://example.com/posts/hello",
			path: "/posts/hello",
			locale: null,
			kind: "content",
			pageType: "article",
			title: "Template Title | My Site",
			pageTitle: "Template Title",
			description: "Template description",
			canonical: "https://example.com/posts/hello",
			image: "https://example.com/template-og.png",
			siteName: "My Site",
			...overrides,
		};
	}

	it("leaves the page context unchanged when no panel field is set", () => {
		const page = createPage();
		const result = applySeoPanelToPageContext(page, emptySeo);

		expect(generateBaseSeoContributions(result)).toEqual(generateBaseSeoContributions(page));
	});

	it("panel title reaches og:title and twitter:title via seo.ogTitle", () => {
		const result = applySeoPanelToPageContext(createPage(), { ...emptySeo, title: "Panel Title" });

		const contributions = generateBaseSeoContributions(result);
		expect(contributions).toContainEqual({
			kind: "property",
			property: "og:title",
			content: "Panel Title",
		});
		expect(contributions).toContainEqual({
			kind: "meta",
			name: "twitter:title",
			content: "Panel Title",
		});
	});

	it("panel description overrides the template description everywhere", () => {
		const result = applySeoPanelToPageContext(createPage(), {
			...emptySeo,
			description: "Panel desc",
		});

		const contributions = generateBaseSeoContributions(result);
		expect(contributions).toContainEqual({
			kind: "meta",
			name: "description",
			content: "Panel desc",
		});
		expect(contributions).toContainEqual({
			kind: "property",
			property: "og:description",
			content: "Panel desc",
		});
		expect(contributions).toContainEqual({
			kind: "meta",
			name: "twitter:description",
			content: "Panel desc",
		});
	});

	it("passes a protocol-relative image reference through unchanged", () => {
		const result = applySeoPanelToPageContext(
			createPage(),
			{ ...emptySeo, image: "//cdn.example.com/x.png" },
			{ siteUrl: "https://example.com" },
		);

		const contributions = generateBaseSeoContributions(result);
		expect(contributions).toContainEqual({
			kind: "property",
			property: "og:image",
			content: "//cdn.example.com/x.png",
		});
	});

	it("resolves a bare media id image against siteUrl and wins the og/twitter image", () => {
		const result = applySeoPanelToPageContext(
			createPage(),
			{ ...emptySeo, image: "01KSMEDIA" },
			{ siteUrl: "https://example.com/" },
		);

		const expected = "https://example.com/_emdash/api/media/file/01KSMEDIA";
		const contributions = generateBaseSeoContributions(result);
		expect(contributions).toContainEqual({
			kind: "property",
			property: "og:image",
			content: expected,
		});
		expect(contributions).toContainEqual({
			kind: "meta",
			name: "twitter:image",
			content: expected,
		});
		expect(contributions).toContainEqual({
			kind: "meta",
			name: "twitter:card",
			content: "summary_large_image",
		});
	});

	it("absolutizes a relative panel canonical for the link tag and og:url", () => {
		const result = applySeoPanelToPageContext(
			createPage(),
			{ ...emptySeo, canonical: "/posts/other-post" },
			{ siteUrl: "https://example.com" },
		);

		const expected = "https://example.com/posts/other-post";
		const contributions = generateBaseSeoContributions(result);
		expect(contributions).toContainEqual({ kind: "link", rel: "canonical", href: expected });
		expect(contributions).toContainEqual({
			kind: "property",
			property: "og:url",
			content: expected,
		});
	});

	it("passes an absolute panel canonical through unchanged", () => {
		const result = applySeoPanelToPageContext(
			createPage(),
			{ ...emptySeo, canonical: "https://other.example/page" },
			{ siteUrl: "https://example.com" },
		);

		expect(result.canonical).toBe("https://other.example/page");
	});

	it("panel noindex emits robots but a template robots value survives without it", () => {
		const withNoindex = applySeoPanelToPageContext(createPage(), { ...emptySeo, noIndex: true });
		expect(generateBaseSeoContributions(withNoindex)).toContainEqual({
			kind: "meta",
			name: "robots",
			content: "noindex, nofollow",
		});

		const templateRobots = applySeoPanelToPageContext(
			createPage({ seo: { robots: "noindex" } }),
			emptySeo,
		);
		expect(templateRobots.seo?.robots).toBe("noindex");
	});

	it("keeps JSON-LD consistent with the head tags (panel image and canonical)", () => {
		const result = applySeoPanelToPageContext(
			createPage({ articleMeta: { publishedTime: "2026-04-03T12:00:00.000Z" } }),
			{ ...emptySeo, title: "Panel Title", image: "01KSMEDIA", canonical: "/posts/other-post" },
			{ siteUrl: "https://example.com" },
		);

		const graph = buildBlogPostingJsonLd(result);
		expect(graph).toMatchObject({
			headline: "Panel Title",
			image: "https://example.com/_emdash/api/media/file/01KSMEDIA",
			url: "https://example.com/posts/other-post",
			mainEntityOfPage: { "@id": "https://example.com/posts/other-post" },
		});
	});
});

/**
 * primeSeoPanel / peekSeoPanel — the request-scoped handoff between the
 * loader (which has the folded _emdash_seo data in hand) and <EmDashHead>
 * (which overlays it without a database query of its own).
 */
describe("SEO panel request cache", () => {
	const panelSeo: ContentSeo = {
		title: "Panel Title",
		description: null,
		image: null,
		canonical: null,
		noIndex: false,
	};

	function testContext() {
		return { editMode: false };
	}

	it("returns primed panel data within the same request context", async () => {
		await runWithContext(testContext(), async () => {
			primeSeoPanel("posts", "01AAA", panelSeo);
			expect(await peekSeoPanel("posts", "01AAA")).toEqual(panelSeo);
		});
	});

	it("returns null when nothing was primed for the entry", async () => {
		await runWithContext(testContext(), async () => {
			primeSeoPanel("posts", "01AAA", panelSeo);
			expect(await peekSeoPanel("posts", "01OTHER")).toBeNull();
			expect(await peekSeoPanel("pages", "01AAA")).toBeNull();
		});
	});

	it("does not leak primed data across request contexts", async () => {
		await runWithContext(testContext(), async () => {
			primeSeoPanel("posts", "01AAA", panelSeo);
		});
		await runWithContext(testContext(), async () => {
			expect(await peekSeoPanel("posts", "01AAA")).toBeNull();
		});
	});

	it("returns null outside a request context instead of throwing", async () => {
		primeSeoPanel("posts", "01NOCTX", panelSeo);
		expect(await peekSeoPanel("posts", "01NOCTX")).toBeNull();
	});
});

describe("buildBlogPostingJsonLd", () => {
	it("keeps the existing author and publisher JSON-LD shape", () => {
		const page = {
			pageType: "article" as const,
			canonical: "https://example.com/posts/test",
			title: "Test Post",
			siteName: "My Site",
			articleMeta: {
				author: "Alice Smith",
				publishedTime: "2026-11-09T00:00:00Z",
			},
		} as PublicPageContext;

		const result = buildBlogPostingJsonLd(page);

		expect(result).toMatchObject({
			"@context": "https://schema.org",
			"@type": "BlogPosting",
			author: {
				"@type": "Person",
				name: "Alice Smith",
			},
			publisher: {
				"@type": "Organization",
				name: "My Site",
			},
		});
		expect(result?.publisher).not.toHaveProperty("sameAs");
		expect(result?.author).not.toHaveProperty("sameAs");
	});

	it("preserves comma-separated article author text as a single name", () => {
		const page = {
			pageType: "article" as const,
			canonical: "https://example.com/posts/test",
			title: "Test Post",
			articleMeta: {
				author: "Alice Smith, Bob Jones",
			},
		} as PublicPageContext;

		const result = buildBlogPostingJsonLd(page);

		expect(result?.author).toEqual({ "@type": "Person", name: "Alice Smith, Bob Jones" });
	});
});
