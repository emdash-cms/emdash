import { describe, expect, it } from "vitest";

import {
	applyEmDashContentSecurityPolicy,
	applyResponseBaseline,
	type ResponseBaselineRequest,
} from "../../../src/astro/middleware/response-headers.js";

const RESPONSE_CLASSES = [
	{ name: "admin page", path: "/_emdash/admin/content/posts", framing: "'none'" },
	{ name: "API JSON", path: "/_emdash/api/content/posts", framing: "'none'" },
	{ name: "public API JSON", path: "/_emdash/api/comments/posts/1", framing: "'none'" },
	{ name: "plugin route", path: "/_emdash/api/plugins/forms/submit", framing: "'none'" },
	{ name: "OAuth consent page", path: "/_emdash/oauth/authorize", framing: "'none'" },
	{ name: "EmDash root", path: "/_emdash", framing: "'none'" },
	{ name: "media file", path: "/_emdash/api/media/file/01ABC.png", framing: "'self'" },
	{ name: "site page", path: "/blog/hello", framing: "'self'" },
	{ name: "site feed", path: "/rss.xml", framing: "'self'" },
	{ name: "sitemap", path: "/sitemap.xml", framing: "'self'" },
	{ name: "site JSON endpoint", path: "/api/search.json", framing: "'self'" },
	{ name: "image endpoint", path: "/_image", framing: "'self'" },
	{ name: "path that only starts like EmDash's", path: "/_emdashboard", framing: "'self'" },
] as const;

const ANONYMOUS = { credentialed: false, draftAccess: false, setsCookie: false };

const REQUEST_STATES = [
	{ name: "anonymous", state: ANONYMOUS, shared: true },
	{ name: "session", state: { ...ANONYMOUS, credentialed: true }, shared: false },
	{ name: "API token", state: { ...ANONYMOUS, credentialed: true }, shared: false },
	{
		name: "edit mode",
		state: { ...ANONYMOUS, credentialed: true, draftAccess: true },
		shared: false,
	},
	{ name: "preview token", state: { ...ANONYMOUS, draftAccess: true }, shared: false },
	{ name: "response sets a cookie", state: { ...ANONYMOUS, setsCookie: true }, shared: false },
	{
		name: "signed in, viewer-independent bytes",
		state: { ...ANONYMOUS, credentialed: true, viewerIndependent: true },
		shared: true,
	},
	{
		name: "preview token, viewer-independent bytes",
		state: { ...ANONYMOUS, draftAccess: true, viewerIndependent: true },
		shared: false,
	},
] as const;

const ROUTE_CACHE_CONTROL = "public, max-age=60, s-maxage=600";

function baseline(
	path: string,
	state: Omit<ResponseBaselineRequest, "publicPath">,
	headers: HeadersInit = {},
): Headers {
	const response = new Response("ok", { headers });
	applyResponseBaseline(response, { publicPath: path, ...state });
	return response.headers;
}

function expectedFrameOptions(framing: string): string {
	return framing === "'none'" ? "DENY" : "SAMEORIGIN";
}

