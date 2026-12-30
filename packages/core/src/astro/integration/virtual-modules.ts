/**
 * Virtual Module Generators
 *
 * Functions that generate virtual module content for Vite.
 * These modules statically import configured dependencies
 * so Vite can properly resolve and bundle them.
 */

import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type { AuthProviderDescriptor } from "../../auth/types.js";
import type { MediaProviderDescriptor } from "../../media/types.js";
import { defaultSeed } from "../../seed/default.js";
import type { PluginDescriptor } from "./runtime.js";

const TS_SOURCE_EXT_RE = /^\.(ts|tsx|mts|cts|jsx)$/;

/** Pattern to remove scoped package prefix from plugin ID */
const SCOPED_PREFIX_PATTERN = /^@[^/]+\/plugin-/;

/** Pattern to remove emdash-plugin- prefix from plugin ID */
const EMDASH_PREFIX_PATTERN = /^emdash-plugin-/;

// Virtual module IDs
export const VIRTUAL_CONFIG_ID = "virtual:emdash/config";
export const RESOLVED_VIRTUAL_CONFIG_ID = "\0" + VIRTUAL_CONFIG_ID;

export const VIRTUAL_DIALECT_ID = "virtual:emdash/dialect";
export const RESOLVED_VIRTUAL_DIALECT_ID = "\0" + VIRTUAL_DIALECT_ID;

export const VIRTUAL_STORAGE_ID = "virtual:emdash/storage";
export const RESOLVED_VIRTUAL_STORAGE_ID = "\0" + VIRTUAL_STORAGE_ID;

export const VIRTUAL_OBJECT_CACHE_ID = "virtual:emdash/object-cache";
export const RESOLVED_VIRTUAL_OBJECT_CACHE_ID = "\0" + VIRTUAL_OBJECT_CACHE_ID;

export const VIRTUAL_ADMIN_REGISTRY_ID = "virtual:emdash/admin-registry";
export const RESOLVED_VIRTUAL_ADMIN_REGISTRY_ID = "\0" + VIRTUAL_ADMIN_REGISTRY_ID;

export const VIRTUAL_PLUGINS_ID = "virtual:emdash/plugins";
export const RESOLVED_VIRTUAL_PLUGINS_ID = "\0" + VIRTUAL_PLUGINS_ID;

export const VIRTUAL_SANDBOX_RUNNER_ID = "virtual:emdash/sandbox-runner";
export const RESOLVED_VIRTUAL_SANDBOX_RUNNER_ID = "\0" + VIRTUAL_SANDBOX_RUNNER_ID;

export const VIRTUAL_SANDBOXED_PLUGINS_ID = "virtual:emdash/sandboxed-plugins";
export const RESOLVED_VIRTUAL_SANDBOXED_PLUGINS_ID = "\0" + VIRTUAL_SANDBOXED_PLUGINS_ID;

export const VIRTUAL_AUTH_ID = "virtual:emdash/auth";
export const RESOLVED_VIRTUAL_AUTH_ID = "\0" + VIRTUAL_AUTH_ID;

export const VIRTUAL_AUTH_PROVIDERS_ID = "virtual:emdash/auth-providers";
export const RESOLVED_VIRTUAL_AUTH_PROVIDERS_ID = "\0" + VIRTUAL_AUTH_PROVIDERS_ID;

export const VIRTUAL_MEDIA_PROVIDERS_ID = "virtual:emdash/media-providers";
export const RESOLVED_VIRTUAL_MEDIA_PROVIDERS_ID = "\0" + VIRTUAL_MEDIA_PROVIDERS_ID;

export const VIRTUAL_BLOCK_COMPONENTS_ID = "virtual:emdash/block-components";
export const RESOLVED_VIRTUAL_BLOCK_COMPONENTS_ID = "\0" + VIRTUAL_BLOCK_COMPONENTS_ID;

export const VIRTUAL_SEED_ID = "virtual:emdash/seed";
export const RESOLVED_VIRTUAL_SEED_ID = "\0" + VIRTUAL_SEED_ID;

export const VIRTUAL_WAIT_UNTIL_ID = "virtual:emdash/wait-until";
export const RESOLVED_VIRTUAL_WAIT_UNTIL_ID = "\0" + VIRTUAL_WAIT_UNTIL_ID;

export const VIRTUAL_SCHEDULER_ID = "virtual:emdash/scheduler";
export const RESOLVED_VIRTUAL_SCHEDULER_ID = "\0" + VIRTUAL_SCHEDULER_ID;

export const VIRTUAL_ENV_ID = "virtual:emdash/env";
export const RESOLVED_VIRTUAL_ENV_ID = "\0" + VIRTUAL_ENV_ID;

