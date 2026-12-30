/**
 * Type declarations for EmDash virtual modules
 *
 * These modules are generated at build time by the Astro integration.
 * They provide static imports for configured adapters (database, storage, auth).
 */

declare module "virtual:emdash/config" {
	import type { I18nConfig } from "./i18n/config.js";
	import type {
		AuthDescriptor,
		AuthProviderDescriptor,
		DatabaseDescriptor,
		StorageDescriptor,
	} from "./index.js";

	interface VirtualConfig {
		database?: DatabaseDescriptor;
		migrations?: import("./database/migrations/policy.js").RuntimeMigrationConfig;
		storage?: StorageDescriptor;
		auth?: AuthDescriptor;
		authProviders?: AuthProviderDescriptor[];
		i18n?: I18nConfig | null;
		toolbar?: "server" | "client" | false;
		generator?: boolean;
		mcp?: boolean;
		notFoundLog?: boolean;
		/** Whether an object-cache adapter was configured at build time. */
		objectCacheEnabled?: boolean;
		updateCheck?: boolean | { minimumReleaseAge?: string | number };
		/** Public origin from astro.config.mjs, origin-normalized at startup. */
		siteUrl?: string;
		maxUploadSize?: number;
		astroCspEnabled?: boolean;
		/** `name` of the Astro route cache provider, e.g. `"memory"` for `memoryCache()`. */
		routeCacheProvider?: string;
		trailingSlash?: "always" | "never" | "ignore";
		robotsTxtOverridden?: boolean;
		sessionCookieName?: string;
		/** Set when EmDash renamed the session cookie to `__Host-astro-session`. */
		sessionCookieCarryOver?: import("./auth/auth-cookie.js").SessionCookieCarryOver;
		/** `routePattern` of the image endpoint EmDash installed; absent when it installed none. */
		imageEndpointRoute?: string;
		/** `routePattern` of Astro's image endpoint, whichever endpoint serves it. */
		imageRoute?: string;
		/** `routePattern` of Astro's internal server islands route, absent when Astro did not inject one. */
		serverIslandRoute?: string;
	}

	const config: VirtualConfig;
	export default config;
}

declare module "virtual:emdash/dialect" {
	import type { Dialect, Kysely } from "kysely";

	import type { DatabaseDialectType } from "./db/adapters.js";
	import type { ExecuteCollectionDeletionGuard } from "./db/adapters.js";

	// Can be undefined if no database configured, or the actual function
	export const createDialect: ((config: unknown) => Dialect) | undefined;
	export const dialectType: DatabaseDialectType | undefined;

	// Optional coalescing dialect for the runtime's cold-start read batch.
	// Only batching backends (D1, DO) export it; undefined otherwise.
	export const createCoalescingDialect: ((config: unknown) => Dialect | null) | undefined;

	/**
	 * Adapter-owned per-request scoping. Returns null when the configured
	 * adapter has no per-request semantics (non-D1, or D1 with sessions
	 * disabled). Otherwise returns a request-scoped Kysely and a commit
	 * callback to persist per-request state.
	 */
	export interface RequestScopedDbOpts {
		config: unknown;
		/**
		 * Request-start state, for choosing a connection: a session user, or an
		 * `Authorization: Bearer` header that nothing has verified yet.
		 */
		isAuthenticated: boolean;
		/**
		 * Evaluated at commit() time: whether the request ended authenticated.
		 * Login/signup/invite requests start unauthenticated and establish a
		 * session mid-request; `isAuthenticated` captures only the request-start
		 * state. Counts verified callers only, so when provided it decides
		 * whether `commit()` hands per-request state back to the client.
		 */
		endedAuthenticated?: () => boolean;
		isWrite: boolean;
		/** Bypass read replicas and query caches for current authorization state. */
		requirePrimary?: boolean;
		/** Whether core routing allows this request to use an anonymous public-read cache. */
		canUseCachedBinding?: boolean;
		cookies: {
			get(name: string): { value: string } | undefined;
			set(name: string, value: string, options: Record<string, unknown>): void;
		};
		url: URL;
		/**
		 * ms-epoch of the last content-namespace object-cache invalidation.
		 * Hyperdrive uses this (with `preferUncachedAfterWriteMs`) to briefly
		 * prefer the primary uncached binding after a publish.
		 */
		lastContentWriteAt?: number;
	}
	export interface RequestScopedDb {
		/** A per-request handle on the configured database, never a different one. */
		db: Kysely<unknown>;
		commit: () => void;
		/**
		 * Optional teardown, invoked once the response body has fully streamed
		 * (or immediately for bodyless responses). Adapters that hold a real
		 * connection for the request (e.g. a Postgres pool over Hyperdrive) close
		 * it here — closing in `commit()` would cut the connection mid-render,
		 * because Astro streams the HTML body and components issue queries while
		 * it streams. Stateless adapters (D1) omit it.
		 */
		close?: () => void;
	}
	export const createRequestScopedDb: (opts: RequestScopedDbOpts) => RequestScopedDb | null;
	export const executeCollectionDeletionGuard: ExecuteCollectionDeletionGuard | undefined;
}

declare module "virtual:emdash/storage" {
	import type { Storage } from "./storage/types.js";

	// Can be undefined if no storage configured, or the actual function
	export const createStorage: ((config: Record<string, unknown>) => Storage) | undefined;
}

declare module "virtual:emdash/object-cache" {
	import type {
		CreateObjectCacheBackendFn,
		ObjectCacheRuntimeConfig,
	} from "./object-cache/types.js";

	// Can be undefined if no object cache is configured.
	export const createObjectCache: CreateObjectCacheBackendFn | undefined;
	export const objectCacheConfig: ObjectCacheRuntimeConfig | undefined;
}