describe("applyResponseBaseline", () => {
	describe.each(RESPONSE_CLASSES)("$name", ({ path, framing }) => {
		it.each(REQUEST_STATES)("$name", ({ state, shared }) => {
			const headers = baseline(path, state, {
				"Cache-Control": ROUTE_CACHE_CONTROL,
				"CDN-Cache-Control": "max-age=600",
			});

			expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
			expect(headers.get("X-Frame-Options")).toBe(expectedFrameOptions(framing));
			expect(headers.get("Content-Security-Policy")).toBe(
				framing === "'none'" ? "frame-ancestors 'none'" : null,
			);
			if (shared) {
				expect(headers.get("Cache-Control")).toBe(ROUTE_CACHE_CONTROL);
				expect(headers.get("CDN-Cache-Control")).toBe("max-age=600");
			} else {
				expect(headers.get("Cache-Control")).toBe("private, no-store");
				expect(headers.get("CDN-Cache-Control")).toBeNull();
			}
		});

		it("adds frame-ancestors to a policy without it and keeps the rest", () => {
			const headers = baseline(path, ANONYMOUS, {
				"Content-Security-Policy": "default-src 'self'; script-src 'self';",
			});

			expect(headers.get("Content-Security-Policy")).toBe(
				`default-src 'self'; script-src 'self'; frame-ancestors ${framing}`,
			);
			expect(headers.get("X-Frame-Options")).toBe(expectedFrameOptions(framing));
		});

		it.each(["'none'", "'self'", "https://partner.example"])(
			"keeps a frame-ancestors %s the response already set",
			(ancestors) => {
				const csp = `default-src 'self'; frame-ancestors ${ancestors}`;
				const headers = baseline(path, ANONYMOUS, { "Content-Security-Policy": csp });

				expect(headers.get("Content-Security-Policy")).toBe(csp);
				const frameOptions = { "'none'": "DENY", "'self'": "SAMEORIGIN" }[ancestors];
				expect(headers.get("X-Frame-Options")).toBe(frameOptions ?? null);
			},
		);

		it.each(["DENY", "SAMEORIGIN"])("keeps X-Frame-Options %s the response already set", (xfo) => {
			const headers = baseline(path, ANONYMOUS, { "X-Frame-Options": xfo });

			expect(headers.get("X-Frame-Options")).toBe(xfo);
		});

		it.each([
			["private, no-store", "private, no-store"],
			["no-store, private, max-age=0", "no-store, private, max-age=0"],
			["no-store", "private, no-store"],
			["private, max-age=0, must-revalidate", "private, no-store"],
			["public, max-age=31536000, immutable", "private, no-store"],
			[null, "private, no-store"],
		])("tightens Cache-Control %s on a credentialed response to %s", (given, expected) => {
			const headers = baseline(
				path,
				{ ...ANONYMOUS, credentialed: true },
				given === null ? {} : { "Cache-Control": given },
			);

			expect(headers.get("Cache-Control")).toBe(expected);
		});

		it.each(["no-store", "private, max-age=0", "no-cache"])(
			"keeps an anonymous Cache-Control %s",
			(given) => {
				const headers = baseline(path, ANONYMOUS, { "Cache-Control": given });

				expect(headers.get("Cache-Control")).toBe(given);
			},
		);

		it("leaves an anonymous response without Cache-Control without one", () => {
			expect(baseline(path, ANONYMOUS).get("Cache-Control")).toBeNull();
		});
	});

	it("keeps referrer and permissions policies the response set", () => {
		const headers = baseline("/blog/hello", ANONYMOUS, {
			"Referrer-Policy": "no-referrer",
			"Permissions-Policy": "camera=()",
		});

		expect(headers.get("Referrer-Policy")).toBe("no-referrer");
		expect(headers.get("Permissions-Policy")).toBe("camera=()");
	});

	it("adds the referrer and permissions defaults when absent", () => {
		const headers = baseline("/blog/hello", ANONYMOUS);

		expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
		expect(headers.get("Permissions-Policy")).toBe(
			"camera=(), microphone=(), geolocation=(), payment=()",
		);
	});

	it("replaces an X-Content-Type-Options value other than nosniff", () => {
		const headers = baseline("/blog/hello", ANONYMOUS, { "X-Content-Type-Options": "sniff" });

		expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
	});

	it("governs framing by every policy when the response carries several", () => {
		const headers = new Headers();
		headers.append("Content-Security-Policy", "script-src 'self'");
		headers.append("Content-Security-Policy", "frame-ancestors 'self'");

		const result = baseline("/blog/hello", ANONYMOUS, headers);

		expect(result.get("Content-Security-Policy")).toBe("script-src 'self', frame-ancestors 'self'");
		expect(result.get("X-Frame-Options")).toBe("SAMEORIGIN");
	});
});

describe("applyEmDashContentSecurityPolicy", () => {
	const ADMIN_POLICY = "default-src 'self'; frame-ancestors 'none'";

	it.each([
		["no policy", null, ADMIN_POLICY],
		["the site's own policy", "script-src 'sha256-abc' 'strict-dynamic'", ADMIN_POLICY],
		["a policy without sandbox", "default-src *", ADMIN_POLICY],
		["a sandbox policy", "default-src 'none'; sandbox", "default-src 'none'; sandbox"],
		[
			"a sandbox policy with directives after it",
			"sandbox; default-src 'none'; img-src 'self'",
			"sandbox; default-src 'none'; img-src 'self'",
		],
	])("given %s, sends %s", (_label, existing, expected) => {
		const headers = new Headers(existing === null ? {} : { "Content-Security-Policy": existing });

		applyEmDashContentSecurityPolicy(headers, ADMIN_POLICY);

		expect(headers.get("Content-Security-Policy")).toBe(expected);
	});
});
