import { describe, expect, it } from "vitest";

import { decodePath, matchPattern, sitePath } from "../../../src/components/menus/menu-link";

const ORIGIN = "https://example.com";

describe("sitePath", () => {
	it("reads root-relative paths and URLs on this site", () => {
		expect(sitePath("/pages/about/", ORIGIN)).toBe("/pages/about");
		expect(sitePath(" https://example.com/pages/about ", ORIGIN)).toBe("/pages/about");
		expect(sitePath("https://example.com", ORIGIN)).toBe("/");
		expect(sitePath("/", ORIGIN)).toBe("/");
	});

	it("leaves out other sites, queries, fragments and protocol-relative URLs", () => {
		expect(sitePath("https://example.com.evil.test/about", ORIGIN)).toBeNull();
		expect(sitePath("https://other.example/about", ORIGIN)).toBeNull();
		expect(sitePath("//example.com/about", ORIGIN)).toBeNull();
		expect(sitePath("/pricing?sale=1", ORIGIN)).toBeNull();
		expect(sitePath("/pricing#plans", ORIGIN)).toBeNull();
		expect(sitePath("about", ORIGIN)).toBeNull();
		expect(sitePath("mailto:hi@example.com", ORIGIN)).toBeNull();
	});
});

describe("matchPattern", () => {
	it("reads the slug from the default /{collection}/{slug} path", () => {
		expect(matchPattern("/posts/hello", "posts", undefined)).toEqual({ slug: "hello" });
		expect(matchPattern("/posts", "posts", undefined)).toBeNull();
		expect(matchPattern("/posts/a/b", "posts", undefined)).toBeNull();
		expect(matchPattern("/pages/hello", "posts", undefined)).toBeNull();
	});

	it("reads the slug or id through a URL pattern, ignoring a trailing slash", () => {
		expect(matchPattern("/hello", "pages", "/{slug}/")).toEqual({ slug: "hello" });
		expect(matchPattern("/blog/2024/05/hello", "posts", "/blog/{year}/{month}/{slug}")).toEqual({
			slug: "hello",
		});
		expect(matchPattern("/p/01ABC", "posts", "/p/{id}")).toEqual({ id: "01ABC" });
		expect(matchPattern("/blog/hello", "posts", "/news/{slug}")).toBeNull();
	});

	it("treats pattern text literally and decodes the slug", () => {
		expect(matchPattern("/docs.v2/setup", "docs", "/docs.v2/{slug}")).toEqual({ slug: "setup" });
		expect(matchPattern("/docsXv2/setup", "docs", "/docs.v2/{slug}")).toBeNull();
		expect(matchPattern("/posts/%C3%BCber", "posts", undefined)).toEqual({ slug: "über" });
		expect(matchPattern("/posts/%E0%A4%A", "posts", undefined)).toBeNull();
	});
});

describe("decodePath", () => {
	it("decodes each segment but keeps an encoded slash from splitting one", () => {
		expect(decodePath("/posts/%C3%BCber")).toBe("/posts/über");
		expect(decodePath("/posts/über")).toBe("/posts/über");
		expect(decodePath("/posts/a%2Fb")).toBe("/posts/a%2Fb");
		expect(decodePath("/posts/a%2Fb")).not.toBe(decodePath("/posts/a/b"));
		expect(decodePath("/posts/100%25-off")).toBe("/posts/100%-off");
		expect(decodePath("/posts/100%-off")).toBe("/posts/100%-off");
	});
});
