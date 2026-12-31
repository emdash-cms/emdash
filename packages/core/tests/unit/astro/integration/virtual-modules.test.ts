import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { Plugin } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginDescriptor } from "../../../../src/astro/integration/runtime.js";
import {
	generateConfigModule,
	generateDialectModule,
	generateEnvModule,
	generateRoomsModule,
	generateSchedulerModule,
	generateSeedModule,
	generateStockImageEndpointModule,
	RESOLVED_VIRTUAL_BUILD_ID,
	RESOLVED_VIRTUAL_BUILD_TIME_ID,
	RESOLVED_VIRTUAL_SANDBOXED_PLUGINS_ID,
	RESOLVED_VIRTUAL_SCHEDULER_ID,
	RESOLVED_VIRTUAL_STOCK_IMAGE_ENDPOINT_ID,
	VIRTUAL_BUILD_TIME_ID,
} from "../../../../src/astro/integration/virtual-modules.js";
import {
	createVirtualModulesPlugin,
	type VitePluginOptions,
} from "../../../../src/astro/integration/vite-config.js";
import { defaultSeed } from "../../../../src/seed/default.js";
import { resolveSeed } from "../../../../src/seed/resolve.js";

describe("generateConfigModule", () => {
	it("round-trips the serialisable config shape via default export", () => {
		const source = generateConfigModule({
			siteUrl: "https://example.com",
			trustedProxyHeaders: ["x-real-ip", "fly-client-ip"],
			maxUploadSize: 52_428_800,
		});
		// The virtual module is `export default <JSON>` — eval by stripping
		// the prefix and parsing.
		const prefix = "export default ";
		expect(source.startsWith(prefix)).toBe(true);
		const json = source.slice(prefix.length).replace(/;$/, "");
		const parsed = JSON.parse(json);
		expect(parsed.trustedProxyHeaders).toEqual(["x-real-ip", "fly-client-ip"]);
		expect(parsed.siteUrl).toBe("https://example.com");
	});
});

describe("generateDialectModule", () => {
	it("emits undefined createDialect and null stub when no entrypoint is configured", () => {
		const out = generateDialectModule({
			supportsRequestScope: false,
			supportsCoalescing: false,
			supportsCollectionDeletionGuard: false,
		});
		expect(out).toContain("export const createDialect = undefined");
		expect(out).toContain("export const createRequestScopedDb = (_opts) => null");
	});

	it("emits a null stub for adapters that don't support request scoping", () => {
		const out = generateDialectModule({
			entrypoint: "some-adapter/dialect",
			type: "sqlite",
			supportsRequestScope: false,
			supportsCoalescing: false,
			supportsCollectionDeletionGuard: false,
		});
		expect(out).toContain(`import { createDialect as _createDialect } from "some-adapter/dialect"`);
		expect(out).toContain("export const createRequestScopedDb = (_opts) => null");
		expect(out).toContain("export const createCoalescingDialect = undefined");
		expect(out).not.toContain("_dialectModule.createCoalescingDialect");
		expect(out).not.toContain(`export { createRequestScopedDb } from`);
	});

	it("re-exports createRequestScopedDb from the adapter when supportsRequestScope is true", () => {
		const out = generateDialectModule({
			entrypoint: "@emdash-cms/cloudflare/db/d1",
			type: "sqlite",
			supportsRequestScope: true,
			supportsCoalescing: true,
			supportsCollectionDeletionGuard: true,
		});
		expect(out).toContain(`export { createRequestScopedDb } from "@emdash-cms/cloudflare/db/d1"`);
		expect(out).toContain(
			`import { createCoalescingDialect as _createCoalescingDialect } from "@emdash-cms/cloudflare/db/d1"`,
		);
		expect(out).toContain("export const createCoalescingDialect = _createCoalescingDialect");
		expect(out).toContain(
			`export { executeCollectionDeletionGuard } from "@emdash-cms/cloudflare/db/d1"`,
		);
		expect(out).not.toContain("= () => null");
		expect(out).not.toContain("= (_opts) => null");
	});

	it("threads the dialect type through", () => {
		const out = generateDialectModule({
			entrypoint: "emdash/db/postgres",
			type: "postgres",
			supportsRequestScope: false,
			supportsCoalescing: false,
			supportsCollectionDeletionGuard: false,
		});
		expect(out).toContain(`export const dialectType = "postgres"`);
	});
});

