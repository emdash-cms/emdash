import { describe, it, expect } from "vitest";

import { contentUrl, editorPreviewUrl, sanitizeRedirectUrl } from "../../src/lib/url";

describe("contentUrl", () => {
	it("prefixes published links with the entry's non-default locale", () => {
		expect(
			contentUrl("posts", "polski-test", "/posts/{slug}", {
				locale: "pl",
				i18n: { defaultLocale: "en", locales: ["en", "pl"], prefixDefaultLocale: false },
			}),
		).toBe("/pl/posts/polski-test");
	});

	it("leaves the default locale unprefixed when configured", () => {
		expect(
			contentUrl("posts", "english-test", "/posts/{slug}", {
				locale: "en",
				i18n: { defaultLocale: "en", locales: ["en", "pl"], prefixDefaultLocale: false },
			}),
		).toBe("/posts/english-test");
	});

	it("prefixes the default locale when configured", () => {
		expect(
			contentUrl("posts", "english-test", "/posts/{slug}", {
				locale: "en",
				i18n: { defaultLocale: "en", locales: ["en", "pl"], prefixDefaultLocale: true },
			}),
		).toBe("/en/posts/english-test");
	});

	it("resolves date tokens from the publish date and still applies the locale prefix", () => {
		expect(
			contentUrl("posts", "witaj", "/{year}/{month}/{day}/{slug}", {
				locale: "pl",
				i18n: { defaultLocale: "en", locales: ["en", "pl"], prefixDefaultLocale: false },
				date: "2023-05-08T12:00:00.000Z",
			}),
		).toBe("/pl/2023/05/08/witaj");
	});

	it("keeps date tokens literal without a publish date", () => {
		expect(contentUrl("posts", "hello", "/{year}/{slug}", { date: null })).toBe("/{year}/hello");
	});

	it("resolves {id} tokens from the entry id", () => {
		expect(contentUrl("posts", "hello", "/p/{id}", { id: "01ABC" })).toBe("/p/01ABC");
	});

	it("puts the site base in front of the locale prefix", () => {
		expect(
			contentUrl("posts", "bonjour", "/posts/{slug}", {
				locale: "fr",
				i18n: { defaultLocale: "en", locales: ["en", "fr"] },
				basePath: "/blog",
			}),
		).toBe("/blog/fr/posts/bonjour");
	});
});

describe("editorPreviewUrl", () => {
	it("preserves the base path, query, and hash while enabling draft preview", () => {
		expect(editorPreviewUrl("/blog/posts?tab=details#code")).toBe(
			"/blog/posts?tab=details&_edit=1#code",
		);
	});
});

describe("sanitizeRedirectUrl", () => {
	it("allows simple relative paths", () => {
		expect(sanitizeRedirectUrl("/_emdash/admin")).toBe("/_emdash/admin");
	});

	it("allows deep relative paths", () => {
		expect(sanitizeRedirectUrl("/_emdash/admin/content/posts")).toBe(
			"/_emdash/admin/content/posts",
		);
	});

	it("allows root path", () => {
		expect(sanitizeRedirectUrl("/")).toBe("/");
	});

	it("allows paths with query strings", () => {
		expect(sanitizeRedirectUrl("/_emdash/admin?tab=settings")).toBe("/_emdash/admin?tab=settings");
	});

	it("allows paths with hash fragments", () => {
		expect(sanitizeRedirectUrl("/_emdash/admin#section")).toBe("/_emdash/admin#section");
	});

	it("rejects absolute http URLs (open redirect)", () => {
		expect(sanitizeRedirectUrl("https://evil.com/phishing")).toBe("/_emdash/admin");
	});

	it("rejects absolute http URLs without TLS", () => {
		expect(sanitizeRedirectUrl("http://evil.com")).toBe("/_emdash/admin");
	});

	it("rejects protocol-relative URLs (//evil.com)", () => {
		expect(sanitizeRedirectUrl("//evil.com/phishing")).toBe("/_emdash/admin");
	});

	it("rejects javascript: scheme (DOM XSS)", () => {
		expect(sanitizeRedirectUrl("javascript:alert(document.cookie)")).toBe("/_emdash/admin");
	});

	it("rejects data: scheme", () => {
		expect(sanitizeRedirectUrl("data:text/html,<script>alert(1)</script>")).toBe("/_emdash/admin");
	});

	it("rejects backslash trick (/\\evil.com)", () => {
		expect(sanitizeRedirectUrl("/\\evil.com")).toBe("/_emdash/admin");
	});

	it("rejects control characters that browsers strip (/\\t/evil.com)", () => {
		expect(sanitizeRedirectUrl("/\t/evil.com")).toBe("/_emdash/admin");
		expect(sanitizeRedirectUrl("/\n/evil.com")).toBe("/_emdash/admin");
		expect(sanitizeRedirectUrl("/\r/evil.com")).toBe("/_emdash/admin");
		expect(sanitizeRedirectUrl("/_emdash/admin\u007f")).toBe("/_emdash/admin");
	});

	it("rejects empty string", () => {
		expect(sanitizeRedirectUrl("")).toBe("/_emdash/admin");
	});

	it("rejects bare domain", () => {
		expect(sanitizeRedirectUrl("evil.com")).toBe("/_emdash/admin");
	});
});
