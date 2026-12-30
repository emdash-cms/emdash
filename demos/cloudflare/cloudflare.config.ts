import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "emdash-demo",
		compatibilityDate: "2026-01-14",
		compatibilityFlags: ["nodejs_compat", "disable_nodejs_process_v2"],
		entrypoint: "./src/worker.ts",
		// Native Workers Caching (edge HTML in front of the Worker). Pair with cacheCloudflare() in astro.config.mjs.
		cache: {
			enabled: true,
		},
		domains: ["demo.emdashcms.com"],
		triggers: [
			triggers.scheduled({
				schedule: "* * * * *",
			}),
		],
		observability: {
			enabled: true,
		},
		env: {
			DB: bindings.d1({
				name: "emdash_db",
			}),
			MEDIA: bindings.r2({
				name: "emdash-media",
			}),
			EMDASH_ROOMS: bindings.durableObject({
				worker: "emdash-demo",
				exportName: "EmDashRoom",
			}),
			LOADER: bindings.workerLoader(),
			AI_SEARCH: bindings.aiSearchNamespace({
				namespace: "default",
			}),
		},
		exports: {
			EmDashRoom: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
