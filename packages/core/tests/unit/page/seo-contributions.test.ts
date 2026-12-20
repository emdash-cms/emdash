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

import { describe, it, expect, vi, onTestFinished } from "vitest";

import type { ContentSeo } from "../../../src/database/repositories/types.js";
import { createPublicPageContext } from "../../../src/page/context.js";
import { primeEntryHeadMetadata } from "../../../src/page/entry-head-metadata.js";
import { buildBlogPostingJsonLd } from "../../../src/page/jsonld.js";
import {
	applySeoPanelToPageContext,
	generateBaseSeoContributions,
	generateSiteSeoContributions,
	resolveSeoPanelPage,
} from "../../../src/page/seo-contributions.js";
import { peekSeoPanel, primeSeoPanel } from "../../../src/page/seo-panel.js";
import type { PublicPageContext } from "../../../src/plugins/types.js";
import { runWithContext } from "../../../src/request-context.js";
import { getSeoMeta } from "../../../src/seo/index.js";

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

/**
 * applySeoPanelToPageContext() overlays admin SEO panel values onto the
 * page context before base contributions and JSON-LD are generated, so
 * editor-set values apply by default and structured data stays consistent
 * with the head tags.
 */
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

	it("does not double-prefix a panel canonical that already includes the stored site path", () => {
		const result = applySeoPanelToPageContext(
			createPage({
				url: "https://example.com/blog/posts/a",
				path: "/blog/posts/a",
			}),
			{ ...emptySeo, canonical: "/blog/posts/a" },
			{
				siteUrl: "https://example.com/blog",
			},
		);

		expect(result.canonical).toBe("https://example.com/blog/posts/a");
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

	it("absolutizes relative page images identically for Open Graph, Twitter Card, and JSON-LD", () => {
		const page = createPage({
			url: "https://example.com/posts/hello/",
			path: "/posts/hello/",
			canonical: "https://example.com/posts/hello/",
			image: "hero.png",
		});

		const contributions = generateBaseSeoContributions(page, null, undefined, {
			siteSettings: { url: "https://example.com" },
		});
		const expected = "https://example.com/hero.png";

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
		const jsonld = contributions.find(
			(c): c is Extract<typeof c, { kind: "jsonld" }> => c.kind === "jsonld",
		);
		const graph = (jsonld?.graph?.["@graph"] as Array<Record<string, unknown>>) ?? [];
		const primaryImage = graph.find(
			(n) => n["@id"] === "https://example.com/posts/hello/#primaryimage",
		);
		expect(primaryImage).toMatchObject({
			"@type": "ImageObject",
			url: expected,
			contentUrl: expected,
		});
	});
	it("falls back to the template image when the SEO panel image is malformed, has whitespace, or uses an unsafe scheme", () => {
		const page = createPage({
			image: "https://example.com/fallback-hero.jpg",
			seo: { ogImage: "https://example.com/fallback-og.jpg" },
		});

		for (const badImage of [
			"https://example.com/bad image.png",
			"javascript:alert(1)",
			"https://",
			"//",
			"///etc/passwd",
		]) {
			const overlaid = applySeoPanelToPageContext(
				page,
				{
					title: null,
					description: null,
					image: badImage,
					canonical: null,
					noIndex: false,
				},
				{ siteUrl: "https://example.com" },
			);
			expect(overlaid.image).toBe("https://example.com/fallback-hero.jpg");
			expect(overlaid.seo?.ogImage).toBe("https://example.com/fallback-og.jpg");
		}
	});

	it("trims whitespace around SEO panel canonical values consistently with the sitemap", () => {
		const page = createPage({ canonical: null });
		const overlaid = applySeoPanelToPageContext(
			page,
			{
				title: null,
				description: null,
				image: null,
				canonical: " /posts/a ",
				noIndex: false,
			},
			{ siteUrl: "https://example.com" },
		);
		expect(overlaid.canonical).toBe("https://example.com/posts/a");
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

	it.each([
		["/posts/a", "/posts/a"],
		["/über/posts/a", "/%C3%BCber/posts/a"],
		["/%C3%BCber/posts/a", "/%C3%BCber/posts/a"],
		["/posts/a?_preview=hidden#section", "/posts/a"],
	])(
		"preserves the stored panel path %s independently of the graph base",
		async (canonical, expected) => {
			vi.stubEnv("BASE_URL", "/über/");
			onTestFinished(() => {
				vi.unstubAllEnvs();
			});
			const siteUrl = "https://example.com";
			const seo = { ...panelSeo, canonical };
			const head = await runWithContext(testContext(), async () => {
				primeSeoPanel("posts", "01AAA", seo);
				return resolveSeoPanelPage(
					{
						kind: "content",
						url: `${siteUrl}/%C3%BCber/posts/a`,
						path: "/%C3%BCber/posts/a",
						content: { collection: "posts", id: "01AAA", slug: "a" },
					},
					siteUrl,
				);
			});
			expect(head.graphIds?.website).toBe(`${siteUrl}/%C3%BCber/#website`);
			expect(head.canonical).toBe(`${siteUrl}${expected}`);
			expect(getSeoMeta({ seo, data: {} }, { siteUrl }).canonical).toBe(head.canonical);
			expect(getSeoMeta({ seo: panelSeo, data: {} }, { siteUrl, path: "/posts/a" }).canonical).toBe(
				`${siteUrl}/%C3%BCber/posts/a`,
			);
		},
	);

	it.each([
		["https://[", "/template", "/template"],
		["https://[", null, "/posts/a/"],
		[null, "https://[", "/posts/a/"],
		["/posts/a", null, "/posts/a/"],
		["/other?x=%20#fragment", null, "/other?x=%20"],
	])(
		"resolves panel %s and template %s against the published entry",
		async (canonical, template, expected) => {
			const content = { collection: "posts", id: "01AAA", slug: "a" };
			const head = await runWithContext(testContext(), async () => {
				primeSeoPanel("posts", content.id, { ...panelSeo, canonical });
				primeEntryHeadMetadata("posts", content.id, {
					...content,
					status: "published",
					publishedAt: null,
					locale: "en",
					urlPattern: "/posts/{slug}",
					routable: true,
				});
				return resolveSeoPanelPage(
					createPublicPageContext({
						kind: "content",
						url: "https://preview.test/alias",
						content,
						canonical: template,
					}),
					"https://example.com",
					{ trailingSlash: "always" },
				);
			});
			expect(head.canonical).toBe(`https://example.com${expected}`);
			expect(head.graphIds?.webpage).toBe(`${head.canonical}#webpage`);
		},
	);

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

	it("partitions overlay cache per request so overlapping requests keep identical object identity", async () => {
		const sharedPage: PublicPageContext = {
			kind: "custom",
			url: "https://request.example/shared",
			path: "/shared",
		};
		const ctxA = testContext();
		const ctxB = testContext();

		const headA = await runWithContext(ctxA, () =>
			resolveSeoPanelPage(sharedPage, "https://tenant-a.example"),
		);
		const headB = await runWithContext(ctxB, () =>
			resolveSeoPanelPage(sharedPage, "https://tenant-b.example"),
		);
		const bodyA = await runWithContext(ctxA, () => resolveSeoPanelPage(sharedPage));
		const bodyC = await runWithContext(testContext(), () => resolveSeoPanelPage(sharedPage));

		expect(headA.siteUrl).toBe("https://tenant-a.example");
		expect(headB.siteUrl).toBe("https://tenant-b.example");
		expect(bodyA).toBe(headA);
		expect(bodyC.siteUrl).toBe("https://request.example");
		expect(bodyC.canonical).toBe("https://request.example/shared");
	});
});
