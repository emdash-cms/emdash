import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { AstroConfig } from "astro";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	readAdminLocaleManifest,
	readAdminServerLocaleManifest,
} from "../../../src/astro/integration/admin-locales.js";
import { createViteConfig, resolveAdminDist } from "../../../src/astro/integration/vite-config.js";

interface BuiltLocales {
	SUPPORTED_LOCALES: { code: string }[];
	loadMessages: (locale: string) => Promise<Record<string, unknown>>;
}

interface BuiltSsrLocales {
	resolveLocale: (locale?: string | null) => string;
	loadServerMessages: (locale: string) => Promise<Record<string, unknown>>;
}

const adminDistPath = resolveAdminDist();
const manifest = readAdminLocaleManifest(adminDistPath);
const serverManifest = readAdminServerLocaleManifest(adminDistPath) ?? {};
function normalizePath(filePath: string): string {
	return filePath.replaceAll("\\", "/");
}
const catalogLocaleByPath = new Map(
	Object.entries(manifest).map(([code, chunk]) => [
		normalizePath(resolve(adminDistPath, chunk)),
		code,
	]),
);
const serverCatalogLocaleByPath = new Map(
	Object.entries(serverManifest).map(([code, chunk]) => [
		normalizePath(resolve(adminDistPath, chunk)),
		code,
	]),
);

let workDir: string;
let bundledCatalogs: string[];
let bundledDateLocales: string[];
let ssrModuleIds: string[];
let ssrBundledFullCatalogs: string[];
let ssrBundledServerCatalogs: string[];
let ssrBundledDateLocales: string[];
let ssrAllowedFullCatalogs: string[];
let ssrAllowedServerCatalogs: string[];
let built: BuiltLocales;
let builtSsr: BuiltSsrLocales;
let builtSsrAllowed: BuiltSsrLocales;

const DATE_LOCALE_PATH_RE = /react-day-picker[/\\]dist[/\\]esm[/\\]locale[/\\]([^/\\]+)\.js$/;

beforeAll(async () => {
	workDir = mkdtempSync(join(tmpdir(), "emdash-admin-locales-build-"));
	const entry = join(workDir, "entry.js");
	writeFileSync(
		entry,
		`export { SUPPORTED_LOCALES, loadMessages } from "@emdash-cms/admin/locales";\n`,
	);

	// The project root must resolve `react`, which the admin dedupes.
	const projectRoot = resolve(import.meta.dirname, "../../..");
	const viteConfig = createViteConfig(
		{
			serializableConfig: {},
			resolvedConfig: { admin: { locales: ["en", "de"] } },
			pluginDescriptors: [],
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- createViteConfig reads only these fields.
			astroConfig: {
				root: pathToFileURL(`${projectRoot}/`),
				adapter: { name: "@astrojs/node" },
			} as AstroConfig,
		},
		"build",
	);

	const output = await build({
		configFile: false,
		logLevel: "silent",
		root: projectRoot,
		define: viteConfig.define,
		resolve: viteConfig.resolve,
		plugins: viteConfig.plugins,
		build: {
			outDir: join(workDir, "dist"),
			minify: false,
			lib: { entry, formats: ["es"], fileName: "entry" },
		},
	});

	const chunks = (Array.isArray(output) ? output : [output]).flatMap((result) =>
		"output" in result ? result.output : [],
	);
	const allModuleIds = chunks.flatMap((chunk) =>
		chunk.type === "chunk" ? Object.keys(chunk.modules).map(normalizePath) : [],
	);
	bundledCatalogs = allModuleIds.flatMap((id) => catalogLocaleByPath.get(id) ?? []).toSorted();
	bundledDateLocales = allModuleIds
		.flatMap((id) => DATE_LOCALE_PATH_RE.exec(id)?.[1] ?? [])
		.toSorted();

	const ssrEntry = join(workDir, "ssr-entry.js");
	writeFileSync(
		ssrEntry,
		[
			`export { resolveLocale } from "@emdash-cms/admin/locales/config";`,
			`export { loadServerMessages } from "@emdash-cms/admin/locales/server";`,
			`export { getInviteEmailStrings } from "@emdash-cms/admin/locales/emails";`,
			"",
		].join("\n"),
	);
	const ssrViteConfig = createViteConfig(
		{
			serializableConfig: {},
			resolvedConfig: {},
			pluginDescriptors: [],
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- createViteConfig reads only these fields.
			astroConfig: {
				root: pathToFileURL(`${projectRoot}/`),
				adapter: { name: "@astrojs/node" },
			} as AstroConfig,
		},
		"build",
	);
	const ssrOutput = await build({
		configFile: false,
		logLevel: "silent",
		root: projectRoot,
		define: ssrViteConfig.define,
		resolve: ssrViteConfig.resolve,
		plugins: ssrViteConfig.plugins,
		ssr: { noExternal: true },
		build: {
			outDir: join(workDir, "dist-ssr"),
			ssr: true,
			minify: false,
			lib: { entry: ssrEntry, formats: ["es"], fileName: "ssr-entry" },
		},
	});
	const ssrChunks = (Array.isArray(ssrOutput) ? ssrOutput : [ssrOutput]).flatMap((result) =>
		"output" in result ? result.output : [],
	);
	ssrModuleIds = ssrChunks.flatMap((chunk) =>
		chunk.type === "chunk" ? Object.keys(chunk.modules).map(normalizePath) : [],
	);
	ssrBundledFullCatalogs = ssrModuleIds
		.flatMap((id) => catalogLocaleByPath.get(id) ?? [])
		.toSorted();
	ssrBundledServerCatalogs = ssrModuleIds
		.flatMap((id) => serverCatalogLocaleByPath.get(id) ?? [])
		.toSorted();
	ssrBundledDateLocales = ssrModuleIds
		.flatMap((id) => DATE_LOCALE_PATH_RE.exec(id)?.[1] ?? [])
		.toSorted();

	const ssrAllowedOutput = await build({
		configFile: false,
		logLevel: "silent",
		root: projectRoot,
		define: viteConfig.define,
		resolve: viteConfig.resolve,
		plugins: viteConfig.plugins,
		ssr: { noExternal: true },
		build: {
			outDir: join(workDir, "dist-ssr-allowed"),
			ssr: true,
			minify: false,
			lib: { entry: ssrEntry, formats: ["es"], fileName: "ssr-entry" },
		},
	});
	const ssrAllowedChunks = (
		Array.isArray(ssrAllowedOutput) ? ssrAllowedOutput : [ssrAllowedOutput]
	).flatMap((result) => ("output" in result ? result.output : []));
	const ssrAllowedModuleIds = ssrAllowedChunks.flatMap((chunk) =>
		chunk.type === "chunk" ? Object.keys(chunk.modules).map(normalizePath) : [],
	);
	ssrAllowedFullCatalogs = ssrAllowedModuleIds
		.flatMap((id) => catalogLocaleByPath.get(id) ?? [])
		.toSorted();
	ssrAllowedServerCatalogs = ssrAllowedModuleIds
		.flatMap((id) => serverCatalogLocaleByPath.get(id) ?? [])
		.toSorted();

	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the entry re-exports these from the admin locales barrel.
	built = (await import(pathToFileURL(join(workDir, "dist", "entry.js")).href)) as BuiltLocales;
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the SSR entry re-exports these from the server-safe locale subpaths.
	builtSsr = (await import(
		pathToFileURL(join(workDir, "dist-ssr", "ssr-entry.js")).href
	)) as BuiltSsrLocales;
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the allowlisted SSR entry re-exports the same server-safe locale subpaths.
	builtSsrAllowed = (await import(
		pathToFileURL(join(workDir, "dist-ssr-allowed", "ssr-entry.js")).href
	)) as BuiltSsrLocales;
}, 60_000);

