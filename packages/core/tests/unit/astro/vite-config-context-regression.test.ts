import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { AstroConfig } from "astro";
import * as coreVite from "vite";
import { describe, expect, it } from "vitest";

import { createViteConfig } from "../../../src/astro/integration/vite-config.js";

const cases = (["core", "astro"] as const).flatMap((viteSource) => [
	{ viteSource, first: "site", extension: "tsx" },
	{ viteSource, first: "plugin", extension: "tsx" },
	{ viteSource, first: "site", extension: "mjs" },
	{ viteSource, first: "site", extension: "js" },
]);

describe("createViteConfig context sharing", () => {
	it.each(cases)(
		"isolates a shared helper ($first first, $viteSource Vite, .$extension)",
		async ({ viteSource, first, extension }) => {
			const root = mkdtempSync(join(tmpdir(), "emdash-vite-contexts-"));
			const file = (path: string, code: string) => {
				const destination = join(root, path);
				mkdirSync(dirname(destination), { recursive: true });
				writeFileSync(destination, code);
			};
			try {
				const require = createRequire(import.meta.url);
				const vite =
					viteSource === "core"
						? coreVite
						: await import(
								pathToFileURL(createRequire(require.resolve("astro/package.json")).resolve("vite"))
									.href
							);
				const adminRequire = createRequire(require.resolve("@emdash-cms/admin"));
				const adminDir = join(root, "node_modules/@emdash-cms/admin");
				file("package.json", '{"type":"module"}');
				file(
					"node_modules/@emdash-cms/admin/package.json",
					'{"name":"@emdash-cms/admin","main":"index.js"}',
				);
				mkdirSync(join(adminDir, "node_modules/@tanstack"), { recursive: true });
				symlinkSync(
					dirname(adminRequire.resolve("@tanstack/react-query/package.json")),
					join(adminDir, "node_modules/@tanstack/react-query"),
					"junction",
				);
				for (const name of ["react", "react-dom"]) {
					symlinkSync(
						dirname(adminRequire.resolve(`${name}/package.json`)),
						join(root, "node_modules", name),
						"junction",
					);
				}
				file(
					"node_modules/@emdash-cms/admin/index.js",
					`
export { useQueryClient, QueryClient, QueryClientProvider } from "@tanstack/react-query";
export { useLingui } from "@lingui/react";
`,
				);
				// A v4-shaped site dependency with its own real React context, independent of the host.
				file(
					"node_modules/@tanstack/react-query/package.json",
					'{"name":"@tanstack/react-query","version":"4.0.0","type":"module","main":"index.js"}',
				);
				file(
					"node_modules/@tanstack/react-query/index.js",
					`
import { createContext, createElement, useContext } from "react";
const context = createContext(undefined);
export function QueryClientProvider({ client, children }) {
	return createElement(context.Provider, { value: client }, children);
}
export function useQueryClient() {
	const client = useContext(context);
	if (!client) throw new Error("Missing site Query provider");
	return client;
}
export function Hydrate() {}
`,
				);
				file(
					"node_modules/legacy-helper/package.json",
					'{"name":"legacy-helper","main":"index.js"}',
				);
				file("node_modules/legacy-helper/index.js", 'module.exports = { value: "legacy-cjs" };');
				file(
					"node_modules/bare-esm-dependency/package.json",
					'{"name":"bare-esm-dependency","main":"index.js","module":"index.js"}',
				);
				file("node_modules/bare-esm-dependency/index.js", 'export const value = "bare-esm";');
				file(
					"node_modules/side-effect-free-package/package.json",
					'{"name":"side-effect-free-package","type":"module","sideEffects":false,"main":"index.js","module":"index.js"}',
				);
				file(
					"node_modules/side-effect-free-package/index.js",
					'globalThis.__emdashUnexpectedSentinel = "side-effect-sentinel";',
				);
				file(
					"node_modules/user-excluded-cjs/package.json",
					'{"name":"user-excluded-cjs","main":"index.cjs"}',
				);
				file("node_modules/user-excluded-cjs/index.cjs", 'module.exports = "user-excluded";');
				file("node_modules/emdash/package.json", '{"name":"emdash","main":"index.js"}');
				file("node_modules/emdash/index.js", "export {};");
				mkdirSync(join(root, "node_modules/emdash/node_modules/@emdash-cms"), { recursive: true });
				symlinkSync(
					adminDir,
					join(root, "node_modules/emdash/node_modules/@emdash-cms/admin"),
					"junction",
				);
				file(
					"node_modules/native-plugin/package.json",
					JSON.stringify({
						name: "native-plugin",
						exports: { "./admin": `./admin.${extension}`, "./ctx": "./ctx.js" },
						imports: { "#ctx": "./ctx.js" },
					}),
				);
				file("workspace-ui/package.json", '{"name":"workspace-ui","main":"index.js"}');
				file(
					"workspace-ui/index.js",
					'export { ReadClient, useQueryClient } from "../shared-helper.js";',
				);
				symlinkSync(
					join(root, "workspace-ui"),
					join(root, "node_modules/workspace-ui"),
					"junction",
				);
				file(
					"node_modules/native-plugin/ctx.js",
					`
import { createContext, createElement, useContext } from "react";
const context = createContext("missing");
export function OwnProvider({ children }) { return createElement(context.Provider, { value: "plugin-own" }, children); }
export function useOwn() { return useContext(context); }
`,
				);
				file(
					"node_modules/native-plugin/node_modules/@tanstack/react-query/package.json",
					'{"name":"@tanstack/react-query","version":"5.108.7","main":"index.js"}',
				);
				file(
					"node_modules/native-plugin/node_modules/@tanstack/react-query/index.js",
					'export function useQueryClient() { throw new Error("private plugin Query"); }',
				);
				file(
					`node_modules/native-plugin/admin.${extension}`,
					`
import { value as bareEsmValue } from "bare-esm-dependency";
import excludedValue from "user-excluded-cjs";
import legacy from "legacy-helper";
import "side-effect-free-package";
export { bareEsmValue, excludedValue };
export const legacyValue = legacy.value;
export { useQueryClient as directQuery } from "@tanstack/react-query";
export { ReadClient, useQueryClient, OwnProvider, useViaSubpath, useViaSelf } from "./helper.js";
export const readDualBranch = () => import("./cjs-consumer.cjs").then((module) => module.dualBranch);
export { useLingui } from "@lingui/react";
`,
				);
				file(
					"node_modules/native-plugin/helper.js",
					`export { ReadClient, useQueryClient } from "workspace-ui";
export { OwnProvider } from "./ctx.js";
export { useOwn as useViaSubpath } from "#ctx";
export { useOwn as useViaSelf } from "native-plugin/ctx";`,
				);
				file(
					"shared-helper.js",
					`
import { createElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
export { useQueryClient };
export function ReadClient() {
	return createElement("output", null, useQueryClient().label);
}
`,
				);
				file(
					"site-consumer.js",
					`
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReadClient } from "./shared-helper.js";
export { useQueryClient as siteHook } from "./shared-helper.js";
export { Hydrate } from "@tanstack/react-query";
export function renderSite() {
	return renderToStaticMarkup(createElement(QueryClientProvider, { client: { label: "site" } }, createElement(ReadClient)));
}
`,
				);
				file(
					"plugin-consumer.js",
					`
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@emdash-cms/admin";
import { ReadClient, OwnProvider, useViaSubpath, useViaSelf } from "native-plugin/admin";
export { useQueryClient as pluginHook, useLingui as pluginLingui, directQuery, legacyValue, bareEsmValue, excludedValue, readDualBranch } from "native-plugin/admin";
export { useQueryClient as hostHook, useLingui as hostLingui } from "@emdash-cms/admin";
function ReadOwn() { return createElement("output", null, useViaSubpath() + "/" + useViaSelf()); }
export function renderOwn() { return renderToStaticMarkup(createElement(OwnProvider, null, createElement(ReadOwn))); }
export function renderPlugin() {
	const client = new QueryClient();
	client.label = "admin";
	return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ReadClient)));
}
`,
				);
				file(
					"node_modules/dual-package/package.json",
					'{"name":"dual-package","exports":{"import":"./esm.js","require":"./cjs.cjs"}}',
				);
				file("node_modules/dual-package/esm.js", 'module.exports = "wrong-esm-branch";');
				file("node_modules/dual-package/cjs.cjs", 'module.exports = "cjs-branch";');
				file(
					"node_modules/native-plugin/cjs-consumer.cjs",
					'exports.dualBranch = require("dual-package");',
				);
				const order = first === "site" ? ["site", "plugin"] : ["plugin", "site"];
				file(
					"registry.js",
					order.map((entry) => `export * from "./${entry}-consumer.js";`).join("\n"),
				);

				const astroConfig = {
					root: pathToFileURL(`${root}/`),
					adapter: { name: "@astrojs/node" },
					vite: { optimizeDeps: { exclude: ["user-excluded-cjs"] } },
				} as AstroConfig;
				const config = createViteConfig(
					{
						serializableConfig: {},
						resolvedConfig: {} as never,
						pluginDescriptors: [
							{
								id: "native-plugin",
								version: "1",
								entrypoint: "native-plugin",
								adminEntry: "native-plugin/admin",
							},
						],
						astroConfig,
					},
					"dev",
				);
				const aliases = Array.isArray(config.resolve?.alias) ? config.resolve.alias : [];
				const viteConfig = {
					configFile: false as const,
					root,
					logLevel: "silent" as const,
					plugins: config.plugins,
					ssr: { noExternal: ["@tanstack/react-query", "native-plugin", "workspace-ui"] },
					resolve: {
						...config.resolve,
						alias: aliases.map((alias) =>
							alias.find === "@emdash-cms/admin" ? { ...alias, replacement: adminDir } : alias,
						),
					},
					optimizeDeps: {
						...config.optimizeDeps,
						exclude: [...(config.optimizeDeps?.exclude ?? []), "user-excluded-cjs"],
						noDiscovery: extension === "tsx",
						holdUntilCrawlEnd: false,
						entries: [join(root, "registry.js")],
						include: config.optimizeDeps?.include?.filter(
							(id) =>
								id === "@emdash-cms/admin" ||
								["@lingui/core", "@lingui/react", "@tanstack/react-query"].some((peer) =>
									id.endsWith(peer),
								),
						),
					},
				};
				const metadata = await vite.optimizeDeps(
					await vite.resolveConfig(viteConfig, "serve"),
					true,
				);
				const query = metadata.optimized["emdash > @emdash-cms/admin > @tanstack/react-query"];
				const admin = await import(
					pathToFileURL(metadata.optimized["@emdash-cms/admin"].file).href
				);
				const peer = await import(pathToFileURL(query.file).href);
				expect(peer.useQueryClient).toBe(admin.useQueryClient);
				const lingui = await import(pathToFileURL(metadata.optimized["@lingui/react"].file).href);
				expect(lingui.useLingui).toBe(admin.useLingui);
				const server = await vite.createServer(viteConfig);
				try {
					await server.listen(0);
					const imports = (code: string) =>
						Array.from(code.matchAll(/\bfrom\s+["']([^"']+)["']/g), (match) => match[1]);
					const transformImport = async (code: string, suffix: string) => {
						const url = imports(code).find((id) => id.split("?")[0].endsWith(suffix));
						expect(url, `import ${suffix}`).toBeDefined();
						const result = await server.transformRequest(url!);
						expect(result).toBeTruthy();
						return { url: url!, code: result!.code };
					};
					const shared = new Map<string, { url: string; code: string }>();
					for (const entry of order) {
						const consumer = await server.transformRequest(`/${entry}-consumer.js`);
						if (entry === "site")
							shared.set(entry, await transformImport(consumer!.code, "/shared-helper.js"));
						else {
							const plugin = await transformImport(consumer!.code, `/admin.${extension}`);
							if (extension !== "tsx") {
								const esmImport = imports(plugin.code).find((id) =>
									id.split("?")[0].endsWith("/bare-esm-dependency/index.js"),
								);
								expect(esmImport).toBeDefined();
								expect(esmImport).not.toContain("emdash-admin-dep");
								const excludedImport = imports(plugin.code).find((id) =>
									id.includes("user-excluded-cjs"),
								);
								expect(excludedImport).toBeDefined();
								expect(excludedImport).not.toContain("emdash-admin-dep");
							}
							expect(plugin.code).toContain(
								metadata.optimized["@lingui/react"].file.slice(root.length),
							);
							expect(plugin.code).toContain(query.file.slice(root.length));

							if (extension !== "tsx") {
								const compiledImports = imports(plugin.code).filter((id) =>
									id.includes("emdash-admin-dep"),
								);
								let optimizedLegacy: { default: { value: string } } | undefined;
								for (const url of compiledImports) {
									const result = await server.transformRequest(url);
									if (!result?.code.includes("legacy-cjs")) continue;
									optimizedLegacy = await import(pathToFileURL(join(root, url.split("?")[0])).href);
									break;
								}
								expect(optimizedLegacy?.default.value).toBe("legacy-cjs");
							}
							const helper = await transformImport(plugin.code, "/helper.js");
							const workspace = await transformImport(helper.code, "/workspace-ui/index.js");
							shared.set(entry, await transformImport(workspace.code, "/shared-helper.js"));
						}
						const ssr = await server.ssrLoadModule(`/${entry}-consumer.js`);
						if (entry === "plugin")
							expect(ssr.renderOwn()).toBe("<output>plugin-own/plugin-own</output>");
						expect(entry === "site" ? ssr.renderSite() : ssr.renderPlugin()).toBe(
							`<output>${entry === "site" ? "site" : "admin"}</output>`,
						);
					}
					const siteShared = shared.get("site")!;
					const pluginShared = shared.get("plugin")!;
					expect(siteShared.url.split("?")[0]).toBe(pluginShared.url.split("?")[0]);
					expect(siteShared.url).not.toBe(pluginShared.url);
					const siteDependency = await server.pluginContainer.resolveId(
						"@tanstack/react-query",
						join(root, "shared-helper.js"),
					);
					expect(siteDependency).toBeTruthy();
					const siteDependencyFile = siteDependency!.id.split("?")[0];
					expect(siteShared.code).toContain(siteDependencyFile.slice(root.length));
					expect(siteDependencyFile).not.toBe(query.file);
					expect(pluginShared.code).toContain(query.file.slice(root.length));
				} finally {
					await server.close();
				}
				await vite.build({
					...viteConfig,
					build: {
						outDir: join(root, "dist"),
						lib: { entry: join(root, "registry.js"), formats: ["es"], fileName: "registry" },
					},
				});
				// Evaluate build output without the test runner's dev-module transforms.
				const emitted = JSON.parse(
					execFileSync(
						process.execPath,
						[
							"--input-type=module",
							"-e",
							`
const module = await import(process.argv[1]);
console.log(JSON.stringify({
	pluginIsHost: module.pluginHook === module.hostHook,
	directIsHost: module.directQuery === module.hostHook,
	linguiIsHost: module.pluginLingui === module.hostLingui,
	siteIsHost: module.siteHook === module.hostHook,
	plugin: module.renderPlugin(), site: module.renderSite(), own: module.renderOwn(),
	hydrate: typeof module.Hydrate, legacy: module.legacyValue, dualBranch: await module.readDualBranch(),
}));
process.exit(0);`,
							pathToFileURL(join(root, "dist/registry.js")).href,
						],
						{ encoding: "utf8", timeout: 15_000 },
					),
				);
				const productionCode = readFileSync(join(root, "dist/registry.js"), "utf8");
				expect(productionCode).not.toContain("side-effect-sentinel");
				expect(emitted).toEqual({
					pluginIsHost: true,
					directIsHost: true,
					linguiIsHost: true,
					siteIsHost: false,
					plugin: "<output>admin</output>",
					own: "<output>plugin-own/plugin-own</output>",
					site: "<output>site</output>",
					hydrate: "function",
					legacy: "legacy-cjs",
					dualBranch: "cjs-branch",
				});
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
		30_000,
	);
	it.each(["core", "astro"] as const)(
		"keeps an installed ESM plugin's incompatible Query provider isolated (%s Vite)",
		async (viteSource) => {
			const root = mkdtempSync(join(tmpdir(), "emdash-vite-query-major-"));
			const file = (path: string, code: string) => {
				const destination = join(root, path);
				mkdirSync(dirname(destination), { recursive: true });
				writeFileSync(destination, code);
			};
			try {
				const require = createRequire(import.meta.url);
				const vite =
					viteSource === "core"
						? coreVite
						: await import(
								pathToFileURL(createRequire(require.resolve("astro/package.json")).resolve("vite"))
									.href
							);
				const adminRequire = createRequire(require.resolve("@emdash-cms/admin"));
				const adminDir = join(root, "node_modules/@emdash-cms/admin");
				file("package.json", '{"type":"module"}');
				file(
					"node_modules/@emdash-cms/admin/package.json",
					'{"name":"@emdash-cms/admin","main":"index.js"}',
				);
				file(
					"node_modules/@emdash-cms/admin/index.js",
					'export { QueryClientProvider } from "@tanstack/react-query";',
				);
				mkdirSync(join(adminDir, "node_modules/@tanstack"), { recursive: true });
				file(
					"node_modules/@tanstack/react-query/package.json",
					'{"name":"@tanstack/react-query","version":"4.0.0","type":"module","main":"index.js"}',
				);
				file(
					"node_modules/@tanstack/react-query/index.js",
					`
import { createContext, createElement, useContext } from "react";
const context = createContext(undefined);
export function QueryClientProvider({ client, children }) { return createElement(context.Provider, { value: client }, children); }
export function useQueryClient() { const client = useContext(context); if (!client) throw new Error("Missing Query v4 provider"); return client; }
export function Hydrate() { return null; }
`,
				);
				mkdirSync(join(adminDir, "node_modules/@tanstack"), { recursive: true });
				symlinkSync(
					dirname(adminRequire.resolve("@tanstack/react-query/package.json")),
					join(adminDir, "node_modules/@tanstack/react-query"),
					"junction",
				);
				for (const name of ["react", "react-dom"])
					symlinkSync(
						dirname(adminRequire.resolve(`${name}/package.json`)),
						join(root, "node_modules", name),
						"junction",
					);
				file(
					"node_modules/native-plugin/package.json",
					'{"name":"native-plugin","type":"module","exports":{"./admin":"./admin.js"}}',
				);
				file(
					"node_modules/native-plugin/admin.js",
					`
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Hydrate, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
function Label() { return createElement("output", null, useQueryClient().label); }
export function OwnProvider({ children }) { return createElement(QueryClientProvider, { client: { label: "v4" } }, children); }
export function renderOwn() { return renderToStaticMarkup(createElement(OwnProvider, null, createElement(Label))); }
export { Hydrate };
`,
				);
				file("registry.js", 'export * from "native-plugin/admin";');
				const config = createViteConfig(
					{
						serializableConfig: {},
						resolvedConfig: {} as never,
						pluginDescriptors: [
							{
								id: "native-plugin",
								version: "1",
								entrypoint: "native-plugin",
								adminEntry: "native-plugin/admin",
							},
						],
						astroConfig: {
							root: pathToFileURL(`${root}/`),
							adapter: { name: "@astrojs/node" },
						} as AstroConfig,
					},
					"dev",
				);
				const aliases = Array.isArray(config.resolve?.alias) ? config.resolve.alias : [];
				const viteConfig = {
					configFile: false as const,
					root,
					logLevel: "silent" as const,
					plugins: config.plugins,
					resolve: {
						...config.resolve,
						alias: aliases.map((alias) =>
							alias.find === "@emdash-cms/admin" ? { ...alias, replacement: adminDir } : alias,
						),
					},
					optimizeDeps: {
						...config.optimizeDeps,
						entries: [join(root, "registry.js")],
						holdUntilCrawlEnd: false,
					},
				};
				const server = await vite.createServer(viteConfig);
				try {
					await server.listen(0);
					const registry = await server.transformRequest("/registry.js");
					const url = registry!.code.match(/from\s+["']([^"']+)["']/)?.[1];
					expect(url).toBeDefined();
					const transformed = await server.transformRequest(url!);
					expect(transformed?.code).toContain("Hydrate");
					const loaded = await server.ssrLoadModule("/registry.js");
					expect(loaded.renderOwn()).toBe("<output>v4</output>");
				} finally {
					await server.close();
				}
				await vite.build({
					...viteConfig,
					build: {
						outDir: join(root, "dist"),
						lib: { entry: join(root, "registry.js"), formats: ["es"], fileName: "registry" },
					},
				});
				const emitted = JSON.parse(
					execFileSync(
						process.execPath,
						[
							"--input-type=module",
							"-e",
							"const m = await import(process.argv[1]); console.log(JSON.stringify({ render: m.renderOwn(), hydrate: typeof m.Hydrate })); process.exit(0);",
							pathToFileURL(join(root, "dist/registry.js")).href,
						],
						{ encoding: "utf8", timeout: 15_000 },
					),
				);
				expect(emitted).toEqual({ render: "<output>v4</output>", hydrate: "function" });
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
		30_000,
	);

	it("keeps linked host packages shared during monorepo source development", async () => {
		const root = mkdtempSync(join(tmpdir(), "emdash-host-identities-"));
		try {
			const entry = join(root, "admin.tsx");
			const site = join(root, "site.js");
			writeFileSync(entry, "export {};");
			writeFileSync(site, "export {};");
			writeFileSync(join(root, "package.json"), '{"type":"module"}');
			mkdirSync(join(root, "node_modules"));
			symlinkSync(
				fileURLToPath(new URL("../../../", import.meta.url)),
				join(root, "node_modules/emdash"),
				"junction",
			);
			const config = createViteConfig(
				{
					serializableConfig: {},
					resolvedConfig: {} as never,
					pluginDescriptors: [{ id: "local", version: "1", entrypoint: entry, adminEntry: entry }],
					astroConfig: {
						root: new URL("../../../../../demos/simple/", import.meta.url),
						adapter: { name: "@astrojs/node" },
					} as AstroConfig,
				},
				"dev",
			);
			const server = await coreVite.createServer({
				configFile: false,
				root,
				logLevel: "silent",
				plugins: config.plugins,
				resolve: config.resolve,
				optimizeDeps: { noDiscovery: true, include: [] },
			});
			try {
				const plugin = await server.pluginContainer.resolveId(entry, site);
				expect(plugin).toBeTruthy();
				expect(plugin!.id).not.toBe(entry);
				for (const dependency of ["@emdash-cms/admin", "emdash/plugin-utils"]) {
					const fromSite = await server.pluginContainer.resolveId(dependency, site);
					const fromPlugin = await server.pluginContainer.resolveId(dependency, plugin!.id);
					expect(fromSite).toBeTruthy();
					expect(fromPlugin?.id).toBe(fromSite!.id);
				}
			} finally {
				await server.close();
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
