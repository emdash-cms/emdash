import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import type { AstroConfig } from "astro";
import { createServer, optimizeDeps, resolveConfig } from "vite";
import { describe, expect, it } from "vitest";

import { createViteConfig } from "../../../src/astro/integration/vite-config.js";

describe("createViteConfig context sharing", () => {
	it.each(["@astrojs/node", "@astrojs/cloudflare"])(
		"shares optimized admin peers with source plugins on %s",
		async (adapter) => {
			const root = mkdtempSync(join(tmpdir(), "emdash-vite-contexts-"));
			try {
				const require = createRequire(import.meta.url);
				const adminRequire = createRequire(require.resolve("@emdash-cms/admin"));
				const nodeModules = join(root, "node_modules");
				const adminDir = join(nodeModules, "@emdash-cms", "admin");
				mkdirSync(adminDir, { recursive: true });
				writeFileSync(join(root, "package.json"), '{"type":"module"}');
				writeFileSync(
					join(adminDir, "package.json"),
					'{"name":"@emdash-cms/admin","main":"index.js"}',
				);
				symlinkSync(
					dirname(adminRequire.resolve("react/package.json")),
					join(nodeModules, "react"),
					"junction",
				);
				const imports =
					'export { useLingui } from "@lingui/react";\nexport { useQueryClient } from "@tanstack/react-query";\n';
				writeFileSync(join(adminDir, "index.js"), imports);
				const pluginDir = join(nodeModules, "native-plugin");
				const privateQueryDir = join(pluginDir, "node_modules", "@tanstack", "react-query");
				mkdirSync(privateQueryDir, { recursive: true });
				writeFileSync(
					join(privateQueryDir, "package.json"),
					'{"name":"@tanstack/react-query","main":"index.js"}',
				);
				writeFileSync(
					join(privateQueryDir, "index.js"),
					"export function useQueryClient() { throw new Error('Private plugin context'); }",
				);
				writeFileSync(join(pluginDir, "admin.js"), imports);

				const config = createViteConfig(
					{
						serializableConfig: {},
						resolvedConfig: {} as never,
						pluginDescriptors: [],
						astroConfig: {
							root: pathToFileURL(`${root}/`),
							adapter: { name: adapter },
						} as AstroConfig,
					},
					"dev",
				);
				const aliases = Array.isArray(config.resolve?.alias) ? config.resolve.alias : [];
				const sharedPeers = ["@lingui/core", "@lingui/react", "@tanstack/react-query"];
				const viteConfig = {
					configFile: false as const,
					root,
					logLevel: "silent" as const,
					resolve: {
						...config.resolve,
						alias: aliases.map((alias) =>
							alias.find === "@emdash-cms/admin" ? { ...alias, replacement: adminDir } : alias,
						),
					},
					optimizeDeps: {
						...config.optimizeDeps,
						// Check the initial graph without letting late discovery repair it via a reload.
						noDiscovery: true,
						// Omit unrelated editor and Astro entries from this small host fixture.
						include: config.optimizeDeps?.include?.filter(
							(id) => id === "@emdash-cms/admin" || sharedPeers.some((peer) => id.endsWith(peer)),
						),
					},
				};
				const resolved = await resolveConfig(viteConfig, "serve");
				const metadata = await optimizeDeps(resolved, true);
				const admin = await import(
					pathToFileURL(metadata.optimized["@emdash-cms/admin"].file).href
				);
				const server = await createServer(viteConfig);
				try {
					await server.listen(0);
					const plugin = await server.transformRequest("/node_modules/native-plugin/admin.js");
					for (const [peer, hook] of [
						["@lingui/react", "useLingui"],
						["@tanstack/react-query", "useQueryClient"],
					]) {
						const optimized = Object.values(metadata.optimized).find(
							(dep) => dep.id.split(" > ").at(-1) === peer,
						);
						expect(optimized, `${peer} must not be private to the admin bundle`).toBeDefined();
						const file = optimized!.file;
						expect(plugin?.code).toContain(file.slice(root.length));
						const peerModule = await import(pathToFileURL(file).href);
						expect(peerModule[hook]).toBe(admin[hook]);
					}
				} finally {
					await server.close();
				}
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
		30_000,
	);
});
