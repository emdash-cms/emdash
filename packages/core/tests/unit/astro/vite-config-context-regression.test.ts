import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import type { AstroConfig } from "astro";
import * as coreVite from "vite";
import { describe, expect, it } from "vitest";

import { createViteConfig } from "../../../src/astro/integration/vite-config.js";

describe("createViteConfig context sharing", () => {
	it.each(["core", "astro"] as const)(
		"shares Query with a native plugin graph without changing a site's copy (%s Vite)",
		async (viteSource) => {
			const root = mkdtempSync(join(tmpdir(), "emdash-vite-contexts-"));
			try {
				const require = createRequire(import.meta.url);
				const vite =
					viteSource === "core"
						? coreVite
						: await import(
								pathToFileURL(createRequire(require.resolve("astro/package.json")).resolve("vite"))
									.href
							);
				const realAdmin = require.resolve("@emdash-cms/admin");
				const realAdminQuery = dirname(
					createRequire(realAdmin).resolve("@tanstack/react-query/package.json"),
				);
				const nodeModules = join(root, "node_modules");
				const adminDir = join(nodeModules, "@emdash-cms", "admin");
				const pluginDir = join(nodeModules, "native-plugin");
				const siteQueryDir = join(nodeModules, "@tanstack", "react-query");
				const privatePluginQueryDir = join(pluginDir, "node_modules", "@tanstack", "react-query");
				const dualPackageDir = join(nodeModules, "dual-package");
				mkdirSync(adminDir, { recursive: true });
				mkdirSync(pluginDir, { recursive: true });
				mkdirSync(privatePluginQueryDir, { recursive: true });
				mkdirSync(siteQueryDir, { recursive: true });
				mkdirSync(dualPackageDir, { recursive: true });
				writeFileSync(join(root, "package.json"), '{"type":"module"}');

				// The host admin has Query 5 nested below its package. The site itself
				// deliberately has a different Query-shaped module.
				writeFileSync(
					join(adminDir, "package.json"),
					'{"name":"@emdash-cms/admin","main":"index.js"}',
				);
				mkdirSync(join(adminDir, "node_modules", "@tanstack"), { recursive: true });
				symlinkSync(
					realAdminQuery,
					join(adminDir, "node_modules", "@tanstack", "react-query"),
					"junction",
				);
				symlinkSync(
					dirname(createRequire(realAdmin).resolve("react/package.json")),
					join(nodeModules, "react"),
					"junction",
				);
				writeFileSync(
					join(adminDir, "index.js"),
					'export { useQueryClient } from "@tanstack/react-query";\nexport { useLingui } from "@lingui/react";\n',
				);
				writeFileSync(
					join(siteQueryDir, "package.json"),
					'{"name":"@tanstack/react-query","version":"4.0.0","main":"index.js"}',
				);
				writeFileSync(
					join(siteQueryDir, "index.js"),
					"export function Hydrate() {}\nexport function useQueryClient() { return 'site'; }\n",
				);

				writeFileSync(
					join(dualPackageDir, "package.json"),
					'{"name":"dual-package","exports":{"import":"./esm.js","require":"./cjs.cjs"}}',
				);
				writeFileSync(join(dualPackageDir, "esm.js"), "module.exports = 'wrong-esm-branch';\n");
				writeFileSync(join(dualPackageDir, "cjs.cjs"), "module.exports = 'cjs-branch';\n");
				writeFileSync(
					join(pluginDir, "cjs-consumer.cjs"),
					"exports.dualBranch = require('dual-package');\n",
				);

				const emdashDir = join(nodeModules, "emdash");
				mkdirSync(join(emdashDir, "node_modules", "@emdash-cms"), { recursive: true });
				writeFileSync(join(emdashDir, "package.json"), '{"name":"emdash","main":"index.js"}');
				writeFileSync(join(emdashDir, "index.js"), "export {};");
				symlinkSync(adminDir, join(emdashDir, "node_modules", "@emdash-cms", "admin"), "junction");
				writeFileSync(join(pluginDir, "package.json"), '{"name":"native-plugin"}');
				writeFileSync(
					join(privatePluginQueryDir, "package.json"),
					'{"name":"@tanstack/react-query","version":"private","main":"index.js"}',
				);
				writeFileSync(
					join(privatePluginQueryDir, "index.js"),
					"export function useQueryClient() { throw new Error('private plugin Query'); }\n",
				);
				writeFileSync(
					join(pluginDir, "admin.tsx"),
					'export { useQueryClient } from "./helper.js";\nexport { dualBranch } from "./cjs-consumer.cjs";\n',
				);
				writeFileSync(
					join(pluginDir, "helper.js"),
					'export { useQueryClient } from "@tanstack/react-query";\nexport { useLingui } from "@lingui/react";\n',
				);
				writeFileSync(
					join(root, "registry.js"),
					'export { useQueryClient as pluginQuery, dualBranch } from "native-plugin/admin";\nexport { useQueryClient as hostQuery } from "@emdash-cms/admin";\nexport { Hydrate } from "./site-consumer.js";\n',
				);
				writeFileSync(
					join(root, "site-consumer.js"),
					'export { Hydrate } from "@tanstack/react-query";\n',
				);

				const config = createViteConfig(
					{
						serializableConfig: {},
						resolvedConfig: {} as never,
						pluginDescriptors: [
							{
								id: "native-plugin",
								entrypoint: "native-plugin",
								version: "1.0.0",
								format: "native",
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
						noDiscovery: true,
						include: config.optimizeDeps?.include?.filter(
							(id) =>
								id === "@emdash-cms/admin" ||
								id === "emdash > @emdash-cms/admin > @tanstack/react-query" ||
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
				const admin = await import(
					pathToFileURL(metadata.optimized["@emdash-cms/admin"].file).href
				);
				const server = await vite.createServer(viteConfig);
				try {
					await server.listen(0);
					const ssrSite = await server.ssrLoadModule("/site-consumer.js");
					expect(ssrSite.Hydrate).toBeTypeOf("function");
					const site = await server.transformRequest("/site-consumer.js");
					const siteQuery = await server.pluginContainer.resolveId(
						"@tanstack/react-query",
						join(root, "site-consumer.js"),
					);
					await server.transformRequest("/registry.js");
					const plugin = await server.transformRequest("/node_modules/native-plugin/admin.tsx");
					const helper = await server.transformRequest("/node_modules/native-plugin/helper.js");
					const hostQuery = await server.pluginContainer.resolveId(
						"@tanstack/react-query",
						join(pluginDir, "helper.js"),
					);
					expect(hostQuery && siteQuery).toBeTruthy();
					const hostQueryId = typeof hostQuery === "string" ? hostQuery : hostQuery!.id;
					const siteQueryId = typeof siteQuery === "string" ? siteQuery : siteQuery!.id;
					expect(siteQueryId).toContain(siteQueryDir.replaceAll("\\", "/"));
					const query = Object.values(metadata.optimized).find(
						(dep) => dep.id === "emdash > @emdash-cms/admin > @tanstack/react-query",
					)!;
					expect(hostQueryId).toContain(query.file);
					for (const [peer, hook] of [
						["@lingui/react", "useLingui"],
						["@tanstack/react-query", "useQueryClient"],
					] as const) {
						const optimized = Object.values(metadata.optimized).find(
							(dep) =>
								dep.id === peer ||
								(peer === "@tanstack/react-query" &&
									dep.id === "emdash > @emdash-cms/admin > @tanstack/react-query"),
						)!;
						expect(helper?.code).toContain(optimized.file.slice(root.length));
						const peerModule = await import(pathToFileURL(optimized.file).href);
						expect(peerModule[hook]).toBe(admin[hook]);
					}
					expect(hostQueryId).not.toBe(siteQueryId);
					expect(plugin?.code).toContain("helper.js");
					expect(site?.code).toContain("Hydrate");
				} finally {
					await server.close();
				}

				const discoveryServer = await vite.createServer({
					...viteConfig,
					optimizeDeps: {
						...viteConfig.optimizeDeps,
						noDiscovery: false,
						holdUntilCrawlEnd: false,
						entries: [join(root, "registry.js")],
						force: true,
					},
				});
				try {
					await discoveryServer.listen(0);
					const registry = await discoveryServer.transformRequest("/registry.js");
					expect(registry?.code).toContain('"/node_modules/native-plugin/admin.tsx');
					await discoveryServer.transformRequest("/node_modules/native-plugin/admin.tsx");
					const helper = await discoveryServer.transformRequest(
						"/node_modules/native-plugin/helper.js",
					);
					const query = metadata.optimized["emdash > @emdash-cms/admin > @tanstack/react-query"];
					expect(helper?.code).toContain(query.file.slice(root.length));
				} finally {
					await discoveryServer.close();
				}

				await expect(
					vite.build({
						...viteConfig,
						build: {
							outDir: join(root, "dist"),
							emptyOutDir: true,
							lib: { entry: join(root, "registry.js"), formats: ["es"], fileName: "registry" },
						},
					}),
				).resolves.toBeDefined();
				const emitted = await import(
					`${pathToFileURL(join(root, "dist", "registry.js")).href}?${viteSource}`
				);
				expect(emitted.pluginQuery).toBe(emitted.hostQuery);
				expect(emitted.Hydrate).toBeTypeOf("function");
				expect(emitted.dualBranch).toBe("cjs-branch");
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
		30_000,
	);
});
