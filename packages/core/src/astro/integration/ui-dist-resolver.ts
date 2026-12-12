/**
 * Build-time deduplication for EmDash's source-shipped Astro components and
 * `.astro` routes.
 *
 * `.astro` files ship as raw source so the consumer's Astro build compiles
 * their templates. When those files import runtime modules (queries, settings,
 * taxonomies, page/SEO helpers, auth), relative and `#` imports normally
 * resolve to `src/*.ts`, causing Vite to bundle a second copy of EmDash's
 * runtime alongside the precompiled `dist/*.mjs` used by middleware and routes.
 *
 * This plugin redirects imports from EmDash's `src/` files to the matching
 * precompiled `dist/*.mjs` entry when one exists, so both sides share one
 * module graph during builds.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { posix, resolve } from "node:path";

import type { Plugin } from "vite";

const QUERY_RE = /(?<=.)[?#].*$/;
const JS_OR_TS_EXT_RE = /\.[cm]?[jt]sx?$/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:\//;

function toVitePath(filePath: string): string {
	return filePath.replaceAll("\\", "/");
}

function stripFsPrefix(filePath: string): string {
	if (!filePath.startsWith("/@fs/")) return filePath;
	const rest = filePath.slice("/@fs/".length);
	return WINDOWS_DRIVE_RE.test(rest) || rest.startsWith("//") ? rest : `/${rest}`;
}

function normalizeDriveCase(filePath: string): string {
	return WINDOWS_DRIVE_RE.test(filePath)
		? `${filePath[0]!.toLowerCase()}${filePath.slice(1)}`
		: filePath;
}

function joinVitePath(base: string, rel: string): string {
	const uncPrefix = base.startsWith("//") ? "/" : "";
	return `${uncPrefix}${posix.join(base, rel)}`;
}

function isInsideDir(filePath: string, normalizedDir: string): boolean {
	const normalized = normalizeDriveCase(filePath);
	return normalized === normalizedDir || normalized.startsWith(`${normalizedDir}/`);
}

function safeRealpath(filePath: string): string {
	try {
		return realpathSync(filePath);
	} catch {
		return filePath;
	}
}

function readSubpathImports(packageRoot: string): Record<string, string> {
	try {
		const raw: unknown = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
		if (typeof raw !== "object" || raw === null || !("imports" in raw)) {
			return {};
		}
		const imports = raw.imports;
		if (typeof imports !== "object" || imports === null || Array.isArray(imports)) {
			return {};
		}
		const map: Record<string, string> = {};
		for (const [key, value] of Object.entries(imports)) {
			if (typeof value === "string") map[key] = value;
		}
		return map;
	} catch {
		return {};
	}
}

function resolveSubpathImport(
	specifier: string,
	subpathImports: Record<string, string>,
): string | undefined {
	const exact = subpathImports[specifier];
	if (exact !== undefined) return exact;
	for (const [pattern, target] of Object.entries(subpathImports)) {
		if (!pattern.endsWith("/*") || !target.endsWith("/*")) continue;
		const prefix = pattern.slice(0, -1);
		if (specifier.startsWith(prefix)) {
			return `${target.slice(0, -1)}${specifier.slice(prefix.length)}`;
		}
	}
	return undefined;
}

interface MatchedCoreImporter {
	/** Normalized importer path under `realSrcDir` (used for path resolution). */
	realPath: string;
	/** Package root matching the importer's path identity (symlink root when `preserveSymlinks` is active). */
	outputRoot: string;
}

export interface CoreUiDistResolverOptions {
	corePackageRoot: string;
}

/**
 * Vite plugin that redirects imports from EmDash's source-shipped UI
 * components and `.astro` routes to the corresponding precompiled `dist/*.mjs`
 * entry during builds.
 */
