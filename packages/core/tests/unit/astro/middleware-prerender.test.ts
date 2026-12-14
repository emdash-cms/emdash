import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

// vi.mock factories are hoisted above normal `const` declarations; use
// vi.hoisted so the marker object is available both to the mock factory and
// to assertions below.
const { DB_CONFIG_MARKER, DB_DESCRIPTOR_MARKER, mockGetLastContentWriteAt } = vi.hoisted(() => {
	const config = { binding: "DB", session: "auto" };
	return {
		DB_CONFIG_MARKER: config,
		DB_DESCRIPTOR_MARKER: {
			config,
			needsLastContentWriteAt: undefined as boolean | undefined,
		},
		mockGetLastContentWriteAt: vi.fn(async () => 123_456),
	};
});

const {
	MOCK_RUNTIME,
	mockGetPluginRouteMeta,
	defaultGetPluginRouteMeta,
	mockRefreshInstalledPluginRoute,
	mockMayNeedInstalledPluginRefresh,
	mockHandleMediaUpload,
	mockHandlePluginApiRoute,
	mockGetPublicUrl,
	mockGetRuntimePluginSettingsSchema,
	mockRunPluginActivateLifecycle,
	mockRunPluginInstallLifecycle,
	mockRunPluginUninstallLifecycle,
} = vi.hoisted(() => {
	const publicPluginResult = { success: true, data: { ok: true } };
	const ok = async () => ({ success: true });
	const getPublicUrl = vi.fn((key: string) => `https://media.example.com/${key}`);
	const defaultRouteMeta = (pluginId: string, path: string) => {
		if (pluginId !== "emdash-forms") return null;
		if (path === "/definition") return { public: true, methods: ["POST"] as const };
		if (path === "/catalog") return { public: true, methods: ["GET"] as const };
		if (path === "/private") return { public: false };
		return null;
	};
	const getPluginRouteMeta = vi.fn(defaultRouteMeta);
	const handlePluginApiRoute = vi.fn(async (_pluginId: string, method: string, _path: string) => {
		if (method === "GET") return { success: true, data: { catalog: ["public"] } };
		return publicPluginResult;
	});
	const handleMediaUpload = vi.fn(ok);
	const refreshInstalledPluginRoute = vi.fn(async (_pluginId: string) => undefined);
	const mayNeedInstalledPluginRefresh = vi.fn((_pluginId: string) => true);
	const runPluginInstallLifecycle = vi.fn(async () => undefined);
	const runPluginActivateLifecycle = vi.fn(async () => undefined);
	const runPluginUninstallLifecycle = vi.fn(async () => undefined);
	const getRuntimePluginSettingsSchema = vi.fn(() => ({ apiKey: { type: "secret" } }));
	return {
		MOCK_RUNTIME: {
			storage: { getPublicUrl },
			db: {},
			hooks: {},
			email: null,
			configuredPlugins: [],
			handleContentList: ok,
			handleContentGet: ok,
			handleContentAuthors: ok,
			handleContentCreate: ok,
			handleContentUpdate: ok,
			handleContentDelete: ok,
			handleContentListTrashed: ok,
			handleContentRestore: ok,
			handleContentPermanentDelete: ok,
			handleContentCountTrashed: ok,
			handleContentGetIncludingTrashed: ok,
			handleContentGetForWrite: ok,
			handleContentGetById: ok,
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
			handleMediaUpload,
			handleMediaCreate: ok,
			handleMediaRegisterUpload: ok,
			handleMediaUpdate: ok,
			handleMediaDelete: ok,
			handleRevisionList: ok,
			handleRevisionEditors: ok,
			handleRevisionGet: ok,
			handleRevisionRestore: ok,
			getPluginRouteMeta,
			getPluginEditorExtension: () => null,
			getPluginEditorDraftSchema: async () => null,
			handlePluginApiRoute,
			getPluginMcpTools: async () => [],
			getEnabledPluginMcpTools: vi.fn(async (): Promise<Array<{ pluginId: string }>> => []),
			serializePluginMcpConsent: () => "[]",
			handlePluginMcpTool: ok,
			handlePluginMcpDenied: async () => undefined,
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
			refreshInstalledPluginRoute,
			mayNeedInstalledPluginRefresh,
			runPluginInstallLifecycle,
			runPluginActivateLifecycle,
			runPluginUninstallLifecycle,
			getRuntimePluginSettingsSchema,
			setPluginStatus: async () => undefined,
		},
		mockGetPluginRouteMeta: getPluginRouteMeta,
		defaultGetPluginRouteMeta: defaultRouteMeta,
		mockHandleMediaUpload: handleMediaUpload,
		mockHandlePluginApiRoute: handlePluginApiRoute,
		mockGetPublicUrl: getPublicUrl,
		mockGetRuntimePluginSettingsSchema: getRuntimePluginSettingsSchema,
		mockRefreshInstalledPluginRoute: refreshInstalledPluginRoute,
		mockMayNeedInstalledPluginRefresh: mayNeedInstalledPluginRefresh,
		mockRunPluginActivateLifecycle: runPluginActivateLifecycle,
		mockRunPluginInstallLifecycle: runPluginInstallLifecycle,
		mockRunPluginUninstallLifecycle: runPluginUninstallLifecycle,
	};
});

const mockCreateRuntime = vi.hoisted(() => vi.fn());

vi.mock(
	"virtual:emdash/config",
	() => ({
		default: {
			database: DB_DESCRIPTOR_MARKER,
			auth: { mode: "none" },
		},
	}),
	{ virtual: true },
);

vi.mock(
	"virtual:emdash/dialect",
	() => ({
		createDialect: vi.fn(),
		createRequestScopedDb: vi.fn().mockReturnValue(null),
		// Absent on non-batching backends; the runtime falls back to the singleton.
		createCoalescingDialect: undefined,
	}),
	{ virtual: true },
);

const buildModule = vi.hoisted(() => ({ devServer: true }));
vi.mock("virtual:emdash/build", () => ({
	get devServer() {
		return buildModule.devServer;
	},
}));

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
		create: mockCreateRuntime,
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

vi.mock("../../../src/object-cache/index.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../src/object-cache/index.js")>()),
	getLastContentWriteAt: mockGetLastContentWriteAt,
}));

import { createRequestScopedDb } from "virtual:emdash/dialect";

import onRequest from "../../../src/astro/middleware.js";
import { GET as getPluginRoute } from "../../../src/astro/routes/api/plugins/[pluginId]/[...path].js";
import { GET as getAuthorizationServer } from "../../../src/astro/routes/api/well-known/oauth-authorization-server.js";
import { GET as getProtectedResource } from "../../../src/astro/routes/api/well-known/oauth-protected-resource.js";
import { EmDashConfigurationError } from "../../../src/config/errors.js";
import { getDb } from "../../../src/loader.js";
import { getRequestContext } from "../../../src/request-context.js";
import { EmDashStorageError } from "../../../src/storage/types.js";