export const VIRTUAL_BUILD_ID = "virtual:emdash/build";
export const RESOLVED_VIRTUAL_BUILD_ID = "\0" + VIRTUAL_BUILD_ID;

export const VIRTUAL_BUILD_TIME_ID = "virtual:emdash/build-time";
export const RESOLVED_VIRTUAL_BUILD_TIME_ID = "\0" + VIRTUAL_BUILD_TIME_ID;

export const VIRTUAL_ROOMS_ID = "virtual:emdash/rooms";
export const RESOLVED_VIRTUAL_ROOMS_ID = "\0" + VIRTUAL_ROOMS_ID;

export const VIRTUAL_ROOM_ENGINE_ID = "virtual:emdash/room-engine";
export const RESOLVED_VIRTUAL_ROOM_ENGINE_ID = "\0" + VIRTUAL_ROOM_ENGINE_ID;

export const VIRTUAL_STOCK_IMAGE_ENDPOINT_ID = "virtual:emdash/stock-image-endpoint";
export const RESOLVED_VIRTUAL_STOCK_IMAGE_ENDPOINT_ID = "\0" + VIRTUAL_STOCK_IMAGE_ENDPOINT_ID;

/**
 * Generates the config virtual module.
 */
export function generateConfigModule(serializableConfig: Record<string, unknown>): string {
	return `export default ${JSON.stringify(serializableConfig)};`;
}

/**
 * Generates the dialect virtual module.
 *
 * Adapters that set `supportsRequestScope: true` on their descriptor are
 * expected to export `createRequestScopedDb` from their runtime entrypoint;
 * the generator re-exports it so middleware can ask for a per-request Kysely
 * (used for D1 Sessions API, bookmark cookies, read-replica routing). Other
 * adapters get a stub that returns null.
 *
 * Adapters independently opt into the cold-start coalescing dialect. Keeping
 * this capability explicit prevents bundlers from probing exports that do not
 * exist on SQLite, libSQL, PostgreSQL, or other adapters.
 */
export function generateDialectModule(opts: {
	entrypoint?: string;
	type?: string;
	supportsRequestScope: boolean;
	supportsCoalescing: boolean;
	supportsCollectionDeletionGuard: boolean;
}): string {
	const { entrypoint, supportsRequestScope, supportsCoalescing, supportsCollectionDeletionGuard } =
		opts;
	if (!entrypoint) {
		return [
			`export const createDialect = undefined;`,
			`export const dialectType = "sqlite";`,
			`export const createRequestScopedDb = (_opts) => null;`,
			`export const createCoalescingDialect = undefined;`,
			`export const executeCollectionDeletionGuard = undefined;`,
		].join("\n");
	}
	const type = opts.type ?? "sqlite";

	const coalescingExport = supportsCoalescing
		? `import { createCoalescingDialect as _createCoalescingDialect } from "${entrypoint}";
export const createCoalescingDialect = _createCoalescingDialect;`
		: `export const createCoalescingDialect = undefined;`;
	const collectionDeletionExport = supportsCollectionDeletionGuard
		? `export { executeCollectionDeletionGuard } from "${entrypoint}";`
		: `export const executeCollectionDeletionGuard = undefined;`;

	if (supportsRequestScope) {
		return `
import { createDialect as _createDialect } from "${entrypoint}";
export { createRequestScopedDb } from "${entrypoint}";
${coalescingExport}
${collectionDeletionExport}
export const createDialect = _createDialect;
export const dialectType = ${JSON.stringify(type)};
`;
	}

	return `
import { createDialect as _createDialect } from "${entrypoint}";
${coalescingExport}
${collectionDeletionExport}
export const createDialect = _createDialect;
export const dialectType = ${JSON.stringify(type)};
export const createRequestScopedDb = (_opts) => null;
`;
}

/**
 * Generates the storage virtual module.
 * Statically imports the configured storage adapter.
 */
export function generateStorageModule(storageEntrypoint?: string): string {
	if (!storageEntrypoint) {
		return `export const createStorage = undefined;`;
	}
	return `
import { createStorage as _createStorage } from "${storageEntrypoint}";
export const createStorage = _createStorage;
`;
}

/**
 * Generates the object-cache virtual module.
 *
 * Statically imports the configured object-cache backend's `createObjectCache`
 * factory and embeds its serializable config. When no object cache is
 * configured, exports `undefined` so the runtime read-through layer becomes a
 * transparent passthrough (cache off by default).
 */
