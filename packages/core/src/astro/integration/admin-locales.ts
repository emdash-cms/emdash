/**
 * Build-time support for the `admin.locales` allowlist: validates it against
 * the catalogs the installed admin package ships, and keeps excluded catalogs
 * out of the bundle by resolving their imports to the source-locale catalog.
 */

import { existsSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";

import type { Plugin } from "vite";

const SOURCE_LOCALE = "en";
const MANIFEST_FILE = "locales-manifest.json";
const QUERY_RE = /[?#].*$/;
const DATE_LOCALE_PREFIX = "react-day-picker/locale/";
const DEFAULT_DATE_LOCALE = "react-day-picker/locale/en-US";
const EMPTY_DATE_LOCALE_ID = "\0emdash-empty-date-locale";

/** Locale code mapped to its catalog chunk, relative to the admin dist directory. */
export type AdminLocaleManifest = Record<string, string>;

/** Locale code mapped to its `react-day-picker/locale/*` import specifier. */
export type AdminDateLocaleManifest = Record<string, string>;

function isStringRecord(value: unknown): value is Record<string, string> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.values(value).every((entry) => typeof entry === "string")
	);
}

function readManifestJson(adminDistPath: string): { manifestPath: string; parsed: unknown } {
	const manifestPath = resolve(adminDistPath, MANIFEST_FILE);
	try {
		return { manifestPath, parsed: JSON.parse(readFileSync(manifestPath, "utf8")) };
	} catch (error) {
		throw new Error(
			`\`admin.locales\` needs the admin locale manifest at ${manifestPath}, but it could not be read. ` +
				"Reinstall or rebuild @emdash-cms/admin.",
			{ cause: error },
		);
	}
}

/**
 * Read the locale manifest emitted by the `@emdash-cms/admin` build. Throws if
 * it is missing, malformed, lacks the source locale, or names a chunk that is
 * not in the dist directory.
 */
export function readAdminLocaleManifest(adminDistPath: string): AdminLocaleManifest {
	const { manifestPath, parsed } = readManifestJson(adminDistPath);

	const locales =
		typeof parsed === "object" && parsed !== null && "locales" in parsed
			? parsed.locales
			: undefined;
	if (!isStringRecord(locales) || !Object.hasOwn(locales, SOURCE_LOCALE)) {
		throw new Error(
			`The admin locale manifest at ${manifestPath} is invalid: expected a "locales" object ` +
				`mapping locale codes to chunk files, including "${SOURCE_LOCALE}". ` +
				"Reinstall or rebuild @emdash-cms/admin.",
		);
	}

	for (const [code, chunk] of Object.entries(locales)) {
		if (!existsSync(resolve(adminDistPath, chunk))) {
			throw new Error(
				`The admin locale manifest at ${manifestPath} lists "${chunk}" for "${code}", ` +
					"but that file does not exist. Reinstall or rebuild @emdash-cms/admin.",
			);
		}
	}

	return locales;
}

/**
 * Read the optional `serverLocales` map from the admin locale manifest, mapping
 * each locale code to its server-only catalog chunk. Returns `undefined` if an
 * older manifest does not include `serverLocales`.
 */
export function readAdminServerLocaleManifest(
	adminDistPath: string,
): AdminLocaleManifest | undefined {
	const { manifestPath, parsed } = readManifestJson(adminDistPath);
	const serverLocales =
		typeof parsed === "object" && parsed !== null && "serverLocales" in parsed
			? parsed.serverLocales
			: undefined;
	if (serverLocales === undefined) return undefined;
	if (!isStringRecord(serverLocales) || !Object.hasOwn(serverLocales, SOURCE_LOCALE)) {
		throw new Error(
			`The admin locale manifest at ${manifestPath} is invalid: expected "serverLocales" to map ` +
				`locale codes to chunk files, including "${SOURCE_LOCALE}". ` +
				"Reinstall or rebuild @emdash-cms/admin.",
		);
	}
	for (const [code, chunk] of Object.entries(serverLocales)) {
		if (!existsSync(resolve(adminDistPath, chunk))) {
			throw new Error(
				`The admin locale manifest at ${manifestPath} lists "${chunk}" for "${code}", ` +
					"but that file does not exist. Reinstall or rebuild @emdash-cms/admin.",
			);
		}
	}
	return serverLocales;
}

