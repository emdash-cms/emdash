import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "my-emdash-site",
		compatibilityDate: "2026-02-24",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "./src/worker.ts",
		// Site imports and exports need Workers Paid; Free's 10 ms CPU limit is unsuitable for media hashing.
		// For larger transfers, optionally set a higher CPU limit and redeploy after changing the plan or setting.
		// limits: {
		// 	cpuMs: 300000,
		// },
		triggers: [
			triggers.scheduled({
				schedule: "* * * * *",
			}),
		],
		env: {
			DB: bindings.d1({
				name: "my-emdash-site",
			}),
			MEDIA: bindings.r2({
				name: "my-emdash-media",
			}),
			EMDASH_ENCRYPTION_KEY: bindings.secret(),
			EMDASH_ROOMS: bindings.durableObject({
				worker: "my-emdash-site",
				exportName: "EmDashRoom",
			}),
			// Sandboxed plugins require Worker Loader, available on Workers paid plans. Uncomment to enable:
			// LOADER: bindings.workerLoader(),
		},
		exports: {
			EmDashRoom: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
