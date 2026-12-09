import { isBuiltin } from "node:module";

import { defineConfig } from "vitest/config";
import { BaseSequencer } from "vitest/node";

import { ShardTimesReporter, timedShardSequencer } from "../../.github/scripts/vitest-shard.mjs";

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
	"virtual:emdash/build":
		'export const devServer = true;\nexport { buildTime } from "virtual:emdash/build-time";',
	"virtual:emdash/build-time": "export const buildTime = 0;",
};

export default defineConfig({
	plugins: [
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
				if (Object.hasOwn(virtualStubs, id)) return "\0" + id;
				return null;
			},
			load(id) {
				if (!id.startsWith("\0")) return null;
				const key = id.slice(1);
				if (Object.hasOwn(virtualStubs, key)) return virtualStubs[key];
				return null;
			},
		},
	],
	test: {
		globals: true,
		sequence: {
			sequencer: timedShardSequencer(
				BaseSequencer,
				new URL("./tests/shard-times.json", import.meta.url),
			),
		},
		// Naming any reporter replaces Vitest's own choice: `agent` under a coding
		// agent, `default` plus `github-actions` in CI.
		...(process.env.GITHUB_ACTIONS === "true"
			? { reporters: ["default", "github-actions", new ShardTimesReporter()] }
			: {}),
		environment: "node",
		include: ["tests/**/*.test.ts"],
		// Server integration tests (cli, client, smoke) start real Astro dev
		// servers and need a full workspace build — run them in a dedicated
		// CI job, not via `pnpm test`.
		// The fixture has symlinked node_modules that contain test files
		// from transitive deps (zod, emdash) — exclude them too.
		exclude: [
			"tests/workerd/**",
			// Render tests import .astro components and need the Astro Vite
			// plugin -- run them via the dedicated repro config (test:repro),
			// not this plain-node config which cannot transform .astro.
			"tests/repro/**/*.render.test.ts",
			"tests/integration/smoke/**",
			"tests/integration/cli/**",
			"tests/integration/client/**",
			"tests/integration/media/**",
			"tests/integration/fixture/**",
			// Host tests have their own config: they start servers and child processes.
			"tests/hosts/**",
		],
		coverage: {
			provider: "v8",
			reporter: ["text", "json", "html"],
			thresholds: {
				statements: 80,
				branches: 80,
				functions: 80,
				lines: 80,
			},
		},
	},
});