afterAll(() => {
	rmSync(workDir, { recursive: true, force: true });
});

describe("admin.locales in a Vite build", () => {
	it("bundles only the catalogs of the listed locales", () => {
		expect(bundledCatalogs).toEqual(["de", "en"]);
	});

	it("bundles only the date locales of the listed locales (plus en-US fallback)", () => {
		expect(bundledDateLocales).toEqual(["de", "en-US"]);
	});

	it("omits admin date locales from SSR builds even when admin.locales is unset", () => {
		expect(ssrBundledDateLocales).toEqual([]);
	});

	it("keeps client locale provider, full catalogs, and React/Kumo UI modules out of SSR locale loading", async () => {
		const clientModules = ssrModuleIds
			.map((id) => id.replaceAll("\\", "/"))
			.filter(
				(id) =>
					id.includes("LocaleDirectionProvider") ||
					/\/node_modules\/(?:@cloudflare\/kumo|@lingui\/react|react-dom|react)\//.test(id),
			);
		expect(clientModules).toEqual([]);
		expect(ssrBundledFullCatalogs).toEqual([]);
		expect(ssrBundledServerCatalogs).toEqual(Object.keys(serverManifest).toSorted());
		const english = await builtSsr.loadServerMessages("en");
		expect(await builtSsr.loadServerMessages("de")).not.toEqual(english);
	});

	it("bundles only the allowlisted server catalogs when admin.locales is set and serves English for excluded locales", async () => {
		expect(ssrAllowedFullCatalogs).toEqual([]);
		expect(ssrAllowedServerCatalogs).toEqual(["de", "en"]);
		const english = await builtSsrAllowed.loadServerMessages("en");
		expect(await builtSsrAllowed.loadServerMessages("de")).not.toEqual(english);
		expect(await builtSsrAllowed.loadServerMessages("fr")).toEqual(english);
	});

	it("offers only the listed locales", () => {
		expect(built.SUPPORTED_LOCALES.map((locale) => locale.code)).toEqual(["en", "de"]);
	});

	it("serves the English catalog for an unlisted locale", async () => {
		const english = await built.loadMessages("en");
		expect(await built.loadMessages("fr")).toEqual(english);
		expect(await built.loadMessages("de")).not.toEqual(english);
	});
});
