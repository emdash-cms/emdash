import { isBuiltin } from "node:module";

import type { Plugin } from "vite";

// Stub the adapter-provided virtual modules that runtime code imports.
// Individual tests still `vi.mock()` the ones they care about; this plugin
// just prevents "cannot find package" errors when a test pulls in a chunk
// of core that happens to touch one transitively. Mirrors the pattern the
// Astro integration's vite plugin uses at build time.
const virtualStubs: Record<string, string> = {
	"virtual:emdash/wait-until": "export const waitUntil = undefined;",
	// jsdom import analysis resolves even caught dynamic imports before running them.
	// Node has no Workers lifetime extender; tests can mock it when needed.
	"cloudflare:workers": "export const waitUntil = undefined;",
	// No timer heartbeat under test — like the Cloudflare adapter's output.
	"virtual:emdash/scheduler": "export const createScheduler = null;",
	// No object cache under test — like a site that configures none.
	"virtual:emdash/object-cache":
		"export const createObjectCache = undefined; export const objectCacheConfig = {};",
	// No room host under test — like any adapter with co-editing off.
	"virtual:emdash/rooms": "export const createRoomHost = null;",
	// Default-export an empty config so modules that read top-level fields
	// (e.g. `virtualConfig?.i18n?.defaultLocale`) don't blow up on import.
	// Tests that need real config still `vi.mock(...)` their own.
	"virtual:emdash/config": "export default {};",
	// No Cloudflare bindings under test — like a Node build. Callers fall
	// back to `import.meta.env`.
	"virtual:emdash/env": "export const env = undefined;",
	// Nothing was built under test, so there is no build dimension to fold
	// into cache validators. Tests that need one still `vi.mock(...)`.
	// `devServer` is true so dev-only route handlers stay reachable, matching
	// Vitest's default `import.meta.env.DEV`.
	"virtual:emdash/build": "export const devServer = true;",
	"virtual:emdash/build-time": "export const buildTime = 0;",
	"virtual:emdash/admin-loader":
		"export async function loadPluginAdmins() { return { pluginAdmins: {} }; }",
	"virtual:emdash/auth-providers": "export const authProviders = {};",
};

/**
 * Vite plugins that let tests import core source: Node built-ins stay
 * external and adapter-provided virtual modules resolve to stubs.
 */
export function emdashTestPlugins(options: { exclude?: string[] } = {}): Plugin[] {
	const excluded = new Set(options.exclude);
	return [
		{
			// Vitest externalizes the built-ins in `builtinModules`, which on Node.js 22 leaves out
			// prefix-only ones such as `node:sqlite`, so jsdom tests would try to bundle them.
			name: "emdash-node-builtins",
			enforce: "pre",
			resolveId(id) {
				return isBuiltin(id) ? { id, external: true } : null;
			},
		},
		{
			name: "emdash-virtual-stubs",
			resolveId(id) {
				// Object.hasOwn — not `in` — so prototype-chain properties
				// (toString, hasOwnProperty, etc.) aren't accidentally matched.
				if (Object.hasOwn(virtualStubs, id) && !excluded.has(id)) return "\0" + id;
				return null;
			},
			load(id) {
				if (!id.startsWith("\0")) return null;
				const key = id.slice(1);
				if (Object.hasOwn(virtualStubs, key) && !excluded.has(key)) return virtualStubs[key];
				return null;
			},
		},
	];
}