/**
 * Read the optional `dateLocales` map from the admin locale manifest, mapping
 * each locale code to its `react-day-picker/locale/*` specifier. Returns
 * `undefined` if an older manifest does not include `dateLocales`.
 */
export function readAdminDateLocaleManifest(
	adminDistPath: string,
): AdminDateLocaleManifest | undefined {
	const { manifestPath, parsed } = readManifestJson(adminDistPath);
	const dateLocales =
		typeof parsed === "object" && parsed !== null && "dateLocales" in parsed
			? parsed.dateLocales
			: undefined;
	if (dateLocales === undefined) return undefined;
	if (!isStringRecord(dateLocales)) {
		throw new Error(
			`The admin locale manifest at ${manifestPath} is invalid: expected "dateLocales" to map ` +
				"locale codes to react-day-picker/locale specifiers. Reinstall or rebuild @emdash-cms/admin.",
		);
	}
	return dateLocales;
}

function canonicalizeLocale(code: string): string | undefined {
	try {
		return new Intl.Locale(code.trim()).baseName;
	} catch {
		return undefined;
	}
}

/**
 * Resolve a user-supplied `admin.locales` list to the admin's own locale
 * codes. Matching ignores case and surrounding whitespace, the source locale
 * is always included first, and duplicates are dropped. Throws, naming every
 * unrecognized entry and listing the available codes, if any entry does not
 * match an available locale.
 */
export function resolveAdminLocales(requested: unknown, available: Iterable<string>): string[] {
	if (!Array.isArray(requested)) {
		throw new Error("`admin.locales` must be an array of locale codes.");
	}
	const entries: unknown[] = requested;

	const byCanonical = new Map<string, string>();
	for (const code of available) {
		byCanonical.set(canonicalizeLocale(code) ?? code, code);
	}

	const resolved = new Set([SOURCE_LOCALE]);
	const unknownEntries: string[] = [];
	for (const entry of entries) {
		const canonical = typeof entry === "string" ? canonicalizeLocale(entry) : undefined;
		const code = canonical === undefined ? undefined : byCanonical.get(canonical);
		if (code === undefined) {
			unknownEntries.push(String(JSON.stringify(entry)));
		} else {
			resolved.add(code);
		}
	}

	if (unknownEntries.length > 0) {
		const availableCodes = [...byCanonical.values()].toSorted().join(", ");
		throw new Error(
			`Unknown admin locale${unknownEntries.length === 1 ? "" : "s"} in \`admin.locales\`: ` +
				`${unknownEntries.join(", ")}. Available locales: ${availableCodes}.`,
		);
	}

	return [...resolved];
}

function toVitePath(path: string): string {
	return path.replaceAll("\\", "/");
}

function isInsideDir(filePath: string, dir: string): boolean {
	return filePath === dir || filePath.startsWith(`${dir}/`);
}

function isAdminImporter(importer: string, distDir: string, sourceDir?: string): boolean {
	const cleanImporter = toVitePath(importer).replace(QUERY_RE, "");
	return (
		isInsideDir(cleanImporter, distDir) ||
		(sourceDir !== undefined && isInsideDir(cleanImporter, sourceDir))
	);
}

function isSsrResolve(
	context: { environment?: { config?: { consumer?: string } } },
	resolveOptions?: { ssr?: boolean },
): boolean {
	return resolveOptions?.ssr === true || context.environment?.config?.consumer === "server";
}

interface AdminDateLocaleSsrOptions {
	adminDistPath: string;
	/** Set in dev when the admin package is aliased to its source. */
	adminSourcePath?: string;
}

/**
 * Vite plugin that stubs dynamic `react-day-picker/locale/*` imports from the
 * admin package during SSR builds. Date locales are only used in the browser
 * admin UI; stubbing them on the server keeps them out of server bundles even
 * when `admin.locales` is not configured.
 */
