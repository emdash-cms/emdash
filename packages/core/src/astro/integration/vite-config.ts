/**
 * Vite Plugin Configuration
 *
 * Defines the Vite plugin that handles virtual modules and other
 * Vite-specific configuration for EmDash.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { AstroConfig } from "astro";
import type { Plugin, Rollup } from "vite";

import { COMMIT, VERSION } from "../../version.js";
import { shutdownRuntime } from "../runtime-holder.js";
import {
	createAdminDateLocaleSsrPlugin,
	createAdminLocaleResolverPlugin,
	readAdminDateLocaleManifest,
	readAdminLocaleManifest,
	readAdminServerLocaleManifest,
} from "./admin-locales.js";
import type { EmDashConfig, PluginDescriptor } from "./runtime.js";
import { createCoreUiDistResolverPlugin } from "./ui-dist-resolver.js";
import {
	VIRTUAL_CONFIG_ID,
	RESOLVED_VIRTUAL_CONFIG_ID,
	VIRTUAL_DIALECT_ID,
	RESOLVED_VIRTUAL_DIALECT_ID,
	VIRTUAL_STORAGE_ID,
	RESOLVED_VIRTUAL_STORAGE_ID,
	VIRTUAL_OBJECT_CACHE_ID,
	RESOLVED_VIRTUAL_OBJECT_CACHE_ID,
	VIRTUAL_ADMIN_REGISTRY_ID,
	RESOLVED_VIRTUAL_ADMIN_REGISTRY_ID,
	VIRTUAL_PLUGINS_ID,
	RESOLVED_VIRTUAL_PLUGINS_ID,
	VIRTUAL_SANDBOX_RUNNER_ID,
	RESOLVED_VIRTUAL_SANDBOX_RUNNER_ID,
	VIRTUAL_SANDBOXED_PLUGINS_ID,
	RESOLVED_VIRTUAL_SANDBOXED_PLUGINS_ID,
	VIRTUAL_AUTH_ID,
	RESOLVED_VIRTUAL_AUTH_ID,
	VIRTUAL_AUTH_PROVIDERS_ID,
	RESOLVED_VIRTUAL_AUTH_PROVIDERS_ID,
	VIRTUAL_MEDIA_PROVIDERS_ID,
	RESOLVED_VIRTUAL_MEDIA_PROVIDERS_ID,
	VIRTUAL_BLOCK_COMPONENTS_ID,
	RESOLVED_VIRTUAL_BLOCK_COMPONENTS_ID,
	VIRTUAL_SEED_ID,
	RESOLVED_VIRTUAL_SEED_ID,
	VIRTUAL_WAIT_UNTIL_ID,
	RESOLVED_VIRTUAL_WAIT_UNTIL_ID,
	VIRTUAL_SCHEDULER_ID,
	RESOLVED_VIRTUAL_SCHEDULER_ID,
	VIRTUAL_ENV_ID,
	RESOLVED_VIRTUAL_ENV_ID,
	VIRTUAL_BUILD_ID,
	RESOLVED_VIRTUAL_BUILD_ID,
	VIRTUAL_BUILD_TIME_ID,
	RESOLVED_VIRTUAL_BUILD_TIME_ID,
	VIRTUAL_ROOMS_ID,
	RESOLVED_VIRTUAL_ROOMS_ID,
	VIRTUAL_ROOM_ENGINE_ID,
	RESOLVED_VIRTUAL_ROOM_ENGINE_ID,
	VIRTUAL_STOCK_IMAGE_ENDPOINT_ID,
	RESOLVED_VIRTUAL_STOCK_IMAGE_ENDPOINT_ID,
	generateSeedModule,
	generateWaitUntilModule,
	generateSchedulerModule,
	generateRoomsModule,
	generateRoomEngineModule,
	generateEnvModule,
	generateBuildModule,
	generateBuildTimeModule,
	generateStockImageEndpointModule,
	generateConfigModule,
	generateDialectModule,
	generateStorageModule,
	generateObjectCacheModule,
	generateAuthModule,
	generateAuthProvidersModule,
	generatePluginsModule,
	generateAdminRegistryModule,
	generateSandboxRunnerModule,
	generateSandboxedPluginsModule,
	generateMediaProvidersModule,
	generateBlockComponentsModule,
} from "./virtual-modules.js";

const VIRTUAL_ADMIN_LOADER_ID = "virtual:emdash/admin-loader";
const RESOLVED_ADMIN_LOADER_ID = "\0" + VIRTUAL_ADMIN_LOADER_ID;
const RESOLVED_ADMIN_ENTRY_ID = "\0virtual:emdash/admin-entry";
const ADMIN_REACT_QUERY_ID = "emdash > @emdash-cms/admin > @tanstack/react-query";
const ADMIN_MODULE_QUERY_RE = /[?&]emdash-admin(?:[=&]|$)/;
const REACT_IMPORT_RE = /^react(?:-dom)?(?:\/|$)/;
const SOURCE_SCRIPT_RE = /\.(?:[jt]sx?|m[jt]s)(?:\?|$)/;
const UNCOMPILED_SCRIPT_RE = /\.(?:tsx?|jsx|mts)(?:\?|$)/;
const ASSET_QUERY_RE = /[?&](?:raw|url|worker|sharedworker)(?:[=&]|$)/;
const COMPILED_SCRIPT_RE = /\.[cm]?js(?:\?|$)/;
const COMMONJS_SCRIPT_RE = /\.cjs(?:\?|$)/;
const ADMIN_DEPENDENCY_PREFIX = "emdash-admin-dep:";
const ADMIN_DEPENDENCY_RE = /^emdash-admin-dep:/;
const PACKAGE_MAJOR_RE = /^(\d+)\./;

const LOCALE_MESSAGES_RE = /[/\\]([a-zA-Z0-9-]+)[/\\]((?:server-)?messages\.mjs)$/;

export function pathToImportUrl(path: string): string {
	return pathToFileURL(path, { windows: win32.isAbsolute(path) }).href;
}

/** The part of `@babel/core` the Lingui macro plugin calls. */
interface BabelCore {
	transformAsync(
		code: string,
		options: { filename: string; plugins: string[]; parserOpts: { plugins: string[] } },
	): Promise<{ code?: string | null; map?: Rollup.ExistingRawSourceMap | null } | null>;
}

/**
 * Vite plugin that compiles Lingui macros in admin source files.
 * Only active in dev mode when the admin package is aliased to source for HMR.
 * @babel/core is dynamically imported from admin's devDependencies —
 * not declared by core, never ships to end users.
 */
