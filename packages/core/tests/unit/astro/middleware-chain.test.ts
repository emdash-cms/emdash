/**
 * The outer EmDash middleware, the auth middleware and the request-context
 * middleware run together, so the response baseline sees `locals.user` and
 * draft access exactly as the inner middleware leaves them.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));
vi.mock("virtual:emdash/auth", () => ({ authenticate: vi.fn() }));

const { MOCK_RUNTIME, USERS } = vi.hoisted(() => ({
	MOCK_RUNTIME: new Proxy(
		{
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
		} as Record<string | symbol, unknown>,
		{
			get: (target, key) =>
				key in target || typeof key === "symbol" || key === "then"
					? target[key]
					: async () => ({ success: true, data: {} }),
		},
	),
	USERS: new Map([["editor-id", { id: "editor-id", role: 40, disabled: false }]]),
}));

vi.mock(
	"virtual:emdash/config",
	() => ({
		default: {
			database: { config: { binding: "DB" } },
			sessionCookieName: "__Host-astro-session",
			sessionCookieCarryOver: { from: "astro-session" },
			toolbar: false,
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

vi.mock("@emdash-cms/auth/adapters/kysely", () => ({
	createKyselyAdapter: () => ({
		getUserById: async (id: string) => USERS.get(id) ?? null,
		getUserByEmail: async () => null,
	}),
}));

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

import outerMiddleware from "../../../src/astro/middleware.js";
import { onRequest as authMiddleware } from "../../../src/astro/middleware/auth.js";
import { onRequest as requestContextMiddleware } from "../../../src/astro/middleware/request-context.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import { configureIndexNow } from "../../../src/seo/indexnow-runtime.js";
import { cookieHeader, createAstroCookies, createAstroSession } from "../../utils/astro-cookies.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const ROUTE_CACHE_CONTROL = "public, max-age=60";

interface ChainRequest {
	path: string;
	cookies?: Record<string, string>;
	/** Session cookie name the browser holds a signed-in session under. */
	signedInUnder?: string;
	render?: (context: { cookies: { set(name: string, value: string): void } }) => void;
	contentType?: string;
}

async function runChain({ path, cookies = {}, signedInUnder, render, contentType }: ChainRequest) {
	const storage = new Map<string, string>();
	const held = { ...cookies };
	if (signedInUnder) {
		const before = await createAstroSession({
			cookies: await createAstroCookies(new Request("https://example.com/")),
			storage,
		});
		before.set("user", { id: "editor-id" });
		await before.persist();
		held[signedInUnder] = before.sessionID!;
	}

	const request = new Request(`https://example.com${path}`, {
		headers: Object.keys(held).length ? { cookie: cookieHeader(held) } : {},
	});
	const jar = await createAstroCookies(request);
	const session = await createAstroSession({
		cookies: jar,
		cookie: { name: "__Host-astro-session", secure: true },
		storage,
	});
	const context = {
		request,
		url: new URL(request.url),
		cookies: jar,
		locals: {} as Record<string, unknown>,
		redirect: vi.fn(),
		isPrerendered: false,
		session,
		routePattern: path,
	};

	const render$ = async () => {
		render?.(context);
		return new Response("<p>ok</p>", {
			headers: {
				"Content-Type": contentType ?? "text/html; charset=utf-8",
				"Cache-Control": ROUTE_CACHE_CONTROL,
			},
		});
	};
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the parts of an Astro context the middleware reads
	const ctx = context as never;
	const response = (await outerMiddleware(ctx, () =>
		authMiddleware(ctx, () => requestContextMiddleware(ctx, render$)),
	)) as Response;
	return { response, user: context.locals.user, setCookies: [...jar.headers()] };
}

describe("composed middleware chain", () => {
	it("keeps an anonymous page's own caching", async () => {
		const { response, user } = await runChain({ path: "/blog/hello" });

		expect(user).toBeUndefined();
		expect(response.headers.get("Cache-Control")).toBe(ROUTE_CACHE_CONTROL);
	});

	it("sends a signed-in page private, no-store", async () => {
		const { response, user } = await runChain({
			path: "/blog/hello",
			signedInUnder: "__Host-astro-session",
		});

		expect(user).toMatchObject({ id: "editor-id" });
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it("sends an edit-mode feed private, no-store", async () => {
		const { response } = await runChain({
			path: "/rss.xml",
			contentType: "application/rss+xml",
			signedInUnder: "__Host-astro-session",
			cookies: { "emdash-edit-mode": "true" },
		});

		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it("signs in a browser holding only the old session cookie and keeps the page private", async () => {
		const { response, user, setCookies } = await runChain({
			path: "/blog/hello",
			signedInUnder: "astro-session",
		});

		expect(user).toMatchObject({ id: "editor-id" });
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(setCookies.filter((c) => c.startsWith("__Host-astro-session="))).toHaveLength(1);
		expect(setCookies.some((c) => c.startsWith("astro-session="))).toBe(false);
	});

	it("sends a media file private, no-store when it carries the session over", async () => {
		const { response, setCookies } = await runChain({
			path: "/_emdash/api/media/file/01ABC.png",
			contentType: "image/png",
			signedInUnder: "astro-session",
		});

		expect(setCookies.filter((c) => c.startsWith("__Host-astro-session="))).toHaveLength(1);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it("keeps a media file's caching for a signed-in request that sets no cookie", async () => {
		const { response, setCookies } = await runChain({
			path: "/_emdash/api/media/file/01ABC.png",
			contentType: "image/png",
			signedInUnder: "__Host-astro-session",
		});

		expect(setCookies).toEqual([]);
		expect(response.headers.get("Cache-Control")).toBe(ROUTE_CACHE_CONTROL);
	});

	it("keeps the consent page's versioned script cacheable for a signed-in request", async () => {
		const { response, user } = await runChain({
			path: "/_emdash/oauth/authorize-guard",
			contentType: "text/javascript; charset=utf-8",
			signedInUnder: "__Host-astro-session",
		});

		expect(user).toMatchObject({ id: "editor-id" });
		expect(response.headers.get("Cache-Control")).toBe(ROUTE_CACHE_CONTROL);
	});

	it("keeps an anonymous page's caching when the site sets its own cookie", async () => {
		const { response, user } = await runChain({
			path: "/blog/hello",
			render: ({ cookies }) => cookies.set("ab-bucket", "b"),
		});

		expect(user).toBeUndefined();
		expect(response.headers.get("Cache-Control")).toBe(ROUTE_CACHE_CONTROL);
	});
});

it("serves only the active IndexNow key at the host root and lets other text files through", async () => {
	const db = await setupTestDatabase();
	const original = MOCK_RUNTIME.db;
	try {
		MOCK_RUNTIME.db = db;
		const options = new OptionsRepository(db);
		await options.set("site:url", "https://example.com");
		await configureIndexNow(db, "enable");
		const config = await options.get<{ key: string }>("site:indexnow");
		const path = "/" + config?.key + ".txt";
		const { response } = await runChain({ path });
		expect(response.headers.get("Content-Type")).toContain("text/plain");
		expect(await response.text()).toBe(config?.key);
		await configureIndexNow(db, "rotate");
		expect(await (await runChain({ path })).response.text()).toBe("<p>ok</p>");
		expect(await (await runChain({ path: "/notes.txt" })).response.text()).toBe("<p>ok</p>");
	} finally {
		MOCK_RUNTIME.db = original;
		await teardownTestDatabase(db);
	}
});
