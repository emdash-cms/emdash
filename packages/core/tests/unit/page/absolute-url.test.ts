import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { _resetEnvCache } from "../../../src/api/public-url.js";
import { _forgetSiteUrlSetting } from "../../../src/api/site-origin.js";
import { absolutizeMediaUrl, resolvePageSiteOrigin } from "../../../src/page/absolute-url.js";
import type { PublicPageContext } from "../../../src/plugins/types.js";

function createPage(overrides: Partial<PublicPageContext> = {}): PublicPageContext {
	return {
		url: "https://example.com/posts/hello",
		path: "/posts/hello",
		locale: null,
		kind: "content",
		pageType: "article",
		title: "Hello",
		description: null,
		canonical: "https://example.com/posts/hello",
		image: null,
		...overrides,
	};
}

beforeEach(() => {
	delete process.env.EMDASH_SITE_URL;
	delete process.env.SITE_URL;
	_resetEnvCache();
	_forgetSiteUrlSetting();
});

afterEach(() => {
	_resetEnvCache();
	_forgetSiteUrlSetting();
});

describe("resolvePageSiteOrigin", () => {
	it.each([
		{
			name: "the Site URL beats configured siteUrl, page.siteUrl and page.url",
			sources: {
				config: { siteUrl: "https://config.example.com" },
				siteUrlSetting: "https://setting.example.com",
			},
			page: { siteUrl: "https://page.example.com" },
			expected: "https://setting.example.com",
		},
		{
			name: "configured siteUrl beats page.siteUrl",
			sources: { config: { siteUrl: "https://config.example.com" }, siteUrlSetting: undefined },
			page: { siteUrl: "https://page.example.com" },
			expected: "https://config.example.com",
		},
		{
			name: "a plain-HTTP Site URL is used for pages",
			sources: { siteUrlSetting: "http://setting.example.com" },
			page: {},
			expected: "http://setting.example.com",
		},
		{
			name: "the Site URL beats page.siteUrl",
			sources: { siteUrlSetting: "https://setting.example.com" },
			page: { siteUrl: "https://page.example.com" },
			expected: "https://setting.example.com",
		},
		{
			name: "the Site URL is reduced to its origin",
			sources: { siteUrlSetting: "https://setting.example.com/some/path?q=1" },
			page: {},
			expected: "https://setting.example.com",
		},
		{
			name: "page.siteUrl when nothing is known",
			sources: { siteUrlSetting: undefined },
			page: { siteUrl: "https://page.example.com/extra" },
			expected: "https://page.example.com",
		},
		{
			name: "page.url origin when nothing is known and no page.siteUrl",
			sources: { siteUrlSetting: undefined },
			page: { url: "https://live.example.com/some/page" },
			expected: "https://live.example.com",
		},
		{
			name: "an unparseable Site URL is skipped",
			sources: { siteUrlSetting: "example.com" },
			page: { siteUrl: "https://page.example.com" },
			expected: "https://page.example.com",
		},
		{
			name: "a data: Site URL is skipped",
			sources: { siteUrlSetting: "data:text/plain,hello" },
			page: { siteUrl: "https://page.example.com" },
			expected: "https://page.example.com",
		},
		{
			name: "a file: page.siteUrl is skipped",
			sources: { siteUrlSetting: undefined },
			page: { url: "https://live.example.com/x", siteUrl: "file:///local/path" },
			expected: "https://live.example.com",
		},
		{
			name: "null when no candidate parses",
			sources: { siteUrlSetting: "nope" },
			page: { url: "not a url", siteUrl: "also not a url" },
			expected: null,
		},
	])("$name", ({ sources, page, expected }) => {
		expect(resolvePageSiteOrigin(createPage(page), sources)).toBe(expected);
	});
});

