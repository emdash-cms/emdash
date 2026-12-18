import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import type { AstroConfig } from "astro";
import * as coreVite from "vite";
import { describe, expect, it } from "vitest";

import { createViteConfig } from "../../../src/astro/integration/vite-config.js";

const extensions = ["js", "cjs", "mjs"] as const;

function write(root: string, path: string, contents: string): void {
	const destination = join(root, path);
	mkdirSync(dirname(destination), { recursive: true });
	writeFileSync(destination, contents);
}

function runNative(entry: string): { answer: string } {
	return JSON.parse(
		execFileSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`const module = await import(process.argv[1]);
console.log(JSON.stringify({ answer: (module.default ?? module).answer }));
process.exit(0);`,
				pathToFileURL(entry).href,
			],
			{ encoding: "utf8", timeout: 15_000 },
		),
	);
}

describe("compiled native admin entries", () => {
	it.each(
		extensions.flatMap((extension) =>
			(["core", "astro"] as const).map((viteSource) => ({ extension, viteSource })),
		),
	)(
		"preserves $viteSource Vite's compiled .$extension entry behavior",
		async ({ extension, viteSource }) => {
			const root = mkdtempSync(join(tmpdir(), "emdash-vite-compiled-compat-"));
			try {
				const require = createRequire(import.meta.url);
				const vite =
					viteSource === "core"
						? coreVite
						: await import(
								pathToFileURL(createRequire(require.resolve("astro/package.json")).resolve("vite"))
									.href
							);
				write(root, "package.json", '{"type":"module"}');
				write(
					root,
					"node_modules/native-plugin/package.json",
					JSON.stringify({
						name: "native-plugin",
						type: "commonjs",
						exports: { "./admin": `./admin.${extension}` },
					}),
				);
				write(
					root,
					"node_modules/native-plugin/admin.js",
					'const chain = require("esm-chain"); exports.answer = chain.value;',
				);
				write(
					root,
					"node_modules/native-plugin/admin.cjs",
					'const chain = require("esm-chain"); exports.answer = chain.value;',
				);
				write(
					root,
					"node_modules/native-plugin/admin.mjs",
					'import { value } from "esm-chain"; export const answer = value;',
				);
				write(
					root,
					"node_modules/esm-chain/package.json",
					'{"name":"esm-chain","type":"module","main":"index.js"}',
				);
				write(
					root,
					"node_modules/esm-chain/index.js",
					'import commonjs from "transitive-commonjs"; export const value = commonjs.value;',
				);
				write(
					root,
					"node_modules/transitive-commonjs/package.json",
					'{"name":"transitive-commonjs","main":"index.js"}',
				);
				write(
					root,
					"node_modules/transitive-commonjs/index.js",
					'module.exports = { value: "converted" };',
				);
				write(
					root,
					"registry.js",
					' import * as admin from "native-plugin/admin"; export const answer = admin.answer;',
				);

				const astroConfig = {
					root: pathToFileURL(`${root}/`),
					adapter: { name: "@astrojs/node" },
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
				const viteConfig = {
					configFile: false as const,
					root,
					logLevel: "silent" as const,
					plugins: config.plugins,
					resolve: config.resolve,
					ssr: { noExternal: ["native-plugin", "esm-chain", "transitive-commonjs"] },
					optimizeDeps: {
						...config.optimizeDeps,
						entries: [join(root, "registry.js")],
						include: [],
						holdUntilCrawlEnd: false,
					},
				};
				const server = await vite.createServer(viteConfig);
				try {
					await server.listen(0);
					// Treat every served file as ESM, just as the browser does. Node's
					// native .cjs loader would otherwise hide missing Vite conversion.
					const snapshots = new Map<string, string>();
					async function snapshot(url: string): Promise<string> {
						const cached = snapshots.get(url);
						if (cached) return cached;
						const target = join(root, "browser-modules", `${snapshots.size}.mjs`);
						snapshots.set(url, target);
						const result = await server.transformRequest(url);
						expect(result).toBeTruthy();
						let code = result!.code;
						for (const match of result!.code.matchAll(/\b(?:from|import)\s+(["'])([^"']+)\1/g)) {
							const dependency = new URL(match[2], new URL(url, "http://fixture.test"));
							const copied = await snapshot(dependency.pathname + dependency.search);
							code = code.replace(
								match[0],
								match[0].replace(
									match[1] + match[2] + match[1],
									JSON.stringify(pathToFileURL(copied).href),
								),
							);
						}
						mkdirSync(dirname(target), { recursive: true });
						writeFileSync(target, code);
						return target;
					}
					expect(runNative(await snapshot("/registry.js"))).toEqual({ answer: "converted" });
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
				expect(runNative(join(root, "dist/registry.js"))).toEqual({ answer: "converted" });
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
		30_000,
	);
});