export function generateObjectCacheModule(
	entrypoint?: string,
	config?: Record<string, unknown>,
): string {
	if (!entrypoint) {
		return [
			`export const createObjectCache = undefined;`,
			`export const objectCacheConfig = undefined;`,
		].join("\n");
	}
	return `
import { createObjectCache as _createObjectCache } from "${entrypoint}";
export const createObjectCache = _createObjectCache;
export const objectCacheConfig = ${JSON.stringify(config ?? {})};
`;
}

/**
 * Generates the auth virtual module.
 * Statically imports the configured auth provider.
 */
export function generateAuthModule(authEntrypoint?: string): string {
	if (!authEntrypoint) {
		return `export const authenticate = undefined;`;
	}
	return `
import { authenticate as _authenticate } from "${authEntrypoint}";
export const authenticate = _authenticate;
`;
}

/**
 * Generates the auth providers module.
 *
 * Statically imports each auth provider's `adminEntry` module and exports
 * a registry keyed by provider ID. The admin UI uses this to render
 * provider-specific login buttons/forms and setup steps.
 *
 * Follows the same pattern as `generateAdminRegistryModule()` for plugins.
 */
export function generateAuthProvidersModule(descriptors: AuthProviderDescriptor[]): string {
	const withAdmin = descriptors.filter((d) => d.adminEntry);

	if (withAdmin.length === 0) {
		return `export const authProviders = {};`;
	}

	const imports: string[] = [];
	const entries: string[] = [];

	withAdmin.forEach((descriptor, index) => {
		const varName = `authProvider${index}`;
		imports.push(`import * as ${varName} from ${JSON.stringify(descriptor.adminEntry)};`);
		entries.push(
			`  ${JSON.stringify(descriptor.id)}: { ...${varName}, id: ${JSON.stringify(descriptor.id)}, label: ${JSON.stringify(descriptor.label)} },`,
		);
	});

	return `
// Auto-generated auth provider registry
${imports.join("\n")}

export const authProviders = {
${entries.join("\n")}
};
`;
}

/**
 * Generates the plugins module.
 * Imports and instantiates all plugins at runtime.
 *
 * Handles two plugin formats:
 * - **Native**: imports `createPlugin` and calls it with options
 * - **Standard**: imports the default export and wraps it with `adaptSandboxEntry`
 *
 * The format is determined by `descriptor.format`:
 * - `"standard"` -- uses adaptSandboxEntry
 * - `"native"` or undefined -- uses createPlugin
 *
 * This is critical for Cloudflare Workers where globals don't persist
 * between build time and runtime.
 */