describe("generateRoomsModule", () => {
	it("loads the in-process room host on @astrojs/node with co-editing on", () => {
		expect(generateRoomsModule("@astrojs/node", true, false)).toContain(
			'export { createRoomHost } from "emdash/internal/co-editing/node"',
		);
	});

	it("loads the Durable Object room host on @astrojs/cloudflare with co-editing on", () => {
		expect(generateRoomsModule("@astrojs/cloudflare", true, true)).toContain(
			'export { createRoomHost } from "@emdash-cms/cloudflare/internal/rooms"',
		);
	});

	it("gives a Cloudflare site that can't resolve @emdash-cms/cloudflare/internal/rooms no room host", () => {
		const out = generateRoomsModule("@astrojs/cloudflare", true, false);
		expect(out).toContain("export const createRoomHost = null");
		expect(out).not.toContain("@emdash-cms/cloudflare");
	});

	it.each([
		["@astrojs/node", false, false],
		["@astrojs/cloudflare", false, true],
		["@astrojs/netlify", true, true],
		[undefined, true, true],
	])(
		"gives %s with co-editing %s and Cloudflare rooms resolvable %s no room host",
		(adapter, coEditing, cloudflareRoomsResolves) => {
			const out = generateRoomsModule(adapter, coEditing, cloudflareRoomsResolves);
			expect(out).toContain("export const createRoomHost = null");
			expect(out).not.toContain("co-editing/node");
			expect(out).not.toContain("@emdash-cms/cloudflare");
		},
	);
});

describe("generateSchedulerModule", () => {
	it("disables the timer for a Cloudflare production build (Cron Trigger drives it)", () => {
		const out = generateSchedulerModule("@astrojs/cloudflare");
		expect(out).toContain("export const createScheduler = null");
		expect(out).not.toContain("NodeCronScheduler");
	});

	it("does not emit a detached timer inside Cloudflare local dev", () => {
		const out = generateSchedulerModule("@astrojs/cloudflare");
		expect(out).toContain("export const createScheduler = null");
		expect(out).not.toContain("NodeCronScheduler");
	});

	it("emits a NodeCronScheduler factory for non-Cloudflare adapters", () => {
		const out = generateSchedulerModule("@astrojs/node");
		expect(out).toContain('import { NodeCronScheduler } from "emdash"');
		expect(out).not.toContain("createScheduler = null");
	});

	it("emits a NodeCronScheduler factory when no adapter is configured", () => {
		const out = generateSchedulerModule(undefined);
		expect(out).toContain("export function createScheduler(executor)");
	});
});

describe("generateEnvModule", () => {
	it("re-exports cloudflare:workers' env under the Cloudflare adapter", () => {
		const out = generateEnvModule("@astrojs/cloudflare");
		expect(out).toBe('export { env } from "cloudflare:workers";');
	});

	it("exports undefined for non-Cloudflare adapters (#1736)", () => {
		const out = generateEnvModule("@astrojs/node");
		expect(out).toBe("export const env = undefined;");
		expect(out).not.toContain("cloudflare:workers");
	});

	it("exports undefined when no adapter is configured", () => {
		const out = generateEnvModule(undefined);
		expect(out).toBe("export const env = undefined;");
	});
});

describe("generateStockImageEndpointModule", () => {
	it("re-exports the endpoint the wrapper replaced", () => {
		const out = generateStockImageEndpointModule("astro/assets/endpoint/node", false);
		expect(out).toBe(
			'export { GET } from "astro/assets/endpoint/node";\nexport const localImagesFromDisk = true;',
		);
	});

	it("mirrors Astro's default when no endpoint is configured", () => {
		expect(generateStockImageEndpointModule(undefined, false)).toBe(
			'export { GET } from "astro/assets/endpoint/generic";\nexport const localImagesFromDisk = false;',
		);
		expect(generateStockImageEndpointModule(undefined, true)).toBe(
			'export { GET } from "astro/assets/endpoint/dev";\nexport const localImagesFromDisk = true;',
		);
	});

	it("reports that the generic endpoint does not read local images from disk", () => {
		expect(generateStockImageEndpointModule("astro/assets/endpoint/generic", true)).toContain(
			"export const localImagesFromDisk = false;",
		);
	});
});

