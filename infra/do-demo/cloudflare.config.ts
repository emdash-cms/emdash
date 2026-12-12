import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
	accountId: "1f74638c495bc9f0330ce5c8e64c1b6b",
	worker: {
		name: "emdash-demo-do",
		compatibilityDate: "2026-02-24",
		// `experimental` + `replica_routing` enable Durable Object read replicas:
		// namespace.get() routes to the nearest replica, writes proxy to the primary.
		// NOTE: local `pnpm dev` (miniflare/workerd) does not implement replica
		// routing and throws "workerd does not support replica routing". To run this
		// site locally, temporarily drop "replica_routing" from this list; the DO
		// driver works without it (single primary, no replicas).
		compatibilityFlags: ["nodejs_compat", "experimental", "replica_routing"],
		entrypoint: "./src/worker.ts",
		// No smart placement: we want the Worker at the edge near the reader so it
		// hits the nearest read replica. Writes/auth proxy to the primary internally.
		domains: ["do-demo.emdashcms.com"],
		env: {
			NODE_OPTIONS: bindings.text("--max-old-space-size=6144"),
			DB_DO: bindings.durableObject({
				worker: "emdash-demo-do",
				exportName: "EmDashDB",
			}),
			MEDIA: bindings.r2({
				name: "emdash-demo-media",
			}),
			LOADER: bindings.workerLoader(),
			SESSION: bindings.kv({
				id: "c0e628ad55194fe4a7bc00059fcebdf5",
			}),
		},
		exports: {
			EmDashDB: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