export function generatePluginsModule(descriptors: PluginDescriptor[]): string {
	const imports: string[] = [];
	const instantiations: string[] = [];

	// Track whether we need the adapter import
	let needsAdapter = false;
	// Track whether a native descriptor carries admin metadata to merge
	let needsDescriptorAdmin = false;

	descriptors.forEach((descriptor, index) => {
		// Every `plugins: []` entry must resolve to a file/package entrypoint that
		// can be statically imported and bundled at build time. An in-process
		// `definePlugin({...})` result passed directly has no entrypoint; without
		// this guard the generator emitted `import pluginDefN from "undefined";`,
		// which failed deep in Rollup with `failed to resolve import "undefined"`
		// (#1416). Fail fast with an actionable message instead.
		if (!descriptor.entrypoint) {
			throw new Error(
				`[emdash] Plugin "${descriptor.id}" has no \`entrypoint\`. The astro integration's ` +
					`\`plugins: []\` requires plugins that resolve to a file/package entrypoint so they can be ` +
					`bundled at build time; an in-process \`definePlugin({...})\` result passed directly is not ` +
					`supported. Move the plugin into its own module and reference it via a factory that returns ` +
					`a descriptor with an \`entrypoint\` (e.g. \`plugins: [myPlugin()]\`).`,
			);
		}
		if (descriptor.format === "standard") {
			// Standard format: import default export, wrap with adaptSandboxEntry
			needsAdapter = true;
			const varName = `pluginDef${index}`;
			imports.push(`import ${varName} from "${descriptor.entrypoint}";`);
			instantiations.push(
				`adaptSandboxEntry(${varName}, ${JSON.stringify({
					id: descriptor.id,
					displayName: descriptor.displayName,
					description: descriptor.description,
					version: descriptor.version,
					capabilities: descriptor.capabilities,
					allowedHosts: descriptor.allowedHosts,
					storage: descriptor.storage,
					adminPages: descriptor.adminPages,
					adminWidgets: descriptor.adminWidgets,
					editorPanels: descriptor.editorPanels,
					editorActions: descriptor.editorActions,
					settingsSchema: descriptor.settingsSchema,
					portableTextBlocks: descriptor.portableTextBlocks,
					fieldWidgets: descriptor.fieldWidgets,
					mcp: descriptor.mcp,
				})})`,
			);
		} else {
			// Native format: import createPlugin and call with options
			const varName = `createPlugin${index}`;
			imports.push(`import { createPlugin as ${varName} } from "${descriptor.entrypoint}";`);
			const instance = `({ ...${varName}(${JSON.stringify(descriptor.options ?? {})}), ...${JSON.stringify(
				{
					displayName: descriptor.displayName,
					description: descriptor.description,
				},
			)} })`;
			// The sidebar and the Plugins list read `admin.pages` / `admin.widgets`
			// from the runtime definition, so fill gaps from the descriptor. The
			// definition wins. `admin.entry` is not filled: it switches the plugin
			// from Block Kit to React mode, which hides Block Kit editor extensions.
			const descriptorAdmin = {
				pages: descriptor.adminPages,
				widgets: descriptor.adminWidgets,
			};
			if (descriptorAdmin.pages?.length || descriptorAdmin.widgets?.length) {
				needsDescriptorAdmin = true;
				instantiations.push(`withDescriptorAdmin(${instance}, ${JSON.stringify(descriptorAdmin)})`);
			} else {
				instantiations.push(instance);
			}
		}
	});

	const adapterImport = needsAdapter
		? `import { adaptSandboxEntry } from "emdash/internal/plugins/adapt-sandbox-entry";\n`
		: "";

	const descriptorAdminHelper = needsDescriptorAdmin
		? `
// Fill admin fields the runtime definition leaves out from the plugin descriptor.
function withDescriptorAdmin(plugin, fallback) {
  const admin = plugin.admin ?? {};
  const list = (own, given) => (own?.length ? own : (given ?? own));
  return {
    ...plugin,
    admin: {
      ...admin,
      pages: list(admin.pages, fallback.pages),
      widgets: list(admin.widgets, fallback.widgets),
    },
  };
}
`
		: "";

	// Share instances across duplicated SSR chunks, but not across plugin configurations.
	const cacheId = createHash("sha256")
		.update(adapterImport + imports.join("\n") + instantiations.join(",\n"))
		.digest("hex");

	return `
// Auto-generated plugins module
${adapterImport}${imports.join("\n")}
${descriptorAdminHelper}
// Defer factories and adaptation until the runtime's module graph has initialized.
export function plugins() {
  const key = Symbol.for("emdash:plugins");
  const cache = globalThis[key] ??= {};
  return cache["${cacheId}"] ??= [
    ${instantiations.join(",\n    ")}
  ];
}
`;
}

/**
 * Generates the admin registry module.
 * Uses adminEntry from plugin descriptors to statically import admin modules.
 */
export function generateAdminRegistryModule(descriptors: PluginDescriptor[]): string {
	// Filter to descriptors with admin entries
	const adminDescriptors = descriptors.filter((d) => d.adminEntry);

	if (adminDescriptors.length === 0) {
		return `export const pluginAdmins = {};`;
	}

	const imports: string[] = [];
	const entries: string[] = [];

	adminDescriptors.forEach((descriptor, index) => {
		const varName = `admin${index}`;
		// Use explicit ID from descriptor if available, otherwise derive from entrypoint
		const pluginId =
			descriptor.id ??
			descriptor.entrypoint.replace(SCOPED_PREFIX_PATTERN, "").replace(EMDASH_PREFIX_PATTERN, "");

		imports.push(`import * as ${varName} from "${descriptor.adminEntry}";`);
		entries.push(`  "${pluginId}": ${varName},`);
	});

	return `
// Auto-generated plugin admin registry
${imports.join("\n")}

export const pluginAdmins = {
${entries.join("\n")}
};
`;
}

/**
 * Generates the sandbox runner module.
 * Imports the configured sandbox runner factory or provides a noop default.
 *
 * When sandbox is explicitly false (debugging escape hatch), we still mark
 * sandboxEnabled = true so sandboxed plugin entries are loaded, but we use
 * the noop runner which falls through to in-process loading via adaptSandboxEntry.
 */
