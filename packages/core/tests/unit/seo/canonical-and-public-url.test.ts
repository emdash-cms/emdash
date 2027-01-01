import { describe, expect, it } from "vitest";

import { withBasePath } from "../../../src/api/public-url.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import { _resetAstroI18nCacheForTests } from "../../../src/i18n/resolve.js";
import type { PublicPageContext } from "../../../src/plugins/types.js";
import {
	buildRequestCanonicalUrl,
	canonicalUrlsMatch,
	normalizeCanonicalPath,
	normalizeCanonicalUrl,
	resolveExplicitCanonicalUrl,
	resolvePageCanonicalUrl,
} from "../../../src/seo/canonical.js";
import { resolveEntryPublicUrl } from "../../../src/seo/public-url.js";

describe("resolveEntryPublicUrl", () => {
	it("resolves default collection/slug paths and honors trailingSlash and basePath", async () => {
		setI18nConfig(null);
		expect(
			await resolveEntryPublicUrl({
				collection: "posts",
				id: "01ABC",
				slug: "hello-world",
				status: "published",
				publishedAt: "2026-04-15T10:00:00.000Z",
				locale: "en",
				urlPattern: null,
				routable: true,
				siteUrl: "https://example.com",
				trailingSlash: "never",
			}),
		).toBe("https://example.com/posts/hello-world");

		expect(
			await resolveEntryPublicUrl({
				collection: "posts",
				id: "01ABC",
				slug: "hello-world",
				status: "published",
				publishedAt: "2026-04-15T10:00:00.000Z",
				locale: "en",
				urlPattern: "/{year}/{month}/{slug}/",
				routable: true,
				siteUrl: "https://example.com",
				basePath: "/blog",
				trailingSlash: "always",
			}),
		).toBe("https://example.com/blog/2026/04/hello-world/");
	});

	it("returns null for unpublished, unroutable, missing slug, or missing siteUrl", async () => {
		setI18nConfig(null);
		const base = {
			collection: "posts",
			id: "01ABC",
			slug: "hello",
			status: "published",
			publishedAt: "2026-04-15T10:00:00.000Z",
			locale: "en",
			urlPattern: null,
			routable: true,
			siteUrl: "https://example.com",
		};
		expect(await resolveEntryPublicUrl({ ...base, status: "draft" })).toBeNull();
		expect(await resolveEntryPublicUrl({ ...base, routable: false })).toBeNull();
		expect(await resolveEntryPublicUrl({ ...base, slug: null })).toBeNull();
		expect(await resolveEntryPublicUrl({ ...base, siteUrl: null })).toBeNull();
		expect(await resolveEntryPublicUrl({ ...base, siteUrl: "ftp://example.com" })).toBeNull();
	});

	it("prefixes non-default locales and returns null for unserved locales when i18n is configured", async () => {
		_resetAstroI18nCacheForTests();
		setI18nConfig({
			defaultLocale: "en",
			locales: ["en", "de"],
			prefixDefaultLocale: false,
		});
		try {
			expect(
				await resolveEntryPublicUrl({
					collection: "posts",
					id: "01ABC",
					slug: "hallo-welt",
					status: "published",
					publishedAt: "2026-04-15T10:00:00.000Z",
					locale: "de",
					urlPattern: null,
					routable: true,
					siteUrl: "https://example.com",
				}),
			).toBe("https://example.com/de/posts/hallo-welt");

			expect(
				await resolveEntryPublicUrl({
					collection: "posts",
					id: "01ABC",
					slug: "bonjour",
					status: "published",
					publishedAt: "2026-04-15T10:00:00.000Z",
					locale: "fr",
					urlPattern: null,
					routable: true,
					siteUrl: "https://example.com",
				}),
			).toBeNull();
		} finally {
			setI18nConfig(null);
			_resetAstroI18nCacheForTests();
		}
	});
});

