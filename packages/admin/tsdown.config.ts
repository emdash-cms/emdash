import { readFileSync } from "node:fs";

import { transformAsync } from "@babel/core";
import type { Plugin } from "rolldown";
import { defineConfig } from "tsdown";

const JS_TS_RE = /\.[jt]sx?$/;
const LOCALE_CATALOG_RE = /[/\\]src[/\\]locales[/\\]([^/\\]+)[/\\]messages\.mjs$/;
const SERVER_LOCALE_CATALOG_RE = /[/\\]src[/\\]locales[/\\]([^/\\]+)[/\\]server-messages\.mjs$/;
const LOCALE_ENTRY_RE = /\{[^{}]*\bcode:\s*["']([^"']+)["'][^{}]*\}/g;
const DATE_LOCALE_IMPORT_RE =
	/\bdateLocale:\s*\(\)\s*=>\s*import\(["'](react-day-picker\/locale\/[^"']+)["']\)/;
const DATE_LOCALE_FIELD_RE = /\bdateLocale:\s*\(/g;

function linguiMacroPlugin(): Plugin {
	return {
		name: "lingui-macro",
		transform: {
			filter: { id: JS_TS_RE },
			async handler(code: string, id: string) {
				if (!code.includes("@lingui")) return;
				const result = await transformAsync(code, {
					filename: id,
					plugins: ["@lingui/babel-plugin-lingui-macro"],
					parserOpts: { plugins: ["jsx", "typescript"] },
				});
				if (!result?.code) return;
				return { code: result.code, map: result.map ?? undefined };
			},
		},
	};
}

/**
 * Emits `locales-manifest.json`, mapping each locale code to the chunk that
 * holds its compiled catalog. EmDash core reads it to apply `admin.locales`.
 */
function localeManifestPlugin(): Plugin {
	return {
		name: "emdash-locale-manifest",
		generateBundle(_options, bundle) {
			const entries: [string, string][] = [];
			const serverEntries: [string, string][] = [];
			for (const output of Object.values(bundle)) {
				if (output.type !== "chunk" || !output.facadeModuleId) continue;
				const code = LOCALE_CATALOG_RE.exec(output.facadeModuleId)?.[1];
				if (code) {
					entries.push([code, output.fileName]);
					continue;
				}
				const serverCode = SERVER_LOCALE_CATALOG_RE.exec(output.facadeModuleId)?.[1];
				if (serverCode) serverEntries.push([serverCode, output.fileName]);
			}
			if (entries.length === 0) {
				this.error("No locale catalog chunks were emitted. Run `pnpm locale:compile` first.");
			}
			const locales = Object.fromEntries(entries.toSorted(([a], [b]) => a.localeCompare(b)));
			const serverLocales = Object.fromEntries(
				serverEntries.toSorted(([a], [b]) => a.localeCompare(b)),
			);
			const localeKeys = Object.keys(locales);
			const serverLocaleKeys = Object.keys(serverLocales);
			if (
				localeKeys.length !== serverLocaleKeys.length ||
				localeKeys.some((code, index) => serverLocaleKeys[index] !== code)
			) {
				this.error(
					`Server locale catalog chunks (${serverLocaleKeys.length}) do not match full locale catalog chunks (${localeKeys.length}). Run \`pnpm locale:compile\` first.`,
				);
			}
			const localesSource = readFileSync(
				new URL("./src/locales/locales.ts", import.meta.url),
				"utf8",
			);
			const expectedDateLocales = (localesSource.match(DATE_LOCALE_FIELD_RE) ?? []).length;
			const dateLocaleEntries: [string, string][] = [];
			for (const match of localesSource.matchAll(LOCALE_ENTRY_RE)) {
				const code = match[1];
				const specifier = DATE_LOCALE_IMPORT_RE.exec(match[0])?.[1];
				if (code && specifier) dateLocaleEntries.push([code, specifier]);
			}
			if (dateLocaleEntries.length !== expectedDateLocales) {
				this.error(
					`Expected ${expectedDateLocales} dateLocale entries in src/locales/locales.ts, but extracted ${dateLocaleEntries.length}.`,
				);
			}
			const dateLocales = Object.fromEntries(
				dateLocaleEntries.toSorted(([a], [b]) => a.localeCompare(b)),
			);
			this.emitFile({
				type: "asset",
				fileName: "locales-manifest.json",
				source: `${JSON.stringify({ locales, serverLocales, dateLocales }, null, "\t")}\n`,
			});
		},
	};
}

export default defineConfig({
	// locales/config and locales/emails are separate server-safe entries:
	// EmDash core imports them from API routes, where the locales barrel's
	// React/Kumo graph must not be pulled into the server bundle.
	// internal/app keeps core's declaration build from loading the full barrel's type graph.
	entry: [
		"src/index.ts",
		"src/internal/app.ts",
		"src/locales/index.ts",
		"src/locales/server.ts",
		"src/locales/config.ts",
		"src/locales/emails.ts",
		"src/portable-text-table.ts",
		"src/internal/portable-text.ts",
		"src/internal/portable-text-links.ts",
		"src/internal/portable-text-y-sync.ts",
		"src/internal/co-editing.ts",
		"src/internal/co-editing/types.ts",
		"src/html-block.ts",
		"src/internal/video-block.ts",
		"src/internal/editorial-anchors.ts",
		"src/internal/editorial-editor.ts",
		"src/internal/user-avatar.ts",
		"src/slugify.ts",
		"src/api-path.ts",
	],
	format: ["esm"],
	dts: true,
	clean: true,
	platform: "browser",
	plugins: [linguiMacroPlugin(), localeManifestPlugin()],
	// @tiptap/suggestion is intentionally bundled (devDependency)
	inlineOnly: false,
	external: [
		"react",
		"react-dom",
		"react/jsx-runtime",
		"react/jsx-dev-runtime",
		// Keep TanStack external - Vite in consumer project will need to resolve these
		"@tanstack/react-router",
		"@tanstack/react-query",
	],
});
