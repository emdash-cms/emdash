import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
	accountId: "1f74638c495bc9f0330ce5c8e64c1b6b",
	worker: {
		name: "emdash-demo-do-solo",
		compatibilityDate: "2026-02-24",
		// NO "replica_routing": this is the single-primary DO baseline. It isolates
		// the cost of the DO/RPC architecture itself from the read-replica routing,
		// so the perf dashboard can attribute any do-demo vs do-solo-demo delta to
		// replicas specifically. "experimental" is kept for parity with do-demo.
		compatibilityFlags: ["nodejs_compat", "experimental"],
		entrypoint: "./src/worker.ts",
		domains: ["do-solo-demo.emdashcms.com"],
		env: {
			NODE_OPTIONS: bindings.text("--max-old-space-size=6144"),
			DB_DO: bindings.durableObject({
				worker: "emdash-demo-do-solo",
				exportName: "EmDashDB",
			}),
			MEDIA: bindings.r2({
				name: "emdash-demo-media",
			}),
			LOADER: bindings.workerLoader(),
			SESSION: bindings.kv({
				id: "7d54671b952a4df5987e475f9e6d3c6a",
			}),
		},
		exports: {
			EmDashDB: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
