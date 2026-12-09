import { describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

const { MOCK_RUNTIME } = vi.hoisted(() => ({
	MOCK_RUNTIME: {
		storage: { getPublicUrl: (key: string) => `https://media.example.com/${key}` },
		db: {},
		hooks: {},
		email: null,
		configuredPlugins: [],
		getPluginRouteMeta: () => null,
		handlePluginApiRoute: async () => ({ success: true }),
		getMediaProvider: () => undefined,
		getMediaProviderList: () => [],
		collectPageMetadata: async () => [],
		collectPageFragments: async () => [],
		ensureSearchHealthy: async () => undefined,
		getManifest: async () => ({}),
		getSandboxRunner: () => null,
		isSandboxBypassed: () => false,
		syncMarketplacePlugins: async () => undefined,
		syncRegistryPlugins: async () => undefined,
		setPluginStatus: async () => undefined,
	},
}));

vi.mock(
	"virtual:emdash/config",
	() => ({
		default: {
			database: { config: { binding: "DB" } },
			auth: { mode: "none" },
			sessionCookieName: "__Host-astro-session",
			sessionCookieCarryOver: { from: "astro-session" },
		},
	}),
	{ virtual: true },
);
vi.mock(
	"virtual:emdash/dialect",
	() => ({ createDialect: vi.fn(), createRequestScopedDb: vi.fn().mockReturnValue(null) }),
	{ virtual: true },
);
vi.mock("virtual:emdash/build", () => ({ buildTime: 0, devServer: false }));
vi.mock("virtual:emdash/media-providers", () => ({ mediaProviders: [] }), { virtual: true });
vi.mock("virtual:emdash/plugins", () => ({ plugins: [] }), { virtual: true });
vi.mock(
	"virtual:emdash/sandbox-runner",
	() => ({ createSandboxRunner: null, sandboxBypassed: false, sandboxEnabled: false }),
	{ virtual: true },
);
vi.mock("virtual:emdash/sandboxed-plugins", () => ({ sandboxedPlugins: [] }), { virtual: true });
vi.mock("virtual:emdash/storage", () => ({ createStorage: null }), { virtual: true });
vi.mock("virtual:emdash/wait-until", () => ({ waitUntil: undefined }), { virtual: true });
vi.mock("virtual:emdash/scheduler", () => ({ createScheduler: null }), { virtual: true });

vi.mock("../../../src/emdash-runtime.js", () => ({
	DB_INIT_DEADLINE_MS: 30_000,
	EmDashRuntime: { create: async () => MOCK_RUNTIME },
}));

vi.mock("../../../src/loader.js", () => ({
	getDb: vi.fn(async () => ({
		selectFrom: () => ({
			selectAll: () => ({ limit: () => ({ execute: async () => [] }) }),
		}),
	})),
}));

import onRequest from "../../../src/astro/middleware.js";
import {
	cookieHeader,
	createAstroCookies,
	createAstroSession,
	parseSetCookies,
} from "../../utils/astro-cookies.js";

describe("session cookie carried over to its __Host- name", () => {
	it("keeps a browser holding only the old session cookie signed in", async () => {
		const storage = new Map<string, string>();
		const before = await createAstroSession({
			cookies: await createAstroCookies(new Request("https://example.com/")),
			storage,
		});
		before.set("user", { id: "admin-id" });
		await before.persist();
		const sessionId = before.sessionID!;

		const request = new Request("https://example.com/", {
			headers: { cookie: cookieHeader({ "astro-session": sessionId }) },
		});
		const cookies = await createAstroCookies(request);
		const session = await createAstroSession({
			cookies,
			cookie: { name: "__Host-astro-session", secure: true },
			storage,
		});
		const context = {
			request,
			url: new URL(request.url),
			cookies,
			locals: {},
			redirect: vi.fn(),
			isPrerendered: false,
			session,
		};

		let renderedFor: unknown;
		await onRequest(context as never, async () => {
			renderedFor = await session.get("user");
			return new Response("ok");
		});

		expect(renderedFor).toEqual({ id: "admin-id" });
		const set = parseSetCookies(cookies.headers());
		expect(set.get("__Host-astro-session")?.value).toBe(sessionId);
		expect(set.get("__Host-astro-session")?.attributes).toMatchObject({
			path: "/",
			secure: true,
			httponly: true,
		});
		expect(set.get("astro-session")?.attributes.expires).toBeDefined();
	});

	it("keeps a page out of the route cache when it moves a stale session cookie", async () => {
		const request = new Request("https://example.com/", {
			headers: {
				cookie: cookieHeader({ "astro-session": "6fa459ea-ee8a-4ca4-894e-db77e160355e" }),
			},
		});
		const cookies = await createAstroCookies(request);
		const session = await createAstroSession({
			cookies,
			cookie: { name: "__Host-astro-session", secure: true },
			storage: new Map(),
		});
		const cache = { enabled: true, options: {}, set: vi.fn() };

		await onRequest(
			{
				request,
				url: new URL(request.url),
				cookies,
				locals: {},
				redirect: vi.fn(),
				isPrerendered: false,
				session,
				cache,
			} as never,
			async () => new Response("ok"),
		);

		expect(parseSetCookies(cookies.headers()).has("__Host-astro-session")).toBe(true);
		expect(cache.set).toHaveBeenLastCalledWith(false);
	});
});
