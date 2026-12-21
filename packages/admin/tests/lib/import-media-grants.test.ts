import { describe, expect, it } from "vitest";

import {
	MediaImportGrantStore,
	normalizeImportSiteUrl,
} from "../../src/lib/import-media-grants.js";

describe("media import grant store", () => {
	it("normalizes a site URL without losing its base path", () => {
		expect(normalizeImportSiteUrl("https://example.com/blog/?part=2#media")).toBe(
			"https://example.com/blog",
		);
		expect(normalizeImportSiteUrl("https://example.com/?part=2")).toBe("https://example.com");
	});

	it("keeps grants across a reset-equivalent next file and deduplicates them", () => {
		const store = new MediaImportGrantStore();
		const site = "https://example.com/blog/";

		expect(store.add(site, ["first"])).toEqual(["first"]);
		expect(store.add("https://example.com/blog/?part=2", ["second", "first"])).toEqual([
			"first",
			"second",
		]);
		expect(store.add(site, undefined)).toEqual(["first", "second"]);
	});

	it.each(["", "not a site URL", "mailto:owner@example.com"])(
		"does not cache grants for an unavailable site URL %s",
		(site) => {
			const store = new MediaImportGrantStore();
			expect(store.add(site, ["current", "current"])).toEqual(["current"]);
			expect(store.add(site, ["next"])).toEqual(["next"]);
			expect(store.get(site)).toEqual([]);
		},
	);

	it("replaces consumed grants with refreshed proofs", () => {
		const store = new MediaImportGrantStore();
		store.add("https://example.com", ["old"]);
		expect(store.replace("https://example.com", ["refreshed"])).toEqual(["refreshed"]);
		expect(store.get("https://example.com")).toEqual(["refreshed"]);
	});

	it("replaces only the consumed grants during a partial refresh", () => {
		const store = new MediaImportGrantStore();
		store.add("https://example.com", ["old-a", "old-b", "keep"]);
		expect(
			store.replaceConsumed("https://example.com", ["old-a", "old-b"], ["new-a", "new-b"]),
		).toEqual(["keep", "new-a", "new-b"]);
		expect(store.replaceConsumed("not a site URL", ["keep"], ["new"])).toBeUndefined();
	});

	it("does not share grants between different sites or base paths", () => {
		const store = new MediaImportGrantStore();
		store.add("https://example.com/blog", ["blog-grant"]);
		store.add("https://other.example.com/blog", ["other-grant"]);
		store.add("https://example.com/shop", ["shop-grant"]);

		expect(store.get("https://example.com/blog/?part=2")).toEqual(["blog-grant"]);
		expect(store.get("https://other.example.com/blog")).toEqual(["other-grant"]);
		expect(store.get("https://example.com/shop")).toEqual(["shop-grant"]);
	});
});