describe("absolutizeMediaUrl", () => {
	it("returns null for undefined", () => {
		expect(absolutizeMediaUrl(undefined, "https://example.com")).toBeNull();
	});

	it("returns null for empty string", () => {
		expect(absolutizeMediaUrl("", "https://example.com")).toBeNull();
	});

	it("passes through already-absolute https URL unchanged", () => {
		const url = "https://cdn.example.com/image.png";
		expect(absolutizeMediaUrl(url, "https://example.com")).toBe(url);
	});

	it("passes through already-absolute http URL unchanged", () => {
		const url = "http://cdn.example.com/image.png";
		expect(absolutizeMediaUrl(url, "https://example.com")).toBe(url);
	});

	it("joins relative URL with the site origin", () => {
		expect(absolutizeMediaUrl("/_emdash/api/media/file/abc.png", "https://example.com")).toBe(
			"https://example.com/_emdash/api/media/file/abc.png",
		);
	});

	it("strips trailing slash from the origin before joining", () => {
		expect(absolutizeMediaUrl("/_emdash/api/media/file/abc.png", "https://example.com/")).toBe(
			"https://example.com/_emdash/api/media/file/abc.png",
		);
	});

	it("prepends slash to relative URL without leading slash", () => {
		expect(absolutizeMediaUrl("og.png", "https://example.com")).toBe("https://example.com/og.png");
	});

	it("returns original relative URL when no origin can be resolved", () => {
		// Better to emit a relative URL than to drop og:image entirely;
		// some scrapers do resolve relative URLs against the page URL.
		expect(absolutizeMediaUrl("/og.png", null)).toBe("/og.png");
	});

	describe("scheme handling", () => {
		it("passes through data:image/* URLs unchanged", () => {
			// data:image/* URLs are valid OG image values in some contexts;
			// rewriting them into `https://site/data:...` produces garbage.
			const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
			expect(absolutizeMediaUrl(dataUrl, "https://example.com")).toBe(dataUrl);
		});

		it("returns null for non-image data: URLs", () => {
			// `data:text/plain` etc. are not valid OG images.
			expect(absolutizeMediaUrl("data:text/plain,hello", "https://example.com")).toBeNull();
		});

		it("returns null for blob: URLs", () => {
			// blob: URLs are browser-only references that no crawler can resolve.
			expect(absolutizeMediaUrl("blob:https://example.com/abc", "https://example.com")).toBeNull();
		});

		it("returns null for mailto: URLs", () => {
			expect(absolutizeMediaUrl("mailto:hi@example.com", "https://example.com")).toBeNull();
		});

		it("returns null for file: URLs", () => {
			// file: URLs leak local-FS config mistakes into crawler-visible markup.
			expect(absolutizeMediaUrl("file:///etc/passwd", "https://example.com")).toBeNull();
		});

		it("returns null for protocol-relative URLs (SSRF guard)", () => {
			// Protocol-relative URLs have no legitimate `og:image` use case and
			// are a well-known SSRF vector when reflected through server-side
			// fetchers. We drop them outright.
			expect(absolutizeMediaUrl("//cdn.example.com/og.png", "https://example.com")).toBeNull();
		});

		it("returns null for protocol-relative URLs even when no origin resolves", () => {
			expect(absolutizeMediaUrl("//cdn.example.com/og.png", null)).toBeNull();
		});

		it("returns null for unknown custom schemes", () => {
			expect(absolutizeMediaUrl("javascript:alert(1)", "https://example.com")).toBeNull();
			expect(absolutizeMediaUrl("foo:bar/baz", "https://example.com")).toBeNull();
		});
	});

	describe("whitespace / control char defense", () => {
		// Real media URLs never contain whitespace or control characters.
		// Rejecting them up front prevents scheme-regex evasion: an input
		// like "  https://attacker/x" would otherwise slip past HTTP_URL_RE
		// (anchored at offset 0) and get joined as a relative path with the
		// site origin.

		it("rejects URLs with leading spaces", () => {
			expect(
				absolutizeMediaUrl("  https://attacker.example/x.png", "https://example.com"),
			).toBeNull();
		});

		it("rejects URLs with leading tabs", () => {
			expect(
				absolutizeMediaUrl("\thttps://attacker.example/x.png", "https://example.com"),
			).toBeNull();
		});

		it("rejects URLs with leading newlines (header injection vector)", () => {
			expect(
				absolutizeMediaUrl("\nhttps://attacker.example/x.png", "https://example.com"),
			).toBeNull();
			expect(
				absolutizeMediaUrl("\r\nhttps://attacker.example/x.png", "https://example.com"),
			).toBeNull();
		});

		it("rejects URLs with embedded whitespace", () => {
			expect(
				absolutizeMediaUrl("https://example.com/path with space.png", "https://example.com"),
			).toBeNull();
		});

		it("rejects URLs with control characters", () => {
			// C0 control (NUL) — never valid in a URL.
			expect(
				absolutizeMediaUrl("https://example.com/\u0000.png", "https://example.com"),
			).toBeNull();
			// DEL.
			expect(
				absolutizeMediaUrl("https://example.com/\u007f.png", "https://example.com"),
			).toBeNull();
		});

		it("rejects space-prefixed protocol-relative URLs", () => {
			// Without the whitespace guard, " //evil" wouldn't match
			// PROTOCOL_RELATIVE_RE either and would be joined as a relative
			// path.
			expect(absolutizeMediaUrl(" //attacker.example/x.png", "https://example.com")).toBeNull();
		});
	});
});
