import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { configDefaults, defineConfig } from "vitest/config";
import { BaseSequencer } from "vitest/node";

import { ShardTimesReporter, timedShardSequencer } from "../../.github/scripts/vitest-shard.mjs";

// Pin a non-UTC timezone so timestamp-parsing tests catch local-vs-UTC bugs.
const contextOptions = { timezoneId: "America/New_York" };
const touchScreenTests = "tests/**/*.touch.test.{ts,tsx}";
// Sizes tests/editor/schema-safety.test.ts runs at on demand.
const schemaSafetyEnv = Object.fromEntries(
	["RUNS", "EDITS", "SEED_START"].flatMap((name) => {
		const value = process.env[name];
		return value ? [[name, value]] : [];
	}),
);

export default defineConfig({
	resolve: { dedupe: ["react", "react-dom"] },
	optimizeDeps: {
		include: [
			"@cloudflare/kumo/primitives/combobox",
			"@cloudflare/kumo/primitives/scroll-area",
			"@codemirror/autocomplete",
			"@codemirror/commands",
			"@codemirror/lang-css",
			"@codemirror/lang-html",
			"@codemirror/lang-javascript",
			"@codemirror/language",
			"@codemirror/state",
			"@codemirror/view",
			"@lezer/highlight",
			"lib0/buffer",
			"lib0/decoding",
			"lib0/encoding",
			"lib0/hash/sha256",
			"y-protocols/awareness",
			"y-protocols/sync",
			"react-image-crop",
			"date-fns",
			"react-day-picker/locale/*",
		],
	},
	plugins: [
		react({
			babel: {
				plugins: [
					// Match the admin package build so production-fallback tests keep source messages.
					["@lingui/babel-plugin-lingui-macro", { stripMessageField: false }],
				],
			},
		}),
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
		include: ["tests/**/*.test.{ts,tsx}"],
		setupFiles: ["./tests/setup.ts"],
		env: schemaSafetyEnv,
		browser: {
			enabled: true,
			provider: playwright({ contextOptions }),
			instances: [
				{ browser: "chromium", exclude: [...configDefaults.exclude, touchScreenTests] },
				// Test files run one after another on a shared page, and turning touch
				// emulation off resets its hover and pointer to the machine's own devices,
				// none on Linux CI. Touch-screen tests get pages that start as touch screens.
				{
					browser: "chromium",
					name: "chromium-touch",
					include: [touchScreenTests],
					provider: playwright({ contextOptions: { ...contextOptions, hasTouch: true } }),
				},
			],
			headless: true,
			// Desktop-width viewport: the content editor's settings panel is a
			// slide-in sheet below lg (1024px), which would make its controls
			// unreachable for the tests that exercise them directly.
			viewport: { width: 1280, height: 800 },
		},
	},
});