export function linguiMacroPlugin(adminSourcePath: string, adminDistPath: string): Plugin {
	const adminRequire = createRequire(resolve(adminDistPath, "index.js"));
	const babelCorePath = adminRequire.resolve("@babel/core");
	const linguiMacroPluginPath = adminRequire.resolve("@lingui/babel-plugin-lingui-macro");
	const adminSourceVitePath = adminSourcePath.replaceAll("\\", "/");

	return {
		name: "emdash-lingui-macro",
		enforce: "pre",
		resolveId(id, importer) {
			// Redirect relative locale catalog imports (e.g. ./de/messages.mjs) from
			// within admin source to the compiled dist/locales/ directory, since
			// lingui compile only runs during build — not in dev watch mode.
			if (!importer?.startsWith(adminSourceVitePath)) return;
			const match = id.match(LOCALE_MESSAGES_RE);
			if (match?.[1] && match[2]) {
				return resolve(adminDistPath, "locales", match[1], match[2]);
			}
		},
		async transform(code, id) {
			if (!id.startsWith(adminSourceVitePath) || !code.includes("@lingui")) return;
			const babel: BabelCore = await import(pathToImportUrl(babelCorePath));
			const result = await babel.transformAsync(code, {
				filename: id,
				plugins: [linguiMacroPluginPath],
				parserOpts: { plugins: ["jsx", "typescript"] },
			});
			if (!result?.code) return;
			return { code: result.code, map: result.map ?? undefined };
		},
	};
}

/**
 * Resolve path to the admin package dist directory.
 * Used for Vite alias to ensure the package is found in pnpm's isolated node_modules.
 */
export function resolveAdminDist(): string {
	const require = createRequire(import.meta.url);
	const adminPath = require.resolve("@emdash-cms/admin");
	// Return the directory containing the built package (dist/)
	return dirname(adminPath);
}

/**
 * Resolve the `emdash` package root directory by walking up from this module
 * until `package.json` with `name === "emdash"` is found (handles both
 * compiled `dist/astro/index.mjs` and source `src/astro/integration/vite-config.ts`).
 */