describe("canonical URL normalization", () => {
	it("strips fragments and tracking query params by default", () => {
		expect(
			normalizeCanonicalUrl("https://example.com/posts/hello?utm_source=x&gclid=123#comments"),
		).toBe("https://example.com/posts/hello");
	});

	it("keeps repeated non-empty values once per listed name on request and entry URLs", () => {
		const page = {
			kind: "content" as const,
			path: "/read",
			url: "https://example.com/read?tag=&tag=a&cursor=2&tag=b&tag=a",
			canonicalQueryParams: ["tag", "cursor", "tag"],
		};
		expect(resolvePageCanonicalUrl(page)).toBe(
			"https://example.com/read?tag=a&tag=b&tag=a&cursor=2",
		);
		expect(
			resolvePageCanonicalUrl(page, { entryPublicUrl: "https://example.com/posts?cursor=1" }),
		).toBe("https://example.com/posts?cursor=1&tag=a&tag=b&tag=a");
	});

	it("ignores padding before fragments without dropping encoded spaces", () => {
		const site = "https://example.com/blog #top";
		const url = "https://example.com/blog/post #top";
		expect(withBasePath(site, "/blog")).toBe("https://example.com/blog");
		expect(resolveExplicitCanonicalUrl("/post #top", site)).toBe("https://example.com/blog/post");
		expect(normalizeCanonicalUrl(url)).toBe("https://example.com/blog/post");
		expect(buildRequestCanonicalUrl(url)).toBe("https://example.com/blog/post");
		expect(canonicalUrlsMatch(url, "https://example.com/blog/post")).toBe(true);
		expect(normalizeCanonicalUrl("https://example.com/post%20#top")).toBe(
			"https://example.com/post%20",
		);
	});

	it("keeps only whitelisted canonicalQueryParams in the declared order and drops empty ones", () => {
		expect(
			normalizeCanonicalUrl(
				"https://example.com/work?from=20&cursor=abc&utm_medium=social&tag=web#top",
				{ canonicalQueryParams: ["tag", "cursor"] },
			),
		).toBe("https://example.com/work?tag=web&cursor=abc");

		expect(
			normalizeCanonicalUrl("https://example.com/posts?cursor=&utm_source=x", {
				canonicalQueryParams: ["cursor"],
			}),
		).toBe("https://example.com/posts");
	});

	it("normalizes trailing slashes consistently on non-root paths", () => {
		expect(normalizeCanonicalPath("/about", "always")).toBe("/about/");
		expect(normalizeCanonicalPath("/about/", "never")).toBe("/about");
		expect(normalizeCanonicalPath("/", "always")).toBe("/");
		expect(normalizeCanonicalPath("/", "never")).toBe("/");
		expect(
			buildRequestCanonicalUrl("https://preview.example.com/about/?utm=1", {
				siteUrl: "https://example.com",
				trailingSlash: "never",
			}),
		).toBe("https://example.com/about");
	});

	it("keeps the configured origin when a request path starts with double slashes", () => {
		expect(
			buildRequestCanonicalUrl("https://request.example//evil.example/phish?utm_source=x", {
				siteUrl: "https://example.com",
			}),
		).toBe("https://example.com//evil.example/phish");
	});

	it("resolves explicit canonicals and compares normalized URLs", () => {
		expect(resolveExplicitCanonicalUrl("/posts/override#sec", "https://example.com")).toBe(
			"https://example.com/posts/override",
		);
		expect(
			canonicalUrlsMatch("https://example.com/posts/a#top", "https://example.com/posts/a"),
		).toBe(true);
		expect(canonicalUrlsMatch("https://example.com/posts/a/", "https://example.com/posts/a")).toBe(
			true,
		);
		expect(
			canonicalUrlsMatch("https://example.com/posts/a", "https://example.com/posts/a/", {
				trailingSlash: "always",
			}),
		).toBe(true);
		expect(
			canonicalUrlsMatch("https://example.com/posts/a/", "https://example.com/posts/a", {
				trailingSlash: "never",
			}),
		).toBe(true);
		expect(
			canonicalUrlsMatch("https://example.com/%c3%bcber", "https://example.com/%C3%BCber"),
		).toBe(true);
		expect(canonicalUrlsMatch("https://example.com/a%2fb", "https://example.com/a/b")).toBe(false);
		expect(canonicalUrlsMatch("https://example.com/posts/a", "https://other.example/posts/a")).toBe(
			false,
		);
		expect(
			canonicalUrlsMatch("https://example.com/posts/a?page=2", "https://example.com/posts/a"),
		).toBe(false);
		expect(
			resolveExplicitCanonicalUrl(
				"https://example.com/posts/a?title=hello%20world&sig=abc%2F123",
				"https://example.com",
			),
		).toBe("https://example.com/posts/a?title=hello%20world&sig=abc%2F123");
		expect(
			resolveExplicitCanonicalUrl(
				"https://example.com/posts/a?title=hello%20world&_preview=secret-token",
				"https://example.com",
			),
		).toBe("https://example.com/posts/a?title=hello%20world");
	});

	it.each([
		["one", "ignore", "/read"],
		["two", "ignore", "/read"],
		["two", "always", "/read/"],
		["one", "never", "/read"],
	] as const)(
		"keeps the URL pattern identity for %s separate from request filters (%s)",
		async (slug, trailingSlash, pathname) => {
			const entryPublicUrl = await resolveEntryPublicUrl({
				collection: "posts",
				id: slug,
				slug,
				status: "published",
				routable: true,
				locale: "en",
				publishedAt: null,
				siteUrl: "https://example.com",
				urlPattern: "/read?post={slug}",
				trailingSlash,
			});
			expect(entryPublicUrl).toBe(`https://example.com${pathname}?post=${slug}`);
			const page = {
				kind: "content" as const,
				path: "/read",
				url: "https://example.com/read?post=other&cursor=2&utm_source=s&_preview=x",
			};
			expect(resolvePageCanonicalUrl(page, { entryPublicUrl })).toBe(entryPublicUrl);
			expect(
				resolvePageCanonicalUrl(
					{ ...page, canonicalQueryParams: ["cursor", "post", "_preview"] },
					{ entryPublicUrl },
				),
			).toBe(`${entryPublicUrl}&cursor=2`);
		},
	);

	it("preserves explicit canonical over entryPublicUrl and falls back to entryPublicUrl then request URL", () => {
		const page: PublicPageContext = {
			url: "https://example.com/posts/hello?utm_source=newsletter",
			path: "/posts/hello",
			locale: "en",
			kind: "content",
			pageType: "article",
			title: "Hello",
			description: null,
			canonical: null,
			image: null,
		};

		expect(
			resolvePageCanonicalUrl(page, {
				siteUrl: "https://example.com",
				entryPublicUrl: "https://example.com/2026/04/hello",
			}),
		).toBe("https://example.com/2026/04/hello");

		expect(
			resolvePageCanonicalUrl(
				{ ...page, canonical: "https://syndicated.example/hello#part1" },
				{
					siteUrl: "https://example.com",
					entryPublicUrl: "https://example.com/2026/04/hello",
				},
			),
		).toBe("https://syndicated.example/hello");

		expect(
			resolvePageCanonicalUrl(page, {
				siteUrl: "https://example.com",
				trailingSlash: "always",
			}),
		).toBe("https://example.com/posts/hello/");
	});

	it("never copies host credential params into request-derived canonicals even if allowlisted", () => {
		expect(
			normalizeCanonicalUrl("https://example.com/posts/draft?cursor=2&_preview=secret-token-xyz", {
				canonicalQueryParams: ["cursor", "_preview"],
			}),
		).toBe("https://example.com/posts/draft?cursor=2");

		expect(
			buildRequestCanonicalUrl("https://example.com/posts/draft?_preview=secret-token-xyz&page=3", {
				siteUrl: "https://example.com",
				canonicalQueryParams: ["_preview", "page"],
			}),
		).toBe("https://example.com/posts/draft?page=3");
	});

	it("strips host credential params from explicit canonical overrides and preserves allowlisted query params on entry canonicals", () => {
		expect(
			resolveExplicitCanonicalUrl("https://example.com/posts/draft?_preview=secret-token&page=2"),
		).toBe("https://example.com/posts/draft?page=2");

		expect(
			resolvePageCanonicalUrl(
				{
					url: "https://example.com/posts/hello?page=2&utm_source=x&_preview=secret",
					path: "/posts/hello",
					locale: "en",
					kind: "content",
					pageType: "article",
					title: "Hello",
					description: null,
					canonical: null,
					image: null,
					canonicalQueryParams: ["page", "_preview"],
				},
				{
					siteUrl: "https://example.com",
					entryPublicUrl: "https://example.com/2026/04/hello",
				},
			),
		).toBe("https://example.com/2026/04/hello?page=2");
	});

	it("does not double-prefix base-qualified root-relative canonical overrides on subpath sites", () => {
		expect(resolveExplicitCanonicalUrl("/blog/posts/a", "https://example.com/blog")).toBe(
			"https://example.com/blog/posts/a",
		);
		expect(resolveExplicitCanonicalUrl("/posts/a", "https://example.com/blog")).toBe(
			"https://example.com/blog/posts/a",
		);
		expect(resolveExplicitCanonicalUrl("/blog", "https://example.com/blog")).toBe(
			"https://example.com/blog",
		);
		expect(resolveExplicitCanonicalUrl("/blog?page=2", "https://example.com/blog")).toBe(
			"https://example.com/blog?page=2",
		);
		expect(resolveExplicitCanonicalUrl("/blogger/posts/a", "https://example.com/blog")).toBe(
			"https://example.com/blog/blogger/posts/a",
		);
	});
});
