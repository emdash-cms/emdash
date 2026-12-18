import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
	worker: {
		name: "emdash-preview",
		compatibilityDate: "2026-01-14",
		compatibilityFlags: ["nodejs_compat", "disable_nodejs_process_v2"],
		// Custom entrypoint that exports EmDashPreviewDB
		entrypoint: "./src/worker.ts",
		observability: {
			enabled: true,
		},
		env: {
			PREVIEW_DB: bindings.durableObject({
				worker: "emdash-preview",
				exportName: "EmDashPreviewDB",
			}),
		},
		exports: {
			EmDashPreviewDB: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
