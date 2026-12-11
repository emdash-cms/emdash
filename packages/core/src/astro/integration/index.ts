/**
 * EmDash Astro Integration
 *
 * This integration:
 * - Injects the admin shell route at /_emdash/admin/[...path].astro
 * - Sets up REST API endpoints under /_emdash/api/*
 * - Configures middleware to provide database and manifest
 *
 * NOTE: This file is for build-time only. Runtime utilities are in runtime.ts
 * to avoid bundling Node.js-only code into the production build.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type {
	AstroConfig,
	AstroIntegration,
	AstroIntegrationLogger,
	AstroIntegrationMiddleware,
} from "astro";

import { validateAllowedOrigins, validateOriginShape } from "../../auth/allowed-origins.js";
import { hostSessionCookieSettings, resolveSessionCookie } from "../../auth/auth-cookie.js";
import { unknownOptionWarning, validateConfigShape } from "../../config/options-schema.js";
import { normalizeMigrationConfig } from "../../database/migrations/policy.js";
import { normalizeAstroI18n } from "../../i18n/normalize.js";
import { INTERNAL_MEDIA_PREFIX } from "../../media/normalize.js";
import { getCoreMigrationIdentity } from "../../migrations/identity.js";
import {
	createMigrationIntegrationMetadata,
	MIGRATION_CONFIG_SYMBOL,
} from "../../migrations/integration-metadata.js";
import { buildMigrationManifest } from "../../migrations/manifest-builder.js";
import { writeMigrationManifest } from "../../migrations/manifest-writer.js";
import type { ResolvedPlugin } from "../../plugins/types.js";
import {
	normalizeRegistryConfig,
	parseDurationSeconds,
	resolveRegistryConfigForSandbox,
} from "../../registry/config.js";
import { VERSION } from "../../version.js";
import { TOOLBAR_BOOTSTRAP_SCRIPT } from "../../visual-editing/toolbar-bootstrap.js";
import { TOOLBAR_SCRIPT, TOOLBAR_STYLE } from "../../visual-editing/toolbar.js";
import { local } from "../storage/adapters.js";
import { readAdminLocaleManifest, resolveAdminLocales } from "./admin-locales.js";
import { resolveHiddenNavItems } from "./admin-nav.js";
import { loadDevEnv } from "./dev-env.js";
import { startDevSchedulerBridge } from "./dev-scheduler-bridge.js";
import { createDebouncedTypegenRefresh, listenForDevTypegenRefresh } from "./dev-typegen.js";
import { notoSans } from "./font-provider.js";
import { hasUserDefinedPublicRoute, injectRoutes } from "./routes.js";
import type { EmDashConfig } from "./runtime.js";
import { createViteConfig, resolveAdminDist } from "./vite-config.js";

// Re-export runtime types and functions
export type {
	EmDashConfig,
	PluginDescriptor,
	SandboxedPluginDescriptor,
	ResolvedPlugin,
} from "./runtime.js";
export { getStoredConfig } from "./runtime.js";

function cspHash(source: string): string {
	return `sha256-${createHash("sha256").update(source).digest("base64")}`;
}

/**
 * Resolve the version of Astro the host project is building with, by reading
 * `astro/package.json` from the project's own dependency tree. Surfaced to the
 * admin and the registry install gate so a plugin's `env:astro` constraint can
 * be evaluated against the real host version. Returns `undefined` if Astro
 * can't be resolved (shouldn't happen in a real build, but never throw here).
 */
function resolveAstroVersion(): string | undefined {
	try {
		const require = createRequire(import.meta.url);
		const pkg = require("astro/package.json") as { version?: unknown };
		return typeof pkg.version === "string" ? pkg.version : undefined;
	} catch {
		return undefined;
	}
}

/**
 * `@emdash-cms/cloudflare` requires the exact `emdash` version it was
 * released with. npm refuses a mismatched install, but pnpm and Yarn only
 * print a peer dependency warning, so warn when the installed adapter's
 * version differs from this one.
 *
 * @internal Exported for unit testing.
 */
export function adapterVersionMismatchWarning(
	root: URL,
	version: string = VERSION,
): string | undefined {
	if (version === "dev") return undefined;
	for (let dir = fileURLToPath(root); dir !== dirname(dir); dir = dirname(dir)) {
		const file = join(dir, "node_modules", "@emdash-cms", "cloudflare", "package.json");
		if (!existsSync(file)) continue;
		let pkg: { version?: unknown };
		try {
			pkg = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown };
		} catch {
			return undefined;
		}
		if (typeof pkg.version !== "string" || pkg.version === version) return undefined;
		return (
			`@emdash-cms/cloudflare ${pkg.version} requires emdash ${pkg.version}, ` +
			`but emdash ${version} is installed. ` +
			`Install the same version of both packages, for example:\n\n` +
			`  npm install emdash@${version} @emdash-cms/cloudflare@${version}`
		);
	}
	return undefined;
}