/** Reset the globalThis-backed singletons between tests. */
const SETUP_VERIFIED_KEY = Symbol.for("emdash:setup-verified");
const RUNTIME_HOLDER_KEY = Symbol.for("emdash:runtime-holder");
function resetSetupVerified() {
	delete (globalThis as Record<symbol, unknown>)[SETUP_VERIFIED_KEY];
	delete (globalThis as Record<symbol, unknown>)[RUNTIME_HOLDER_KEY];
}

beforeEach(() => {
	resetSetupVerified();
	mockCreateRuntime.mockReset().mockResolvedValue(MOCK_RUNTIME);
	mockGetRuntimePluginSettingsSchema.mockClear();
	mockGetPluginRouteMeta.mockReset().mockImplementation(defaultGetPluginRouteMeta);
	mockRefreshInstalledPluginRoute.mockReset().mockResolvedValue(undefined);
	mockMayNeedInstalledPluginRefresh.mockReset().mockReturnValue(true);
	mockHandleMediaUpload.mockClear();
	mockRunPluginActivateLifecycle.mockClear();
	mockRunPluginInstallLifecycle.mockClear();
	mockRunPluginUninstallLifecycle.mockClear();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

/** A getDb stub whose migrations-probe query throws `error`. */
function getDbThatFailsProbe(error: Error) {
	return {
		selectFrom: () => ({
			selectAll: () => ({
				limit: () => ({
					execute: async () => {
						throw error;
					},
				}),
			}),
		}),
	};
}

interface RequestContextOptions {
	url?: string;
	method?: string;
	headers?: HeadersInit;
	cookieValues?: Record<string, string>;
	sessionUser?: unknown;
	locals?: Record<string, unknown>;
}

function createRequestContext({
	url = "https://example.com/contact",
	method = "GET",
	headers,
	cookieValues = {},
	sessionUser = null,
	locals = {},
}: RequestContextOptions = {}) {
	const cookies = {
		get: vi.fn((name: string) =>
			cookieValues[name] === undefined ? undefined : { value: cookieValues[name] },
		),
		set: vi.fn(),
		headers: () => [],
	};
	const sessionGet = vi.fn(async () => sessionUser);
	const astroSession = { get: sessionGet };
	const parsedUrl = new URL(url);

	return {
		context: {
			request: new Request(parsedUrl, { method, headers }),
			url: parsedUrl,
			cookies,
			locals,
			redirect: vi.fn(),
			isPrerendered: false,
			session: astroSession,
		} as Record<string, unknown>,
		cookies,
		sessionGet,
	};
}

function createAnonymousPublicPageContext(locals: Record<string, unknown> = {}) {
	return createRequestContext({ locals });
}

describe("astro middleware runtime initialization errors", () => {
	it.each([
		[
			"D1",
			new EmDashConfigurationError(
				'D1 binding "SITE_DB" not found in environment. Check your wrangler.jsonc configuration.',
				"BINDING_NOT_FOUND",
			),
		],
		[
			"R2",
			new EmDashStorageError(
				'R2 binding "SITE_MEDIA" not found. Make sure the binding is defined in wrangler.jsonc.',
				"BINDING_NOT_FOUND",
			),
		],
	])("returns the %s configuration failure from an EmDash API route", async (_kind, error) => {
		mockCreateRuntime.mockRejectedValue(error);
		const { context } = createRequestContext({
			url: "https://example.com/_emdash/api/dashboard",
		});
		const next = vi.fn(async () =>
			Response.json(
				{ success: false, error: { code: "NOT_CONFIGURED", message: "EmDash is not initialized" } },
				{ status: 500 },
			),
		);

		const response = await onRequest(context as Parameters<typeof onRequest>[0], next);

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({
			success: false,
			error: { code: "BINDING_NOT_FOUND", message: error.message },
		});
		expect(next).not.toHaveBeenCalled();
	});

	it("does not expose an arbitrary runtime initialization error", async () => {
		mockCreateRuntime.mockRejectedValue(new Error("database password leaked here"));
		const { context } = createRequestContext({
			url: "https://example.com/_emdash/api/dashboard",
		});
		const next = vi.fn(async () =>
			Response.json(
				{ success: false, error: { code: "NOT_CONFIGURED", message: "EmDash is not initialized" } },
				{ status: 500 },
			),
		);

		const response = await onRequest(context as Parameters<typeof onRequest>[0], next);

		expect(await response.json()).toEqual({
			success: false,
			error: { code: "NOT_CONFIGURED", message: "EmDash is not initialized" },
		});
		expect(next).toHaveBeenCalledTimes(1);
	});
});

describe("astro middleware prerendered routes", () => {
	beforeEach(() => {
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
		mockGetPluginRouteMeta.mockClear();
		mockHandlePluginApiRoute.mockClear();
		mockGetPublicUrl.mockClear();
	});

	it("does not access context.session on prerendered public runtime routes", async () => {
		const cookies = {
			get: vi.fn(() => undefined),
		};
		const locals: Record<string, unknown> = {};

		const context: Record<string, unknown> = {
			request: new Request("https://example.com/robots.txt"),
			url: new URL("https://example.com/robots.txt"),
			cookies,
			locals,
			redirect: vi.fn(),
			isPrerendered: true,
		};

		Object.defineProperty(context, "session", {
			get() {
				throw new Error("context.session should not be accessed during prerender");
			},
		});

		const response = await onRequest(
			context as Parameters<typeof onRequest>[0],
			async () => new Response("ok"),
		);

		expect(response.status).toBe(200);
		const emdash = locals.emdash as Record<string, unknown>;
		expect(typeof emdash.handlePluginApiRoute).toBe("function");
		expect(typeof emdash.getPluginEditorExtension).toBe("function");
		expect(typeof emdash.getPluginEditorDraftSchema).toBe("function");
		expect(typeof emdash.handlePublicPluginApiRoute).toBe("function");
		// Regression for #1462: the author filter route reads
		// `locals.emdash.handleContentAuthors`; it must be wired onto the
		// runtime helpers object or every `/authors` request 500s.
		expect(typeof emdash.handleContentAuthors).toBe("function");
	});

	it.each(["/field-notes", "/field-notes/"])(
		"initializes the runtime for public SEO routes under base %s",
		async (base) => {
			vi.stubEnv("BASE_URL", base);
			for (const path of [
				"/sitemap.xml",
				"/sitemap-post.xml",
				"/sitemap-post-2.xml",
				"/robots.txt",
			]) {
				resetSetupVerified();
				mockCreateRuntime.mockClear();
				const { context } = createRequestContext({ url: `https://example.com/field-notes${path}` });
				await onRequest(context as Parameters<typeof onRequest>[0], async () => {
					expect((context.locals.emdash as Record<string, unknown>)?.db).toBe(MOCK_RUNTIME.db);
					return new Response("ok");
				});
				expect(mockCreateRuntime).toHaveBeenCalledOnce();
			}
		},
	);

	it.each([
		"/field-notes-other/sitemap.xml",
		"/field-notes/article",
		"/field-notes/sitemap-Post.xml",
	])("keeps anonymous requests to %s on the fast path", async (path) => {
		vi.stubEnv("BASE_URL", "/field-notes");
		const { context } = createRequestContext({ url: `https://example.com${path}` });
		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));
		expect((context.locals.emdash as Record<string, unknown>)?.db).toBeUndefined();
	});

	it.each(["/sitemap-post.xml", "/sitemap-post-2.xml", `/sitemap-${"a".repeat(63)}.xml`])(
		"initializes the runtime for collection sitemap %s",
		async (path) => {
			const locals: Record<string, unknown> = {};
			const context = {
				request: new Request(`https://example.com${path}`),
				url: new URL(`https://example.com${path}`),
				cookies: { get: vi.fn(() => undefined) },
				locals,
				redirect: vi.fn(),
				isPrerendered: true,
			};

			await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

			expect(typeof (locals.emdash as Record<string, unknown>)?.handlePluginApiRoute).toBe(
				"function",
			);
		},
	);

	it.each([
		"/sitemap-0.xml",
		"/sitemap-Post.xml",
		"/sitemap-a.b.xml",
		"/sitemap-.xml",
		"/sitemap-post-1.xml",
		`/sitemap-${"a".repeat(64)}.xml`,
	])("skips runtime setup for %s, which no collection can have", async (path) => {
		const locals: Record<string, unknown> = {};
		const context = {
			request: new Request(`https://example.com${path}`),
			url: new URL(`https://example.com${path}`),
			cookies: { get: vi.fn(() => undefined) },
			locals,
			redirect: vi.fn(),
			isPrerendered: true,
		};

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		expect(
			(locals.emdash as Record<string, unknown> | undefined)?.handlePluginApiRoute,
		).toBeUndefined();
	});

	it.each(["/", "/robots.txt"])("does not read credentials when prerendering %s", async (path) => {
		const cookies = {
			get: vi.fn(() => undefined),
		};
		const request = new Request(`https://example.com${path}`);
		const headersGet = vi.spyOn(request.headers, "get");
		const redirect = vi.fn(
			(location: string) => new Response(null, { status: 302, headers: { Location: location } }),
		);

		const context: Record<string, unknown> = {
			request,
			url: new URL(request.url),
			cookies,
			locals: {},
			redirect,
			isPrerendered: true,
		};

		Object.defineProperty(context, "session", {
			get() {
				throw new Error("context.session should not be accessed during prerender");
			},
		});

		const response = await onRequest(
			context as Parameters<typeof onRequest>[0],
			async () => new Response("ok"),
		);

		expect(response.status).toBe(200);
		expect(redirect).not.toHaveBeenCalled();
		expect(cookies.get).not.toHaveBeenCalled();
		expect(headersGet).not.toHaveBeenCalled();
	});
});

