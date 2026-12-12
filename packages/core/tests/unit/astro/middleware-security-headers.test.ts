/**
 * Regression tests for issue #1393: `finalizeResponse()` unconditionally set
 * `X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy` on every
 * response. Because the middleware registers with `order: 'pre'` (#1282), on the
 * response path it runs *after* the host app's own middleware, so it overwrote
 * any of these headers the host had already set. CSP was handled defensively
 * (`if (!res.headers.has(...))`) but these three were not.
 *
 * The fix applies the baseline headers set-if-absent, matching the existing CSP
 * pattern, so a host that sets a stricter value on its own public routes wins.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

const { DB_CONFIG_MARKER } = vi.hoisted(() => ({
	DB_CONFIG_MARKER: { binding: "DB", session: "auto" },
}));

const { MOCK_RUNTIME, mockGetPublicUrl } = vi.hoisted(() => {
	const ok = async () => ({ success: true });
	const getPublicUrl = vi.fn((key: string) => `https://media.example.com/${key}`);
	return {
		MOCK_RUNTIME: {
			storage: { getPublicUrl },
			db: {},
			hooks: {},
			email: null,
			configuredPlugins: [],
			handleContentList: ok,
			handleContentGet: ok,
			handleContentCreate: ok,
			handleContentUpdate: ok,
			handleContentDelete: ok,
			handleContentListTrashed: ok,
			handleContentRestore: ok,
			handleContentPermanentDelete: ok,
			handleContentCountTrashed: ok,
			handleContentGetIncludingTrashed: ok,
			handleContentDuplicate: ok,
			handleContentPublish: ok,
			handleContentUnpublish: ok,
			handleContentSchedule: ok,
			handleContentUnschedule: ok,
			handleContentCountScheduled: ok,
			handleContentDiscardDraft: ok,
			handleContentCompare: ok,
			handleContentTranslations: ok,
			handleMediaList: ok,
			handleMediaGet: ok,
			handleMediaCreate: ok,
			handleMediaUpdate: ok,
			handleMediaDelete: ok,
			handleRevisionList: ok,
			handleRevisionGet: ok,
			handleRevisionRestore: ok,
			getPluginRouteMeta: () => null,
			mayNeedInstalledPluginRefresh: () => false,
			refreshPluginState: async () => undefined,
			handlePluginApiRoute: async () => ({ success: true }),
			getMediaProvider: () => undefined,
			getMediaProviderList: () => [],
			collectPageMetadata: async () => [],
			collectPageFragments: async () => [],
			ensureSearchHealthy: async () => undefined,
			ensurePluginStateFresh: async () => undefined,
			getManifest: async () => ({}),
			getSandboxRunner: () => null,
			isSandboxBypassed: () => false,
			syncMarketplacePlugins: async () => undefined,
			syncRegistryPlugins: async () => undefined,
			setPluginStatus: async () => undefined,
		},
		mockGetPublicUrl: getPublicUrl,
	};
});

vi.mock(
	"virtual:emdash/config",
	() => ({
		default: {
			database: { config: DB_CONFIG_MARKER },
			auth: { mode: "none" },
		},
	}),
	{ virtual: true },
);

vi.mock(
	"virtual:emdash/dialect",
	() => ({
		createDialect: vi.fn(),
		createCoalescingDialect: undefined,
		createRequestScopedDb: vi.fn().mockReturnValue(null),
	}),
	{ virtual: true },
);

const buildModule = vi.hoisted(() => ({ devServer: true }));
vi.mock("virtual:emdash/build", () => ({
	get devServer() {
		return buildModule.devServer;
	},
}));
vi.mock("virtual:emdash/build-time", () => ({ buildTime: 0 }));
vi.mock("virtual:emdash/media-providers", () => ({ mediaProviders: [] }), { virtual: true });
vi.mock("virtual:emdash/plugins", () => ({ plugins: [] }), { virtual: true });
vi.mock(
	"virtual:emdash/sandbox-runner",
	() => ({
		createSandboxRunner: null,
		sandboxBypassed: false,
		sandboxEnabled: false,
	}),
	{ virtual: true },
);
vi.mock("virtual:emdash/sandboxed-plugins", () => ({ sandboxedPlugins: [] }), { virtual: true });
vi.mock("virtual:emdash/storage", () => ({ createStorage: null }), { virtual: true });
vi.mock("virtual:emdash/wait-until", () => ({ waitUntil: undefined }), { virtual: true });
vi.mock("virtual:emdash/scheduler", () => ({ createScheduler: null }), { virtual: true });

vi.mock("../../../src/emdash-runtime.js", () => ({
	DB_INIT_DEADLINE_MS: 30_000,
	EmDashRuntime: {
		create: async () => MOCK_RUNTIME,
	},
}));

vi.mock("../../../src/loader.js", () => ({
	getDb: vi.fn(async () => ({
		selectFrom: () => ({
			selectAll: () => ({
				limit: () => ({
					execute: async () => [],
				}),
			}),
		}),
	})),
}));

import { createRequestScopedDb } from "virtual:emdash/dialect";

import { after } from "../../../src/after.js";
import {
	injectBuiltinAuthRoutes,
	injectCoreRoutes,
	injectMcpRoute,
} from "../../../src/astro/integration/routes.js";
import onRequest from "../../../src/astro/middleware.js";
import { markDraftAccess } from "../../../src/astro/middleware/response-headers.js";
import { markAuthCookieSet } from "../../../src/auth/auth-cookie.js";
import { waitForDeferredTasks } from "../../../src/deferred-tasks.js";
import { pluginResponse } from "../../../src/plugin-types.js";
import {
	pluginRouteResponseFromWire,
	pluginRouteResponseToWire,
} from "../../../src/plugins/route-wire.js";

/** Anonymous GET to a public frontend page (the `runAnon` response path). */
function anonymousPublicPageContext() {
	const cookies = {
		get: vi.fn((name: string) => {
			if (name === "astro-session") return undefined;
			return undefined;
		}),
		set: vi.fn(),
		headers: () => [],
	};
	const astroSession = { get: vi.fn(async () => null) };

	return {
		request: new Request("https://example.com/contact"),
		url: new URL("https://example.com/contact"),
		cookies,
		locals: {} as Record<string, unknown>,
		redirect: vi.fn(),
		isPrerendered: false,
		session: astroSession,
	} as Record<string, unknown>;
}