export function createAdminDateLocaleSsrPlugin(options: AdminDateLocaleSsrOptions): Plugin {
	const distDir = toVitePath(options.adminDistPath);
	const sourceDir = options.adminSourcePath ? toVitePath(options.adminSourcePath) : undefined;

	return {
		name: "emdash-admin-date-locales-ssr",
		enforce: "pre",
		resolveId(source, importer, resolveOptions) {
			if (!importer || !isSsrResolve(this, resolveOptions)) return;
			const cleanSource = source.replace(QUERY_RE, "");
			if (!cleanSource.startsWith(DATE_LOCALE_PREFIX) || cleanSource === DEFAULT_DATE_LOCALE) {
				return;
			}
			if (!isAdminImporter(importer, distDir, sourceDir)) return;
			return EMPTY_DATE_LOCALE_ID;
		},
		load(id) {
			if (id === EMPTY_DATE_LOCALE_ID) return "export {};\n";
		},
	};
}

interface AdminLocaleResolverOptions {
	adminDistPath: string;
	/** Set in dev when the admin package is aliased to its source. */
	adminSourcePath?: string;
	locales: readonly string[];
	manifest: AdminLocaleManifest;
	serverManifest?: AdminLocaleManifest;
	dateLocales?: AdminDateLocaleManifest;
}

/**
 * Vite plugin that resolves imports of excluded admin catalogs to the source
 * locale's catalog and stubs excluded `react-day-picker/locale/*` imports, so
 * excluded locales are never bundled. Covers both the built admin package
 * (hashed chunks listed in the manifest) and, in dev, the admin source
 * (`./<code>/messages.mjs` and `./<code>/server-messages.mjs`).
 */
export function createAdminLocaleResolverPlugin(options: AdminLocaleResolverOptions): Plugin {
	const { manifest, serverManifest, dateLocales } = options;
	const sourceLocaleChunk = manifest[SOURCE_LOCALE];
	if (sourceLocaleChunk === undefined) {
		throw new Error(`The admin locale manifest has no "${SOURCE_LOCALE}" catalog.`);
	}
	const sourceServerLocaleChunk = serverManifest?.[SOURCE_LOCALE];
	if (serverManifest && sourceServerLocaleChunk === undefined) {
		throw new Error(`The admin server locale manifest has no "${SOURCE_LOCALE}" catalog.`);
	}

	const allowed = new Set(options.locales);
	const distDir = toVitePath(options.adminDistPath);
	const sourceDir = options.adminSourcePath ? toVitePath(options.adminSourcePath) : undefined;
	const redirects = new Map<string, string>();
	for (const [code, chunk] of Object.entries(manifest)) {
		if (code === SOURCE_LOCALE || allowed.has(code)) continue;
		redirects.set(posix.join(distDir, chunk), posix.join(distDir, sourceLocaleChunk));
		if (sourceDir) {
			redirects.set(
				posix.join(sourceDir, "locales", code, "messages.mjs"),
				posix.join(distDir, "locales", SOURCE_LOCALE, "messages.mjs"),
			);
			redirects.set(
				posix.join(sourceDir, "locales", code, "server-messages.mjs"),
				posix.join(distDir, "locales", SOURCE_LOCALE, "server-messages.mjs"),
			);
		}
	}
	if (serverManifest && sourceServerLocaleChunk !== undefined) {
		for (const [code, chunk] of Object.entries(serverManifest)) {
			if (code === SOURCE_LOCALE || allowed.has(code)) continue;
			redirects.set(posix.join(distDir, chunk), posix.join(distDir, sourceServerLocaleChunk));
		}
	}

	const allowedDateLocales = dateLocales ? new Set<string>([DEFAULT_DATE_LOCALE]) : undefined;
	if (dateLocales && allowedDateLocales) {
		for (const code of allowed) {
			const specifier = dateLocales[code];
			if (specifier) allowedDateLocales.add(specifier);
		}
	}

	return {
		name: "emdash-admin-locales",
		enforce: "pre",
		resolveId(source, importer) {
			if (!importer) return;
			const cleanSource = source.replace(QUERY_RE, "");
			if (allowedDateLocales && cleanSource.startsWith(DATE_LOCALE_PREFIX)) {
				if (allowedDateLocales.has(cleanSource)) return;
				if (!isAdminImporter(importer, distDir, sourceDir)) return;
				return EMPTY_DATE_LOCALE_ID;
			}
			if (!source.startsWith(".")) return;
			const importerDir = posix.dirname(toVitePath(importer).replace(QUERY_RE, ""));
			return redirects.get(posix.join(importerDir, cleanSource));
		},
		load(id) {
			if (id === EMPTY_DATE_LOCALE_ID) return "export {};\n";
		},
	};
}
