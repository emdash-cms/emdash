import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { buildPlugin } from "@emdash-cms/plugin-cli";
import type { Plugin, PluginOption } from "vite";

export interface EmDashPluginTestOptions {
	/** Plugin source directory. Defaults to the current working directory. */
	dir?: string;
}

/**
 * Configure Vitest to build a sandboxed plugin and run tests inside workerd.
 */
const runtimeVirtualModules: Record<string, string> = {
	"virtual:emdash/wait-until": "export const waitUntil = undefined;",
	"virtual:emdash/scheduler": "export const createScheduler = null;",
	"virtual:emdash/rooms": "export const createRoomHost = null;",
	"virtual:emdash/config": "export default {};",
	// Virtual modules have no package directory from which to resolve transitive dependencies.
	"virtual:emdash/dialect": `export { createDialect, createRequestScopedDb } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@emdash-cms/cloudflare/db/d1")))};`,
	"virtual:emdash/env": "export const env = undefined;",
	"virtual:emdash/build": "export const devServer = false;",
	"virtual:emdash/build-time": "export const buildTime = 0;",
	"virtual:emdash/object-cache": "export const createObjectCacheBackend = null;",
};

function runtimeVirtualModulePlugin(): Plugin {
	return {
		name: "emdash-plugin-test-runtime-virtual-modules",
		resolveId(id) {
			if (Object.hasOwn(runtimeVirtualModules, id)) return `\0${id}`;
			return null;
		},
		load(id) {
			if (!id.startsWith("\0virtual:emdash/")) return null;
			return runtimeVirtualModules[id.slice(1)] ?? null;
		},
	};
}

export function emdashPluginTest(options: EmDashPluginTestOptions = {}): PluginOption {
	const pluginDir = resolve(options.dir ?? process.cwd());
	const workerEntry = fileURLToPath(
		new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.mjs", import.meta.url),
	);

	const workerPlugin = cloudflareTest(async () => {
		// Pool workers can start concurrently, so each build needs its own artifacts.
		const outDir = await mkdtemp(join(tmpdir(), "emdash-plugin-test-"));
		let code: string;
		let manifest: string;
		try {
			const build = await buildPlugin({ dir: pluginDir, outDir });
			[code, manifest] = await Promise.all([
				readFile(build.files.runtime, "utf8"),
				readFile(build.files.manifestJson, "utf8"),
			]);
		} finally {
			await rm(outDir, { recursive: true, force: true });
		}

		return {
			main: workerEntry,
			remoteBindings: false,
			additionalExports: { PluginBridge: "WorkerEntrypoint" },
			miniflare: {
				compatibilityDate: "2026-08-20",
				compatibilityFlags: ["nodejs_compat"],
				d1Databases: ["DB"],
				r2Buckets: ["MEDIA"],
				workerLoaders: { LOADER: {} },
				bindings: {
					EMDASH_PLUGIN_CODE: code,
					EMDASH_PLUGIN_MANIFEST: manifest,
				},
			},
		};
	});

	return [runtimeVirtualModulePlugin(), workerPlugin];
}
