import type { AstroIntegration } from "astro";
import { memoryCache } from "astro/config";
import { describe, expect, it, vi } from "vitest";

import { emdash } from "../../../../src/astro/integration/index.js";
import { RESOLVED_VIRTUAL_CONFIG_ID } from "../../../../src/astro/integration/virtual-modules.js";

function hook(
	integration: AstroIntegration,
	name: "astro:config:setup" | "astro:config:done" | "astro:routes:resolved",
) {
	const handler = integration.hooks[name];
	if (typeof handler !== "function") throw new Error(`Missing ${name} hook`);
	return handler;
}

interface ResolvedRouteFixture {
	origin: string;
	type?: string;
	isPrerendered?: boolean;
	entrypoint: string;
	pattern: string;
}

async function routeCacheProviderFor(
	cacheConfig: Record<string, unknown>,
	resolvedRoutes?: ResolvedRouteFixture[],
	options?: {
		command?: "dev" | "build" | "preview" | "sync";
		routesBeforeConfigDone?: boolean;
	},
) {
	const integration = emdash({});
	const root = new URL("file:///tmp/emdash-route-cache-provider/");
	const logger = { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() };
	const updateConfig = vi.fn();
	const setupConfig = {
		root,
		srcDir: new URL("src/", root),
		security: {},
		trailingSlash: "ignore",
		integrations: [{ name: "@astrojs/react", hooks: {} }],
	};

	await hook(
		integration,
		"astro:config:setup",
	)({
		command: options?.command ?? "build",
		config: setupConfig,
		logger,
		injectRoute: vi.fn(),
		addMiddleware: vi.fn(),
		updateConfig,
	} as never);

	// A later integration can still set the provider before the config is final.
	const finalConfig = { ...setupConfig, ...cacheConfig };
	if (options?.routesBeforeConfigDone && resolvedRoutes) {
		await hook(integration, "astro:routes:resolved")({ routes: resolvedRoutes, logger } as never);
	}
	await hook(integration, "astro:config:done")({ config: finalConfig, logger } as never);
	if (!options?.routesBeforeConfigDone && resolvedRoutes) {
		await hook(integration, "astro:routes:resolved")({ routes: resolvedRoutes, logger } as never);
	}

	const plugins = updateConfig.mock.calls.flatMap(([update]) => update?.vite?.plugins ?? []);
	const virtualModules = plugins.find(
		(plugin: { name?: string }) => plugin?.name === "emdash-virtual-modules",
	) as { load: (id: string) => string } | undefined;
	if (!virtualModules) throw new Error("Missing EmDash virtual modules plugin");

	const source = virtualModules.load(RESOLVED_VIRTUAL_CONFIG_ID);
	return JSON.parse(source.replace(/^export default /, "").replace(/;$/, "")) as {
		routeCacheProvider?: string;
		serverIslandRoute?: string;
	};
}