describe("astro middleware anonymous session reads", () => {
	beforeEach(() => {
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
		mockGetPluginRouteMeta.mockClear();
		mockHandlePluginApiRoute.mockClear();
		mockGetPublicUrl.mockClear();
	});

	it("does not read the Astro session when no astro-session cookie is present", async () => {
		// Regression test for #733: on Cloudflare Workers the Astro session
		// backend is KV, so calling session.get() on every anonymous public
		// request produces a flood of KV read misses. The middleware must
		// skip the session lookup entirely when no astro-session cookie is set.
		const cookies = {
			get: vi.fn((name: string) => {
				if (name === "astro-session") return undefined;
				return undefined;
			}),
			set: vi.fn(),
			headers: () => [],
		};
		const sessionGet = vi.fn(async () => null);
		const astroSession = { get: sessionGet };

		const context: Record<string, unknown> = {
			request: new Request("https://example.com/"),
			url: new URL("https://example.com/"),
			cookies,
			locals: {},
			redirect: vi.fn(),
			isPrerendered: false,
			session: astroSession,
		};

		const response = await onRequest(
			context as Parameters<typeof onRequest>[0],
			async () => new Response("ok"),
		);

		expect(response.status).toBe(200);
		expect(sessionGet).not.toHaveBeenCalled();
	});

	it.each([
		["/.well-known/oauth-protected-resource", getProtectedResource],
		["/.well-known/oauth-protected-resource/_emdash/api/mcp", getProtectedResource],
		["/.well-known/oauth-authorization-server/_emdash", getAuthorizationServer],
	] as const)("advertises plugin scopes on anonymous discovery at %s", async (path, handler) => {
		MOCK_RUNTIME.getEnabledPluginMcpTools.mockResolvedValueOnce([{ pluginId: "calendar" }]);
		const { context } = createRequestContext({ url: `https://example.com${path}` });
		const response = await onRequest(context as Parameters<typeof onRequest>[0], () =>
			handler(context as Parameters<typeof handler>[0]),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			scopes_supported: expect.arrayContaining(["mcp:tools:calendar"]),
		});
	});

	it("exposes only restricted public runtime helpers to anonymous public pages", async () => {
		const locals: Record<string, unknown> = {};
		const { context, sessionGet } = createAnonymousPublicPageContext(locals);

		const response = await onRequest(
			context as Parameters<typeof onRequest>[0],
			async () => new Response("ok"),
		);

		expect(response.status).toBe(200);
		expect(sessionGet).not.toHaveBeenCalled();
		const emdash = locals.emdash as Record<string, unknown>;
		expect(typeof emdash.handlePublicPluginApiRoute).toBe("function");
		expect(typeof emdash.getEnabledPluginMcpTools).toBe("function");
		expect("getPluginMcpTools" in emdash).toBe(false);
		expect("handlePluginMcpTool" in emdash).toBe(false);
		expect(typeof emdash.collectPageMetadata).toBe("function");
		expect(typeof emdash.collectPageFragments).toBe("function");
		expect(typeof emdash.getPublicMediaUrl).toBe("function");
		expect((emdash.getPublicMediaUrl as (key: string) => string)("01ABC.jpg")).toBe(
			"https://media.example.com/01ABC.jpg",
		);
		expect(mockGetPublicUrl).toHaveBeenCalledWith("01ABC.jpg");
		expect("handlePluginApiRoute" in emdash).toBe(false);
		expect("getPluginRouteMeta" in emdash).toBe(false);
		expect(typeof emdash.getPublicPluginRouteMeta).toBe("function");
		expect("handleContentList" in emdash).toBe(false);
		expect("db" in emdash).toBe(false);
		expect("config" in emdash).toBe(false);
	});

	it("exposes public metadata and dispatches an anonymous public GET", async () => {
		const locals: Record<string, unknown> = {};
		const { context } = createAnonymousPublicPageContext(locals);

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		const emdash = locals.emdash as Record<string, unknown>;
		const getPublicPluginRouteMeta = emdash.getPublicPluginRouteMeta as (
			pluginId: string,
			path: string,
		) => unknown;
		expect(getPublicPluginRouteMeta("emdash-forms", "/catalog")).toEqual({
			public: true,
			methods: ["GET"],
		});

		await expect(
			(
				emdash.handlePublicPluginApiRoute as (
					pluginId: string,
					method: string,
					path: string,
					request: Request,
				) => Promise<unknown>
			)(
				"emdash-forms",
				"GET",
				"/catalog",
				new Request("https://example.com/_emdash/api/plugins/emdash-forms/catalog", {
					method: "GET",
				}),
			),
		).resolves.toEqual({ success: true, data: { catalog: ["public"] } });

		expect(mockGetPluginRouteMeta).toHaveBeenCalledWith("emdash-forms", "/catalog");
		expect(mockHandlePluginApiRoute).toHaveBeenCalledWith(
			"emdash-forms",
			"GET",
			"/catalog",
			expect.any(Request),
		);
	});

	type RouteMeta = { public: boolean; methods?: readonly string[] };

	async function requestPluginRoute(
		initialMeta: RouteMeta | null,
		refreshedMeta: RouteMeta | null,
	) {
		let routeMeta = initialMeta;
		mockGetPluginRouteMeta.mockImplementation(() => routeMeta);
		mockRefreshInstalledPluginRoute.mockImplementation(async (pluginId: string) => {
			expect(pluginId).toBe("learnomy");
			routeMeta = refreshedMeta;
		});

		await onRequest(
			createAnonymousPublicPageContext().context as Parameters<typeof onRequest>[0],
			async () => new Response("page"),
		);
		expect(mockCreateRuntime).toHaveBeenCalledOnce();

		const { context } = createRequestContext({
			url: "https://example.com/_emdash/api/plugins/learnomy/health",
		});
		const next = vi.fn(async () =>
			getPluginRoute({
				params: { pluginId: "learnomy", path: "health" },
				request: context.request,
				locals: context.locals,
			} as never),
		);
		const response = await onRequest(context as Parameters<typeof onRequest>[0], next);
		return { response, next };
	}

	it("dispatches a newly installed route after refreshing a warm runtime", async () => {
		const { response, next } = await requestPluginRoute(null, {
			public: true,
			methods: ["GET"],
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ success: true, data: { catalog: ["public"] } });
		expect(next).toHaveBeenCalledOnce();
		expect(mockRefreshInstalledPluginRoute).toHaveBeenCalledWith("learnomy");
	});

	it("rejects an anonymous request after a route becomes private", async () => {
		const { response, next } = await requestPluginRoute(
			{ public: true, methods: ["GET"] },
			{ public: false },
		);
		expect(response.status).toBe(401);
		expect(next).toHaveBeenCalledOnce();
		expect(mockRefreshInstalledPluginRoute).toHaveBeenCalledWith("learnomy");
		expect(mockHandlePluginApiRoute).not.toHaveBeenCalled();
	});

	it("returns 404 after uninstalling a route", async () => {
		const { response, next } = await requestPluginRoute({ public: true, methods: ["GET"] }, null);
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			success: false,
			error: { code: "NOT_FOUND", message: "Plugin route not found" },
		});
		expect(next).toHaveBeenCalledOnce();
		expect(mockRefreshInstalledPluginRoute).toHaveBeenCalledWith("learnomy");
	});

	it("fails closed when plugin route refresh errors and retries later", async () => {
		const warm = createAnonymousPublicPageContext();
		await onRequest(
			warm.context as Parameters<typeof onRequest>[0],
			async () => new Response("page"),
		);
		const { context } = createRequestContext({
			url: "https://example.com/_emdash/api/plugins/learnomy/health",
		});
		const next = vi.fn(async () =>
			getPluginRoute({
				params: { pluginId: "learnomy", path: "health" },
				request: context.request,
				locals: context.locals,
			} as never),
		);
		mockRefreshInstalledPluginRoute.mockRejectedValueOnce(new Error("temporary refresh failure"));
		const failed = await onRequest(context as Parameters<typeof onRequest>[0], next);
		expect(failed.status).toBe(503);
		expect(next).not.toHaveBeenCalled();

		mockGetPluginRouteMeta.mockReturnValue({ public: true, methods: ["GET"] });
		const retried = await onRequest(context as Parameters<typeof onRequest>[0], next);
		expect(retried.status).toBe(200);
		expect(next).toHaveBeenCalledOnce();
	});

	it.each([
		["an anonymous page", () => createRequestContext({ url: "https://example.com/" })],
		[
			"a media API route",
			() => createRequestContext({ url: "https://example.com/_emdash/api/media" }),
		],
		[
			"a content API route",
			() => createRequestContext({ url: "https://example.com/_emdash/api/content/posts" }),
		],
	] as const)("does not sync plugins for %s", async (_name, makeContext) => {
		const { context } = makeContext();
		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		expect(mockRefreshInstalledPluginRoute).not.toHaveBeenCalled();
	});

	it("hides private and unknown metadata and does not dispatch them anonymously", async () => {
		const locals: Record<string, unknown> = {};
		const { context } = createAnonymousPublicPageContext(locals);

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		const emdash = locals.emdash as Record<string, unknown>;
		const getPublicPluginRouteMeta = emdash.getPublicPluginRouteMeta as (
			pluginId: string,
			path: string,
		) => unknown;
		expect(getPublicPluginRouteMeta("emdash-forms", "/private")).toBeNull();
		expect(getPublicPluginRouteMeta("emdash-forms", "/missing")).toBeNull();

		await expect(
			(
				emdash.handlePublicPluginApiRoute as (
					pluginId: string,
					method: string,
					path: string,
					request: Request,
				) => Promise<unknown>
			)(
				"emdash-forms",
				"POST",
				"/private",
				new Request("https://example.com/_emdash/api/plugins/emdash-forms/private"),
			),
		).resolves.toEqual({
			success: false,
			error: { code: "NOT_FOUND", message: "Plugin route not found" },
		});

		expect(mockGetPluginRouteMeta).toHaveBeenCalledWith("emdash-forms", "/private");
		expect(mockHandlePluginApiRoute).not.toHaveBeenCalled();
	});

	it("rechecks public access at dispatch after metadata was inspected", async () => {
		const locals: Record<string, unknown> = {};
		const { context } = createAnonymousPublicPageContext(locals);

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		const emdash = locals.emdash as Record<string, unknown>;
		const getPublicPluginRouteMeta = emdash.getPublicPluginRouteMeta as (
			pluginId: string,
			path: string,
		) => unknown;
		expect(getPublicPluginRouteMeta("emdash-forms", "/catalog")).toMatchObject({ public: true });
		mockGetPluginRouteMeta.mockReturnValueOnce({ public: false });
		await expect(
			(
				emdash.handlePublicPluginApiRoute as (
					pluginId: string,
					method: string,
					path: string,
					request: Request,
				) => Promise<unknown>
			)(
				"emdash-forms",
				"GET",
				"/catalog",
				new Request("https://example.com/_emdash/api/plugins/emdash-forms/catalog", {
					method: "GET",
				}),
			),
		).resolves.toEqual({
			success: false,
			error: { code: "NOT_FOUND", message: "Plugin route not found" },
		});
		expect(mockHandlePluginApiRoute).not.toHaveBeenCalled();
	});

	it("keeps private route metadata available through authenticated locals", async () => {
		const locals: Record<string, unknown> = {};
		const { context } = createRequestContext({
			url: "https://example.com/",
			cookieValues: { "astro-session": "session-id" },
			sessionUser: { id: "admin-id" },
			locals,
		});
		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));
		const emdash = locals.emdash as Record<string, unknown>;
		const getPluginRouteMeta = emdash.getPluginRouteMeta as (
			pluginId: string,
			path: string,
		) => unknown;
		const getPublicPluginRouteMeta = emdash.getPublicPluginRouteMeta as (
			pluginId: string,
			path: string,
		) => unknown;
		expect(getPluginRouteMeta("emdash-forms", "/private")).toEqual({ public: false });
		expect(getPublicPluginRouteMeta("emdash-forms", "/private")).toBeNull();
		expect(getPublicPluginRouteMeta("emdash-forms", "/catalog")).toEqual({
			public: true,
			methods: ["GET"],
		});
	});

	it("reads the Astro session when an astro-session cookie is present", async () => {
		const cookies = {
			get: vi.fn((name: string) => {
				if (name === "astro-session") return { value: "abc123" };
				return undefined;
			}),
			set: vi.fn(),
			headers: () => [],
		};
		const sessionGet = vi.fn(async () => null);
		const astroSession = { get: sessionGet };

		const context: Record<string, unknown> = {
			request: new Request("https://example.com/", {
				headers: { cookie: "astro-session=abc123" },
			}),
			url: new URL("https://example.com/"),
			cookies,
			locals: {},
			redirect: vi.fn(),
			isPrerendered: false,
			session: astroSession,
		};

		const response = await onRequest(
			context as Parameters<typeof onRequest>[0],
			async () => new Response("ok"),
		);

		expect(response.status).toBe(200);
		expect(sessionGet).toHaveBeenCalledWith("user");
	});

	it("exposes plugin install lifecycle through authenticated locals", async () => {
		const locals: Record<string, unknown> = {};
		const { context } = createRequestContext({
			url: "https://example.com/_emdash/api/admin/plugins/registry/install",
			method: "POST",
			cookieValues: { "astro-session": "session-id" },
			sessionUser: { id: "admin-id" },
			locals,
		});

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		const emdash = locals.emdash as Record<string, unknown>;
		expect(typeof emdash.runPluginInstallLifecycle).toBe("function");
		expect(typeof emdash.runPluginActivateLifecycle).toBe("function");
		expect(typeof emdash.runPluginUninstallLifecycle).toBe("function");
		expect(typeof emdash.getRuntimePluginSettingsSchema).toBe("function");
		await (emdash.runPluginInstallLifecycle as (pluginId: string) => Promise<void>)("gallery");
		await (emdash.runPluginActivateLifecycle as (pluginId: string) => Promise<void>)("gallery");
		await (
			emdash.runPluginUninstallLifecycle as (pluginId: string, deleteData: boolean) => Promise<void>
		)("gallery", true);
		expect(
			(emdash.getRuntimePluginSettingsSchema as (pluginId: string) => Record<string, unknown>)(
				"gallery",
			),
		).toEqual({ apiKey: { type: "secret" } });
		expect(mockRunPluginInstallLifecycle).toHaveBeenCalledWith("gallery");
		expect(mockRunPluginActivateLifecycle).toHaveBeenCalledWith("gallery");
		expect(mockRunPluginUninstallLifecycle).toHaveBeenCalledWith("gallery", true);
		expect(mockGetRuntimePluginSettingsSchema).toHaveBeenCalledWith("gallery");
	});

	it("exposes media upload through authenticated locals", async () => {
		const locals: Record<string, unknown> = {};
		const { context } = createRequestContext({
			url: "https://example.com/_emdash/api/media",
			method: "POST",
			cookieValues: { "astro-session": "session-id" },
			sessionUser: { id: "admin-id" },
			locals,
		});

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		const emdash = locals.emdash as Record<string, unknown>;
		const input = { filename: "photo.jpg", base64: "cGhvdG8=" };
		await (emdash.handleMediaUpload as (value: typeof input) => Promise<{ success: boolean }>)(
			input,
		);
		expect(mockHandleMediaUpload).toHaveBeenCalledWith(input);
	});

	it("gives anonymous page renders the storage public media URL resolver", async () => {
		const { context } = createAnonymousPublicPageContext();

		let resolved: string | undefined;
		await onRequest(context as Parameters<typeof onRequest>[0], async () => {
			resolved = getRequestContext()?.publicMediaUrl?.("01ABC.jpg");
			return new Response("ok");
		});

		expect(resolved).toBe("https://media.example.com/01ABC.jpg");
	});

	it("gives authenticated page renders the storage public media URL resolver", async () => {
		const { context } = createRequestContext({
			url: "https://example.com/",
			cookieValues: { "astro-session": "session-id" },
			sessionUser: { id: "admin-id" },
		});

		let resolved: string | undefined;
		await onRequest(context as Parameters<typeof onRequest>[0], async () => {
			resolved = getRequestContext()?.publicMediaUrl?.("01ABC.jpg");
			return new Response("ok");
		});

		expect(resolved).toBe("https://media.example.com/01ABC.jpg");
	});
});