describe("createVirtualModulesPlugin scheduler wiring", () => {
	// Invoke a Vite plugin hook that may be a function or { handler } object.
	function callHook<T>(hook: unknown, ...args: unknown[]): T {
		const fn = typeof hook === "function" ? hook : (hook as { handler: unknown }).handler;
		return (fn as (...a: unknown[]) => T)(...args);
	}

	function callHookWithContext<T>(hook: unknown, context: unknown, ...args: unknown[]): T {
		const fn = typeof hook === "function" ? hook : (hook as { handler: unknown }).handler;
		return (fn as (...a: unknown[]) => T).call(context, ...args);
	}

	function buildPlugin(adapterName: string | undefined): Plugin {
		const options = {
			serializableConfig: {},
			resolvedConfig: {},
			pluginDescriptors: [],
			astroConfig: { adapter: adapterName ? { name: adapterName } : undefined },
		} as unknown as VitePluginOptions;
		return createVirtualModulesPlugin(options);
	}

	it("keeps the timer out of the Cloudflare worker during `astro dev`", () => {
		const plugin = buildPlugin("@astrojs/cloudflare");
		callHook(plugin.configResolved, { command: "build" });

		const out = callHook<string>(plugin.load, RESOLVED_VIRTUAL_SCHEDULER_ID);
		expect(out).toContain("export const createScheduler = null");
		expect(out).not.toContain("NodeCronScheduler");
	});

	it("disables the timer under the Cloudflare adapter for a production build", () => {
		const plugin = buildPlugin("@astrojs/cloudflare");
		callHook(plugin.configResolved, { command: "build" });

		const out = callHook<string>(plugin.load, RESOLVED_VIRTUAL_SCHEDULER_ID);
		expect(out).toContain("export const createScheduler = null");
		expect(out).not.toContain("NodeCronScheduler");
	});

	it("keeps the build timestamp stable across repeated loads in its own virtual module", () => {
		const plugin = buildPlugin("@astrojs/cloudflare");
		callHook(plugin.configResolved, { command: "build" });

		expect(callHook(plugin.resolveId, VIRTUAL_BUILD_TIME_ID)).toBe(RESOLVED_VIRTUAL_BUILD_TIME_ID);
		const first = callHook<string>(plugin.load, RESOLVED_VIRTUAL_BUILD_TIME_ID);
		const second = callHook<string>(plugin.load, RESOLVED_VIRTUAL_BUILD_TIME_ID);

		expect(first).toBe(second);
		expect(Number(/buildTime = (\d+)/.exec(first)?.[1])).toBeGreaterThan(0);

		const buildModule = callHook<string>(plugin.load, RESOLVED_VIRTUAL_BUILD_ID);
		expect(buildModule).toBe("export const devServer = false;");
	});

	it("marks the build module as `devServer` from the Astro command, whatever Vite resolves", () => {
		const options = {
			serializableConfig: {},
			resolvedConfig: {},
			pluginDescriptors: [],
			astroConfig: {},
		} as unknown as VitePluginOptions;

		// `astro build` starts a temporary Vite dev server with the same plugins.
		const build = createVirtualModulesPlugin(options, false);
		callHook(build.configResolved, { command: "serve" });
		expect(callHook<string>(build.load, RESOLVED_VIRTUAL_BUILD_ID)).toContain(
			"export const devServer = false;",
		);

		const dev = createVirtualModulesPlugin(options, true);
		callHook(dev.configResolved, { command: "serve" });
		expect(callHook<string>(dev.load, RESOLVED_VIRTUAL_BUILD_ID)).toContain(
			"export const devServer = true;",
		);
	});

	it("re-exports the image endpoint the adapter configured before EmDash wrapped it", () => {
		const plugin = createVirtualModulesPlugin({
			serializableConfig: {},
			resolvedConfig: {},
			pluginDescriptors: [],
			astroConfig: {
				adapter: { name: "@astrojs/node" },
				image: { endpoint: { route: "/_image", entrypoint: "astro/assets/endpoint/node" } },
			},
		} as unknown as VitePluginOptions);
		callHook(plugin.configResolved, { command: "build" });

		expect(callHook(plugin.resolveId, "virtual:emdash/stock-image-endpoint")).toBe(
			RESOLVED_VIRTUAL_STOCK_IMAGE_ENDPOINT_ID,
		);
		expect(callHook(plugin.load, RESOLVED_VIRTUAL_STOCK_IMAGE_ENDPOINT_ID)).toBe(
			'export { GET } from "astro/assets/endpoint/node";\nexport const localImagesFromDisk = true;',
		);
	});

	it("watches resolved sandbox plugin entries", () => {
		const projectRoot = mkdtempSync(join(tmpdir(), "emdash-sandbox-watch-test-"));
		try {
			const pluginDir = join(projectRoot, "node_modules", "@test", "watch-plugin");
			const entryPath = join(pluginDir, "dist", "sandbox-entry.mjs");
			mkdirSync(join(pluginDir, "dist"), { recursive: true });
			writeFileSync(join(projectRoot, "package.json"), JSON.stringify({ name: "test-project" }));
			writeFileSync(entryPath, "export default { hooks: {} };");
			writeFileSync(
				join(pluginDir, "package.json"),
				JSON.stringify({
					name: "@test/watch-plugin",
					exports: { "./sandbox": "./dist/sandbox-entry.mjs" },
				}),
			);

			const descriptor: PluginDescriptor = {
				id: "watch-plugin",
				version: "1.0.0",
				entrypoint: "@test/watch-plugin/sandbox",
				format: "standard",
				capabilities: [],
				allowedHosts: [],
				storage: {},
				adminPages: [],
				adminWidgets: [],
			};
			const options = {
				serializableConfig: {},
				resolvedConfig: { sandboxed: [descriptor] },
				pluginDescriptors: [],
				astroConfig: { root: pathToFileURL(`${projectRoot}/`) },
			} as unknown as VitePluginOptions;
			const plugin = createVirtualModulesPlugin(options);
			const addWatchFile = vi.fn();

			const source = callHookWithContext<string>(
				plugin.load,
				{ addWatchFile },
				RESOLVED_VIRTUAL_SANDBOXED_PLUGINS_ID,
			);

			expect(source).toContain("export default { hooks: {} };");
			expect(addWatchFile).toHaveBeenCalledOnce();
			// Module resolution canonicalizes macOS' /var -> /private/var symlink.
			// Compare the physical path so this contract is portable across hosts.
			expect(addWatchFile).toHaveBeenCalledWith(realpathSync(entryPath));
		} finally {
			rmSync(projectRoot, { recursive: true, force: true });
		}
	});
});

