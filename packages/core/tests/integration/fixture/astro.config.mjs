/**
 * Minimal Astro config for e2e tests.
 *
 * Uses EMDASH_TEST_DB env var for the database path so each
 * test run gets an isolated database.
 */
import { fileURLToPath } from "node:url";

import node from "@astrojs/node";
import react from "@astrojs/react";
import { colorPlugin } from "@emdash-cms/plugin-color";
import { defineConfig } from "astro/config";
import emdash, { local } from "emdash/astro";
import { sqlite } from "emdash/db";

const dbUrl = process.env.EMDASH_TEST_DB || "file:./test.db";
const uploadsDir = process.env.EMDASH_TEST_UPLOADS || "./uploads";
const viteCacheDir = process.env.EMDASH_TEST_VITE_CACHE || undefined;
const _rawMaxUploadSize = process.env.EMDASH_MAX_UPLOAD_SIZE
	? parseInt(process.env.EMDASH_MAX_UPLOAD_SIZE, 10)
	: undefined;
const maxUploadSize =
	_rawMaxUploadSize !== undefined && Number.isFinite(_rawMaxUploadSize) && _rawMaxUploadSize > 0
		? _rawMaxUploadSize
		: undefined;

export default defineConfig({
	base: process.env.EMDASH_TEST_BASE || undefined,
	output: process.env.EMDASH_TEST_OUTPUT === "static" ? "static" : "server",
	adapter: node({
		mode: process.env.EMDASH_TEST_NODE_MODE === "middleware" ? "middleware" : "standalone",
	}),
	integrations: [
		react(),
		emdash({
			database: sqlite({ url: dbUrl }),
			auth:
				process.env.EMDASH_TEST_EXTERNAL_AUTH === "1"
					? {
							type: "test-external",
							entrypoint: fileURLToPath(new URL("./external-auth.ts", import.meta.url)),
							config: {},
						}
					: undefined,
			storage: local({ directory: uploadsDir, baseUrl: "/_emdash/api/media/file" }),
			maxUploadSize,
			plugins: [colorPlugin()],
			coEditing: process.env.EMDASH_TEST_CO_EDITING === "1",
		}),
	],
	i18n: {
		defaultLocale: "en",
		locales: ["en", "fr", "es"],
		fallback: { fr: "en", es: "en" },
	},
	devToolbar: { enabled: false },
	vite: {
		cacheDir: viteCacheDir,
		server: {
			fs: {
				// When running from a temp dir, node_modules is symlinked back to the
				// monorepo. Vite needs permission to serve files from the real paths.
				strict: false,
			},
		},
	},
});
