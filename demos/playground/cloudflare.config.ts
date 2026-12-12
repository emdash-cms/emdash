import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig(({ isPreview }) => ({
	worker: {
		name: "emdash-playground",
		compatibilityDate: "2026-02-24",
		compatibilityFlags: ["nodejs_compat"],
		previewUrls: true,
		// Custom entrypoint that exports EmDashPreviewDB
		entrypoint: "./src/worker.ts",
		domains: [
			{
				hostname: "try.emdashcms.com",
				production: true,
				previews: true,
			},
		],
		observability: {
			enabled: true,
		},
		env: {
			PLAYGROUND_DB: bindings.durableObject({
				worker: "emdash-playground",
				exportName: "EmDashPreviewDB",
			}),
			SESSION: bindings.kv({
				id: isPreview ? "efd741f1e4d1443e841a187b3a4cb023" : "753be2785dfb4da886e837a90cd9a21a",
			}),
		},
		exports: {
			EmDashPreviewDB: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
}));