describe("astro middleware baseline security headers (issue #1393)", () => {
	beforeEach(() => {
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
		mockGetPublicUrl.mockClear();
	});

	it("does not overwrite host-set security headers on public routes", async () => {
		const context = anonymousPublicPageContext();
		const hostHeaders = {
			"Permissions-Policy":
				"camera=(), microphone=(), geolocation=(), browsing-topics=(), interest-cohort=()",
			"Referrer-Policy": "no-referrer",
			"X-Content-Type-Options": "nosniff",
		};

		const response = await onRequest(
			context as Parameters<typeof onRequest>[0],
			async () => new Response("ok", { headers: hostHeaders }),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("Permissions-Policy")).toBe(hostHeaders["Permissions-Policy"]);
		expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
	});

	it("still applies EmDash baseline headers when the host sets none", async () => {
		const context = anonymousPublicPageContext();

		const response = await onRequest(
			context as Parameters<typeof onRequest>[0],
			async () => new Response("ok"),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
		expect(response.headers.get("Permissions-Policy")).toBe(
			"camera=(), microphone=(), geolocation=(), payment=()",
		);
	});
});

/**
 * Server-Timing carries per-request query counts and durations, which differ
 * between API requests that otherwise get the same answer.
 */
describe("astro middleware Server-Timing exposure", () => {
	const apiUrl = "https://example.com/_emdash/api/auth/magic-link/send";

	function apiContext() {
		return {
			...anonymousPublicPageContext(),
			request: new Request(apiUrl, { method: "POST" }),
			url: new URL(apiUrl),
		};
	}

	beforeEach(() => {
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("omits Server-Timing on API responses in production", async () => {
		vi.stubEnv("DEV", false);

		const response = await onRequest(
			apiContext() as Parameters<typeof onRequest>[0],
			async () => new Response("{}"),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("Server-Timing")).toBeNull();
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
	});

	it("keeps Server-Timing on API responses in dev", async () => {
		vi.stubEnv("DEV", true);

		const response = await onRequest(
			apiContext() as Parameters<typeof onRequest>[0],
			async () => new Response("{}"),
		);

		expect(response.headers.get("Server-Timing")).toContain("render");
	});

	it("omits Server-Timing on API responses in build output with DEV set", async () => {
		vi.stubEnv("DEV", true);
		buildModule.devServer = false;

		try {
			const response = await onRequest(
				apiContext() as Parameters<typeof onRequest>[0],
				async () => new Response("{}"),
			);

			expect(response.headers.get("Server-Timing")).toBeNull();
		} finally {
			buildModule.devServer = true;
		}
	});

	it("keeps Server-Timing on admin and public pages in production", async () => {
		vi.stubEnv("DEV", false);
		const adminUrl = "https://example.com/_emdash/admin";

		const admin = await onRequest(
			{
				...anonymousPublicPageContext(),
				request: new Request(adminUrl),
				url: new URL(adminUrl),
			} as Parameters<typeof onRequest>[0],
			async () => new Response("ok"),
		);
		const page = await onRequest(
			anonymousPublicPageContext() as Parameters<typeof onRequest>[0],
			async () => new Response("ok"),
		);

		expect(admin.headers.get("Server-Timing")).toContain("render");
		expect(page.headers.get("Server-Timing")).toContain("render");
	});
});

describe("astro middleware host lifetime extender", () => {
	beforeEach(() => {
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
	});

	it.each([
		["a public page", "https://example.com/contact"],
		["an API route", "https://example.com/_emdash/api/auth/magic-link/send"],
	])("hands deferred work on %s to Netlify's waitUntil", async (_label, href) => {
		const netlifyContext = {
			waitUntil: vi.fn(function (this: unknown) {
				expect(this).toBe(netlifyContext);
			}),
		};
		const context = {
			...anonymousPublicPageContext(),
			request: new Request(href),
			url: new URL(href),
			locals: { netlify: { context: netlifyContext } },
		};

		await onRequest(context as Parameters<typeof onRequest>[0], async () => {
			after(() => {});
			return new Response("ok");
		});
		await waitForDeferredTasks();

		expect(netlifyContext.waitUntil).toHaveBeenCalled();
	});

	it("hands deferred work to locals.waitUntil", async () => {
		const waitUntil = vi.fn();
		const context = { ...anonymousPublicPageContext(), locals: { waitUntil } };

		await onRequest(context as Parameters<typeof onRequest>[0], async () => {
			after(() => {});
			return new Response("ok");
		});
		await waitForDeferredTasks();

		expect(waitUntil).toHaveBeenCalled();
	});

	it("finds a locals.waitUntil that the site's middleware sets after EmDash's", async () => {
		const waitUntil = vi.fn();
		const locals: Record<string, unknown> = {};
		const context = { ...anonymousPublicPageContext(), locals };

		await onRequest(context as Parameters<typeof onRequest>[0], async () => {
			locals.waitUntil = waitUntil;
			after(() => {});
			return new Response("ok");
		});
		await waitForDeferredTasks();

		expect(waitUntil).toHaveBeenCalled();
	});
});

function injectedRoutePatterns(): string[] {
	const patterns: string[] = [];
	const collect = ({ pattern }: { pattern: string }) => {
		patterns.push(pattern);
	};
	injectCoreRoutes(collect, { cloudflareDevScheduler: true });
	injectBuiltinAuthRoutes(collect);
	injectMcpRoute(collect);
	return patterns;
}

const ROUTE_PARAM_RE = /\[(\.\.\.)?[^\]]+\]/g;

function concretePath(pattern: string): string {
	return pattern.replace(ROUTE_PARAM_RE, (_param, rest?: string) => (rest ? "a/b" : "x"));
}

/** EmDash responses that keep the framing the site's own responses have. */
const SAME_ORIGIN_FRAMED_PREFIXES = ["/_emdash/api/media/file/"];

const SITE_PAGES = [
	{ path: "/", contentType: "text/html; charset=utf-8" },
	{ path: "/blog/hello-world", contentType: "text/html; charset=utf-8" },
	{ path: "/rss.xml", contentType: "application/rss+xml" },
	{ path: "/sitemap.xml", contentType: "application/xml" },
	{ path: "/sitemap-posts.xml", contentType: "application/xml" },
	{ path: "/robots.txt", contentType: "text/plain" },
	{ path: "/api/data.json", contentType: "application/json" },
];

const SURFACE = [
	...injectedRoutePatterns().map((pattern) => ({
		path: concretePath(pattern),
		contentType: "application/json",
	})),
	...SITE_PAGES,
];

type RequestState =
	| "anonymous"
	| "signed in"
	| "draft access"
	| "site sets a cookie"
	| "EmDash sets an auth cookie";

const REQUEST_STATES: RequestState[] = [
	"anonymous",
	"signed in",
	"draft access",
	"site sets a cookie",
	"EmDash sets an auth cookie",
];

/** Responses whose bytes are the same for every viewer keep their caching when signed in. */
const VIEWER_INDEPENDENT_PREFIXES = ["/_emdash/api/media/file/", "/_emdash/oauth/authorize-guard"];

const ROUTE_CACHE_CONTROL = "public, max-age=60";

function surfaceRequest(path: string, state: RequestState, contentType: string) {
	const url = `https://example.com${path}`;
	const context = {
		...anonymousPublicPageContext(),
		request: new Request(url),
		url: new URL(url),
	} as Record<string, unknown> & { locals: Record<string, unknown> };
	const outgoingCookies = state === "site sets a cookie" ? ["pref=1; Path=/"] : [];
	const cookies = {
		get: vi.fn(() => undefined),
		set: vi.fn(),
		headers: () => outgoingCookies,
	};
	if (state === "EmDash sets an auth cookie") markAuthCookieSet(cookies);
	context.cookies = cookies;
	const next = async () => {
		if (state === "signed in") context.locals.user = { id: "u1", role: 50 };
		if (state === "draft access") markDraftAccess(context.locals);
		return new Response("ok", {
			headers: { "Content-Type": contentType, "Cache-Control": ROUTE_CACHE_CONTROL },
		});
	};
	return onRequest(context as Parameters<typeof onRequest>[0], next);
}

describe("response header baseline over the route surface", () => {
	beforeEach(() => {
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("enumerates EmDash's injected routes", () => {
		expect(SURFACE.length).toBeGreaterThan(100);
		expect(SURFACE.map(({ path }) => path)).toEqual(
			expect.arrayContaining(["/_emdash/admin/a/b", "/_emdash/api/media/file/a/b"]),
		);
	});

	describe.each(SURFACE)("$path", ({ path, contentType }) => {
		const emdashPath = path === "/_emdash" || path.startsWith("/_emdash/");
		const framedBySite =
			!emdashPath || SAME_ORIGIN_FRAMED_PREFIXES.some((prefix) => path.startsWith(prefix));

		it.each(REQUEST_STATES)("%s", async (state) => {
			const response = await surfaceRequest(path, state, contentType);

			expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
			if (framedBySite) {
				expect(response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
				expect(response.headers.get("Content-Security-Policy")).toBeNull();
			} else {
				expect(response.headers.get("X-Frame-Options")).toBe("DENY");
				expect(response.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
			}
			const keepsRouteCaching =
				state === "anonymous" ||
				state === "site sets a cookie" ||
				(state !== "draft access" &&
					state !== "EmDash sets an auth cookie" &&
					VIEWER_INDEPENDENT_PREFIXES.some((prefix) => path.startsWith(prefix)));
			expect(response.headers.get("Cache-Control")).toBe(
				keepsRouteCaching ? ROUTE_CACHE_CONTROL : "private, no-store",
			);
		});
	});
});

describe("astro middleware on plugin route responses", () => {
	beforeEach(() => {
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
	});

	it.each(["GET", "POST"])("keeps the response policy's headers (%s)", async (method) => {
		const href = "https://example.com/_emdash/api/plugins/demo/file";
		const policyResponse = pluginRouteResponseFromWire(
			await pluginRouteResponseToWire(
				pluginResponse({
					headers: { "content-type": "text/plain" },
					body: { kind: "text", value: "ok" },
				}),
				{ requestMethod: method },
			),
			method,
		);

		const response = await onRequest(
			{
				...anonymousPublicPageContext(),
				request: new Request(href, { method }),
				url: new URL(href),
			} as Parameters<typeof onRequest>[0],
			async () => policyResponse,
		);

		const policyCsp = "sandbox; default-src 'none'";
		const baselineFraming = "frame-ancestors 'none'";
		expect(response.headers.get("Content-Security-Policy")).toBe(
			`${policyCsp}; ${baselineFraming}`,
		);
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
		expect(await response.text()).toBe("ok");
	});
});