export function resolveCorePackageRoot(): string | undefined {
	let dir = dirname(fileURLToPath(import.meta.url));
	for (let i = 0; i < 6; i++) {
		const pkgPath = resolve(dir, "package.json");
		if (existsSync(pkgPath)) {
			try {
				const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
				if (
					typeof parsed === "object" &&
					parsed !== null &&
					"name" in parsed &&
					parsed.name === "emdash"
				) {
					return dir;
				}
			} catch {
				// Ignore unreadable package.json files while walking upward.
			}
		}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return undefined;
}

/**
 * Check whether child is inside parent without relying on simple prefix checks.
 */
function isInside(parent: string, child: string): boolean {
	const relativePath = relative(parent, child);
	return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

/**
 * Resolve path to the admin package source directory.
 * In dev mode inside this repo, we alias @emdash-cms/admin to the source so
 * Vite processes it directly — giving instant HMR instead of requiring a
 * rebuild + restart. External apps should use the built package surface.
 */
function resolveAdminSource(projectRoot: string): string | undefined {
	const require = createRequire(import.meta.url);
	const adminPath = require.resolve("@emdash-cms/admin");
	// dist/index.js -> go up to package root, then into src/
	const packageRoot = resolve(dirname(adminPath), "..");
	const repoRoot = resolve(packageRoot, "..", "..");
	const srcEntry = resolve(packageRoot, "src", "index.ts");

	try {
		if (existsSync(srcEntry) && isInside(repoRoot, projectRoot)) {
			return resolve(packageRoot, "src");
		}
	} catch {
		// Not in local repo — fall back to dist
	}
	return undefined;
}

function resolveIntegrationShim(fileName: string): string {
	const currentDir = dirname(fileURLToPath(import.meta.url));
	const sourceShimPath = resolve(currentDir, "shims", fileName);
	if (existsSync(sourceShimPath)) {
		return sourceShimPath;
	}
	return resolve(currentDir, "..", "..", "src", "astro", "integration", "shims", fileName);
}

export interface VitePluginOptions {
	/** Serializable config (database, storage, auth descriptors) */
	serializableConfig: Record<string, unknown>;
	/** Resolved EmDash config */
	resolvedConfig: EmDashConfig;
	/** Plugin descriptors */
	pluginDescriptors: PluginDescriptor[];
	/** Astro config */
	astroConfig: AstroConfig;
}

/**
 * Creates the EmDash virtual modules Vite plugin.
 */
export function createVirtualModulesPlugin(options: VitePluginOptions, devServer = false): Plugin {
	const { serializableConfig, resolvedConfig, pluginDescriptors, astroConfig } = options;

	let viteCommand: "build" | "serve" | undefined;
	let adminEntryReference: string | undefined;

	// Captured once per plugin instance rather than inside load(): Vite may load
	// the module more than once (client and server passes, dev reloads), and a
	// validator that moved between those loads would invalidate at random.
	const buildTime = Date.now();

	return {
		name: "emdash-virtual-modules",
		buildStart() {
			adminEntryReference = undefined;
		},
		generateBundle(_options, bundle) {
			if (!adminEntryReference) return;
			const visited = new Set<string>();
			const retainStyles = (file: string) => {
				if (visited.has(file)) return;
				visited.add(file);
				const chunk = bundle[file];
				if (chunk?.type !== "chunk") return;
				// Astro removes CSS that belongs to no page unless a chunk also
				// references it as an asset. Vite's preload helper loads these files.
				for (const css of chunk.viteMetadata?.importedCss ?? []) {
					chunk.viteMetadata?.importedAssets.add(css);
				}
				for (const dependency of [...chunk.imports, ...chunk.dynamicImports]) {
					retainStyles(dependency);
				}
			};
			retainStyles(this.getFileName(adminEntryReference));
		},
		configResolved(config) {
			viteCommand = config.command;
		},
		resolveId(id: string) {
			if (id === VIRTUAL_ADMIN_LOADER_ID) return RESOLVED_ADMIN_LOADER_ID;
			if (id === RESOLVED_ADMIN_ENTRY_ID) return id;
			if (id === VIRTUAL_CONFIG_ID) {
				return RESOLVED_VIRTUAL_CONFIG_ID;
			}
			if (id === VIRTUAL_DIALECT_ID) {
				return RESOLVED_VIRTUAL_DIALECT_ID;
			}
			if (id === VIRTUAL_STORAGE_ID) {
				return RESOLVED_VIRTUAL_STORAGE_ID;
			}
			if (id === VIRTUAL_OBJECT_CACHE_ID) {
				return RESOLVED_VIRTUAL_OBJECT_CACHE_ID;
			}
			if (id === VIRTUAL_ADMIN_REGISTRY_ID) {
				return RESOLVED_VIRTUAL_ADMIN_REGISTRY_ID;
			}
			if (id === VIRTUAL_PLUGINS_ID) {
				return RESOLVED_VIRTUAL_PLUGINS_ID;
			}
			if (id === VIRTUAL_SANDBOX_RUNNER_ID) {
				return RESOLVED_VIRTUAL_SANDBOX_RUNNER_ID;
			}
			if (id === VIRTUAL_SANDBOXED_PLUGINS_ID) {
				return RESOLVED_VIRTUAL_SANDBOXED_PLUGINS_ID;
			}
			if (id === VIRTUAL_AUTH_ID) {
				return RESOLVED_VIRTUAL_AUTH_ID;
			}
			if (id === VIRTUAL_AUTH_PROVIDERS_ID) {
				return RESOLVED_VIRTUAL_AUTH_PROVIDERS_ID;
			}
			if (id === VIRTUAL_MEDIA_PROVIDERS_ID) {
				return RESOLVED_VIRTUAL_MEDIA_PROVIDERS_ID;
			}
			if (id === VIRTUAL_BLOCK_COMPONENTS_ID) {
				return RESOLVED_VIRTUAL_BLOCK_COMPONENTS_ID;
			}
			if (id === VIRTUAL_SEED_ID) {
				return RESOLVED_VIRTUAL_SEED_ID;
			}
			if (id === VIRTUAL_WAIT_UNTIL_ID) {
				return RESOLVED_VIRTUAL_WAIT_UNTIL_ID;
			}
			if (id === VIRTUAL_SCHEDULER_ID) {
				return RESOLVED_VIRTUAL_SCHEDULER_ID;
			}
			if (id === VIRTUAL_ENV_ID) {
				return RESOLVED_VIRTUAL_ENV_ID;
			}
			if (id === VIRTUAL_BUILD_ID) {
				return RESOLVED_VIRTUAL_BUILD_ID;
			}
			if (id === VIRTUAL_BUILD_TIME_ID) {
				return RESOLVED_VIRTUAL_BUILD_TIME_ID;
			}
			if (id === VIRTUAL_ROOMS_ID) {
				return RESOLVED_VIRTUAL_ROOMS_ID;
			}
			if (id === VIRTUAL_ROOM_ENGINE_ID) {
				return RESOLVED_VIRTUAL_ROOM_ENGINE_ID;
			}
			if (id === VIRTUAL_STOCK_IMAGE_ENDPOINT_ID) {
				return RESOLVED_VIRTUAL_STOCK_IMAGE_ENDPOINT_ID;
			}
		},
		load(id: string) {
			if (id === RESOLVED_ADMIN_ENTRY_ID) {
				return `export const load = () => import("${VIRTUAL_ADMIN_REGISTRY_ID}");`;
			}
			if (id === RESOLVED_ADMIN_LOADER_ID) {
				const hasAdminEntries = [...pluginDescriptors, ...(resolvedConfig.sandboxed ?? [])].some(
					(descriptor) => descriptor.adminEntry,
				);
				if (!hasAdminEntries) {
					return `export const loadPluginAdmins = async () => ({ pluginAdmins: {} });`;
				}
				if (viteCommand !== "build") {
					return `export const loadPluginAdmins = () => import("${VIRTUAL_ADMIN_REGISTRY_ID}");`;
				}
				// An emitted entry has no module-graph edge back to the island. Astro
				// must not propagate plugin CSS through its shared server page graph.
				// The entry's dynamic import lets Vite load CSS before resolving it.
				const entry = this.emitFile({
					type: "chunk",
					id: RESOLVED_ADMIN_ENTRY_ID,
					name: "emdash-admin",
				});
				adminEntryReference = entry;
				return `export async function loadPluginAdmins() {
					const { load } = await import(/* @vite-ignore */ import.meta.ROLLUP_FILE_URL_${entry});
					return load();
				}`;
			}
			if (id === RESOLVED_VIRTUAL_CONFIG_ID) {
				return generateConfigModule(serializableConfig);
			}
			// Generate a module that statically imports the configured dialect
			// This allows Vite to properly resolve and bundle it
			if (id === RESOLVED_VIRTUAL_DIALECT_ID) {
				return generateDialectModule({
					entrypoint: resolvedConfig.database?.entrypoint,
					type: resolvedConfig.database?.type,
					supportsRequestScope: resolvedConfig.database?.supportsRequestScope ?? false,
					supportsCoalescing: resolvedConfig.database?.supportsCoalescing ?? false,
					supportsCollectionDeletionGuard:
						resolvedConfig.database?.supportsCollectionDeletionGuard ?? false,
				});
			}
			// Generate a module that statically imports the configured storage
			if (id === RESOLVED_VIRTUAL_STORAGE_ID) {
				return generateStorageModule(resolvedConfig.storage?.entrypoint);
			}
			// Generate the object-cache module — statically imports the
			// configured backend factory, or exports undefined (cache off).
			if (id === RESOLVED_VIRTUAL_OBJECT_CACHE_ID) {
				return generateObjectCacheModule(
					resolvedConfig.objectCache?.entrypoint,
					resolvedConfig.objectCache?.config,
				);
			}
			// Generate plugins module that imports and instantiates all plugins
			if (id === RESOLVED_VIRTUAL_PLUGINS_ID) {
				return generatePluginsModule(pluginDescriptors);
			}
			// Generate admin registry module with plugin components
			if (id === RESOLVED_VIRTUAL_ADMIN_REGISTRY_ID) {
				// Include both trusted and sandboxed plugins
				const allDescriptors = [...pluginDescriptors, ...(resolvedConfig.sandboxed ?? [])];
				return generateAdminRegistryModule(allDescriptors);
			}
			// Generate sandbox runner module
			if (id === RESOLVED_VIRTUAL_SANDBOX_RUNNER_ID) {
				return generateSandboxRunnerModule(resolvedConfig.sandboxRunner, resolvedConfig.sandbox);
			}
			// Generate sandboxed plugins config module
			if (id === RESOLVED_VIRTUAL_SANDBOXED_PLUGINS_ID) {
				// Pass project root for proper module resolution
				const projectRoot = fileURLToPath(astroConfig.root);
				return generateSandboxedPluginsModule(
					resolvedConfig.sandboxed ?? [],
					projectRoot,
					(filePath) => this.addWatchFile(filePath),
				);
			}
			// Generate auth module that statically imports the configured auth provider
			if (id === RESOLVED_VIRTUAL_AUTH_ID) {
				const authDescriptor = resolvedConfig.auth;
				if (!authDescriptor || !("entrypoint" in authDescriptor)) {
					return generateAuthModule(undefined);
				}
				return generateAuthModule(authDescriptor.entrypoint);
			}
			// Generate auth providers module (pluggable login methods)
			if (id === RESOLVED_VIRTUAL_AUTH_PROVIDERS_ID) {
				return generateAuthProvidersModule(resolvedConfig.authProviders ?? []);
			}
			// Generate media providers module
			if (id === RESOLVED_VIRTUAL_MEDIA_PROVIDERS_ID) {
				return generateMediaProvidersModule(resolvedConfig.mediaProviders ?? []);
			}
			// Generate block components module (plugin rendering components for PortableText)
			if (id === RESOLVED_VIRTUAL_BLOCK_COMPONENTS_ID) {
				return generateBlockComponentsModule(pluginDescriptors);
			}
			// Generate seed module — embeds user seed or default at build time
			if (id === RESOLVED_VIRTUAL_SEED_ID) {
				const projectRoot = fileURLToPath(astroConfig.root);
				return generateSeedModule(projectRoot, viteCommand === "serve", (file) =>
					this.addWatchFile(file),
				);
			}
			// Generate wait-until module — re-exports cloudflare:workers'
			// waitUntil under the Cloudflare adapter, undefined otherwise.
			if (id === RESOLVED_VIRTUAL_WAIT_UNTIL_ID) {
				return generateWaitUntilModule(astroConfig.adapter?.name);
			}
			// Generate scheduler module — a NodeCronScheduler factory on
			// long-lived runtimes, or null under the Cloudflare adapter where
			// platform events drive scheduled work.
			if (id === RESOLVED_VIRTUAL_SCHEDULER_ID) {
				return generateSchedulerModule(astroConfig.adapter?.name);
			}
			// Generate env module — re-exports cloudflare:workers' env under
			// the Cloudflare adapter, undefined otherwise (#1736).
			if (id === RESOLVED_VIRTUAL_ENV_ID) {
				return generateEnvModule(astroConfig.adapter?.name);
			}
			if (id === RESOLVED_VIRTUAL_BUILD_ID) {
				return generateBuildModule(devServer);
			}
			if (id === RESOLVED_VIRTUAL_BUILD_TIME_ID) {
				return generateBuildTimeModule(buildTime);
			}
			if (id === RESOLVED_VIRTUAL_ROOMS_ID) {
				const adapterName = astroConfig.adapter?.name;
				const coEditing = resolvedConfig.coEditing === true;
				const cloudflareRoomsResolves =
					coEditing &&
					adapterName === "@astrojs/cloudflare" &&
					canResolveProjectDependency(
						fileURLToPath(astroConfig.root),
						"@emdash-cms/cloudflare/internal/rooms",
					);
				return generateRoomsModule(adapterName, coEditing, cloudflareRoomsResolves);
			}
			if (id === RESOLVED_VIRTUAL_ROOM_ENGINE_ID) {
				return generateRoomEngineModule(resolvedConfig.coEditing === true);
			}
			if (id === RESOLVED_VIRTUAL_STOCK_IMAGE_ENDPOINT_ID) {
				return generateStockImageEndpointModule(
					astroConfig.image?.endpoint?.entrypoint,
					viteCommand === "serve",
				);
			}
		},
	};
}

/**
 * Modules that contain native Node.js addons or Node-only code.
 * These must be external in SSR to avoid bundling failures on Node.
 * On Cloudflare, the adapter handles its own externalization — setting
 * ssr.external there conflicts with @cloudflare/vite-plugin's validation.
 */
// Matches the admin stylesheet import with or without a trailing query (e.g.
// `?url`), so both forms resolve to dist rather than the source alias.
const ADMIN_STYLES_ALIAS = /^@emdash-cms\/admin\/styles\.css/;

const NODE_NATIVE_EXTERNALS = ["@libsql/kysely-libsql", "pg"];

/**
 * The editor schema that the inline Portable Text editor and the room engine build documents with.
 * An editor's first visit to a page renders the inline editor, so on Cloudflare the optimizer
 * would discover these one by one on that request and reload the worker after each, and the
 * reloads evaluate `@tiptap/pm/tables` twice ("Duplicate use of selection JSON ID cell").
 */
const EDITOR_SCHEMA_DEPS = [
	"emdash > marked",
	"emdash > @tiptap/starter-kit",
	"emdash > @tiptap/extension-code",
	"emdash > @tiptap/extension-code-block",
	"emdash > @tiptap/extension-list",
	"emdash > @tiptap/extension-subscript",
	"emdash > @tiptap/extension-superscript",
	"emdash > @tiptap/extension-text-align",
	"emdash > @tiptap/pm/history",
	"emdash > @tiptap/pm/model",
	"emdash > @tiptap/pm/state",
	"emdash > @tiptap/pm/tables",
	"emdash > @tiptap/pm/transform",
	"emdash > @emdash-cms/admin > @tiptap/extension-table",
	"emdash > @emdash-cms/admin > @tiptap/extension-table-cell",
	"emdash > @emdash-cms/admin > @tiptap/extension-table-header",
	"emdash > @emdash-cms/admin > @tiptap/extension-table-row",
];

/** The room engine, which loads only when a room first runs. */
const ROOM_ENGINE_DEPS = [
	"emdash > yjs",
	"emdash > @tiptap/y-tiptap",
	"emdash > @emdash-cms/admin > lib0/decoding",
	"emdash > @emdash-cms/admin > lib0/encoding",
	"emdash > @emdash-cms/admin > y-protocols/sync",
	"emdash > @emdash-cms/admin > @tiptap/extension-collaboration",
];

/**
 * What the admin's co-editing chunk imports beyond the editor. It loads on the first room join,
 * and discovering these then would re-optimize and reload the admin.
 */
const ROOM_CLIENT_DEPS = [
	"emdash > @emdash-cms/admin > @tiptap/extension-collaboration",
	"emdash > @emdash-cms/admin > yjs",
	"emdash > @emdash-cms/admin > y-protocols/awareness",
	"emdash > @emdash-cms/admin > y-protocols/sync",
	"emdash > @emdash-cms/admin > lib0/decoding",
	"emdash > @emdash-cms/admin > lib0/encoding",
];

/**
 * Detect whether the Cloudflare adapter is being used.
 */
function isCloudflareAdapter(astroConfig: AstroConfig): boolean {
	return astroConfig.adapter?.name === "@astrojs/cloudflare";
}

/**
 * Workers built-ins that core imports dynamically behind a runtime fallback.
 * Outside workerd nothing resolves them, and Rollup fails the server build on
 * an unresolved import, so they are left to the runtime. List only core's own
 * imports: any other `cloudflare:` import on a non-Cloudflare adapter should
 * still fail the build instead of failing at runtime.
 */
const CORE_WORKERS_BUILTINS = new Set(["cloudflare:sockets", "cloudflare:workers"]);

function createWorkersBuiltinsExternalPlugin(): Plugin {
	return {
		name: "emdash-workers-builtins-external",
		apply: "build",
		resolveId(id) {
			if (CORE_WORKERS_BUILTINS.has(id) && this.environment.config.consumer === "server") {
				return { id, external: true };
			}
		},
	};
}

function canResolveProjectDependency(projectRoot: string, specifier: string): boolean {
	try {
		createRequire(resolve(projectRoot, "package.json")).resolve(specifier);
		return true;
	} catch {
		return false;
	}
}

function hasEsmSyntax(value: unknown, inFunction = false): boolean {
	if (!value || typeof value !== "object") return false;
	if (Array.isArray(value)) return value.some((child: unknown) => hasEsmSyntax(child, inFunction));
	if ("type" in value) {
		if (
			value.type === "ImportDeclaration" ||
			value.type === "ExportNamedDeclaration" ||
			value.type === "ExportDefaultDeclaration" ||
			value.type === "ExportAllDeclaration"
		)
			return true;
		if (
			value.type === "MetaProperty" &&
			"meta" in value &&
			value.meta &&
			typeof value.meta === "object" &&
			"name" in value.meta &&
			value.meta.name === "import"
		)
			return true;
		if (
			!inFunction &&
			(value.type === "AwaitExpression" ||
				(value.type === "ForOfStatement" && "await" in value && value.await === true))
		)
			return true;
		inFunction ||=
			value.type === "FunctionDeclaration" ||
			value.type === "FunctionExpression" ||
			value.type === "ArrowFunctionExpression";
	}
	return Object.values(value).some((child: unknown) => hasEsmSyntax(child, inFunction));
}

function isDependencyExcluded(id: string, list: string[]): boolean {
	return list.some((name) => id === name || id.startsWith(`${name}/`));
}

function createPluginAdminQueryResolver(
	adminEntries: string[],
	adminDistPath: string,
	dependencyAliases: Map<string, Rollup.PartialResolvedId>,
	userExcludes: string[],
): Plugin {
	const entries = new Set(adminEntries);
	const packageRoots = new Map<string, string | undefined>();
	const packageInfos = new Map<string, object | undefined>();
	const commonJsFiles = new Map<string, boolean>();
	const compatibleEntries = new Map<string, boolean>();
	let cacheDir: string;
	let serve = false;
	let dependencyExcludes: string[] = [];
	const adminRequire = createRequire(resolve(adminDistPath, "index.js"));
	const hostQueryMajor = packageMajor(
		dirname(adminRequire.resolve("@tanstack/react-query/package.json")),
	);

	function packageInfo(directory: string | undefined): object | undefined {
		if (!directory) return undefined;
		if (packageInfos.has(directory)) return packageInfos.get(directory);
		let info: object | undefined;
		try {
			const parsed: unknown = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8"));
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) info = parsed;
		} catch {
			/* Unreadable package metadata cannot establish compatibility. */
		}
		packageInfos.set(directory, info);
		return info;
	}

	function packageMajor(directory: string): string | undefined {
		const info = packageInfo(directory);
		return info && "version" in info && typeof info.version === "string"
			? PACKAGE_MAJOR_RE.exec(info.version)?.[1]
			: undefined;
	}

	function usesHostQuery(entry: string): boolean {
		const target = entry.split("?")[0];
		if (compatibleEntries.has(target)) return compatibleEntries.get(target)!;
		let compatible = false;
		try {
			const manifest = createRequire(target).resolve("@tanstack/react-query/package.json");
			compatible =
				hostQueryMajor !== undefined && packageMajor(dirname(manifest)) === hostQueryMajor;
		} catch (error) {
			compatible =
				!!error &&
				typeof error === "object" &&
				"code" in error &&
				error.code === "MODULE_NOT_FOUND";
		}
		compatibleEntries.set(target, compatible);
		return compatible;
	}

	function dependencyAlias(resolved: Rollup.PartialResolvedId): string {
		const target = resolved.id.split("?")[0];
		const alias = ADMIN_DEPENDENCY_PREFIX + createHash("sha256").update(target).digest("hex");
		dependencyAliases.set(alias, { ...resolved, id: target });
		return alias;
	}

	const hostPackages = new Set(
		[
			packageRoot(resolve(adminDistPath, "index.js")),
			packageRoot(fileURLToPath(import.meta.url)),
		].filter((root): root is string => root !== undefined),
	);

	function packageRoot(id: string): string | undefined {
		const start = dirname(id.split("?")[0]);
		if (packageRoots.has(start)) return packageRoots.get(start);
		let directory = start;
		while (!existsSync(resolve(directory, "package.json"))) {
			const parent = dirname(directory);
			if (parent === directory) {
				packageRoots.set(start, undefined);
				return undefined;
			}
			directory = parent;
		}
		packageRoots.set(start, directory);
		return directory;
	}

	return {
		name: "emdash-plugin-admin-query",
		enforce: "pre",
		configResolved(config) {
			cacheDir = config.cacheDir;
			serve = config.command === "serve";
			dependencyExcludes = config.optimizeDeps.exclude ?? [];
		},
		async resolveId(id, importer, options) {
			if (id.startsWith(ADMIN_DEPENDENCY_PREFIX)) return dependencyAliases.get(id) ?? null;
			const isEntry = entries.has(id);
			if (!isEntry && (!importer || !ADMIN_MODULE_QUERY_RE.test(importer))) return;
			if (id === "@tanstack/react-query") {
				// A bare optimized Query entry may belong to the site's other major.
				// Select the admin's nested entry explicitly before the build fallback.
				const optimized = await this.resolve(ADMIN_REACT_QUERY_ID, importer, {
					...options,
					skipSelf: true,
				});
				return (
					optimized ??
					this.resolve(id, resolve(adminDistPath, "index.js"), { ...options, skipSelf: true })
				);
			}
			const resolved = await this.resolve(id, importer, {
				...options,
				skipSelf: true,
				// Entry resolution must not substitute a previously optimized bundle.
				...(isEntry && serve ? { scan: true } : {}),
			});
			if (!resolved || resolved.external || resolved.id.startsWith("\0")) return resolved;
			if (isEntry && !usesHostQuery(resolved.id)) {
				// A plugin using another Query major keeps its own provider and API.
				return serve && !isDependencyExcluded(id, userExcludes)
					? this.resolve(dependencyAlias(resolved), importer, { ...options, skipSelf: false })
					: resolved;
			}
			if (
				REACT_IMPORT_RE.test(id) ||
				ASSET_QUERY_RE.test(resolved.id) ||
				isInside(cacheDir, resolved.id.split("?")[0])
			)
				return resolved;
			const resolvedPackage = packageRoot(resolved.id);
			if (resolvedPackage && hostPackages.has(resolvedPackage)) return resolved;
			const importerPackage = importer ? packageRoot(importer) : undefined;
			// Relative paths, self-references and package-import aliases must give
			// the same source file one identity within the admin graph. Published
			// compiled dependencies keep their normal singleton identities.
			const sourceImport =
				id.startsWith(".") ||
				!resolved.id.replaceAll("\\", "/").includes("/node_modules/") ||
				UNCOMPILED_SCRIPT_RE.test(resolved.id) ||
				(importerPackage !== undefined && importerPackage === resolvedPackage);
			if ((!isEntry && !sourceImport) || !SOURCE_SCRIPT_RE.test(resolved.id)) {
				// Excluded admin entries still need CJS dependencies optimized. Vite's
				// pre-alias hook discovers these even for importers in node_modules.
				if (
					serve &&
					!isDependencyExcluded(id, dependencyExcludes) &&
					!("scan" in options && options.scan === true) &&
					COMPILED_SCRIPT_RE.test(resolved.id) &&
					resolved.id.replaceAll("\\", "/").includes("/node_modules/") &&
					((!id.startsWith(".") && !isAbsolute(id) && !id.startsWith("file:")) ||
						(id.startsWith(".") && COMMONJS_SCRIPT_RE.test(id)))
				) {
					const target = resolved.id.split("?")[0];
					let commonJs = commonJsFiles.get(target);
					if (commonJs === undefined) {
						const info = packageInfo(resolvedPackage);
						commonJs = COMMONJS_SCRIPT_RE.test(target);
						if (
							!commonJs &&
							target.endsWith(".js") &&
							!(info && "type" in info && info.type === "module")
						) {
							try {
								commonJs = !hasEsmSyntax(
									this.parse(readFileSync(target, "utf8"), { allowReturnOutsideFunction: true }),
								);
							} catch {
								commonJs = false;
							}
						}
						commonJsFiles.set(target, commonJs);
					}
					if (commonJs)
						return this.resolve(dependencyAlias(resolved), importer, {
							...options,
							skipSelf: false,
						});
				}
				return resolved;
			}
			if (ADMIN_MODULE_QUERY_RE.test(resolved.id)) return resolved;
			return {
				...resolved,
				id: `${resolved.id}${resolved.id.includes("?") ? "&" : "?"}emdash-admin`,
			};
		},
	};
}

/**
 * Creates the Vite config update for EmDash.
 */
export function createViteConfig(
	options: VitePluginOptions,
	command: "dev" | "build" | "preview" | "sync",
): NonNullable<AstroConfig["vite"]> {
	const adminDistPath = resolveAdminDist();
	const adminRequire = createRequire(resolve(adminDistPath, "index.js"));
	const adminLinguiReactPath = dirname(adminRequire.resolve("@lingui/react/package.json"));
	const adminLinguiCorePath = dirname(adminRequire.resolve("@lingui/core/package.json"));
	const cloudflare = isCloudflareAdapter(options.astroConfig);
	const isDev = command === "dev";
	const projectRoot = fileURLToPath(options.astroConfig.root);
	const hasAstroConsoleLogger = canResolveProjectDependency(projectRoot, "astro/logger/console");

	const adminSourcePath = isDev ? resolveAdminSource(projectRoot) : undefined;
	const useSource = adminSourcePath !== undefined;
	const corePackageRoot = resolveCorePackageRoot();
	const adminLocales = options.resolvedConfig.admin?.locales;
	const useSyncExternalStoreShimPath = resolveIntegrationShim("use-sync-external-store.js");
	const useSyncExternalStoreWithSelectorShimPath = resolveIntegrationShim(
		"use-sync-external-store-with-selector.js",
	);
	const dependencyAliases = new Map<string, Rollup.PartialResolvedId>();
	const adminEntries = [...options.pluginDescriptors, ...(options.resolvedConfig.sandboxed ?? [])]
		.map((descriptor) => descriptor.adminEntry)
		.filter((entry): entry is string => Boolean(entry));
	const configuredWatchIgnored = options.astroConfig.vite?.server?.watch?.ignored;
	const watchIgnored = Array.isArray(configuredWatchIgnored)
		? configuredWatchIgnored
		: configuredWatchIgnored
			? [configuredWatchIgnored]
			: [];

	return {
		// Astro SSR routes resolve version.ts from source (not tsdown dist),
		// so Vite needs its own define pass for the __EMDASH_*__ placeholders.
		define: {
			__EMDASH_VERSION__: JSON.stringify(VERSION),
			__EMDASH_COMMIT__: JSON.stringify(COMMIT),
			__EMDASH_PSEUDO_LOCALE__: JSON.stringify(
				isDev && process.env["EMDASH_PSEUDO_LOCALE"] === "1",
			),
			__EMDASH_ADMIN_LOCALES__: JSON.stringify(adminLocales ?? null),
		},
		resolve: {
			dedupe: ["@emdash-cms/admin", "react", "react-dom"],
			// Admin and auth providers must share Lingui's React context. In pnpm
			// installs, resolving each package from its importer can otherwise load
			// separate copies even when the versions match.
			alias: [
				{ find: ADMIN_DEPENDENCY_RE, replacement: ADMIN_DEPENDENCY_PREFIX },
				{ find: "@lingui/react", replacement: adminLinguiReactPath },
				{ find: "@lingui/core", replacement: adminLinguiCorePath },
				// Array form so more-specific entries are checked first. The styles.css
				// alias must come before the package alias, otherwise Vite's prefix
				// matching on "@emdash-cms/admin" would resolve
				// "@emdash-cms/admin/styles.css" through the source directory.
				// Regex (not string) so the `?url` variant — admin.astro imports the
				// stylesheet as `?url` to keep it out of the page CSS graph — also
				// resolves to dist; a string `find` only matches on a `/` or end
				// boundary, so `styles.css?url` would slip through to the source alias.
				{ find: ADMIN_STYLES_ALIAS, replacement: resolve(adminDistPath, "styles.css") },
				{ find: "@emdash-cms/admin", replacement: useSource ? adminSourcePath : adminDistPath },
				// `use-sync-external-store/shim` is a React <18 polyfill that ships
				// only as CJS. It's pulled in transitively by `@tiptap/react`. With
				// pnpm's virtual store the file lives under .pnpm/, where Vite's
				// dep scanner can't reach it for pre-bundling — so the browser is
				// served raw `module.exports` and hydration fails with
				// `SyntaxError: ... does not provide an export named
				// 'useSyncExternalStore'`. Redirect both shim entry points to a
				// tiny ESM shim file that re-exports React's built-in hook, and
				// redirect the selector entry points to an ESM wrapper around that
				// hook. The absolute file paths are required because Vite/Rolldown
				// dependency optimization applies aliases without EmDash's virtual
				// module plugin. This also avoids the package main entry's React
				// 18+ dev warning.
				{
					find: "use-sync-external-store/shim/with-selector.js",
					replacement: useSyncExternalStoreWithSelectorShimPath,
				},
				{
					find: "use-sync-external-store/shim/with-selector",
					replacement: useSyncExternalStoreWithSelectorShimPath,
				},
				{
					find: "use-sync-external-store/shim/index.js",
					replacement: useSyncExternalStoreShimPath,
				},
				{
					find: "use-sync-external-store/shim",
					replacement: useSyncExternalStoreShimPath,
				},
			],
		},
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- Monorepo has both vite 6 (docs) and vite 7 (core). tsgo resolves correctly.
		plugins: [
			createPluginAdminQueryResolver(
				adminEntries,
				adminDistPath,
				dependencyAliases,
				options.astroConfig.vite?.optimizeDeps?.exclude ?? [],
			),
			createVirtualModulesPlugin(options, isDev),
			...(corePackageRoot ? [createCoreUiDistResolverPlugin({ corePackageRoot })] : []),
			...(isDev && !cloudflare
				? [{ name: "emdash-runtime-shutdown", apply: "serve", closeBundle: shutdownRuntime }]
				: []),
			createAdminDateLocaleSsrPlugin({ adminDistPath, adminSourcePath }),
			// Must precede the Lingui macro plugin, which redirects source
			// catalog imports to dist/ in dev.
			...(adminLocales
				? [
						createAdminLocaleResolverPlugin({
							adminDistPath,
							adminSourcePath,
							locales: adminLocales,
							manifest: readAdminLocaleManifest(adminDistPath),
							serverManifest: readAdminServerLocaleManifest(adminDistPath),
							dateLocales: readAdminDateLocaleManifest(adminDistPath),
						}),
					]
				: []),
			...(cloudflare ? [] : [createWorkersBuiltinsExternalPlugin()]),
			// In dev mode with source alias, compile Lingui macros on the fly
			// and redirect locale .mjs imports to dist/.
			// In production, macros are pre-compiled by tsdown in the admin package.
			...(useSource ? [linguiMacroPlugin(adminSourcePath, adminDistPath)] : []),
		] as NonNullable<AstroConfig["vite"]>["plugins"],
		server: {
			watch: {
				ignored: [...watchIgnored, "**/.wrangler/**", "**/.cloudflare/**"],
			},
		},
		// Handle native modules for SSR.
		// On Node: external keeps native addons out of the SSR bundle.
		// On Cloudflare: skip — the adapter handles externalization, and setting
		// ssr.external conflicts with @cloudflare/vite-plugin's resolve.external validation.
		ssr: cloudflare
			? {
					noExternal: ["emdash", "@emdash-cms/admin", "@emdash-cms/internal-utils"],
					// Pre-bundle EmDash's runtime deps for workerd. Without this,
					// Vite discovers them one-by-one on first request, causing workerd
					// to enter "worker cancelled" state on cold cache.
					optimizeDeps: {
						// Exclude EmDash virtual modules from esbuild's dependency
						// scan. These are resolved by the Vite plugin at transform time,
						// but esbuild encounters them when crawling emdash's dist files
						// during pre-bundling and can't resolve them. Vite's exclude
						// uses prefix matching (id.startsWith(m + "/")), so
						// "virtual:emdash" matches all "virtual:emdash/*" imports.
						//
						// First-party packages must also stay excluded. In a
						// real install (unlike the workspace symlink, which Vite never
						// optimizes), the optimizer bundles their dist and code-splits
						// lazily-executed dynamic imports (MCP tools, content
						// validation) into hashed chunks. A mid-session re-optimization
						// deletes those chunks while loaded modules still reference
						// them, so every content write fails with "The file does not
						// exist at .../deps_ssr/..." until the dev server restarts.
						// Their CJS deps are still pre-bundled via the "parent > dep"
						// include entries below, which resolve through excluded parents.
						exclude: [
							"virtual:emdash",
							"emdash",
							"@emdash-cms/admin",
							"@emdash-cms/cloudflare",
							"@emdash-cms/internal-utils",
						],
						include: [
							// EmDash direct deps
							"emdash > @portabletext/toolkit",
							"emdash > @unpic/placeholder",
							"emdash > @atcute/client",
							"emdash > @atcute/lexicons/syntax",
							"emdash > @atcute/lexicons/validations",
							"emdash > blurhash",
							"emdash > croner",
							"emdash > jose",
							"emdash > jpeg-js",
							"emdash > kysely",
							// Only imported by the migration runner, so the first
							// dev-bypass/setup request would otherwise discover it.
							"emdash > kysely/migration",
							"emdash > mime/lite",
							"emdash > modern-tar",
							"emdash > sanitize-html",
							"emdash > htmlparser2",
							"emdash > @tiptap/core",
							"emdash > ulidx",
							"emdash > upng-js",
							"emdash > astro-portabletext",
							"emdash > sax",
							// Deeper transitive deps
							"emdash > @emdash-cms/gutenberg-to-portable-text > parse5",
							"emdash > @emdash-cms/gutenberg-to-portable-text > @wordpress/block-serialization-default-parser",
							"emdash > @emdash-cms/auth > @oslojs/crypto/ecdsa",
							"emdash > @emdash-cms/auth > @oslojs/crypto/sha2",
							"emdash > @emdash-cms/auth > @oslojs/webauthn",
							// Registry routes are lazy, so their AT Protocol graph is not
							// present during Vite's initial dependency scan.
							"emdash > @atcute/identity-resolver",
							"emdash > @emdash-cms/registry-lexicons > @atcute/atproto/types/label/defs",
							"emdash > @emdash-cms/registry-client > @atcute/client",
							"emdash > @emdash-cms/registry-client > @atcute/crypto",
							"emdash > @emdash-cms/registry-client > @atcute/identity",
							"emdash > @emdash-cms/registry-client > @atcute/identity-resolver",
							"emdash > @emdash-cms/registry-client > @atcute/lexicons/syntax",
							"emdash > @emdash-cms/registry-client > @atcute/lexicons/validations",
							"emdash > @emdash-cms/registry-client > @atcute/multibase",
							"emdash > @emdash-cms/registry-client > @atcute/repo",
							"emdash > @emdash-cms/registry-client > @emdash-cms/registry-moderation > @atcute/cbor",
							"emdash > @emdash-cms/registry-client > @emdash-cms/registry-moderation > @atcute/cid",
							"emdash > @emdash-cms/registry-client > @emdash-cms/registry-moderation > @atcute/crypto",
							"emdash > @emdash-cms/registry-client > @emdash-cms/registry-moderation > @atcute/multibase",
							// Auth deps imported only on auth/login/callback routes, so
							// the initial page scan misses them. Pre-bundle to avoid a
							// re-optimize + reload cascade on first authenticated request.
							"emdash > @oslojs/crypto/hmac",
							"emdash > @oslojs/crypto/subtle",
							"emdash > @oslojs/crypto/rsa",
							"emdash > arctic",
							// MCP SDK — server/index.js statically imports ajv (CJS-only).
							// Pre-bundling converts CJS to ESM so workerd can load it.
							"emdash > @modelcontextprotocol/sdk > ajv",
							"emdash > @modelcontextprotocol/sdk > ajv-formats",
							// MCP server entrypoints — only imported on the MCP route, so
							// also missed by the initial scan.
							"emdash > @modelcontextprotocol/sdk/server/mcp.js",
							"emdash > @modelcontextprotocol/sdk/server/webStandardStreamableHttp.js",
							// Admin shell SSR deps, reached only when the admin route is
							// first rendered.
							"emdash > @emdash-cms/admin > @lingui/react",
							"emdash > @emdash-cms/admin > @cloudflare/kumo/primitives",
							// System email copy resolution (invite, magic link) — reached
							// only when one of those routes sends an email.
							"emdash > @emdash-cms/admin > @lingui/core",
							// React (commonly used, may be hoisted)
							"react",
							"react/jsx-dev-runtime",
							"react/jsx-runtime",
							"react-dom",
							"react-dom/server",
							// Top-level deps (use astro > path for pnpm compat)
							"astro > zod/v4",
							"astro > zod/v4/core",
							"astro/zod",
							// zod-generator imports the bare `zod` entry, not `zod/v4`
							"emdash > zod",
							"@emdash-cms/cloudflare > kysely-d1",
							// Astro internal deps not covered by @astrojs/cloudflare adapter
							"astro/app/entrypoint",
							"astro/app/manifest",
							...(hasAstroConsoleLogger ? ["astro/logger/console"] : []),
							"astro/virtual-modules/middleware.js",
							"astro/virtual-modules/live-config",
							"astro/content/runtime",
							"astro/assets/utils/inferRemoteSize.js",
							"astro/assets/fonts/runtime.js",
							"astro/assets/services/noop",
							"@astrojs/cloudflare/image-service",
							// Only imported by the /_image route, so the first image
							// request would otherwise discover it.
							"@astrojs/cloudflare/image-transform-endpoint",
							...EDITOR_SCHEMA_DEPS,
							...(options.resolvedConfig.coEditing ? ROOM_ENGINE_DEPS : []),
						],
					},
				}
			: {
					external: NODE_NATIVE_EXTERNALS,
					noExternal: ["emdash", "@emdash-cms/admin", "@emdash-cms/internal-utils"],
				},
		optimizeDeps: {
			// When using source, don't pre-bundle JS — let Vite transform on the fly for HMR.
			// When using dist, pre-bundle to avoid re-optimization on first hydration.
			// lowlight pulls in a CommonJS highlight.js entry, so the inline Portable
			// Text editor requires these to be pre-bundled with ESM interop in dev.
			// Bare ids would not resolve on pnpm sites, which have no top-level copy.
			include: useSource
				? [
						"@astrojs/react/client.js",
						ADMIN_REACT_QUERY_ID,
						"emdash > lowlight",
						"emdash > highlight.js",
						"emdash > highlight.js/lib/core",
						// The HTML block's code editor loads these lazily. Discovering
						// them on first use would re-optimize and reload the admin.
						"emdash > @emdash-cms/admin > @codemirror/autocomplete",
						"emdash > @emdash-cms/admin > @codemirror/commands",
						"emdash > @emdash-cms/admin > @codemirror/lang-css",
						"emdash > @emdash-cms/admin > @codemirror/lang-html",
						"emdash > @emdash-cms/admin > @codemirror/lang-javascript",
						"emdash > @emdash-cms/admin > @codemirror/language",
						"emdash > @emdash-cms/admin > @codemirror/state",
						"emdash > @emdash-cms/admin > @codemirror/view",
						"emdash > @emdash-cms/admin > @lezer/highlight",
						// Each admin language loads its date locale on first use.
						"emdash > @emdash-cms/admin > react-day-picker/locale/*",
						...(options.resolvedConfig.coEditing ? ROOM_CLIENT_DEPS : []),
					]
				: [
						"@emdash-cms/admin",
						// Plugin admin entries load as source. Optimize their shared providers
						// separately so the admin bundle cannot inline private contexts.
						"@lingui/core",
						"@lingui/react",
						ADMIN_REACT_QUERY_ID,
						"@astrojs/react/client.js",
						// The admin route hydrates this wrapper, which also pulls in
						// emdash/plugin-utils from plugin admin pages. The dep scan never
						// reaches it, so the first admin visit would re-optimize and reload.
						"emdash/internal/routes/PluginRegistry",
						"emdash > lowlight",
						"emdash > highlight.js",
						"emdash > highlight.js/lib/core",
					],
			exclude: [...(cloudflare ? [] : NODE_NATIVE_EXTERNALS), "virtual:emdash", ...adminEntries],
		},
	};
}
