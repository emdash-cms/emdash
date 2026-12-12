import { access, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, parse, resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface CloudflareConfigModule {
	loadAndParseConfig?: (
		configPath: string,
		ctx: { isPreview: boolean; mode: string | undefined },
	) => Promise<unknown>;
	convertToWranglerConfig?: (config: unknown) => unknown;
}

export interface LoadedCloudflareConfig {
	rawConfig: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const CLOUDFLARE_CONFIG_FILENAME = "cloudflare.config.ts";
const CLOUDFLARE_CONFIG_EXT_PATTERN = /\.[cm]?[jt]s$/i;
const PNPM_VIRTUAL_STORE_ENTRY_PATTERN = /^(.*[/\\]node_modules[/\\]\.pnpm[/\\][^/\\]+)/;

export { CLOUDFLARE_CONFIG_FILENAME };

export function isCloudflareConfigPath(configPath: string): boolean {
	return CLOUDFLARE_CONFIG_EXT_PATTERN.test(configPath);
}

function resolveExportTarget(entry: unknown): string | null {
	if (typeof entry === "string") return entry;
	if (Array.isArray(entry)) {
		for (const candidate of entry) {
			const resolved = resolveExportTarget(candidate);
			if (resolved) return resolved;
		}
		return null;
	}
	if (!isRecord(entry)) return null;
	for (const condition of ["import", "node", "default"]) {
		if (condition in entry) {
			const resolved = resolveExportTarget(entry[condition]);
			if (resolved) return resolved;
		}
	}
	return null;
}

async function resolvePackageDirInNodeModules(
	packageName: string,
	baseDir: string,
): Promise<string | null> {
	const candidateDir = resolve(baseDir, "node_modules", packageName);
	try {
		await access(resolve(candidateDir, "package.json"));
		return await realpath(candidateDir).catch(() => candidateDir);
	} catch {
		return null;
	}
}

async function resolvePackageDirFromAnchor(
	packageName: string,
	anchorDir: string,
	stopAt: string | undefined,
): Promise<string | null> {
	let current = resolve(anchorDir);
	const fsRoot = parse(current).root;
	for (;;) {
		const found = await resolvePackageDirInNodeModules(packageName, current);
		if (found) return found;
		if (current === fsRoot) break;
		if (stopAt && current === stopAt) break;
		current = dirname(current);
	}
	return null;
}

/**
 * Determine the highest directory an anchor walk may reach without escaping
 * its own package or pnpm virtual-store entry into a shared workspace root.
 */
function anchorStopDir(anchorDir: string, currentDir: string): string {
	const normalized = resolve(anchorDir);
	// Inside a pnpm virtual store entry (.../node_modules/.pnpm/<pkg>/node_modules/<name>),
	// stop at `<pkg>` so sibling store dependencies are visible without walking
	// out into the workspace root's `node_modules`.
	const pnpmMatch = normalized.match(PNPM_VIRTUAL_STORE_ENTRY_PATTERN);
	if (pnpmMatch?.[1]) {
		return pnpmMatch[1];
	}
	if (isSameOrInside(normalized, currentDir)) {
		return currentDir;
	}
	return normalized;
}

/**
 * Resolve a package's ESM entrypoint from its directory. Needed because
 * `@cloudflare/config` only exports an `"import"` condition (no `"require"`),
 * so `createRequire().resolve()` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`
 * and `import.meta.resolve()` ignores its parent argument unless
 * `--experimental-import-meta-resolve` is enabled.
 */
async function resolveEsmEntryFromDir(pkgDir: string): Promise<string | null> {
	try {
		const raw = await readFile(resolve(pkgDir, "package.json"), "utf8");
		const pkg: unknown = JSON.parse(raw);
		if (!isRecord(pkg)) return null;

		if ("exports" in pkg && pkg.exports !== null && pkg.exports !== undefined) {
			const exportsField = pkg.exports;
			let entryRel: string | null = null;
			if (typeof exportsField === "string" || Array.isArray(exportsField)) {
				entryRel = resolveExportTarget(exportsField);
			} else if (isRecord(exportsField)) {
				entryRel =
					"." in exportsField
						? resolveExportTarget(exportsField["."])
						: resolveExportTarget(exportsField);
			}
			return entryRel ? resolve(pkgDir, entryRel) : null;
		}

		const fallback =
			typeof pkg.module === "string" ? pkg.module : typeof pkg.main === "string" ? pkg.main : null;
		return fallback ? resolve(pkgDir, fallback) : null;
	} catch {
		return null;
	}
}

function isSameOrInside(candidate: string, ancestor: string): boolean {
	const rel = candidate.slice(ancestor.length);
	return (
		candidate === ancestor ||
		(candidate.startsWith(ancestor) && (rel.startsWith("/") || rel.startsWith("\\")))
	);
}

/**
 * Walk upward from `anchorDir` looking for `@cloudflare/config`, stopping at
 * `stopAt` so a local anchor does not climb into parent workspace directories
 * before sibling local anchors at the same level are checked.
 */
async function resolveCloudflareConfigFromAnchor(
	anchorDir: string,
	stopAt?: string,
): Promise<string | null> {
	const foundDir = await resolvePackageDirFromAnchor("@cloudflare/config", anchorDir, stopAt);
	return foundDir ? resolveEsmEntryFromDir(foundDir) : null;
}

/**
 * Resolve `@cloudflare/config` from a project that uses `cloudflare.config.ts`.
 * Prefers the active Astro/Vite adapter chain (`@astrojs/cloudflare`,
 * `@cloudflare/vite-plugin`) over `cf` across ancestor directories so a local
 * `cf` install cannot shadow the adapter parser used by the build, while
 * keeping each anchor walk bounded to its own package / pnpm virtual-store
 * entry before climbing upward.
 */
async function resolveCloudflareConfigEntry(projectRoot: string): Promise<string | null> {
	const dirs: Array<{ dir: string; realDir: string }> = [];
	let current = resolve(projectRoot);
	const fsRoot = parse(current).root;

	for (;;) {
		const realDir = await realpath(current).catch(() => current);
		dirs.push({ dir: current, realDir });
		if (current === fsRoot) break;
		current = dirname(current);
	}

	const tryAnchor = (anchor: string, realDir: string) =>
		resolveCloudflareConfigFromAnchor(anchor, anchorStopDir(anchor, realDir));

	// Pass 1: direct `@cloudflare/config` or active Astro/Vite adapter chain, nearest directory first.
	for (const { dir, realDir } of dirs) {
		const directDir = await resolvePackageDirInNodeModules("@cloudflare/config", dir);
		if (directDir) {
			const entry = await resolveEsmEntryFromDir(directDir);
			if (entry) return entry;
		}

		const astroCloudflareDir = await resolvePackageDirInNodeModules("@astrojs/cloudflare", dir);
		if (astroCloudflareDir) {
			const astroVitePlugin = await resolvePackageDirFromAnchor(
				"@cloudflare/vite-plugin",
				astroCloudflareDir,
				anchorStopDir(astroCloudflareDir, realDir),
			);
			if (astroVitePlugin) {
				const entry = await tryAnchor(astroVitePlugin, realDir);
				if (entry) return entry;
			}
		}

		const vitePluginDir = await resolvePackageDirInNodeModules("@cloudflare/vite-plugin", dir);
		if (vitePluginDir) {
			const entry = await tryAnchor(vitePluginDir, realDir);
			if (entry) return entry;
		}
	}

	// Pass 2: fallback to `cf` anchor, nearest directory first.
	for (const { dir, realDir } of dirs) {
		const cfDir = await resolvePackageDirInNodeModules("cf", dir);
		if (cfDir) {
			const entry = await tryAnchor(cfDir, realDir);
			if (entry) return entry;
		}
	}

	return null;
}

function extractParsedConfig(parsed: unknown): unknown {
	if (!isRecord(parsed)) return undefined;
	if ("config" in parsed) return parsed.config;
	if (isRecord(parsed.result) && parsed.result.success === true && "data" in parsed.result) {
		return parsed.result.data;
	}
	return undefined;
}

export async function loadProjectCloudflareConfig(
	configPath: string,
	mode: string | undefined,
	projectRoot: string,
): Promise<LoadedCloudflareConfig> {
	const entryPath = await resolveCloudflareConfigEntry(projectRoot);
	if (!entryPath) {
		throw new Error(
			`Reading ${basename(configPath)} requires @cloudflare/config (provided by cf or @astrojs/cloudflare 15+) to be installed in the project.`,
		);
	}
	const loaded: Record<string, unknown> = await import(pathToFileURL(entryPath).href);
	const { loadAndParseConfig, convertToWranglerConfig } = loaded as CloudflareConfigModule;
	if (typeof loadAndParseConfig !== "function" || typeof convertToWranglerConfig !== "function") {
		throw new Error(
			"The project @cloudflare/config version does not expose its configuration loader.",
		);
	}

	const absoluteConfigPath = isAbsolute(configPath) ? configPath : resolve(projectRoot, configPath);
	const parsed = await loadAndParseConfig(absoluteConfigPath, {
		isPreview: false,
		mode,
	});
	const parsedConfig = extractParsedConfig(parsed);
	if (parsedConfig === undefined) {
		throw new Error("The selected Cloudflare configuration is invalid.");
	}

	const converted = convertToWranglerConfig(parsedConfig);
	if (!isRecord(converted)) {
		throw new Error("The selected Cloudflare configuration is invalid.");
	}

	if (typeof converted.main === "string" && !isAbsolute(converted.main)) {
		const configDir = dirname(absoluteConfigPath);
		if (converted.main.startsWith("./") || converted.main.startsWith("../")) {
			converted.main = resolve(configDir, converted.main);
		}
	}

	return { rawConfig: converted };
}