describe("astro middleware request-scoped db", () => {
	beforeEach(() => {
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
		mockGetLastContentWriteAt.mockClear();
		DB_DESCRIPTOR_MARKER.needsLastContentWriteAt = undefined;
		mockGetPluginRouteMeta.mockClear();
		mockHandlePluginApiRoute.mockClear();
		mockGetPublicUrl.mockClear();
	});

	it.each([
		["/.well-known/oauth-protected-resource", getProtectedResource],
		["/.well-known/oauth-protected-resource/", getProtectedResource],
		["/.well-known/oauth-protected-resource/_emdash/api/mcp", getProtectedResource],
		["/.well-known/oauth-protected-resource/_emdash/api/mcp/", getProtectedResource],
		["/.well-known/oauth-authorization-server/_emdash", getAuthorizationServer],
		["/.well-known/oauth-authorization-server/_emdash/", getAuthorizationServer],
		["/.well-known/%6Fauth-protected-resource", getProtectedResource],
		["/.well-known/%6Fauth-authorization-server/_emdash", getAuthorizationServer],
	] as const)("uses a primary request database for discovery at %s", async (path, handler) => {
		DB_DESCRIPTOR_MARKER.needsLastContentWriteAt = true;
		for (const authenticated of [false, true]) {
			const scopedDb = { _marker: "discovery-primary" };
			vi.mocked(createRequestScopedDb)
				.mockClear()
				.mockReturnValue({
					db: scopedDb as never,
					commit: vi.fn(),
				});
			let dbSeenByRegistry: unknown;
			MOCK_RUNTIME.getEnabledPluginMcpTools.mockImplementationOnce(async () => {
				dbSeenByRegistry = getRequestContext()?.db;
				return [{ pluginId: "calendar" }];
			});
			const { context } = createRequestContext({
				url: `https://example.com${path}`,
				cookieValues: authenticated ? { "astro-session": "session-id" } : {},
				sessionUser: authenticated ? { id: "user-id" } : null,
			});
			if (path.includes("%6F")) context.routePattern = path.replaceAll("%6F", "o");
			const response = await onRequest(context as Parameters<typeof onRequest>[0], () =>
				handler(context as Parameters<typeof handler>[0]),
			);
			expect(response.status).toBe(200);
			expect(dbSeenByRegistry).toBe(scopedDb);
			expect(response.headers.get("Cache-Control")).toBe("private, no-store");
			expect(vi.mocked(createRequestScopedDb).mock.calls[0]?.[0]).toMatchObject({
				requirePrimary: true,
				canUseCachedBinding: false,
				isWrite: false,
			});
		}
		expect(mockGetLastContentWriteAt).not.toHaveBeenCalled();
	});

	it.each([
		"/.well-known/oauth-protected-resource",
		"/.well-known/oauth-protected-resource/",
		"/.well-known/oauth-authorization-server/_emdash",
		"/.well-known/oauth-authorization-server/_emdash/",
		"/.well-known/%6Fauth-protected-resource",
		"/.well-known/%6Fauth-authorization-server/_emdash",
	])("only exposes discovery timings in astro dev at %s", async (path) => {
		for (const authenticated of [false, true]) {
			for (const mode of ["production", "dev", "build with DEV set"] as const) {
				vi.stubEnv("DEV", mode !== "production");
				buildModule.devServer = mode !== "build with DEV set";
				try {
					const { context } = createRequestContext({
						url: `https://example.com${path}`,
						cookieValues: authenticated ? { "astro-session": "session-id" } : {},
						sessionUser: authenticated ? { id: "user-id" } : null,
					});
					if (path.includes("%6F")) context.routePattern = path.replaceAll("%6F", "o");
					const response = await onRequest(
						context as Parameters<typeof onRequest>[0],
						async () => new Response("{}", { headers: { "Server-Timing": "db.count;dur=1" } }),
					);
					expect(response.status).toBe(200);
					if (mode === "dev") {
						expect(response.headers.get("Server-Timing")).toContain("render");
					} else {
						expect(response.headers.get("Server-Timing")).toBeNull();
					}
				} finally {
					buildModule.devServer = true;
				}
			}
		}
	});

	it("does not read the content-write marker when the adapter does not request it", async () => {
		const { context } = createAnonymousPublicPageContext();

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		expect(mockGetLastContentWriteAt).not.toHaveBeenCalled();
		expect(vi.mocked(createRequestScopedDb).mock.calls[0]?.[0].lastContentWriteAt).toBeUndefined();
	});

	it.each([
		["anonymous public GETs", () => createRequestContext()],
		["anonymous public HEADs", () => createRequestContext({ method: "HEAD" })],
		[
			"anonymous public runtime reads",
			() => createRequestContext({ url: "https://example.com/robots.txt" }),
		],
	] as const)("passes the content-write marker for %s", async (_name, makeContext) => {
		DB_DESCRIPTOR_MARKER.needsLastContentWriteAt = true;
		const { context } = makeContext();

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		expect(mockGetLastContentWriteAt).toHaveBeenCalledTimes(1);
		expect(vi.mocked(createRequestScopedDb).mock.calls[0]?.[0]).toMatchObject({
			canUseCachedBinding: true,
			lastContentWriteAt: 123_456,
		});
	});

	it.each([
		["anonymous public writes", () => createRequestContext({ method: "POST" })],
		[
			"authenticated public reads",
			() =>
				createRequestContext({
					cookieValues: { "astro-session": "session-id" },
					sessionUser: { id: "user-id" },
				}),
		],
		[
			"Bearer-authenticated public reads",
			() => createRequestContext({ headers: { authorization: "Bearer ec_pat_example" } }),
		],
		[
			"internal API reads",
			() => createRequestContext({ url: "https://example.com/_emdash/api/setup/status" }),
		],
		[
			"edit-mode reads",
			() => createRequestContext({ cookieValues: { "emdash-edit-mode": "true" } }),
		],
		[
			"preview reads",
			() => createRequestContext({ url: "https://example.com/contact?_preview=token" }),
		],
		["playground reads", () => createRequestContext({ locals: { __playgroundDb: {} } })],
	] as const)("does not fetch the content-write marker for %s", async (_name, makeContext) => {
		DB_DESCRIPTOR_MARKER.needsLastContentWriteAt = true;
		const { context } = makeContext();

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		expect(mockGetLastContentWriteAt).not.toHaveBeenCalled();
		expect(vi.mocked(createRequestScopedDb).mock.calls[0]?.[0]).toMatchObject({
			canUseCachedBinding: false,
			lastContentWriteAt: undefined,
		});
	});

	it("refreshes plugin routes inside the request-owned database scope", async () => {
		const commit = vi.fn();
		const scopedDb = { _marker: "plugin-request" };
		vi.mocked(createRequestScopedDb).mockReturnValue({ db: scopedDb as never, commit });
		let refreshDb: unknown;
		mockRefreshInstalledPluginRoute.mockImplementation(async () => {
			refreshDb = getRequestContext()?.db;
		});
		const { context } = createRequestContext({
			url: "https://example.com/_emdash/api/plugins/learnomy/health",
		});
		await onRequest(context as Parameters<typeof onRequest>[0], async () => {
			expect(getRequestContext()?.db).toBe(scopedDb);
			return new Response("route");
		});
		expect(refreshDb).toBe(scopedDb);
		expect(vi.mocked(createRequestScopedDb).mock.calls[0]?.[0]).toMatchObject({
			canUseCachedBinding: false,
		});
		expect(commit).toHaveBeenCalledOnce();
	});

	it("keeps configured plugin GETs replica-eligible without refreshing installed state", async () => {
		mockMayNeedInstalledPluginRefresh.mockReturnValue(false);
		const { context } = createRequestContext({
			url: "https://example.com/_emdash/api/plugins/emdash-forms/catalog",
		});
		const response = await onRequest(context as Parameters<typeof onRequest>[0], () =>
			getPluginRoute({
				params: { pluginId: "emdash-forms", path: "catalog" },
				request: context.request,
				locals: context.locals,
			} as never),
		);
		expect(response.status).toBe(200);
		expect(mockMayNeedInstalledPluginRefresh).toHaveBeenCalledWith("emdash-forms");
		expect(mockRefreshInstalledPluginRoute).not.toHaveBeenCalled();
	});

	it("asks the adapter for a scoped db on anonymous public pages and exposes it via ALS", async () => {
		const commit = vi.fn();
		const scopedDb = { _marker: "scoped" };
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: scopedDb as never,
			commit,
		});

		const cookies = {
			get: vi.fn(() => undefined),
			set: vi.fn(),
			headers: () => [],
		};
		const astroSession = {
			get: vi.fn(async () => null),
		};

		const context: Record<string, unknown> = {
			request: new Request("https://example.com/"),
			url: new URL("https://example.com/"),
			cookies,
			locals: {},
			redirect: vi.fn(),
			isPrerendered: false,
			session: astroSession,
		};

		let dbSeenByNext: unknown;
		const response = await onRequest(context as Parameters<typeof onRequest>[0], async () => {
			dbSeenByNext = getRequestContext()?.db;
			return new Response("ok");
		});

		expect(response.status).toBe(200);
		expect(createRequestScopedDb).toHaveBeenCalledTimes(1);
		const opts = vi.mocked(createRequestScopedDb).mock.calls[0]?.[0];
		// Opts shape matches the RequestScopedDbOpts contract declared in
		// virtual-modules.d.ts. The `config` field name must match exactly —
		// it's what the D1 adapter reads; a rename silently breaks D1 sessions.
		expect(opts).toMatchObject({
			config: DB_CONFIG_MARKER,
			isAuthenticated: false,
			isWrite: false,
			cookies,
		});
		expect(dbSeenByNext).toBe(scopedDb);
		expect(commit).toHaveBeenCalledTimes(1);
		// ALS must be fully torn down after the middleware returns; otherwise
		// a refactor to enterWith() could silently leak request state into
		// other async work on the same worker.
		expect(getRequestContext()).toBeUndefined();
	});

	it("keeps the public media URL resolver in the scoped db context", async () => {
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: { _marker: "scoped" } as never,
			commit: vi.fn(),
		});
		const { context } = createAnonymousPublicPageContext();

		let resolved: string | undefined;
		await onRequest(context as Parameters<typeof onRequest>[0], async () => {
			resolved = getRequestContext()?.publicMediaUrl?.("01ABC.jpg");
			return new Response("ok");
		});

		expect(resolved).toBe("https://media.example.com/01ABC.jpg");
	});

	it("marks an API-token (Bearer) request as authenticated even without a session cookie", async () => {
		// API tokens (ec_pat_*) and OAuth tokens (ec_oat_*) authenticate via the
		// Authorization header, not the astro-session cookie, so sessionUser is
		// null. They still expect read-your-writes, so the adapter must see
		// isAuthenticated: true (keeps them on the primary/uncached connection,
		// not a replica or the Hyperdrive query cache). These hit /_emdash/api/*,
		// which is the main scoped path (the anonymous fast path is public-only).
		const commit = vi.fn();
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: { _marker: "scoped" } as never,
			commit,
		});

		const cookies = { get: vi.fn(() => undefined), set: vi.fn(), headers: () => [] };
		const astroSession = { get: vi.fn(async () => null) };

		const context: Record<string, unknown> = {
			request: new Request("https://example.com/_emdash/api/content/posts", {
				headers: { authorization: "Bearer ec_pat_example" },
			}),
			url: new URL("https://example.com/_emdash/api/content/posts"),
			cookies,
			locals: {},
			redirect: vi.fn(),
			isPrerendered: false,
			session: astroSession,
		};

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		const opts = vi.mocked(createRequestScopedDb).mock.calls[0]?.[0];
		expect(opts).toMatchObject({
			config: DB_CONFIG_MARKER,
			isAuthenticated: true,
			isWrite: false,
		});
		expect(mockGetLastContentWriteAt).not.toHaveBeenCalled();
	});

	it("reports a Bearer request as ended authenticated only once the token was verified", async () => {
		// The header alone is a routing hint; endedAuthenticated must reflect
		// whether the auth middleware resolved the caller.
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: { _marker: "scoped" } as never,
			commit: vi.fn(),
		});

		const run = async (url: string, next: (locals: Record<string, unknown>) => void) => {
			const locals: Record<string, unknown> = {};
			const context: Record<string, unknown> = {
				request: new Request(url, {
					method: "POST",
					headers: { authorization: "Bearer x" },
				}),
				url: new URL(url),
				cookies: { get: vi.fn(() => undefined), set: vi.fn(), headers: () => [] },
				locals,
				redirect: vi.fn(),
				isPrerendered: false,
				session: { get: vi.fn(async () => null) },
			};
			await onRequest(context as Parameters<typeof onRequest>[0], async () => {
				next(locals);
				return new Response("ok");
			});
			return vi.mocked(createRequestScopedDb).mock.lastCall?.[0];
		};

		const unverified = await run(
			"https://example.com/_emdash/api/auth/magic-link/verify",
			() => {},
		);
		expect(unverified?.isAuthenticated).toBe(true);
		expect(unverified?.endedAuthenticated?.()).toBe(false);

		// The anonymous fast path for public pages takes the same flag.
		const publicPage = await run("https://example.com/", () => {});
		expect(publicPage?.endedAuthenticated?.()).toBe(false);

		const verified = await run("https://example.com/_emdash/api/content/posts", (locals) => {
			locals.user = { id: "user_1" };
		});
		expect(verified?.endedAuthenticated?.()).toBe(true);
	});

	it("forces isWrite true for POST requests on public pages", async () => {
		const commit = vi.fn();
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: { _marker: "scoped" } as never,
			commit,
		});

		const cookies = { get: vi.fn(() => undefined), set: vi.fn(), headers: () => [] };
		const astroSession = { get: vi.fn(async () => null) };

		const context: Record<string, unknown> = {
			request: new Request("https://example.com/", { method: "POST" }),
			url: new URL("https://example.com/"),
			cookies,
			locals: {},
			redirect: vi.fn(),
			isPrerendered: false,
			session: astroSession,
		};

		await onRequest(context as Parameters<typeof onRequest>[0], async () => new Response("ok"));

		const opts = vi.mocked(createRequestScopedDb).mock.calls[0]?.[0];
		expect(opts).toMatchObject({
			config: DB_CONFIG_MARKER,
			isAuthenticated: false,
			isWrite: true,
		});
	});
});

