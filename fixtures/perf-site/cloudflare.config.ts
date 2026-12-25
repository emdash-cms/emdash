import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "emdash-perf-fixture",
		compatibilityDate: "2026-02-24",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "./src/worker.ts",
		env: {
			// Query instrumentation stays on for this query-count harness fixture.
			EMDASH_QUERY_LOG: bindings.text("1"),
			DB: bindings.d1({
				name: "emdash-perf-fixture",
				id: "local",
			}),
			MEDIA: bindings.r2({
				name: "emdash-perf-fixture-media",
			}),
		},
	},
});
