import { defineConfig, devices } from "@playwright/test";

import baseConfig from "./playwright.config";

export default defineConfig(baseConfig, {
	testMatch: [
		"portable-text-table.spec.ts",
		"plugin-fixture-image.spec.ts",
		"visual-editing-image-grid.spec.ts",
	],
	testIgnore: [],
	timeout: 60_000,
	// Finish inside the CI job's limit so the report still gets written.
	globalTimeout: 15 * 60_000,
	projects: [
		{
			name: "chromium",
			use: { ...devices["Desktop Chrome"] },
		},
		{
			name: "firefox",
			grep: /@table-cross-engine|@image-grid-cross-engine/,
			use: { ...devices["Desktop Firefox"] },
		},
		{
			name: "webkit",
			grep: /@table-cross-engine|@image-grid-cross-engine/,
			use: { ...devices["Desktop Safari"] },
		},
	],
});
