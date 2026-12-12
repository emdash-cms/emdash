import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	accountId: "1f74638c495bc9f0330ce5c8e64c1b6b",
	worker: {
		name: "emdash-plugins-site",
		compatibilityDate: "2026-08-22",
		compatibilityFlags: ["nodejs_compat"],
		cache: {
			enabled: true,
		},
		domains: ["plugins.emdashcms.com"],
		observability: {
			enabled: true,
		},
		env: {
			NODE_OPTIONS: bindings.text("--max-old-space-size=6144"),
		},
	},
});