describe("astro middleware setup probe", () => {
	beforeEach(() => {
		// The "setup verified" flag is a globalThis singleton that latches once a
		// probe (or runtime init) succeeds. Reset it so each test exercises a
		// fresh probe.
		resetSetupVerified();
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
		vi.mocked(getDb).mockReset();
	});

	/** Anonymous GET to a public frontend page (e.g. a category page). */
	function anonymousCategoryPageContext() {
		const cookies = {
			get: vi.fn((name: string) => {
				if (name === "astro-session") return undefined;
				return undefined;
			}),
			set: vi.fn(),
			headers: () => [],
		};
		const redirect = vi.fn(
			(location: string) => new Response(null, { status: 302, headers: { Location: location } }),
		);
		return {
			context: {
				request: new Request("https://example.com/category/news"),
				url: new URL("https://example.com/category/news"),
				cookies,
				locals: {} as Record<string, unknown>,
				redirect,
				isPrerendered: false,
				session: { get: vi.fn(async () => null) },
			} as Record<string, unknown>,
			redirect,
		};
	}

	it("migrates and renders a public page when the migrations table is genuinely missing", async () => {
		// Fresh, un-migrated database: the probe query reports a missing table.
		vi.mocked(getDb).mockResolvedValue(
			getDbThatFailsProbe(new Error("no such table: _emdash_migrations")) as never,
		);

		const { context, redirect } = anonymousCategoryPageContext();
		const next = vi.fn(async () => new Response("page"));

		const response = await onRequest(context as Parameters<typeof onRequest>[0], next);

		expect(redirect).not.toHaveBeenCalled();
		expect(mockCreateRuntime).toHaveBeenCalledTimes(1);
		expect(next).toHaveBeenCalledTimes(1);
		expect(response.status).toBe(200);
	});

	it("answers with an uncached 503 when an un-migrated database cannot be initialized", async () => {
		vi.mocked(getDb).mockResolvedValue(
			getDbThatFailsProbe(new Error("no such table: _emdash_migrations")) as never,
		);
		mockCreateRuntime.mockRejectedValue(new Error("migration 001 failed"));

		const { context, redirect } = anonymousCategoryPageContext();
		const next = vi.fn(async () => new Response("page"));

		const response = await onRequest(context as Parameters<typeof onRequest>[0], next);

		expect(redirect).not.toHaveBeenCalled();
		expect(next).not.toHaveBeenCalled();
		expect(response.status).toBe(503);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(await response.text()).toContain('href="/_emdash/admin/setup"');
	});

	it("does NOT redirect to setup on a transient DB error (regression)", async () => {
		// A set-up site whose probe hits a transient failure (D1 connection
		// loss, replica unavailable, timeout, locked SQLite) must keep serving
		// the page — never bounce real visitors to the setup wizard.
		vi.mocked(getDb).mockResolvedValue(
			getDbThatFailsProbe(new Error("D1_ERROR: Network connection lost")) as never,
		);

		const { context, redirect } = anonymousCategoryPageContext();
		const next = vi.fn(async () => new Response("page"));

		const response = await onRequest(context as Parameters<typeof onRequest>[0], next);

		expect(redirect).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledTimes(1);
		expect(response.status).toBe(200);
	});

	it("starts runtime init without waiting for the probe", async () => {
		let releaseProbe = () => {};
		const probeHeld = new Promise<void>((resolve) => {
			releaseProbe = resolve;
		});
		vi.mocked(getDb).mockResolvedValue({
			selectFrom: () => ({
				selectAll: () => ({
					limit: () => ({
						execute: async () => {
							await probeHeld;
							return [];
						},
					}),
				}),
			}),
		} as never);

		const { context } = anonymousCategoryPageContext();
		const pending = onRequest(
			context as Parameters<typeof onRequest>[0],
			async () => new Response("page"),
		);
		await vi.waitFor(() => expect(mockCreateRuntime).toHaveBeenCalledTimes(1));

		releaseProbe();
		expect((await pending).status).toBe(200);
		expect(typeof (context.locals as Record<string, unknown>).emdash).toBe("object");
	});

	it("does not wait for runtime init after the probe failed to reach the database", async () => {
		vi.mocked(getDb).mockResolvedValue(
			getDbThatFailsProbe(new Error("D1_ERROR: Network connection lost")) as never,
		);
		let releaseInit = () => {};
		mockCreateRuntime.mockReturnValue(
			new Promise((resolve) => {
				releaseInit = () => resolve(MOCK_RUNTIME);
			}),
		);

		const { context } = anonymousCategoryPageContext();
		const next = vi.fn(async () => new Response("page"));

		const response = await onRequest(context as Parameters<typeof onRequest>[0], next);

		try {
			expect((context.locals as Record<string, unknown>).emdash).toBeUndefined();
			expect(next).toHaveBeenCalledTimes(1);
			expect(response.status).toBe(200);
		} finally {
			releaseInit();
		}
	});

	it("still uses an already-running runtime when the probe fails", async () => {
		vi.mocked(getDb).mockResolvedValueOnce({
			selectFrom: () => ({
				selectAll: () => ({ limit: () => ({ execute: async () => [] }) }),
			}),
		} as never);
		const first = anonymousCategoryPageContext();
		await onRequest(first.context as Parameters<typeof onRequest>[0], async () => new Response());
		delete (globalThis as Record<symbol, unknown>)[SETUP_VERIFIED_KEY];
		vi.mocked(getDb).mockResolvedValue(
			getDbThatFailsProbe(new Error("D1_ERROR: Network connection lost")) as never,
		);

		const second = anonymousCategoryPageContext();
		await onRequest(second.context as Parameters<typeof onRequest>[0], async () => new Response());

		expect(mockCreateRuntime).toHaveBeenCalledTimes(1);
		expect(typeof (second.context.locals as Record<string, unknown>).emdash).toBe("object");
	});

	it("serves the next request from the runtime a failed-probe request started", async () => {
		vi.mocked(getDb).mockResolvedValueOnce(
			getDbThatFailsProbe(new Error("D1_ERROR: Network connection lost")) as never,
		);
		const first = anonymousCategoryPageContext();
		await onRequest(first.context as Parameters<typeof onRequest>[0], async () => new Response());

		vi.mocked(getDb).mockResolvedValue({
			selectFrom: () => ({
				selectAll: () => ({ limit: () => ({ execute: async () => [] }) }),
			}),
		} as never);
		const second = anonymousCategoryPageContext();
		await onRequest(second.context as Parameters<typeof onRequest>[0], async () => new Response());

		expect(mockCreateRuntime).toHaveBeenCalledTimes(1);
		expect(typeof (second.context.locals as Record<string, unknown>).emdash).toBe("object");
	});

	it("does NOT redirect to setup during prerender even when migrations are missing (regression)", async () => {
		// A prerendered route is built to static HTML. If the setup probe ran at
		// build time it would see CI's legitimately-empty database, report a
		// missing migrations table, and bake context.redirect("/_emdash/admin/setup")
		// into every prerendered page -- shipping that redirect to production. The
		// probe must be skipped entirely when prerendering.
		vi.mocked(getDb).mockResolvedValue(
			getDbThatFailsProbe(new Error("no such table: _emdash_migrations")) as never,
		);

		const { context, redirect } = anonymousCategoryPageContext();
		context.isPrerendered = true;
		const next = vi.fn(async () => new Response("page"));

		const response = await onRequest(context as Parameters<typeof onRequest>[0], next);

		expect(redirect).not.toHaveBeenCalled();
		expect(getDb).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledTimes(1);
		expect(response.status).toBe(200);
	});
});
