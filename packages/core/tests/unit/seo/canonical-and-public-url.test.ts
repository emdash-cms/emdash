import { describe, expect, it } from "vitest";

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
		expect(canonicalUrlsMatch("https://example.com/posts/a", "https://other.example/posts/a")).toBe(
			false,
		);
		expect(
			canonicalUrlsMatch("https://example.com/posts/a?page=2", "https://example.com/posts/a"),
		).toBe(false);
	});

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
});
