import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
	worker: {
		name: "emdash-e2e-fixture-cloudflare",
		compatibilityDate: "2026-01-14",
		compatibilityFlags: ["nodejs_compat", "disable_nodejs_process_v2"],
		entrypoint: "./src/worker.ts",
		env: {
			DB: bindings.d1({
				name: "emdash_e2e",
				id: "emdash-e2e-local",
			}),
			MEDIA: bindings.r2({
				name: "emdash-e2e-media",
			}),
			EMDASH_ENCRYPTION_KEY: bindings.secret(),
			// Co-editing rooms, one Durable Object per entry being edited
			EMDASH_ROOMS: bindings.durableObject({
				worker: "emdash-e2e-fixture-cloudflare",
				exportName: "EmDashRoom",
			}),
			LOADER: bindings.workerLoader(),
		},
		exports: {
			EmDashRoom: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