declare module "virtual:emdash/auth" {
	import type { AuthResult } from "./auth/types.js";

	// Can be undefined if no external auth configured, or the actual function
	export const authenticate:
		| ((request: Request, config: unknown) => Promise<AuthResult>)
		| undefined;
}

declare module "virtual:emdash/storage" {
	import type { Storage } from "./storage/types.js";

	export const createStorage: ((config: Record<string, unknown>) => Storage) | null;
}

declare module "virtual:emdash/auth" {
	import type { AuthResult } from "./auth/types.js";

	export const authenticate: ((request: Request, config: unknown) => Promise<AuthResult>) | null;
}

declare module "virtual:emdash/plugins" {
	import type { ResolvedPlugin } from "./plugins/types.js";

	export const plugins: ResolvedPlugin[] | (() => ResolvedPlugin[]);
}

declare module "virtual:emdash/sandbox-runner" {
	import type { SandboxRunner, SandboxRunnerFactory, SandboxOptions } from "./plugins/types.js";

	export const createSandboxRunner: SandboxRunnerFactory | null;
	export const CloudflareSandboxRunner: (new (options: SandboxOptions) => SandboxRunner) | null;
}

declare module "virtual:emdash/sandboxed-plugins" {
	import type { PluginDescriptor } from "./astro/integration/runtime.js";

	export const sandboxedPlugins: PluginDescriptor[];
}

declare module "virtual:emdash/block-components" {
	export const pluginBlockComponents: Record<string, unknown>;
}

declare module "virtual:emdash/auth-providers" {
	import type { ComponentType } from "react";

	interface AuthProviderEntry {
		id: string;
		label: string;
		LoginButton?: ComponentType;
		LoginForm?: ComponentType;
		loginHelp?: string | ComponentType;
		SetupStep?: ComponentType<{ onComplete: () => void }>;
	}

	export const authProviders: Record<string, AuthProviderEntry>;
}

declare module "virtual:emdash/wait-until" {
	/**
	 * Optional host-provided lifetime extender for work deferred past the
	 * response. Resolves to Cloudflare's `waitUntil` under @astrojs/cloudflare;
	 * `undefined` for other adapters.
	 */
	export const waitUntil: ((promise: Promise<unknown>) => void) | undefined;
	/** True under @astrojs/node, where the process outlives each response. */
	export const longLivedProcess: boolean;
}

declare module "virtual:emdash/env" {
	/**
	 * Worker bindings/secrets. Resolves to Cloudflare's `env` (from
	 * `cloudflare:workers`) under @astrojs/cloudflare. `undefined` on Node,
	 * where callers that need runtime secrets prefer `process.env` over the
	 * build-time `import.meta.env` snapshot.
	 */
	export const env: Record<string, unknown> | undefined;
}

declare module "virtual:emdash/build" {
	/**
	 * `true` only when the Astro command is `astro dev`; always `false` in
	 * `astro build` output.
	 * Dev-only endpoints gate on this in addition to `import.meta.env.DEV`,
	 * which follows the build process's `NODE_ENV` and so stays `true` in a
	 * build made with `NODE_ENV` set to anything but `production`.
	 */
	export const devServer: boolean;
}

declare module "virtual:emdash/build-time" {
	/**
	 * Epoch milliseconds at which this build's virtual modules were generated.
	 * Folded into the cache validator for on-demand routes that already have a
	 * content validator, so a forward code-only deploy that renames `/_astro/*`
	 * stops answering conditional requests with 304 for stale cached HTML.
	 */
	export const buildTime: number;
}

declare module "virtual:emdash/stock-image-endpoint" {
	import type { APIRoute } from "astro";
	/**
	 * The image endpoint EmDash's Node wrapper (`emdash/internal/image-endpoint`)
	 * replaced: `astro/assets/endpoint/node` under @astrojs/node, Astro's
	 * default when the adapter configures none. The wrapper delegates every
	 * non-EmDash image to it.
	 */
	export const GET: APIRoute;
	/** Whether `GET` reads a relative `href` from disk rather than over HTTP. */
	export const localImagesFromDisk: boolean;
}

declare module "virtual:emdash/scheduler" {
	import type { CreateSchedulerFn } from "./emdash-runtime.js";
	/**
	 * Factory for the timer-based cron/maintenance heartbeat. A
	 * `NodeCronScheduler` factory on long-lived runtimes (Node/Bun); `null`
	 * under serverless adapters (e.g. Cloudflare) where an external Cron
	 * Trigger drives scheduled work instead.
	 */
	export const createScheduler: CreateSchedulerFn | null;
}

declare module "virtual:emdash/rooms" {
	import type { CreateRoomHostFn } from "./emdash-runtime.js";
	/**
	 * Factory for the room host with co-editing on: in-process on
	 * `@astrojs/node`, Durable Objects on `@astrojs/cloudflare`. `null`
	 * otherwise, which gives every join single-editor mode.
	 */
	export const createRoomHost: CreateRoomHostFn | null;
}

declare module "virtual:emdash/admin-loader" {
	export function loadPluginAdmins(): Promise<typeof import("virtual:emdash/admin-registry")>;
}

declare module "virtual:emdash/admin-registry" {
	/**
	 * Plugin admin module registry.
	 * Each entry is the namespace import of the plugin's admin entry module.
	 * Convention for exports:
	 *   - pages: Record<pageId, ComponentType>
	 *   - widgets: Record<widgetId, ComponentType>
	 *   - fields: Record<widgetName, ComponentType> (field widget renderers)
	 *   - contentEditorPanels: Trusted content editor sidebar panels
	 *   - contentListColumns: trusted-plugin content list column definitions
	 */
	export const pluginAdmins: import("@emdash-cms/admin").PluginAdmins;
}
