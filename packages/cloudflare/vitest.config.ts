import { defineConfig } from "vitest/config";

import { emdashTestPlugins } from "../core/tests/vitest-plugins.js";

export default defineConfig({
	plugins: emdashTestPlugins({ exclude: ["cloudflare:workers"] }),
	test: {
		setupFiles: ["./tests/setup/egress.ts"],
	},
});