/** Default storage: Local filesystem in .emdash directory */
const DEFAULT_STORAGE = local({
	directory: "./.emdash/uploads",
	baseUrl: "/_emdash/api/media/file",
});

export interface ImageRemotePattern {
	protocol?: "http" | "https";
	hostname?: string;
	pathname?: string;
}

/**
 * Build `image.remotePatterns` entries so Astro will optimize EmDash media.
 *
 * Astro's image services only build a transform URL for sources allowed via
 * `image.domains` / `image.remotePatterns` (relative URLs are never optimized —
 * see `isRemoteAllowed`). We authorize the media sources automatically:
 *
 *  1. The storage adapter's public URL host (R2 custom domain, S3/CDN).
 *  2. A host-agnostic pattern scoped to the media route
 *     (`/_emdash/api/media/file/**`), when EmDash installs its image endpoint
 *     (`storageEndpoint`) or in `astro dev`. That endpoint reads media keys
 *     from storage and never fetches the `href` host. Without it the stock
 *     endpoint would fetch the media route over HTTP, so nothing is added.
 *
 * Returns an empty array when no source is statically known (custom or
 * disabled image endpoint, no `publicUrl`), in which case media renders as a
 * plain `<img>`.
 *
 * @internal Exported for unit testing.
 */
export function buildImageRemotePatterns(
	storage: { config?: unknown } | undefined,
	command: "dev" | "build" | "preview" | "sync",
	storageEndpoint = false,
): ImageRemotePattern[] {
	const patterns: ImageRemotePattern[] = [];

	const config = storage?.config;
	const publicUrl =
		config && typeof config === "object"
			? (config as { publicUrl?: unknown }).publicUrl
			: undefined;
	if (typeof publicUrl === "string" && publicUrl) {
		try {
			const url = new URL(publicUrl);
			// Only authorize http(s) hosts — a `file:`/`ftp:` URL is not a media
			// origin Astro can fetch.
			if (url.protocol === "http:" || url.protocol === "https:") {
				const pattern: ImageRemotePattern = {
					protocol: url.protocol === "http:" ? "http" : "https",
					hostname: url.hostname,
				};
				// When the public URL has a path prefix (CDN sub-path), scope the
				// pattern to it so we don't authorize the entire host. Media keys
				// are appended as `${publicUrl}/${key}`, so the prefix is exact.
				const prefix = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
				if (prefix && prefix !== "/") {
					pattern.pathname = `${prefix}/**`;
				}
				patterns.push(pattern);
			}
		} catch {
			// ignore an unparseable public URL
		}
	}

	if (storageEndpoint || command === "dev") {
		patterns.push({ pathname: `${INTERNAL_MEDIA_PREFIX}**` });
	}

	return patterns;
}

/**
 * Build the config subset baked into `virtual:emdash/config` and exposed
 * at runtime as `locals.emdash.config`. A config option that runtime code
 * reads (routes, middleware) MUST be listed here — an option only on
 * `EmDashConfig` is invisible at runtime and silently ignored.
 *
 * @internal Exported for unit testing.
 */
export function buildSerializableConfig(resolvedConfig: EmDashConfig): Record<string, unknown> {
	return {
		database: resolvedConfig.database,
		migrations: resolvedConfig.migrations,
		storage: resolvedConfig.storage,
		auth: resolvedConfig.auth,
		authProviders: resolvedConfig.authProviders,
		marketplace: resolvedConfig.marketplace,
		registry: resolvedConfig.registry,
		siteUrl: resolvedConfig.siteUrl,
		trustedProxyHeaders: resolvedConfig.trustedProxyHeaders,
		maxUploadSize: resolvedConfig.maxUploadSize,
		imagePlaceholders: resolvedConfig.imagePlaceholders,
		admin: resolvedConfig.admin,
		toolbar: resolvedConfig.toolbar,
		notFoundLog: resolvedConfig.notFoundLog,
		updateCheck: resolvedConfig.updateCheck,
		objectCacheEnabled: resolvedConfig.objectCache !== undefined,
	};
}

/**
 * Stock image endpoints EmDash may safely replace with its storage-backed
 * wrapper. Our wrapper delegates non-EmDash images to the platform's transform
 * endpoint, so we only override endpoints whose transform we can delegate to.
 */
const OVERRIDABLE_IMAGE_ENDPOINTS = new Set([
	"astro/assets/endpoint/generic",
	"astro/assets/endpoint/node",
	"astro/assets/endpoint/dev",
	"@astrojs/cloudflare/image-transform-endpoint",
]);

/**
 * Stock endpoints that deliberately don't transform (the user opted into
 * passthrough). We leave these untouched -- and without a warning, since it's a
 * supported choice, not a custom endpoint. Overriding would route non-EmDash
 * images through a transformer the passthrough setup doesn't provide.
 */
