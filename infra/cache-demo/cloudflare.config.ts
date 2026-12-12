import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	accountId: "1f74638c495bc9f0330ce5c8e64c1b6b",
	worker: {
		name: "emdash-demo-cache",
		compatibilityDate: "2026-02-24",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "./src/worker.ts",
		domains: ["cache-demo.emdashcms.com"],
		placement: {
			mode: "targeted",
			region: "aws:eu-west-2",
		},
		env: {
			NODE_OPTIONS: bindings.text("--max-old-space-size=6144"),
			DB: bindings.d1({
				name: "emdash-demo-blog",
				id: "9361329b-a0f6-4c59-a184-74747a705e54",
			}),
			MEDIA: bindings.r2({
				name: "emdash-demo-media",
			}),
			LOADER: bindings.workerLoader(),
			SESSION: bindings.kv({
				id: "045dd0600977420992277da020ae2df3",
			}),
		},
	},
});