export function generateSandboxRunnerModule(sandboxRunner?: string, sandbox?: boolean): string {
	if (!sandboxRunner) {
		// No sandbox runner configured - sandboxed plugins disabled
		return `
// No sandbox runner configured - sandboxed plugins disabled
import { createNoopSandboxRunner } from "emdash";

export const createSandboxRunner = createNoopSandboxRunner;
export const sandboxEnabled = false;
`;
	}

	if (sandbox === false) {
		// sandbox: false escape hatch - plugins are loaded but run in-process
		// (no isolation, for debugging)
		return `
// Sandbox explicitly disabled (sandbox: false) - plugins run in-process
import { createNoopSandboxRunner } from "emdash";

export const createSandboxRunner = createNoopSandboxRunner;
export const sandboxEnabled = true;
export const sandboxBypassed = true;
`;
	}

	return `
// Auto-generated sandbox runner module
import { createSandboxRunner as _createSandboxRunner } from "${sandboxRunner}";

export const createSandboxRunner = _createSandboxRunner;
export const sandboxEnabled = true;
`;
}

/**
 * Generates the media providers module.
 * Imports and instantiates configured media providers at runtime.
 */
export function generateMediaProvidersModule(descriptors: MediaProviderDescriptor[]): string {
	// Always include local provider by default unless explicitly disabled
	const localDisabled = descriptors.some((d) => d.id === "local" && d.config.enabled === false);

	const imports: string[] = [];
	const entries: string[] = [];

	// Add local provider first if not disabled
	if (!localDisabled) {
		imports.push(
			`import { createMediaProvider as createLocalProvider } from "emdash/internal/media/local-runtime";`,
		);
		entries.push(`{
	id: "local",
	name: "Library",
	icon: "folder",
	capabilities: { browse: true, search: false, upload: true, delete: true },
	createProvider: (ctx) => createLocalProvider({ ...ctx, enabled: true }),
}`);
	}

	// Add custom providers
	descriptors
		.filter((d) => d.id !== "local" || d.config.enabled !== false)
		.filter((d) => d.id !== "local") // Skip local if we already added it
		.forEach((descriptor, index) => {
			const varName = `createProvider${index}`;
			imports.push(`import { createMediaProvider as ${varName} } from "${descriptor.entrypoint}";`);
			entries.push(`{
	id: ${JSON.stringify(descriptor.id)},
	name: ${JSON.stringify(descriptor.name)},
	icon: ${JSON.stringify(descriptor.icon)},
	capabilities: ${JSON.stringify(descriptor.capabilities)},
	createProvider: (ctx) => ${varName}({ ...${JSON.stringify(descriptor.config)}, ...ctx }),
}`);
		});

	return `
// Auto-generated media providers module
${imports.join("\n")}

/** Media provider descriptors with factory functions */
export const mediaProviders = [
  ${entries.join(",\n  ")}
];
`;
}

/**
 * Generates the block components module.
 * Collects and merges `blockComponents` exports from plugin component entries.
 */
export function generateBlockComponentsModule(descriptors: PluginDescriptor[]): string {
	const withComponents = descriptors.filter((d) => d.componentsEntry);
	if (withComponents.length === 0) {
		return `export const pluginBlockComponents = {};`;
	}

	const imports: string[] = [];
	const spreads: string[] = [];
	withComponents.forEach((d, i) => {
		imports.push(`import { blockComponents as bc${i} } from "${d.componentsEntry}";`);
		spreads.push(`...bc${i}`);
	});

	return `${imports.join("\n")}\nexport const pluginBlockComponents = { ${spreads.join(", ")} };`;
}

/**
 * Generates the wait-until virtual module.
 *
 * Under @astrojs/cloudflare, re-exports `waitUntil` from `cloudflare:workers`
 * so `after(fn)` in core can extend the worker's lifetime past the response
 * for deferred bookkeeping. For any other adapter, exports `undefined` so
 * core can probe for workerd at runtime.
 *
 * `longLivedProcess` is true under @astrojs/node, whose event loop keeps
 * deferred promises running without a lifetime extender.
 */
export function generateWaitUntilModule(adapterName: string | undefined): string {
	const longLived = `export const longLivedProcess = ${adapterName === "@astrojs/node"};`;
	if (adapterName === "@astrojs/cloudflare") {
		return `export { waitUntil } from "cloudflare:workers";\n${longLived}`;
	}
	return `export const waitUntil = undefined;\n${longLived}`;
}

/**
 * Generates the env virtual module.
 *
 * Under @astrojs/cloudflare, re-exports `env` from `cloudflare:workers` so
 * routes can read Worker bindings/secrets without touching
 * `Astro.locals.runtime.env`, which Astro 6+ removed (accessing it throws
 * rather than returning undefined, so `locals.runtime?.env` optional-chaining
 * doesn't help). For any other adapter, exports `undefined`. Callers that
 * need runtime secrets then prefer `process.env` over `import.meta.env`,
 * which Vite replaces with the environment present at build time. Mirrors
 * generateWaitUntilModule: core stays adapter-agnostic, with no direct
 * `cloudflare:workers` import that would fail to resolve under a Node build.
 */