describe("route cache provider in the config virtual module", () => {
	it("names memoryCache() from the final Astro config", async () => {
		expect(
			(await routeCacheProviderFor({ cache: { provider: memoryCache() } })).routeCacheProvider,
		).toBe("memory");
	});

	it("names memoryCache() from Astro 6 experimental.cache", async () => {
		expect(
			(await routeCacheProviderFor({ experimental: { cache: { provider: memoryCache() } } }))
				.routeCacheProvider,
		).toBe("memory");
	});

	it("is absent without a cache provider", async () => {
		expect((await routeCacheProviderFor({})).routeCacheProvider).toBeUndefined();
	});

	it("records Astro's resolved internal server island route pattern in build and dev hook orders", async () => {
		const adapter = { name: "@astrojs/node", hooks: {} };
		const routes: ResolvedRouteFixture[] = [
			{ origin: "project", type: "page", entrypoint: "src/pages/index.astro", pattern: "/" },
			{
				origin: "internal",
				type: "page",
				entrypoint: "_server-islands.astro",
				pattern: "/islands/[name]",
			},
		];
		expect(
			(await routeCacheProviderFor({ adapter }, routes, { command: "dev" })).serverIslandRoute,
		).toBe("/islands/[name]");
		expect(
			(
				await routeCacheProviderFor({ adapter }, routes, {
					command: "build",
					routesBeforeConfigDone: true,
				})
			).serverIslandRoute,
		).toBe("/islands/[name]");
	});

	it("omits serverIslandRoute when Astro did not inject an internal server island route or when shadowed by an endpoint", async () => {
		const adapter = { name: "@astrojs/node", hooks: {} };
		expect(
			(
				await routeCacheProviderFor(
					{ adapter },
					[{ origin: "project", type: "page", entrypoint: "src/pages/index.astro", pattern: "/" }],
					{ command: "dev" },
				)
			).serverIslandRoute,
		).toBeUndefined();
		expect(
			(
				await routeCacheProviderFor(
					{ adapter },
					[{ origin: "project", type: "page", entrypoint: "src/pages/index.astro", pattern: "/" }],
					{ command: "build", routesBeforeConfigDone: true },
				)
			).serverIslandRoute,
		).toBeUndefined();
		const collidingRoutes: ResolvedRouteFixture[] = [
			{
				origin: "project",
				type: "endpoint",
				isPrerendered: false,
				entrypoint: "src/pages/_server-islands/[name].ts",
				pattern: "/_server-islands/[name]",
			},
			{
				origin: "internal",
				type: "page",
				isPrerendered: false,
				entrypoint: "_server-islands.astro",
				pattern: "/_server-islands/[name]",
			},
		];
		expect(
			(
				await routeCacheProviderFor({ adapter }, collidingRoutes, {
					command: "build",
					routesBeforeConfigDone: true,
				})
			).serverIslandRoute,
		).toBeUndefined();
		// In dev, `_server-islands.astro` sorts before `src/pages/...`, so the island route still wins.
		expect(
			(await routeCacheProviderFor({ adapter }, collidingRoutes, { command: "dev" }))
				.serverIslandRoute,
		).toBe("/_server-islands/[name]");
		// A prerendered dynamic endpoint falls back to the non-prerendered server island route at runtime.
		const prerenderedEndpointRoutes: ResolvedRouteFixture[] = [
			{
				origin: "project",
				type: "endpoint",
				isPrerendered: true,
				entrypoint: "src/pages/_server-islands/[name].ts",
				pattern: "/_server-islands/[name]",
			},
			{
				origin: "internal",
				type: "page",
				isPrerendered: false,
				entrypoint: "_server-islands.astro",
				pattern: "/_server-islands/[name]",
			},
		];
		expect(
			(
				await routeCacheProviderFor({ adapter }, prerenderedEndpointRoutes, {
					command: "build",
					routesBeforeConfigDone: true,
				})
			).serverIslandRoute,
		).toBe("/_server-islands/[name]");
		expect(
			(await routeCacheProviderFor({ adapter }, prerenderedEndpointRoutes, { command: "dev" }))
				.serverIslandRoute,
		).toBe("/_server-islands/[name]");
		expect(
			(
				await routeCacheProviderFor({}, [
					{
						origin: "internal",
						type: "page",
						entrypoint: "_server-islands.astro",
						pattern: "/_server-islands/[name]",
					},
				])
			).serverIslandRoute,
		).toBeUndefined();
		expect((await routeCacheProviderFor({})).serverIslandRoute).toBeUndefined();
	});

	it("falls back to serverIslands.routePrefix or the default route when an adapter or dev command is active", async () => {
		expect(
			(
				await routeCacheProviderFor({
					adapter: { name: "@astrojs/node", hooks: {} },
					serverIslands: { routePrefix: "/islands/" },
				})
			).serverIslandRoute,
		).toBe("/islands/[name]");
		expect(
			(await routeCacheProviderFor({ adapter: { name: "@astrojs/node", hooks: {} } }))
				.serverIslandRoute,
		).toBe("/_server-islands/[name]");
		expect((await routeCacheProviderFor({}, undefined, { command: "dev" })).serverIslandRoute).toBe(
			"/_server-islands/[name]",
		);
	});

	it("resets serverIslandRoute state when astro:config:setup runs again on dev restart", async () => {
		const integration = emdash({});
		const root = new URL("file:///tmp/emdash-route-cache-provider/");
		const logger = { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() };
		const updateConfig = vi.fn();
		const setupConfig = {
			root,
			srcDir: new URL("src/", root),
			security: {},
			trailingSlash: "ignore",
			integrations: [{ name: "@astrojs/react", hooks: {} }],
		};

		await hook(
			integration,
			"astro:config:setup",
		)({
			command: "dev",
			config: setupConfig,
			logger,
			injectRoute: vi.fn(),
			addMiddleware: vi.fn(),
			updateConfig,
		} as never);
		await hook(
			integration,
			"astro:routes:resolved",
		)({
			routes: [
				{
					origin: "internal",
					type: "page",
					entrypoint: "_server-islands.astro",
					pattern: "/old-islands/[name]",
				},
			],
			logger,
		} as never);

		// Simulate dev config restart with a new routePrefix before routes:resolved fires again.
		await hook(
			integration,
			"astro:config:setup",
		)({
			command: "dev",
			config: setupConfig,
			logger,
			injectRoute: vi.fn(),
			addMiddleware: vi.fn(),
			updateConfig,
		} as never);
		await hook(
			integration,
			"astro:config:done",
		)({
			config: { ...setupConfig, serverIslands: { routePrefix: "/new-islands/" } },
			logger,
		} as never);

		const plugins = updateConfig.mock.calls.flatMap(([update]) => update?.vite?.plugins ?? []);
		const virtualModules = plugins.find(
			(plugin: { name?: string }) => plugin?.name === "emdash-virtual-modules",
		) as { load: (id: string) => string } | undefined;
		if (!virtualModules) throw new Error("Missing EmDash virtual modules plugin");

		const parsed = JSON.parse(
			virtualModules
				.load(RESOLVED_VIRTUAL_CONFIG_ID)
				.replace(/^export default /, "")
				.replace(/;$/, ""),
		) as { serverIslandRoute?: string };
		expect(parsed.serverIslandRoute).toBe("/new-islands/[name]");
	});
});
