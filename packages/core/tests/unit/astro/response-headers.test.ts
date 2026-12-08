import { describe, expect, it } from "vitest";

import {
	applyEmDashContentSecurityPolicy,
	applyResponseBaseline,
	type ResponseBaselineRequest,
} from "../../../src/astro/middleware/response-headers.js";

/**
 * `unframeable`: under `/_emdash/`, nothing may frame it. `viewerIndependent`:
 * the bytes are the same for every viewer, as the middleware decides from the
 * path.
 */
const RESPONSE_CLASSES = [
	{ name: "admin page", path: "/_emdash/admin/content/posts", unframeable: true },
	{ name: "API JSON", path: "/_emdash/api/content/posts", unframeable: true },
	{ name: "public API JSON", path: "/_emdash/api/comments/posts/1", unframeable: true },
	{ name: "plugin route", path: "/_emdash/api/plugins/forms/submit", unframeable: true },
	{ name: "OAuth consent page", path: "/_emdash/oauth/authorize", unframeable: true },
	{ name: "EmDash root", path: "/_emdash", unframeable: true },
	{
		name: "media file",
		path: "/_emdash/api/media/file/01ABC.png",
		unframeable: false,
		viewerIndependent: true,
	},
	{ name: "site page", path: "/blog/hello", unframeable: false },
	{ name: "site feed", path: "/rss.xml", unframeable: false },
	{ name: "sitemap", path: "/sitemap.xml", unframeable: false },
	{ name: "site JSON endpoint", path: "/api/search.json", unframeable: false },
	{ name: "image endpoint", path: "/_image", unframeable: false, viewerIndependent: true },
	{ name: "path that only starts like EmDash's", path: "/_emdashboard", unframeable: false },
] as const;

const ANONYMOUS = { credentialed: false, draftAccess: false, setsAuthCookie: false };