export function generateEnvModule(adapterName: string | undefined): string {
	if (adapterName === "@astrojs/cloudflare") {
		return `export { env } from "cloudflare:workers";`;
	}
	return `export const env = undefined;`;
}

/**
 * `devServer` tells dev-only endpoints whether they are running under
 * `astro dev`. `import.meta.env.DEV` cannot answer that: Vite derives it from
 * the build process's `NODE_ENV`, so `NODE_ENV=test astro build` emits
 * deployable output in which it is still `true`.
 */
export function generateBuildModule(devServer: boolean): string {
	return `export const devServer = ${devServer};`;
}

/**
 * Content-hashed `/_astro/*` names make the response depend on the build, not
 * only on the content. Exposing the build timestamp lets the middleware fold
 * that dimension into the cache validator for on-demand routes that already
 * have a content validator, so a forward code-only deploy stops answering
 * conditional requests with 304 while the assets the cached HTML references
 * are already gone.
 */
export function generateBuildTimeModule(buildTime: number): string {
	return `export const buildTime = ${buildTime};`;
}

/**
 * Generates the stock image endpoint virtual module.
 *
 * Re-exports the image endpoint that EmDash's Node wrapper
 * (`emdash/internal/image-endpoint`) replaced, so the wrapper hands every
 * non-EmDash image back to the endpoint the adapter chose. The stock endpoints
 * load a relative `href` differently (`node` from the build output on disk,
 * `generic` over HTTP), so they are not interchangeable.
 *
 * With no endpoint configured, mirrors Astro's own default: `dev` under
 * `astro dev`, `generic` otherwise. `localImagesFromDisk` tells the wrapper
 * whether the endpoint reads a relative `href` from disk; one that would fetch
 * it from the request's origin is never given one.
 */
export function generateStockImageEndpointModule(
	replacedEntrypoint: string | undefined,
	isDev: boolean,
): string {
	const entrypoint =
		replacedEntrypoint ?? (isDev ? "astro/assets/endpoint/dev" : "astro/assets/endpoint/generic");
	const fromDisk = DISK_IMAGE_ENDPOINTS.has(entrypoint);
	return `export { GET } from ${JSON.stringify(entrypoint)};\nexport const localImagesFromDisk = ${fromDisk};`;
}

const DISK_IMAGE_ENDPOINTS = new Set(["astro/assets/endpoint/node", "astro/assets/endpoint/dev"]);

/**
 * Generates the scheduler virtual module.
 *
 * Decides — at build time, from the Astro adapter — whether the runtime gets a
 * long-lived timer heartbeat. Cloudflare Workers have no persistent timers, so
 * the Worker's `scheduled()` handler drives `runScheduledTasks()` instead. In
 * local dev the long-lived Vite host invokes an EmDash-owned route that runs
 * the same maintenance inside workerd. Other adapters (Node, Bun) get a
 * `NodeCronScheduler` factory.
 *
 * Keeping the adapter check here — rather than in core's runtime — means the
 * runtime has no Cloudflare-specific code path; it just calls `createScheduler`
 * if one was injected. Mirrors the wait-until module's approach.
 */
export function generateSchedulerModule(adapterName: string | undefined): string {
	if (adapterName === "@astrojs/cloudflare") {
		return `// Cloudflare: an external platform event drives scheduled work.
export const createScheduler = null;
`;
	}
	return `// Long-lived runtime: drive scheduled work from an in-process timer.
import { NodeCronScheduler } from "emdash";

export function createScheduler(executor) {
	return new NodeCronScheduler(executor);
}
`;
}

/**
 * Generates the rooms virtual module: with co-editing on, the in-process room
 * host on `@astrojs/node` and the Durable Object host on `@astrojs/cloudflare`,
 * and `null` otherwise, which gives every join single-editor mode. Only this
 * module imports either host, so the Node.js host's code never reaches a
 * Workers bundle.
 *
 * `@emdash-cms/cloudflare` isn't a dependency of `emdash`, so a Cloudflare site
 * without it gets no room host rather than a failed build.
 */
export function generateRoomsModule(
	adapterName: string | undefined,
	coEditing: boolean,
	cloudflareRoomsResolves: boolean,
): string {
	if (coEditing && adapterName === "@astrojs/node") {
		return `export { createRoomHost } from "emdash/internal/co-editing/node";\n`;
	}
	if (coEditing && adapterName === "@astrojs/cloudflare" && cloudflareRoomsResolves) {
		return `export { createRoomHost } from "@emdash-cms/cloudflare/internal/rooms";\n`;
	}
	return `export const createRoomHost = null;\n`;
}

