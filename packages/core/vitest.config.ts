import { defineConfig } from "vitest/config";
import { BaseSequencer } from "vitest/node";

import { ShardTimesReporter, timedShardSequencer } from "../../.github/scripts/vitest-shard.mjs";
import { emdashTestPlugins } from "./tests/vitest-plugins.js";

export default defineConfig({
	plugins: emdashTestPlugins(),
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
		setupFiles: ["./tests/setup/egress.ts"],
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
