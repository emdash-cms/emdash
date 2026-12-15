import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "docs",
		compatibilityDate: "2026-03-01",
		compatibilityFlags: ["global_fetch_strictly_public", "nodejs_compat"],
		entrypoint: "./src/worker.ts",
		domains: ["docs.emdashcms.com"],
		observability: {
			enabled: true,
		},
		env: {
			NODE_OPTIONS: bindings.text("--max-old-space-size=6144"),
			ASSETS: bindings.assets(),
			AI_SEARCH: bindings.aiSearch({
				name: "emdash-docs",
				dev: {
					remote: true,
				},
			}),
		},
	},
});