describe("generateSeedModule", () => {
	let projectRoot: string;

	beforeEach(() => {
		projectRoot = mkdtempSync(join(tmpdir(), "emdash-seed-test-"));
	});

	afterEach(() => {
		rmSync(projectRoot, { recursive: true, force: true });
	});

	const sampleSeed = (name: string) => ({
		version: "1",
		meta: { name },
		collections: [],
	});

	/** The module's exports, as a build that embeds it would see them. */
	async function embedded(source: string): Promise<{
		seed: unknown;
		userSeed: unknown;
		mediaBasePath?: string;
	}> {
		const file = join(projectRoot, "embedded-seed.mjs");
		writeFileSync(file, source);
		return import(/* @vite-ignore */ pathToFileURL(file).href);
	}

	/** A direct lookup finds the seed the generated module embeds. */
	async function expectSameSeed(
		out: string,
		expected: { source: string; name: string; directory: string },
	) {
		const mediaBasePath = join(projectRoot, expected.directory);
		const resolved = resolveSeed(projectRoot);
		expect(resolved).toMatchObject({
			source: expected.source,
			seed: sampleSeed(expected.name),
			mediaBasePath,
		});
		expect(await embedded(out)).toMatchObject({
			seed: resolved.seed,
			userSeed: resolved.seed,
			mediaBasePath,
		});
	}

	it("prefers .emdash/seed.json over package.json#emdash.seed and seed/seed.json", async () => {
		mkdirSync(join(projectRoot, ".emdash"));
		writeFileSync(
			join(projectRoot, ".emdash", "seed.json"),
			JSON.stringify(sampleSeed("dot-emdash")),
		);

		writeFileSync(
			join(projectRoot, "package.json"),
			JSON.stringify({ name: "x", emdash: { seed: "custom-seed.json" } }),
		);
		writeFileSync(join(projectRoot, "custom-seed.json"), JSON.stringify(sampleSeed("pkg-pointer")));

		mkdirSync(join(projectRoot, "seed"));
		writeFileSync(
			join(projectRoot, "seed", "seed.json"),
			JSON.stringify(sampleSeed("conventional")),
		);

		const out = generateSeedModule(projectRoot);
		expect(out).toContain(`"name":"dot-emdash"`);
		expect(out).toContain("export const seed = userSeed;");
		expect(out).toContain(
			`export const mediaBasePath = ${JSON.stringify(join(projectRoot, ".emdash"))};`,
		);

		await expectSameSeed(out, {
			source: ".emdash/seed.json",
			name: "dot-emdash",
			directory: ".emdash",
		});
	});

	it("uses package.json#emdash.seed when .emdash/seed.json is absent", async () => {
		writeFileSync(
			join(projectRoot, "package.json"),
			JSON.stringify({ name: "x", emdash: { seed: "custom/site.json" } }),
		);
		mkdirSync(join(projectRoot, "custom"));
		writeFileSync(join(projectRoot, "custom", "site.json"), JSON.stringify(sampleSeed("via-pkg")));
		mkdirSync(join(projectRoot, "seed"));
		writeFileSync(
			join(projectRoot, "seed", "seed.json"),
			JSON.stringify(sampleSeed("conventional")),
		);

		const out = generateSeedModule(projectRoot);
		expect(out).toContain(`"name":"via-pkg"`);
		expect(out).toContain(
			`export const mediaBasePath = ${JSON.stringify(join(projectRoot, "custom"))};`,
		);

		await expectSameSeed(out, {
			source: "package.json",
			name: "via-pkg",
			directory: "custom",
		});
	});

	it("falls back to seed/seed.json when no pointer is configured", async () => {
		writeFileSync(join(projectRoot, "package.json"), JSON.stringify({ name: "x" }));
		mkdirSync(join(projectRoot, "seed"));
		writeFileSync(
			join(projectRoot, "seed", "seed.json"),
			JSON.stringify(sampleSeed("conventional-fallback")),
		);

		const out = generateSeedModule(projectRoot);
		expect(out).toContain(`"name":"conventional-fallback"`);
		expect(out).toContain("export const seed = userSeed;");
		expect(out).toContain(
			`export const mediaBasePath = ${JSON.stringify(join(projectRoot, "seed"))};`,
		);

		await expectSameSeed(out, {
			source: "seed/seed.json",
			name: "conventional-fallback",
			directory: "seed",
		});
	});

	it("embeds referenced local media and preserves the complete seed through ESM evaluation", async () => {
		const seedDirectory = join(projectRoot, "seed");
		mkdirSync(join(seedDirectory, "media"), { recursive: true });
		const firstBytes = Uint8Array.from([0, 1, 2, 255]);
		const secondBytes = Uint8Array.from([9, 8, 7]);
		writeFileSync(join(seedDirectory, "media", "first.bin"), firstBytes);
		writeFileSync(join(seedDirectory, "media", "second.bin"), secondBytes);
		writeFileSync(
			join(seedDirectory, "seed.json"),
			JSON.stringify({
				version: "1",
				settings: { nested: { refs: [{ $media: { file: "media/first.bin" } }] } },
				collections: [{ slug: "posts", fields: [{ slug: "hero", type: "image" }] }],
				content: {
					posts: [
						{
							id: "post-1",
							data: {
								hero: { $media: { file: "media/first.bin" } },
								gallery: [{ $media: { file: "media/second.bin" } }],
							},
						},
					],
				},
			}),
		);

		const source = generateSeedModule(projectRoot);
		const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
		expect(module.mediaFiles).toEqual({
			"media/first.bin": Buffer.from(firstBytes).toString("base64"),
			"media/second.bin": Buffer.from(secondBytes).toString("base64"),
		});
		expect(module.seed.settings.nested.refs[0].$media.file).toBe("media/first.bin");
		expect(module.seed.content.posts[0].data.gallery[0].$media.file).toBe("media/second.bin");
		expect(module.seed.collections).toHaveLength(1);
	});

	it.each([
		["missing file", "media/missing.bin", false],
		["absolute path", "__ABSOLUTE_PATH__", true],
		["traversal", "../outside.bin", true],
	])("warns and omits a %s instead of embedding it", async (_, file, existsOutsideSeed) => {
		const seedDirectory = join(projectRoot, "seed");
		mkdirSync(seedDirectory, { recursive: true });
		const referencedFile = file === "__ABSOLUTE_PATH__" ? join(projectRoot, "outside.bin") : file;
		if (existsOutsideSeed)
			writeFileSync(join(projectRoot, "outside.bin"), Uint8Array.from([1, 2, 3]));
		writeFileSync(
			join(seedDirectory, "seed.json"),
			JSON.stringify({
				version: "1",
				content: { posts: [{ data: { image: { $media: { file: referencedFile } } } }] },
			}),
		);

		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			const source = generateSeedModule(projectRoot);
			const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
			expect(module.mediaFiles).toEqual({});
			expect(module.seed.content.posts[0].data.image.$media.file).toBe(referencedFile);
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining(`[emdash] Could not embed $media.file ${referencedFile}`),
				expect.anything(),
			);
		} finally {
			warn.mockRestore();
		}
	});

	it("warns and omits a symlink that escapes the seed directory", async () => {
		const seedDirectory = join(projectRoot, "seed");
		mkdirSync(seedDirectory, { recursive: true });
		const outside = join(projectRoot, "outside.bin");
		writeFileSync(outside, Uint8Array.from([1, 2, 3]));
		symlinkSync(outside, join(seedDirectory, "escape.bin"));
		writeFileSync(
			join(seedDirectory, "seed.json"),
			JSON.stringify({
				version: "1",
				content: { posts: [{ data: { image: { $media: { file: "escape.bin" } } } }] },
			}),
		);

		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			const source = generateSeedModule(projectRoot);
			const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
			expect(module.mediaFiles).toEqual({});
			expect(module.seed.content.posts[0].data.image.$media.file).toBe("escape.bin");
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining("[emdash] Could not embed $media.file escape.bin"),
				expect.anything(),
			);
		} finally {
			warn.mockRestore();
		}
	});

	it.each([
		["a URL and file", { url: "https://example.com/image.png", file: "media/image.png" }],
		["an empty file", { file: "" }],
	])("does not read or warn for %s", async (_, media) => {
		const seedDirectory = join(projectRoot, "seed");
		mkdirSync(join(seedDirectory, "media"), { recursive: true });
		writeFileSync(join(seedDirectory, "media", "image.png"), Uint8Array.from([1, 2, 3]));
		writeFileSync(
			join(seedDirectory, "seed.json"),
			JSON.stringify({
				version: "1",
				content: { posts: [{ data: { image: { $media: media } } }] },
			}),
		);

		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			const source = generateSeedModule(projectRoot);
			const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
			expect(module.mediaFiles).toEqual({});
			expect(module.seed.content.posts[0].data.image.$media).toEqual(media);
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	it("does not embed unreferenced files", () => {
		const seedDirectory = join(projectRoot, "seed");
		mkdirSync(join(seedDirectory, "media"), { recursive: true });
		writeFileSync(join(seedDirectory, "media", "used.bin"), Uint8Array.from([1]));
		writeFileSync(join(seedDirectory, "media", "unused.bin"), Uint8Array.from([2]));
		writeFileSync(
			join(seedDirectory, "seed.json"),
			JSON.stringify({
				version: "1",
				content: { posts: [{ data: { image: { $media: { file: "media/used.bin" } } } }] },
			}),
		);
		const source = generateSeedModule(projectRoot);
		expect(source).toContain("media/used.bin");
		expect(source).not.toContain("unused.bin");
	});

	it("falls through to the default seed when no user seed is found", async () => {
		writeFileSync(join(projectRoot, "package.json"), JSON.stringify({ name: "x" }));

		const out = generateSeedModule(projectRoot);
		expect(out).toContain("export const userSeed = null;");
		expect(out).toContain("export const seed = ");
		expect(out).toContain("export const mediaBasePath = undefined;");

		const resolved = resolveSeed(projectRoot);
		expect(resolved).toEqual({ source: "default", seed: defaultSeed });
		const module = await embedded(out);
		expect(module.seed).toEqual(resolved.seed);
		expect(module.userSeed).toBeNull();
		expect(module.mediaBasePath).toBeUndefined();
	});

	it.each([
		{
			skipped: "a .emdash/seed.json that isn't valid JSON",
			files: { ".emdash/seed.json": "{ not json" },
		},
		{
			skipped: "a package.json pointer to a file that doesn't exist",
			files: { "package.json": JSON.stringify({ name: "x", emdash: { seed: "missing.json" } }) },
		},
	])("passes over $skipped", async ({ files }) => {
		mkdirSync(join(projectRoot, ".emdash"));
		mkdirSync(join(projectRoot, "seed"));
		writeFileSync(join(projectRoot, "seed", "seed.json"), JSON.stringify(sampleSeed("next")));
		for (const [path, content] of Object.entries(files)) {
			writeFileSync(join(projectRoot, path), content);
		}

		expect(resolveSeed(projectRoot)).toMatchObject({
			source: "seed/seed.json",
			seed: sampleSeed("next"),
		});
		expect((await embedded(generateSeedModule(projectRoot))).seed).toEqual(sampleSeed("next"));
	});
});