/** `shared`: whether a shared-cacheable route policy survives; `"viewer"` when only viewer-independent bytes keep it. */
const REQUEST_STATES = [
	{ name: "anonymous", state: ANONYMOUS, shared: true },
	{ name: "session", state: { ...ANONYMOUS, credentialed: true }, shared: "viewer" },
	{ name: "API token", state: { ...ANONYMOUS, credentialed: true }, shared: "viewer" },
	{
		name: "edit mode",
		state: { ...ANONYMOUS, credentialed: true, draftAccess: true },
		shared: false,
	},
	{ name: "preview token", state: { ...ANONYMOUS, draftAccess: true }, shared: false },
	{
		name: "EmDash sets an auth cookie",
		state: { ...ANONYMOUS, setsAuthCookie: true },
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

describe("applyResponseBaseline", () => {
	describe.each(RESPONSE_CLASSES)("$name", ({ path, unframeable, ...cls }) => {
		const viewerIndependent = "viewerIndependent" in cls ? cls.viewerIndependent : false;

		it.each(REQUEST_STATES)("$name", ({ state, shared }) => {
			const headers = baseline(
				path,
				{ ...state, viewerIndependent },
				{ "Cache-Control": ROUTE_CACHE_CONTROL, "CDN-Cache-Control": "max-age=600" },
			);

			expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
			expect(headers.get("X-Frame-Options")).toBe(unframeable ? "DENY" : "SAMEORIGIN");
			expect(headers.get("Content-Security-Policy")).toBe(
				unframeable ? "frame-ancestors 'none'" : null,
			);
			if (shared === true || (shared === "viewer" && viewerIndependent)) {
				expect(headers.get("Cache-Control")).toBe(ROUTE_CACHE_CONTROL);
				expect(headers.get("CDN-Cache-Control")).toBe("max-age=600");
			} else {
				expect(headers.get("Cache-Control")).toBe("private, no-store");
				expect(headers.get("CDN-Cache-Control")).toBeNull();
			}
		});

		if (unframeable) {
			it.each([
				["no frame-ancestors", "default-src 'self'; script-src 'self';"],
				["frame-ancestors 'self'", "default-src 'self'; frame-ancestors 'self'; script-src 'self'"],
				[
					"frame-ancestors naming another origin",
					"default-src 'self'; frame-ancestors https://partner.example; script-src 'self'",
				],
				["frame-ancestors 'none'", "default-src 'self'; frame-ancestors 'none'; script-src 'self'"],
			])("sets frame-ancestors 'none' on a policy with %s and keeps the rest", (_label, csp) => {
				const headers = baseline(path, ANONYMOUS, {
					"Content-Security-Policy": csp,
					"X-Frame-Options": "SAMEORIGIN",
				});

				expect(headers.get("Content-Security-Policy")).toBe(
					"default-src 'self'; script-src 'self'; frame-ancestors 'none'",
				);
				expect(headers.get("X-Frame-Options")).toBe("DENY");
			});
		} else {
			it.each([
				"default-src 'self'; script-src 'self'",
				"default-src 'self'; frame-ancestors https://partner.example",
				"sandbox; default-src 'none'",
			])("leaves the response's own policy %s and adds no X-Frame-Options", (csp) => {
				const headers = baseline(path, ANONYMOUS, { "Content-Security-Policy": csp });

				expect(headers.get("Content-Security-Policy")).toBe(csp);
				expect(headers.get("X-Frame-Options")).toBeNull();
			});

			it("keeps X-Frame-Options DENY sent with a policy", () => {
				const headers = baseline(path, ANONYMOUS, {
					"Content-Security-Policy": "default-src 'self'",
					"X-Frame-Options": "DENY",
				});

				expect(headers.get("Content-Security-Policy")).toBe("default-src 'self'");
				expect(headers.get("X-Frame-Options")).toBe("DENY");
			});
		}

		it.each([
			"private, no-store",
			"no-store",
			"private, max-age=0, must-revalidate",
			"private, max-age=3600",
		])("keeps a credentialed response's own Cache-Control %s", (given) => {
			const headers = baseline(
				path,
				{ ...ANONYMOUS, credentialed: true, viewerIndependent },
				{ "Cache-Control": given },
			);

			expect(headers.get("Cache-Control")).toBe(given);
		});

		it.each(['public, max-age=600, private="Set-Cookie"', 'max-age=600, private="Authorization"'])(
			"does not treat the field-qualified %s as private",
			(given) => {
				const headers = baseline(
					path,
					{ ...ANONYMOUS, credentialed: true, viewerIndependent },
					{ "Cache-Control": given },
				);

				expect(headers.get("Cache-Control")).toBe(viewerIndependent ? given : "private, no-store");
			},
		);

		it("sends a response that sets an auth cookie private, no-store over a field-qualified private", () => {
			const headers = baseline(
				path,
				{ ...ANONYMOUS, setsAuthCookie: true, viewerIndependent },
				{ "Cache-Control": 'public, max-age=600, private="Set-Cookie"' },
			);

			expect(headers.get("Cache-Control")).toBe("private, no-store");
		});

		it("does not keep a private Cache-Control that a shared-cache header overrides", () => {
			const headers = baseline(
				path,
				{ ...ANONYMOUS, credentialed: true, viewerIndependent },
				{ "Cache-Control": "private, max-age=60", "CDN-Cache-Control": "max-age=600" },
			);

			expect(headers.get("CDN-Cache-Control")).toBe(viewerIndependent ? "max-age=600" : null);
		});

		it.each([["public, max-age=31536000, immutable"], [null]])(
			"sends a credentialed response with Cache-Control %s",
			(given) => {
				const headers = baseline(
					path,
					{ ...ANONYMOUS, credentialed: true, viewerIndependent },
					given === null ? {} : { "Cache-Control": given },
				);

				expect(headers.get("Cache-Control")).toBe(viewerIndependent ? given : "private, no-store");
			},
		);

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

	it("sends private, no-store for draft access even when the response is already private", () => {
		const headers = baseline(
			"/blog/hello",
			{ ...ANONYMOUS, draftAccess: true },
			{ "Cache-Control": "private, max-age=3600" },
		);

		expect(headers.get("Cache-Control")).toBe("private, no-store");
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

	it("sets frame-ancestors 'none' in every policy under /_emdash/", () => {
		const headers = new Headers();
		headers.append("Content-Security-Policy", "script-src 'self'");
		headers.append("Content-Security-Policy", "frame-ancestors 'self'");

		const result = baseline("/_emdash/admin", ANONYMOUS, headers);

		expect(result.get("Content-Security-Policy")).toBe(
			"script-src 'self'; frame-ancestors 'none', frame-ancestors 'none'",
		);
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