/**
 * Generates the module `EmDashRoom` imports the room engine through. With co-editing off it
 * exports null, so the engine stays out of a Cloudflare site's upload.
 */
export function generateRoomEngineModule(coEditing: boolean): string {
	return coEditing
		? `export const loadRoomEngine = () => import("emdash/internal/co-editing/room");\n`
		: `export const loadRoomEngine = null;\n`;
}

/**
 * Generates the seed virtual module.
 * Reads the user's seed file at build time (in Node context) and embeds it,
 * so the runtime doesn't need filesystem access (required for workerd).
 *
 * Search order:
 *   1. `.emdash/seed.json`
 *   2. `package.json` → `emdash.seed` reference
 *   3. `seed/seed.json` (conventional template path)
 *
 * Exports `userSeed` (user's seed or null) and `seed` (user's seed or default).
 *
 * When no user seed is found, falls back to the built-in default seed and
 * (if `warnOnFallback` is true) logs a warning so misconfiguration is visible
 * during `astro dev`. Build/preview/sync stay silent so sites that
 * intentionally use the default seed (e.g. the blank template) don't
 * generate noisy logs.
 */
export function generateSeedModule(
	projectRoot: string,
	warnOnFallback = false,
	onMediaFile?: (path: string) => void,
): string {
	let userSeedJson: string | null = null;
	let mediaBasePath: string | undefined;

	// Try .emdash/seed.json
	try {
		const seedPath = resolve(projectRoot, ".emdash", "seed.json");
		const content = readFileSync(seedPath, "utf-8");
		JSON.parse(content); // validate
		userSeedJson = content;
		mediaBasePath = dirname(seedPath);
	} catch {
		// Not found, try next
	}

	// Try package.json → emdash.seed reference
	if (!userSeedJson) {
		try {
			const pkgPath = resolve(projectRoot, "package.json");
			const pkgContent = readFileSync(pkgPath, "utf-8");
			const pkg: { emdash?: { seed?: string } } = JSON.parse(pkgContent);

			if (pkg.emdash?.seed) {
				const seedPath = resolve(projectRoot, pkg.emdash.seed);
				const content = readFileSync(seedPath, "utf-8");
				JSON.parse(content); // validate
				userSeedJson = content;
				mediaBasePath = dirname(seedPath);
			}
		} catch {
			// Not found
		}
	}

	// Try conventional seed/seed.json fallback
	if (!userSeedJson) {
		try {
			const seedPath = resolve(projectRoot, "seed", "seed.json");
			const content = readFileSync(seedPath, "utf-8");
			JSON.parse(content); // validate
			userSeedJson = content;
			mediaBasePath = dirname(seedPath);
		} catch {
			// Not found
		}
	}

	if (userSeedJson) {
		const mediaFiles = embedSeedMedia(JSON.parse(userSeedJson), mediaBasePath!, onMediaFile);
		return [
			`export const userSeed = ${userSeedJson};`,
			`export const seed = userSeed;`,
			`export const mediaBasePath = ${JSON.stringify(mediaBasePath)};`,
			`export const mediaFiles = JSON.parse(${JSON.stringify(JSON.stringify(mediaFiles))});`,
		].join("\n");
	}

	// No user seed — inline the default. Caller (the Vite plugin) gates this
	// to dev-only so production builds stay quiet for sites that intentionally
	// rely on the default seed.
	if (warnOnFallback) {
		console.warn(
			"[emdash] No user seed found at .emdash/seed.json, package.json#emdash.seed, or seed/seed.json. Falling back to the built-in default seed; the setup wizard will not offer demo content for this site.",
		);
	}
	return [
		`export const userSeed = null;`,
		`export const seed = ${JSON.stringify(defaultSeed)};`,
		`export const mediaBasePath = undefined;`,
		`export const mediaFiles = {};`,
	].join("\n");
}