const PASSTHROUGH_IMAGE_ENDPOINTS = new Set(["@astrojs/cloudflare/image-passthrough-endpoint"]);

/**
 * Decide which image endpoint to install (if any). EmDash wraps Astro's image
 * endpoint so EmDash media bytes load from storage; the wrapper delegates other
 * images back to the platform's stock endpoint.
 *
 * Returns `{ entrypoint }` to install, `{ warn }` to skip with a warning (a
 * custom endpoint we can't delegate to), or `{}` to skip silently (opted out).
 *
 * @internal Exported for unit testing.
 */
export function resolveImageEndpoint(opts: {
	imagesDisabled: boolean;
	currentEntrypoint: string | undefined;
	isCloudflare: boolean;
}): { entrypoint?: string; warn?: string } {
	if (opts.imagesDisabled) return {};
	const current = opts.currentEntrypoint;
	if (current === undefined || OVERRIDABLE_IMAGE_ENDPOINTS.has(current)) {
		return {
			entrypoint: opts.isCloudflare
				? "@emdash-cms/cloudflare/image-endpoint"
				: "emdash/internal/image-endpoint",
		};
	}
	// A deliberate passthrough setup: leave it alone, no warning.
	if (PASSTHROUGH_IMAGE_ENDPOINTS.has(current)) return {};
	return {
		warn:
			`A custom image.endpoint (${current}) is configured; EmDash will not wrap ` +
			`it, so storage-backed media may render unoptimized.`,
	};
}

const EDGE_SLASHES = /^\/+|\/+$/g;

/**
 * The `routePattern` Astro reports for requests to the image endpoint. It drops
 * the trailing slash `image.endpoint.route` carries under `trailingSlash: "always"`.
 *
 * @internal
 */
export function imageEndpointRoutePattern(route: string | undefined): string {
	return `/${(route ?? "/_image").replace(EDGE_SLASHES, "")}`;
}

/**
 * Warn when `@astrojs/react` is not registered in the host's `integrations`.
 *
 * The admin SPA is a React app hydrated via `client:only="react"`. Without the
 * React integration the build succeeds and the admin route returns 200, but the
 * bundle never hydrates -- the page sits on "Loading EmDash..." forever with no
 * error anywhere (#962). Checked in `astro:config:done` so integrations added
 * by other integrations are visible too.
 *
 * @internal Exported for unit testing.
 */
export function missingReactIntegrationWarning(
	integrations: readonly { name: string }[],
): string | undefined {
	if (integrations.some((integration) => integration.name === "@astrojs/react")) {
		return undefined;
	}
	return (
		`@astrojs/react is not registered in your Astro config. The EmDash admin UI ` +
		`will not hydrate without it (the page stays on "Loading EmDash..."). ` +
		`Add it to your integrations:\n\n` +
		`  import react from "@astrojs/react";\n` +
		`  export default defineConfig({\n` +
		`    integrations: [react(), emdash({ ... })],\n` +
		`  });`
	);
}

/**
 * Warn when Astro has no session driver. Sign-in stores the user in the Astro
 * session, so without a driver every sign-in route fails. The Node, Cloudflare,
 * and Netlify adapters configure a driver in `astro:config:setup`; others,
 * such as Vercel, do not.
 */
function missingSessionDriverWarning(
	session: { driver?: unknown } | false | undefined,
): string | undefined {
	if (session && session.driver) return undefined;
	const problem =
		session === false
			? `Astro sessions are disabled (\`session: false\`), but EmDash stores signed-in users in the Astro session.`
			: `No Astro session driver is configured, but EmDash stores signed-in users in the Astro session.`;
	return (
		`${problem} Without one, signing in to the admin fails. Use an adapter that ` +
		`provides a driver (Node, Cloudflare, Netlify) or configure one yourself, for example:\n\n` +
		`  import { defineConfig, sessionDrivers } from "astro/config";\n` +
		`  export default defineConfig({\n` +
		`    session: { driver: sessionDrivers.redis({ url: process.env.REDIS_URL }) },\n` +
		`  });\n\n` +
		`See https://docs.astro.build/en/guides/sessions/`
	);
}

// Terminal formatting
const dim = (s: string) => `\x1b[2m${s}\x1b[22m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[22m`;
const cyan = (s: string) => `\x1b[36m${s}\x1b[39m`;

/** Print the EmDash startup banner */
function printBanner(_logger: AstroIntegrationLogger): void {
	const banner = `

  ${bold(cyan("— E M D A S H —"))}  ${dim(`v${VERSION}`)}
   `;
	console.log(banner);
}

/**
 * Print dev-server route info with absolute (clickable) URLs, including the
 * dev-bypass shortcut that skips passkey auth. Dev only -- the dev-bypass
 * endpoint returns 403 in production.
 */