export function createCoreUiDistResolverPlugin(options: CoreUiDistResolverOptions): Plugin {
	const coreRoot = toVitePath(safeRealpath(options.corePackageRoot));
	const srcDir = `${coreRoot}/src`;
	const normalizedSrcDir = normalizeDriveCase(srcDir);
	const distDir = `${coreRoot}/dist`;
	const subpathImports = readSubpathImports(options.corePackageRoot);
	const distExistsCache = new Map<string, string | null>();
	const canonicalImporterCache = new Map<string, MatchedCoreImporter | null>();

	function matchCoreSrcImporter(importer: string): MatchedCoreImporter | undefined {
		const clean = stripFsPrefix(toVitePath(importer).replace(QUERY_RE, ""));
		if (isInsideDir(clean, normalizedSrcDir)) {
			return { realPath: clean, outputRoot: coreRoot };
		}

		const cached = canonicalImporterCache.get(clean);
		if (cached !== undefined) return cached ?? undefined;

		let matched: MatchedCoreImporter | null = null;
		// When `resolve.preserveSymlinks` is enabled, derive the package root from
		// the importer's symlinked path so redirected dist IDs match Vite's other
		// imports from the same symlinked package.
		if (clean.includes("/src/")) {
			const real = toVitePath(safeRealpath(clean));
			if (isInsideDir(real, normalizedSrcDir)) {
				const relFromRealSrc = real.slice(srcDir.length + 1);
				const suffix = `/src/${relFromRealSrc}`;
				const outputRoot = normalizeDriveCase(clean).endsWith(normalizeDriveCase(suffix))
					? clean.slice(0, clean.length - suffix.length)
					: coreRoot;
				matched = { realPath: real, outputRoot };
			}
		}
		canonicalImporterCache.set(clean, matched);
		return matched ?? undefined;
	}

	function lookupDistRelPath(srcRelPath: string): string | undefined {
		const hasJsOrTsExt = JS_OR_TS_EXT_RE.test(srcRelPath);
		const normalized = hasJsOrTsExt ? srcRelPath.replace(JS_OR_TS_EXT_RE, "") : srcRelPath;
		if (
			normalized.startsWith("components/") ||
			normalized.endsWith(".astro") ||
			normalized.endsWith(".css")
		) {
			return undefined;
		}
		const cacheKey = hasJsOrTsExt ? `f:${normalized}` : `a:${normalized}`;
		const cached = distExistsCache.get(cacheKey);
		if (cached !== undefined) return cached ?? undefined;

		const fileRel = `${normalized}.mjs`;
		let hit: string | null = existsSync(`${distDir}/${fileRel}`) ? fileRel : null;
		if (hit === null && !hasJsOrTsExt) {
			const indexRel = `${normalized}/index.mjs`;
			if (existsSync(`${distDir}/${indexRel}`)) hit = indexRel;
		}
		distExistsCache.set(cacheKey, hit);
		return hit ?? undefined;
	}

	return {
		name: "emdash-core-ui-dist-resolver",
		apply: "build",
		enforce: "pre",
		resolveId(source, importer) {
			if (!importer) return;
			const matchedImporter = matchCoreSrcImporter(importer);
			if (!matchedImporter) return;

			const queryMatch = source.match(QUERY_RE);
			const query = queryMatch ? queryMatch[0] : "";
			const cleanSource = query ? source.slice(0, -query.length) : source;
			let resolvedSrcPath: string | undefined;

			if (cleanSource.startsWith(".")) {
				const importerDir = posix.dirname(matchedImporter.realPath);
				const uncPrefix =
					matchedImporter.realPath.startsWith("//") && !importerDir.startsWith("//") ? "/" : "";
				resolvedSrcPath = joinVitePath(`${uncPrefix}${importerDir}`, cleanSource);
			} else if (cleanSource.startsWith("#")) {
				const target = resolveSubpathImport(cleanSource, subpathImports);
				if (!target) return;
				resolvedSrcPath = joinVitePath(coreRoot, target);
			} else {
				return;
			}

			if (!isInsideDir(resolvedSrcPath, normalizedSrcDir)) return;
			const relFromSrc = resolvedSrcPath.slice(srcDir.length + 1);
			if (!relFromSrc) return;

			const distRelPath = lookupDistRelPath(relFromSrc);
			return distRelPath ? `${matchedImporter.outputRoot}/dist/${distRelPath}${query}` : undefined;
		},
	};
}