/** Read referenced files on the build host, not in the request runtime (which may be workerd). */
function embedSeedMedia(
	seed: unknown,
	basePath: string,
	onMediaFile?: (path: string) => void,
): Record<string, string> {
	const files: Record<string, string> = Object.create(null);
	const visited = new Set<string>();
	let base: string | undefined;
	const visit = (value: unknown): void => {
		if (!value || typeof value !== "object") return;
		const media = (value as { $media?: { file?: unknown; url?: unknown } }).$media;
		if (
			media &&
			typeof media.file === "string" &&
			media.file &&
			media.url == null &&
			!visited.has(media.file)
		) {
			const file = media.file;
			visited.add(file);
			try {
				base ??= realpathSync(basePath);
				const withinBase = (target: string) => {
					const path = relative(base!, target);
					return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
				};
				const target = resolve(base, file);
				if (isAbsolute(file) || !withinBase(target)) {
					throw new Error(`$media.file must remain within the seed directory: ${file}`);
				}
				onMediaFile?.(target);
				const realTarget = realpathSync(target);
				if (!withinBase(realTarget)) {
					throw new Error(`$media.file symlink must remain within the seed directory: ${file}`);
				}
				onMediaFile?.(realTarget);
				files[file] = readFileSync(realTarget).toString("base64");
			} catch (error) {
				console.warn(`[emdash] Could not embed $media.file ${file}:`, error);
			}
		}
		for (const child of Object.values(value)) visit(child);
	};
	visit(seed);
	return files;
}

/**
 * Resolve a module specifier from the project's context.
 * Uses Node.js require.resolve with the project root as base.
 */
function resolveModulePathFromProject(specifier: string, projectRoot: string): string {
	// Create require from the project's package.json location
	const projectPackageJson = resolve(projectRoot, "package.json");
	const require = createRequire(projectPackageJson);
	return require.resolve(specifier);
}

/**
 * Generates the sandboxed plugins module.
 * Resolves plugin entrypoints to files, reads them, and embeds the code.
 * Notifies the caller about each resolved entry so build tools can watch it.
 *
 * At runtime, middleware uses SandboxRunner to load these into isolates.
 */
export function generateSandboxedPluginsModule(
	sandboxed: PluginDescriptor[],
	projectRoot: string,
	onEntryResolved?: (filePath: string) => void,
): string {
	if (sandboxed.length === 0) {
		return `
// No sandboxed plugins configured
export const sandboxedPlugins = [];
`;
	}

	const pluginEntries: string[] = [];

	for (const descriptor of sandboxed) {
		const bundleSpecifier = descriptor.entrypoint;

		// Resolve the bundle to a file path using project's require context
		const filePath = resolveModulePathFromProject(bundleSpecifier, projectRoot);

		const ext = filePath.slice(filePath.lastIndexOf("."));
		if (TS_SOURCE_EXT_RE.test(ext)) {
			throw new Error(
				`Sandboxed plugin "${descriptor.id}" entrypoint "${bundleSpecifier}" resolves to ` +
					`unbuilt source (${filePath}). Sandbox entries must be pre-built JavaScript. ` +
					`Ensure the plugin's package.json exports point to built files (e.g. dist/*.mjs) ` +
					`and run the plugin's build step before building the site.`,
			);
		}

		onEntryResolved?.(filePath);

		const code = readFileSync(filePath, "utf-8");

		// Create the plugin entry with embedded code and sandbox config
		pluginEntries.push(`{
    id: ${JSON.stringify(descriptor.id)},
		displayName: ${JSON.stringify(descriptor.displayName)},
		description: ${JSON.stringify(descriptor.description)},
    version: ${JSON.stringify(descriptor.version)},
    options: ${JSON.stringify(descriptor.options ?? {})},
    capabilities: ${JSON.stringify(descriptor.capabilities ?? [])},
    allowedHosts: ${JSON.stringify(descriptor.allowedHosts ?? [])},
    storage: ${JSON.stringify(descriptor.storage ?? {})},
    mcp: ${JSON.stringify(descriptor.mcp)},
    routes: ${JSON.stringify(descriptor.routes ?? [])},
    hooks: ${JSON.stringify(descriptor.hooks ?? [])},
    adminPages: ${JSON.stringify(descriptor.adminPages ?? [])},
    adminWidgets: ${JSON.stringify(descriptor.adminWidgets ?? [])},
    editorPanels: ${JSON.stringify(descriptor.editorPanels ?? [])},
    editorActions: ${JSON.stringify(descriptor.editorActions ?? [])},
    settingsSchema: ${JSON.stringify(descriptor.settingsSchema)},
    portableTextBlocks: ${JSON.stringify(descriptor.portableTextBlocks ?? [])},
    fieldWidgets: ${JSON.stringify(descriptor.fieldWidgets ?? [])},
    adminEntry: ${JSON.stringify(descriptor.adminEntry)},
    // Code read from: ${filePath}
    code: ${JSON.stringify(code)},
  }`);
	}

	return `
// Auto-generated sandboxed plugins module
// Plugin code is embedded at build time

/**
 * Sandboxed plugin entries with embedded code.
 * Loaded at runtime via SandboxRunner.
 */
export const sandboxedPlugins = [
  ${pluginEntries.join(",\n  ")}
];
`;
}