function printDevServerInfo(baseUrl: string, mcpEnabled: boolean): void {
	const devBypassUrl = `${baseUrl}/_emdash/api/setup/dev-bypass?redirect=/_emdash/admin`;
	console.log(`\n  ${dim("›")} Admin UI    ${cyan(`${baseUrl}/_emdash/admin`)}`);
	if (mcpEnabled) {
		console.log(`  ${dim("›")} MCP server  ${cyan(`${baseUrl}/_emdash/api/mcp`)}`);
	}
	console.log(`  ${dim("›")} Dev bypass  ${cyan(devBypassUrl)}`);
	console.log(`    ${dim("Skips passkey setup/auth and signs you in as a dev admin")}`);
	console.log("");
}

export function buildMiddlewareEntries(
	config: Pick<EmDashConfig, "middleware" | "playground">,
	root: URL,
): AstroIntegrationMiddleware[] {
	const entries: AstroIntegrationMiddleware[] = [];

	if (config.middleware !== undefined) {
		const configuredEntrypoint = config.middleware?.outer;
		if (
			(typeof configuredEntrypoint !== "string" && !(configuredEntrypoint instanceof URL)) ||
			(typeof configuredEntrypoint === "string" && configuredEntrypoint.trim() === "")
		) {
			throw new Error("middleware.outer must be a non-empty module specifier string or URL.");
		}
		const entrypoint =
			typeof configuredEntrypoint === "string" &&
			(configuredEntrypoint.startsWith("./") || configuredEntrypoint.startsWith("../"))
				? new URL(configuredEntrypoint, root)
				: configuredEntrypoint;
		entries.push({
			entrypoint,
			order: "pre",
		});
	}

	if (config.playground) {
		entries.push({
			entrypoint: config.playground.middlewareEntrypoint,
			order: "pre",
		});
	}

	entries.push(
		{ entrypoint: "emdash/middleware", order: "pre" },
		{ entrypoint: "emdash/internal/middleware/redirect", order: "pre" },
	);

	if (!config.playground) {
		entries.push(
			{ entrypoint: "emdash/internal/middleware/setup", order: "pre" },
			{ entrypoint: "emdash/internal/middleware/auth", order: "pre" },
		);
	}

	entries.push(
		{ entrypoint: "emdash/internal/middleware/media-usage-write-fence", order: "pre" },
		{ entrypoint: "emdash/internal/middleware/request-context", order: "pre" },
	);

	return entries;
}

const SERVER_ISLAND_COMPONENT = "_server-islands.astro";

/** Astro 7.5 adds `serverIslands.routePrefix`, which is not on older `AstroConfig` types. */
function serverIslandRoutePattern(
	config: AstroConfig,
	command: "dev" | "build" | "preview" | "sync" | undefined,
): string | undefined {
	if (command !== "dev" && !config.adapter) return undefined;
	const serverIslands: unknown = Reflect.get(config, "serverIslands");
	const prefix: unknown =
		typeof serverIslands === "object" && serverIslands !== null
			? Reflect.get(serverIslands, "routePrefix")
			: undefined;
	if (typeof prefix === "string" && prefix.length > 0) {
		const trimmed = prefix.replace(EDGE_SLASHES, "");
		if (trimmed.length > 0) {
			return `/${trimmed}/[name]`;
		}
	}
	return "/_server-islands/[name]";
}

/** Astro 6 configures route caching under `experimental.cache`, Astro 7 under `cache`. */
function routeCacheProviderName(config: AstroConfig): string | undefined {
	const experimental: unknown = Reflect.get(config, "experimental");
	const legacyCache: unknown =
		typeof experimental === "object" && experimental !== null
			? Reflect.get(experimental, "cache")
			: undefined;
	const cache: unknown = config.cache ?? legacyCache;
	if (typeof cache !== "object" || cache === null) return undefined;
	const provider: unknown = Reflect.get(cache, "provider");
	if (typeof provider !== "object" || provider === null) return undefined;
	const name: unknown = Reflect.get(provider, "name");
	return typeof name === "string" ? name : undefined;
}

function assertNoRemovedRegistryOption(config: EmDashConfig): void {
	const experimental: unknown = Reflect.get(config, "experimental");
	if (
		typeof experimental === "object" &&
		experimental !== null &&
		Reflect.get(experimental, "registry") !== undefined
	) {
		throw new Error(
			"EmDash config: `experimental.registry` has been removed. Configure the registry with the top-level `registry` option instead.",
		);
	}
}

/**
 * Create the EmDash Astro integration
 */
export function emdash(config: EmDashConfig = {}): AstroIntegration {
	assertNoRemovedRegistryOption(config);
	const unknownOptions = validateConfigShape(config);

	const registry = resolveRegistryConfigForSandbox({
		registry: config.registry,
		sandboxRunner: config.sandboxRunner,
		sandboxEnabled: config.sandbox !== false,
	});

	// Apply defaults
	const resolvedConfig: EmDashConfig = {
		...config,
		storage: config.storage ?? DEFAULT_STORAGE,
		migrations: normalizeMigrationConfig(config.migrations),
		registry: config.registry === false ? false : registry,
	};

	// Validate environment-independent registry settings while Astro is still
	// evaluating its config. The command-aware check in astro:config:setup
	// applies the stricter production localhost policy.
	normalizeRegistryConfig(registry, { allowLocalhost: true });

	const updateCheckAge =
		typeof resolvedConfig.updateCheck === "object"
			? resolvedConfig.updateCheck?.minimumReleaseAge
			: undefined;
	if (updateCheckAge !== undefined) {
		try {
			parseDurationSeconds(updateCheckAge);
		} catch (e) {
			throw new Error(`Invalid updateCheck.minimumReleaseAge: ${String(updateCheckAge)}`, {
				cause: e,
			});
		}
	}

	// Validate marketplace URL
	if (resolvedConfig.marketplace) {
		const url = resolvedConfig.marketplace;
		try {
			const parsed = new URL(url);
			const isLocalhost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
			if (parsed.protocol !== "https:" && !isLocalhost) {
				throw new Error(
					`Marketplace URL must use HTTPS (got ${parsed.protocol}). ` +
						`Only localhost URLs are allowed over HTTP.`,
				);
			}
		} catch (e) {
			if (e instanceof TypeError) {
				throw new Error(`Invalid marketplace URL: "${url}"`, { cause: e });
			}
			throw e;
		}
	}

	// Validate siteUrl if provided in astro.config.mjs.
	// Env-var fallback (EMDASH_SITE_URL / SITE_URL) is handled at runtime by
	// getConfiguredOrigin() in api/site-origin.ts — don't fold it into
	// resolvedConfig.siteUrl here — so Docker images built without a domain can
	// pick it up at container start via process.env.
	if (resolvedConfig.siteUrl) {
		const raw = resolvedConfig.siteUrl;
		try {
			const parsed = new URL(raw);
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
				throw new Error(`siteUrl must be http or https (got ${parsed.protocol})`);
			}
			// Always store origin-normalized value (no path) — security invariant L-1
			resolvedConfig.siteUrl = parsed.origin;
		} catch (e) {
			if (e instanceof TypeError) {
				throw new Error(`Invalid siteUrl: "${raw}"`, { cause: e });
			}
			throw e;
		}
	}

	// Validate config.allowedOrigins shape at startup (per-entry rules: parseable,
	// http(s), no trailing dots, no empty labels). The siteUrl-dependent rules
	// (Rule A: requires siteUrl; Rule B: must be a subdomain of siteUrl) are
	// deferred to runtime when config.siteUrl is absent — EMDASH_SITE_URL may
	// supply it post-build, just like the env-var fallback for siteUrl above.
	// When config.siteUrl IS present, run the full validator here for fail-fast.
	if (resolvedConfig.allowedOrigins?.length) {
		const tagged = resolvedConfig.allowedOrigins.map((origin) => ({
			origin,
			source: "config.allowedOrigins" as const,
		}));
		resolvedConfig.allowedOrigins = resolvedConfig.siteUrl
			? validateAllowedOrigins(resolvedConfig.siteUrl, tagged)
			: validateOriginShape(tagged);
	}

	// Plugin descriptors from config
	const pluginDescriptors = resolvedConfig.plugins ?? [];
	const sandboxedDescriptors = resolvedConfig.sandboxed ?? [];

	// Validate all plugin descriptors
	for (const descriptor of [...pluginDescriptors, ...sandboxedDescriptors]) {
		// Standard-format plugins can't use features that require trusted mode
		if (descriptor.format === "standard") {
			if (descriptor.adminEntry) {
				throw new Error(
					`Plugin "${descriptor.id}" is standard format but declares adminEntry. ` +
						`Standard plugins use Block Kit for admin UI, not React components. ` +
						`Remove adminEntry or change format to "native".`,
				);
			}
			if (descriptor.componentsEntry) {
				throw new Error(
					`Plugin "${descriptor.id}" is standard format but declares componentsEntry. ` +
						`Portable Text block components require native format. ` +
						`Remove componentsEntry or change format to "native".`,
				);
			}
		}
	}

	// Validate: non-standard plugins cannot be placed in sandboxed: []
	for (const descriptor of sandboxedDescriptors) {
		if (descriptor.format !== "standard") {
			throw new Error(
				`Plugin "${descriptor.id}" uses the native format and cannot be placed in ` +
					`\`sandboxed: []\`. Native plugins can only run in \`plugins: []\`. ` +
					`To sandbox this plugin, convert it to the standard format.`,
			);
		}
	}

	if (config.admin?.locales !== undefined) {
		const manifest = readAdminLocaleManifest(resolveAdminDist());
		resolvedConfig.admin = {
			...config.admin,
			locales: resolveAdminLocales(config.admin.locales, Object.keys(manifest)),
		};
	}
	if (config.admin?.hiddenNavItems !== undefined) {
		resolvedConfig.admin = {
			...resolvedConfig.admin,
			hiddenNavItems: resolveHiddenNavItems(config.admin.hiddenNavItems),
		};
	}

	// Resolved plugins (populated at build time by importing entrypoints)
	let _resolvedPlugins: ResolvedPlugin[] = [];

	// Serialize config for virtual module (database/storage/auth - plugins handled separately)
	// i18n is populated in astro:config:setup from astroConfig.i18n
	const serializableConfig = buildSerializableConfig(resolvedConfig);

	// Determine auth mode for route injection
	// Check if auth is an AuthDescriptor (has entrypoint) indicating external auth
	const useExternalAuth = !!(resolvedConfig.auth && "entrypoint" in resolvedConfig.auth);

	// Captured in astro:config:setup so the astro:server:setup hook can tell
	// whether we're running `astro dev` (where the dev-bypass shortcut applies).
	let routesResolved = false;
	let configDone = false;
	let hasBuildAdapter = false;
	let astroCommand: "dev" | "build" | "preview" | "sync" | undefined;
	let usesCloudflareAdapter = false;
	let renamedSessionCookie = false;
	let normalizedI18n: ReturnType<typeof normalizeAstroI18n> = null;
	const migrationMetadata = createMigrationIntegrationMetadata(resolvedConfig.database);

	const integration: AstroIntegration = {
		name: "emdash",
		hooks: {
			"astro:config:setup": ({
				injectRoute: astroInjectRoute,
				addMiddleware,
				logger,
				updateConfig,
				config: astroConfig,
				command,
			}) => {
				astroCommand = command;
				routesResolved = false;
				configDone = false;
				hasBuildAdapter = Boolean(astroConfig.adapter);
				delete serializableConfig.serverIslandRoute;
				usesCloudflareAdapter = astroConfig.adapter?.name === "@astrojs/cloudflare";
				normalizeRegistryConfig(registry, {
					allowLocalhost: command === "dev" || command === "sync",
				});
				printBanner(logger);
				for (const key of unknownOptions) logger.warn(unknownOptionWarning(key));
				if (command === "dev") {
					// In Node `astro dev`, Vite loads `.env` into `import.meta.env`
					// but not `process.env`. The plugin-secret encryption key
					// intentionally reads only `process.env`, so a freshly
					// scaffolded site can't save secret plugin settings until the
					// key is copied over. Load only `EMDASH_ENCRYPTION_KEY` here,
					// honoring any value already present in the shell.
					try {
						loadDevEnv(astroConfig.root);
					} catch (error: unknown) {
						logger.warn(`Failed to load EMDASH_ENCRYPTION_KEY from .env: ${String(error)}`);
					}
				}
				// Capture the host's Astro version so the runtime can expose it
				// to the admin and the registry install gate for `env:astro`
				// constraint checks.
				const astroVersion = resolveAstroVersion();
				if (astroVersion !== undefined) {
					serializableConfig.astroVersion = astroVersion;
				}
				// EmDashHead must not access Astro.csp when the host has disabled
				// Astro's built-in CSP runtime; Astro logs a warning for that access.
				serializableConfig.astroCspEnabled = Boolean(astroConfig.security.csp);
				// Expose Astro's trailingSlash routing policy so plugins can build
				// URLs (sitemap/canonical/hreflang) that match what the site serves.
				serializableConfig.trailingSlash = astroConfig.trailingSlash;
				serializableConfig.robotsTxtOverridden = hasUserDefinedPublicRoute(
					astroConfig.srcDir,
					"robots.txt",
				);
				normalizedI18n = normalizeAstroI18n(astroConfig.i18n);
				if (normalizedI18n) serializableConfig.i18n = normalizedI18n;

				// Disable Astro's built-in checkOrigin -- EmDash's own CSRF
				// layer (checkPublicCsrf in api/csrf.ts) handles origin
				// validation with dual-origin support: it accepts both the
				// internal origin AND the site origin from resolveSiteOrigin(),
				// which resolves siteUrl from config or env vars at runtime.
				// Astro's check can't do this because allowedDomains is baked
				// at build time, which breaks Docker deployments where the
				// domain is only known at container start via EMDASH_SITE_URL.
				//
				// When siteUrl is known at build time, also set allowedDomains
				// so Astro.url reflects the public origin (helps user template
				// code that reads Astro.url directly).
				const securityConfig: Record<string, unknown> = {
					checkOrigin: false,
					...(resolvedConfig.siteUrl
						? {
								allowedDomains: [{ hostname: new URL(resolvedConfig.siteUrl).hostname }],
							}
						: {}),
				};

				// Middleware injects these assets after Astro has finalized the page's CSP.
				if (astroConfig.security.csp && resolvedConfig.toolbar !== false) {
					securityConfig.csp = {
						...(astroConfig.security.csp === true ? { algorithm: "SHA-256" } : {}),
						scriptDirective: {
							hashes: [
								cspHash(TOOLBAR_SCRIPT),
								...(resolvedConfig.toolbar === "client" ? [cspHash(TOOLBAR_BOOTSTRAP_SCRIPT)] : []),
							],
						},
						styleDirective: { hashes: [cspHash(TOOLBAR_STYLE)] },
					};
				}

				// Inject default Noto Sans font for the admin UI.
				// Uses the Astro Font API so fonts are downloaded at build time
				// and self-hosted (no runtime CDN requests).
				//
				// The admin CSS references var(--font-emdash) with a system font
				// fallback. Users can add extra script coverage (Arabic, CJK, etc.)
				// by passing fonts.scripts in the emdash() config. The custom
				// notoSans provider resolves all script families from Google Fonts
				// under a single font-family name, so they stack via unicode-range.
				const fontsConfig = resolvedConfig.fonts;
				const emdashFonts =
					fontsConfig === false
						? []
						: [
								{
									provider: notoSans({
										scripts: fontsConfig?.scripts,
									}),
									name: "Noto Sans",
									cssVariable: "--font-emdash",
									weights: ["100 900" as const],
									styles: ["normal" as const, "italic" as const],
									subsets: [
										"latin" as const,
										"latin-ext" as const,
										"cyrillic" as const,
										"cyrillic-ext" as const,
										"devanagari" as const,
										"greek" as const,
										"greek-ext" as const,
										"vietnamese" as const,
									],
									fallbacks: ["ui-sans-serif", "system-ui", "sans-serif"],
								},
							];

				// Wrap Astro's image endpoint so EmDash media bytes load straight from
				// storage (Access-safe) instead of over HTTP. Skip when the user opts
				// out or has a custom endpoint we can't delegate back to.
				const { entrypoint: imageEndpoint, warn: imageEndpointWarning } = resolveImageEndpoint({
					imagesDisabled: resolvedConfig.images === false,
					currentEntrypoint: astroConfig.image?.endpoint?.entrypoint,
					isCloudflare: astroConfig.adapter?.name === "@astrojs/cloudflare",
				});
				if (imageEndpointWarning) logger.warn(imageEndpointWarning);

				// Authorize media sources so Astro's image service builds transform
				// URLs for them (it won't optimize an un-allowed source). `updateConfig`
				// merges arrays, so user-configured remotePatterns are preserved.
				const imageRemotePatterns = buildImageRemotePatterns(
					resolvedConfig.storage,
					command,
					imageEndpoint !== undefined,
				);

				const imageConfig: Record<string, unknown> = {};
				if (imageRemotePatterns.length) imageConfig.remotePatterns = imageRemotePatterns;
				serializableConfig.imageRoute = imageEndpointRoutePattern(
					astroConfig.image?.endpoint?.route,
				);
				if (imageEndpoint) {
					imageConfig.endpoint = { entrypoint: imageEndpoint };
					serializableConfig.imageEndpointRoute = imageEndpointRoutePattern(
						astroConfig.image?.endpoint?.route,
					);
				}

				const sessionCookie = hostSessionCookieSettings(astroConfig.session, command);
				renamedSessionCookie = sessionCookie !== undefined;
				updateConfig({
					security: securityConfig,
					...(sessionCookie ? { session: { cookie: sessionCookie } } : {}),
					...(Object.keys(imageConfig).length ? { image: imageConfig } : {}),
					// fonts is a valid AstroConfig key but may not be in the
					// type definition for the minimum supported Astro version
					...({ fonts: emdashFonts } as Record<string, unknown>),
					vite: createViteConfig(
						{
							serializableConfig,
							resolvedConfig,
							pluginDescriptors,
							astroConfig,
						},
						command,
					),
				});

				// Astro reads a route's `export const prerender` by matching the file's
				// source text, which the compiled route modules don't match. Without an
				// explicit value, `output: "static"` would prerender them.
				const injectRoute: typeof astroInjectRoute = (route) =>
					astroInjectRoute({ ...route, prerender: false });

				injectRoutes(injectRoute, {
					srcDir: astroConfig.srcDir,
					command,
					cloudflareDevScheduler: command === "dev" && usesCloudflareAdapter,
					marketplace: !!resolvedConfig.marketplace,
					externalAuth: useExternalAuth,
					authProviders: resolvedConfig.authProviders,
					mcp: resolvedConfig.mcp,
				});

				for (const middleware of buildMiddlewareEntries(resolvedConfig, astroConfig.root)) {
					addMiddleware(middleware);
				}

				// Route info is printed with absolute, clickable URLs once the
				// dev server is listening (see astro:server:setup), since the
				// port isn't known yet here. Nothing useful to print for build.
			},
			"astro:config:done": async ({ config: finalConfig, logger }) => {
				const sessionCookie = resolveSessionCookie(finalConfig.session, renamedSessionCookie);
				serializableConfig.sessionCookieName = sessionCookie.name;
				if (sessionCookie.carryOver) {
					serializableConfig.sessionCookieCarryOver = sessionCookie.carryOver;
				}
				serializableConfig.routeCacheProvider = routeCacheProviderName(finalConfig);
				configDone = true;
				hasBuildAdapter = Boolean(finalConfig.adapter);
				if (!routesResolved) {
					const fallbackIslandRoute = serverIslandRoutePattern(finalConfig, astroCommand);
					if (fallbackIslandRoute) {
						serializableConfig.serverIslandRoute = fallbackIslandRoute;
					}
				} else if (astroCommand === "build" && !hasBuildAdapter) {
					delete serializableConfig.serverIslandRoute;
				}
				const warning = missingReactIntegrationWarning(finalConfig.integrations);
				if (warning) logger.warn(warning);
				const adapterWarning = adapterVersionMismatchWarning(finalConfig.root);
				if (adapterWarning) logger.warn(adapterWarning);
				const sessionWarning = useExternalAuth
					? undefined
					: missingSessionDriverWarning(finalConfig.session);
				if (sessionWarning) logger.warn(sessionWarning);

				if (astroCommand !== "build" && astroCommand !== "sync") return;
				if (!migrationMetadata.database) {
					logger.warn(
						"EmDash migration manifest was not written because no database adapter is configured.",
					);
					return;
				}
				if (!migrationMetadata.database.migrations) {
					logger.warn(
						"EmDash migration manifest was not written because the configured database adapter does not support deployment migrations.",
					);
					return;
				}

				const identity = await getCoreMigrationIdentity();
				const manifest = await buildMigrationManifest({
					identity,
					i18n: normalizedI18n,
					database: migrationMetadata.database,
				});
				await writeMigrationManifest(fileURLToPath(finalConfig.root), manifest);
			},
			"astro:routes:resolved": ({ routes }) => {
				routesResolved = true;
				if (configDone && astroCommand === "build" && !hasBuildAdapter) {
					delete serializableConfig.serverIslandRoute;
					return;
				}
				const islandRoute = routes.find(
					(route) => route.origin === "internal" && route.entrypoint === SERVER_ISLAND_COMPONENT,
				);
				// In production builds, Astro's Router routes non-prerendered endpoints ahead
				// of pages on the same pattern (prerendered dynamic endpoints fall back to the
				// non-prerendered server island page at runtime). In dev, Astro breaks ties by
				// entrypoint path, so a non-prerendered endpoint shadows _server-islands.astro
				// only when its entrypoint sorts earlier.
				const shadowedByEndpoint =
					islandRoute !== undefined &&
					routes.some(
						(route) =>
							route.type === "endpoint" &&
							!route.isPrerendered &&
							route.pattern === islandRoute.pattern &&
							(astroCommand !== "dev" || route.entrypoint < islandRoute.entrypoint),
					);
				if (islandRoute && !shadowedByEndpoint) {
					serializableConfig.serverIslandRoute = islandRoute.pattern;
				} else {
					delete serializableConfig.serverIslandRoute;
				}
			},
			"astro:server:setup": ({ server, logger }) => {
				if (astroCommand === "dev" && usesCloudflareAdapter) {
					startDevSchedulerBridge(server, logger);
				}

				// Print route info with absolute, clickable URLs once the server
				// is listening. Only in `astro dev` -- the dev-bypass shortcut is
				// dev-only and the port is unknown until now.
				if (astroCommand === "dev") {
					server.httpServer?.once("listening", () => {
						const address = server.httpServer?.address();
						if (!address || typeof address === "string") return;
						let host = address.address;
						if (host === "::1" || host === "::" || host === "0.0.0.0") {
							host = "localhost";
						} else if (address.family === "IPv6") {
							host = `[${host}]`;
						}
						printDevServerInfo(`http://${host}:${address.port}`, resolvedConfig.mcp !== false);
					});
				}

				// Generate types once the server is listening, and listen for
				// schema mutations in dev so they update the file too.
				// The endpoint returns the types content; we write the file here
				// (in Node) because workerd has no real filesystem access.
				server.httpServer?.once("listening", () => {
					const address = server.httpServer?.address();
					if (!address || typeof address === "string") return;

					const port = address.port;
					const refreshDevTypes = createDebouncedTypegenRefresh(port, logger);
					listenForDevTypegenRefresh(server, refreshDevTypes);

					// Initial generation now that the server is up.
					refreshDevTypes();
				});
			},
			"astro:build:done": ({ logger }) => {
				logger.info("Build complete");
			},
		},
	};

	Object.defineProperty(integration, MIGRATION_CONFIG_SYMBOL, {
		value: migrationMetadata,
		enumerable: false,
	});
	return integration;
}

export default emdash;
