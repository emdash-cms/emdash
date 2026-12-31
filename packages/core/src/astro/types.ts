/**
 * EmDash Astro types
 *
 * This file re-exports types from the core package and defines
 * the locals interface that the middleware provides.
 */

import type { Element } from "@emdash-cms/blocks";
import type { Kysely } from "kysely";

import type { ContentWrite } from "../api/content-save.js";
import type { MediaUploadInput } from "../api/handlers/media-upload.js";
import type { MediaListResponse, MediaResponse } from "../api/handlers/media.js";
import type { RevisionResponse } from "../api/handlers/revision.js";
import type { ContentResponse } from "../api/types.js";
import type { ContentFieldFilters, ContentTermFilters } from "../content-list-query.js";
import type { ContentSeoInput } from "../database/repositories/types.js";
import type {
	PluginEditorExtensionDispatch,
	ResolvedPluginEditorExtension,
} from "../emdash-runtime.js";
import type {
	PluginContentCacheInvalidator,
	RouteCallerInput,
	RouteMeta,
} from "../plugins/routes.js";
import type { ActorInfo, ContentActionOrigin } from "../plugins/types.js";
import type { ManifestRegistryConfigurationError } from "../registry/config.js";
import type { CollectionWithFields } from "../schema/types.js";

// Re-export core types
export type {
	ContentItem,
	MediaItem,
	ContentListResponse,
	ContentResponse,
	MediaListResponse,
	MediaResponse,
	Storage,
	Database,
} from "../index.js";

/**
 * Manifest collection definition
 */
export interface ManifestCollection {
	label: string;
	labelSingular: string;
	supports: string[];
	hasSeo: boolean;
	urlPattern?: string;
	/** Whether published entries require a slug. Defaults to true. */
	routable?: boolean;
	titleField?: string;
	dateField?: string;
	/**
	 * Omit the auto-generated sidebar entry, dashboard quick action, and
	 * dashboard Content card row in the admin. The collection is still listed
	 * in the manifest so its routes, editor, and API keep working.
	 */
	hidden?: boolean;
	/** Phosphor icon name for the sidebar entry (kebab-case, e.g. `calendar-blank`). */
	icon?: string;
	/**
	 * Sidebar folder. Collections sharing a group render under one collapsible
	 * entry labelled with the group.
	 */
	group?: string;
	/** `false` omits the dashboard's "new entry" quick action. */
	quickCreate?: boolean;
	/** Valid custom field slugs to render in the admin content list. */
	listColumns?: string[];
	fields: Record<
		string,
		{
			kind: string;
			/** Schema type. Absent for unsupported types and for descriptors derived from Zod schemas. */
			type?: string;
			label?: string;
			required?: boolean;
			translatable?: boolean;
			widget?: string;
			/**
			 * Field options. Two shapes:
			 *   - Legacy enum: `Array<{ value, label }>` for select / multiSelect widgets
			 *   - Plugin widgets: `Record<string, unknown>` for arbitrary per-field config
			 *     (e.g. a checkbox grid receiving its column definitions)
			 */
			options?: Array<{ value: string; label: string }> | Record<string, unknown>;
			/** The `_emdash_fields` row ID. Used by the admin to forward to upload/media-list API calls. */
			id?: string;
			/** Validation config for the field (e.g. `allowedMimeTypes` for file/image fields, subFields for repeater). */
			validation?: Record<string, unknown>;
			/** Value a new entry starts with in the admin editor. */
			defaultValue?: unknown;
		}
	>;
}

/**
 * Plugin manifest entry in the admin manifest
 */
export interface ManifestPlugin {
	version?: string;
	/** Package name for dynamic import (e.g., "@emdash-cms/plugin-audit-log") */
	package?: string;
	/** Whether the plugin is currently enabled */
	enabled?: boolean;
	/**
	 * How this plugin renders its admin UI:
	 * - "react": Trusted plugin with React components (default for trusted plugins)
	 * - "blocks": Declarative Block Kit UI via admin route handler
	 * - "none": No admin UI
	 */
	adminMode?: "react" | "blocks" | "none";
	adminPages?: Array<{
		path: string;
		label?: string;
		icon?: string;
		group?: string;
	}>;
	dashboardWidgets?: Array<{
		id: string;
		title?: string;
		size?: string;
	}>;
	editorPanels?: import("../plugins/types.js").PluginEditorPanel[];
	editorActions?: import("../plugins/types.js").PluginEditorAction[];
	fieldWidgets?: Array<{
		name: string;
		label: string;
		fieldTypes: string[];
		elements?: Element[];
	}>;
	/** Portable Text block types provided by this plugin */
	portableTextBlocks?: Array<{
		type: string;
		label: string;
		icon?: string;
		description?: string;
		placeholder?: string;
		fields?: Element[];
	}>;
}

/**
 * Auth mode indicator for the admin UI
 * - "passkey": Built-in passkey authentication (default)
 * - string: External auth provider type (e.g., "cloudflare-access")
 */
export type ManifestAuthMode = string;

/**
 * The EmDash manifest provided to the admin UI
 */
export interface EmDashManifest {
	version: string;
	commit?: string;
	hash: string;
	/**
	 * Version of Astro the host project is built with. Present when the
	 * integration could resolve it. Surfaced so the admin can evaluate a
	 * registry plugin's `env:astro` requirement against the running host.
	 */
	astroVersion?: string;
	/** Site title used for browser tab titles. */
	siteTitle?: string;
	/** IANA timezone used by datetime-local controls in the admin. */
	timezone?: string;
	collections: Record<string, ManifestCollection>;
	plugins: Record<string, ManifestPlugin>;
	/**
	 * Auth mode for the admin UI. When "passkey", the security settings
	 * (passkey management, self-signup domains) are shown. When using
	 * external auth (e.g., "cloudflare-access"), these are hidden since
	 * authentication is handled externally.
	 */
	authMode: ManifestAuthMode;
	/**
	 * Whether the external auth provider replaces user names on every
	 * authenticated request (`syncName` is not `false`). The admin shows the
	 * name as managed by the identity provider instead of editable.
	 */
	providerManagedName?: boolean;
	/**
	 * Whether self-signup is enabled (at least one allowed domain is active).
	 * Used by the login page to conditionally show the "Sign up" link.
	 */
	signupEnabled?: boolean;
	/** Whether the site is in staging (hidden from search engines). */
	staging?: boolean;
	/** Astro's `base` without its trailing slash, `""` at the root. Public site links start with it. */
	basePath?: string;
	/** Whether this host runs co-editing rooms. When false, the editor doesn't ask to join one. */
	coEditing?: boolean;
	/** Whether requests that end in a 404 are recorded in the 404 log. False when `notFoundLog: false` is set. */
	notFoundLog?: boolean;
	/**
	 * i18n configuration from Astro config.
	 * Only present when i18n is enabled (multiple locales configured).
	 */
	i18n?: {
		defaultLocale: string;
		locales: string[];
		prefixDefaultLocale?: boolean;
	};
	contentLocale?: {
		defaultLocale: string;
		implicit: boolean;
	};
	/**
	 * Taxonomy definitions for the admin sidebar.
	 */
	taxonomies: Array<{
		id: string;
		name: string;
		label: string;
		labelSingular?: string;
		hierarchical: boolean;
		collections: string[];
		locale: string;
		translationGroup: string;
	}>;
	/**
	 * Whether the plugin marketplace is configured.
	 * When true, the admin shows migration guidance and keeps legacy installed
	 * plugins updateable and uninstallable. It does not expose marketplace
	 * browse or install flows.
	 */
	marketplace?: boolean;
	/** Whether a sandbox runner is enabled for installing and running sandboxed plugins. */
	sandboxEnabled?: boolean;
	/**
	 * Decentralized plugin registry configuration.
	 *
	 * When present, the admin UI uses the registry instead of the
	 * centralized marketplace for browse and install. The aggregator URL
	 * and policy fields are read by the browser; the `acceptLabelers`
	 * header value is forwarded with every aggregator request.
	 *
	 * See the `registry` integration option in `astro.config.mjs`.
	 */
	registry?: {
		aggregatorUrl: string;
		acceptLabelers?: string;
		policy?: {
			/**
			 * Minimum release age in seconds. The admin UI's
			 * latest-release selection filter holds back releases younger
			 * than this when computing the recommended install/update.
			 *
			 * Normalized from the integration option's duration string
			 * (`"48h"`) to seconds at manifest build time so the browser
			 * doesn't need a duration parser.
			 */
			minimumReleaseAgeSeconds?: number;
			/**
			 * Publishers / packages exempt from {@link minimumReleaseAgeSeconds}.
			 * See `RegistryConfig.policy.minimumReleaseAgeExclude`.
			 */
			minimumReleaseAgeExclude?: string[];
		};
	};
	/** Safe field-level diagnostic when the registry configuration cannot be normalized. */
	registryConfigurationError?: ManifestRegistryConfigurationError;
	/**
	 * Admin branding overrides for white-labeling.
	 * Set via the `admin` config in `astro.config.mjs`.
	 */
	admin?: {
		logo?: string;
		siteName?: string;
		footerLabel?: string | false;
		favicon?: string;
		hiddenNavItems?: string[];
	};
}

/**
 * Standard handler response shape used by all EmDashHandlers methods.
 *
 * Narrows on `success` like `ApiResult` from the core package, while keeping
 * `data` and `error` readable on both branches (`result.error?.code`,
 * `result.data?.items`). The data side defaults to `unknown`.
 */
export type HandlerResponse<T = unknown> =
	| {
			success: true;
			data: T;
			error?: undefined;
			liveContentChanged?: boolean;
	  }
	| {
			success: false;
			data?: undefined;
			error: {
				code: string;
				message: string;
				details?: Record<string, unknown>;
			};
			/** The HTTP status, where the error code alone doesn't decide it. */
			status?: number;
			liveContentChanged?: boolean;
	  };

/**
 * Result of dispatching to a plugin route. Unlike `HandlerResponse`, it does
 * not narrow on `success`.
 */
export interface PluginRouteResponse {
	success: boolean;
	data?: unknown;
	error?: {
		code: string;
		message: string;
		details?: Record<string, unknown>;
	};
	status?: number;
}

/**
 * The EmDash API handlers provided via Astro.locals
 *
 * Data types default to `unknown` to avoid tight coupling with the core
 * package. Handlers whose data shape is accessed in route files (e.g.
 * handleContentGet, handleRevisionGet) use narrower types.
 */
export interface EmDashHandlers {
	// Comment administration
	handleCommentModerate?: (
		id: string,
		status: "pending" | "approved" | "spam" | "trash",
		moderator: { id: string; name: string | null },
		expectedStatus?: "pending" | "approved" | "spam" | "trash",
		request?: Request,
	) => Promise<import("../database/repositories/comment.js").Comment | null>;

	// Content handlers
	handleContentList: (
		collection: string,
		params: {
			cursor?: string;
			page?: number;
			limit?: number;
			status?: string;
			orderBy?: string;
			order?: "asc" | "desc";
			locale?: string;
			q?: string;
			authorId?: string;
			dateField?: "createdAt" | "updatedAt" | "publishedAt";
			dateFrom?: string;
			dateTo?: string;
			bylines?: string[];
			bylinesNone?: boolean;
			includeInferredBylines?: boolean;
			fieldFilters?: ContentFieldFilters;
			termFilters?: ContentTermFilters;
			visibleTermsOnly?: boolean;
		},
	) => Promise<HandlerResponse>;

	handleContentAuthors: (
		collection: string,
		options?: { includeEmail?: boolean },
	) => Promise<HandlerResponse>;

	handleContentGet: (
		collection: string,
		id: string,
		locale?: string,
		referenceOptions?: { includeDrafts: boolean },
		draftOptions?: { includeStagedSlug?: boolean },
	) => Promise<HandlerResponse<ContentResponse & { item: Record<string, unknown> }>>;

	handleContentCreate: (
		collection: string,
		body: {
			data: Record<string, unknown>;
			slug?: string | null;
			status?: string;
			authorId?: string;
			bylines?: Array<{ bylineId: string; roleLabel?: string | null }>;
			locale?: string;
			translationOf?: string;
			seo?: ContentSeoInput;
			taxonomies?: Record<string, string[]>;
			references?: Record<string, string[]>;
			createdAt?: string | null;
			publishedAt?: string | null;
			migrateBlocks?: boolean;
			replaceBlocks?: boolean;
			actor?: { id: string; role: number };
		},
	) => Promise<HandlerResponse>;

	handleContentUpdate: (
		collection: string,
		id: string,
		body: {
			data?: Record<string, unknown>;
			slug?: string | null;
			status?: string;
			authorId?: string | null;
			bylines?: Array<{ bylineId: string; roleLabel?: string | null }>;
			locale?: string;
			seo?: {
				title?: string | null;
				description?: string | null;
				image?: string | null;
				canonical?: string | null;
				noIndex?: boolean;
			};
			taxonomies?: Record<string, string[]>;
			references?: Record<string, string[]>;
			publishedAt?: string | null;
			_rev?: string;
			migrateBlocks?: boolean;
			replaceBlocks?: boolean;
			actor?: { id: string; role: number };
			/** Users whose edits this save holds, latest first. Defaults to the actor alone. */
			editedBy?: readonly string[];
		},
	) => Promise<
		HandlerResponse & {
			/** This save's own write, when it staged a draft revision and wrote no live metadata. */
			saved?: ContentWrite;
		}
	>;

	handleContentDelete: (
		collection: string,
		id: string,
		options?: { actor?: ActorInfo },
	) => Promise<HandlerResponse>;

	// Trash handlers
	handleContentListTrashed: (
		collection: string,
		params?: { cursor?: string; page?: number; limit?: number; locale?: string },
	) => Promise<HandlerResponse>;

	handleContentRestore: (
		collection: string,
		id: string,
		options?: { _rev?: string; actor?: ActorInfo; origin?: ContentActionOrigin },
	) => Promise<HandlerResponse>;

	handleContentPermanentDelete: (
		collection: string,
		id: string,
		actor?: ActorInfo,
	) => Promise<HandlerResponse>;

	handleContentCountTrashed: (
		collection: string,
		params?: { locale?: string },
	) => Promise<HandlerResponse>;

	handleContentGetIncludingTrashed: (collection: string, id: string) => Promise<HandlerResponse>;

	handleContentGetForWrite: (
		collection: string,
		id: string,
		locale?: string,
		options?: { includeTrashed?: boolean },
	) => Promise<HandlerResponse<ContentResponse & { item: Record<string, unknown> }>>;

	/** Looks up by id only, never by slug. */
	handleContentGetById: (
		collection: string,
		id: string,
	) => Promise<HandlerResponse<{ item: { id: string; authorId: string | null } }>>;

	handleContentDuplicate: (
		collection: string,
		id: string,
		authorId?: string,
	) => Promise<HandlerResponse>;

	// Publishing & Scheduling handlers
	handleContentPublish: (
		collection: string,
		id: string,
		options?: {
			publishedAt?: string;
			requireScheduledDue?: boolean;
			expectedScheduledAt?: string;
			_rev?: string;
			currentTime?: Date;
			actor?: ActorInfo;
			origin?: ContentActionOrigin;
		},
	) => Promise<HandlerResponse>;

	handleContentUnpublish: (
		collection: string,
		id: string,
		options?: { _rev?: string; actor?: ActorInfo; origin?: ContentActionOrigin },
	) => Promise<HandlerResponse>;

	handleContentSchedule: (
		collection: string,
		id: string,
		scheduledAt: string,
		options?: { _rev?: string; actor?: ActorInfo; origin?: ContentActionOrigin },
	) => Promise<HandlerResponse>;

	handleContentUnschedule: (
		collection: string,
		id: string,
		options?: { _rev?: string; actor?: ActorInfo; origin?: ContentActionOrigin },
	) => Promise<HandlerResponse>;

	handleContentCountScheduled: (collection: string) => Promise<HandlerResponse>;

	handleContentDiscardDraft: (
		collection: string,
		id: string,
		options?: { _rev?: string; actor?: ActorInfo },
	) => Promise<HandlerResponse>;

	handleContentCompare: (collection: string, id: string) => Promise<HandlerResponse>;

	handleContentTranslations: (collection: string, id: string) => Promise<HandlerResponse>;

	// Media handlers
	handleMediaList: (params: {
		cursor?: string;
		page?: number;
		limit?: number;
		mimeType?: string | readonly string[];
		q?: string;
		folderId?: string | null;
	}) => Promise<HandlerResponse<MediaListResponse>>;

	handleMediaGet: (id: string) => Promise<HandlerResponse<MediaResponse>>;

	handleMediaUpload: (
		input: MediaUploadInput,
		actor?: ActorInfo,
	) => Promise<
		HandlerResponse<{
			item: import("../index.js").MediaItem & { url: string };
			deduplicated?: boolean;
		}>
	>;

	handleMediaCreate: (
		input: {
			filename: string;
			mimeType: string;
			size?: number;
			width?: number;
			height?: number;
			alt?: string;
			caption?: string;
			storageKey: string;
			contentHash?: string;
			blurhash?: string;
			dominantColor?: string;
			authorId?: string;
			folderId?: string | null;
		},
		actor?: ActorInfo,
	) => Promise<HandlerResponse<MediaResponse>>;

	handleMediaRegisterUpload: (
		input: {
			storageKey: string;
			authorId?: string;
		},
		actor?: ActorInfo,
	) => Promise<HandlerResponse>;

	handleMediaUpdate: (
		id: string,
		input: {
			alt?: string;
			caption?: string;
			width?: number;
			height?: number;
			folderId?: string | null;
			focalX?: number | null;
			focalY?: number | null;
		},
	) => Promise<HandlerResponse<MediaResponse>>;

	handleMediaReplaceMetadata?: (
		id: string,
		expectedStorageKey: string,
		input: { size: number; width: number; height: number; contentHash: string },
		actor?: ActorInfo,
	) => Promise<HandlerResponse<MediaResponse>>;

	handleMediaDelete: (id: string) => Promise<
		HandlerResponse<{
			deleted: true;
			storageKey: string;
			mimeType: string;
			storageDeleted: boolean;
		}>
	>;

	// Revision handlers
	handleRevisionList: (
		collection: string,
		entryId: string,
		params?: { limit?: number; locale?: string },
	) => Promise<HandlerResponse>;

	handleRevisionEditors: (
		collection: string,
		entryId: string,
		since: string | null,
	) => Promise<HandlerResponse>;

	handleRevisionGet: (
		revisionId: string,
	) => Promise<HandlerResponse<RevisionResponse & { item: Record<string, unknown> }>>;

	/**
	 * A recovery revision restores as a save by the caller, with `role` or else their current
	 * role.
	 */
	handleRevisionRestore: (
		revisionId: string,
		callerUserId: string,
		role?: import("@emdash-cms/auth").RoleLevel,
	) => Promise<HandlerResponse>;

	// Plugin API route handler. `user` is the authenticated caller for
	// private routes, exposed to plugin handlers as `ctx.user`.
	handlePluginApiRoute: (
		pluginId: string,
		method: string,
		path: string,
		request: Request,
		user?: RouteCallerInput | null,
		invalidateContentCache?: PluginContentCacheInvalidator,
		editorDispatch?: PluginEditorExtensionDispatch,
	) => Promise<PluginRouteResponse>;
	getPluginEditorExtension: (
		pluginId: string,
		kind: "panel" | "action",
		extensionId: string,
		collection: string,
	) => ResolvedPluginEditorExtension | null;
	getPluginEditorDraftSchema: (collection: string) => Promise<CollectionWithFields | null>;

	// Public-only plugin API route handler for SSR page components.
	handlePublicPluginApiRoute: (
		pluginId: string,
		method: string,
		path: string,
		request: Request,
	) => Promise<PluginRouteResponse>;

	// Public-only plugin route metadata for SSR page components.
	// Public routes return their meta. Private and unknown routes return null.
	// Present on both anonymous and signed-in locals so the result does not
	// change when a visitor logs in.
	getPublicPluginRouteMeta: (pluginId: string, path: string) => RouteMeta | null;

	// Plugin route metadata (for auth/caching decisions before dispatch).
	// Signed-in locals only. Private routes return `{ public: false }`.
	getPluginRouteMeta: (pluginId: string, path: string) => RouteMeta | null;
	getEnabledPluginMcpTools: () => Promise<
		Array<{
			pluginId: string;
			name: string;
			mcpName: string;
			description: string;
			route: string;
			permission: string;
			destructive: boolean;
			inputSchema: import("zod").ZodType;
			outputSchema?: import("zod").ZodType;
		}>
	>;
	getPluginMcpTools: (pluginId?: string) => Promise<
		Array<{
			pluginId: string;
			name: string;
			mcpName: string;
			description: string;
			route: string;
			permission: string;
			destructive: boolean;
			inputSchema: import("zod").ZodType;
			outputSchema?: import("zod").ZodType;
		}>
	>;
	serializePluginMcpConsent: (
		tools: Awaited<ReturnType<EmDashHandlers["getPluginMcpTools"]>>,
		pluginId: string,
	) => string;
	handlePluginMcpTool: (
		pluginId: string,
		toolName: string,
		route: string,
		input: unknown,
		actorId: string,
		request: Request,
		caller?: RouteCallerInput | null,
		invalidateContentCache?: PluginContentCacheInvalidator,
	) => Promise<PluginRouteResponse>;
	handlePluginMcpDenied: (
		pluginId: string,
		toolName: string,
		route: string,
		actorId: string,
		request: Request,
		reason: string,
	) => Promise<void>;

	// Media provider handlers
	getMediaProvider: (providerId: string) => import("../media/types.js").MediaProvider | undefined;
	getMediaProviderList: () => Array<{
		id: string;
		name: string;
		icon?: string;
		capabilities: import("../media/types.js").MediaProviderCapabilities;
	}>;

	// Direct access to storage and database for advanced use cases
	storage: import("../index.js").Storage | null;
	db: Kysely<import("../index.js").Database>;
	getPublicMediaUrl?: (storageKey: string) => string;

	// Hook pipeline for plugin integrations
	hooks: import("../plugins/hooks.js").HookPipeline;

	// Email pipeline for sending emails through the plugin system
	email: import("../plugins/email.js").EmailPipeline | null;

	// Configured plugins (for plugin management)
	configuredPlugins: import("../plugins/types.js").ResolvedPlugin[];

	// Statically-sandboxed plugin entries (registered via `sandboxed: []`),
	// surfaced through the admin plugin management API alongside configured plugins.
	sandboxedPluginEntries: import("../emdash-runtime.js").SandboxedPluginEntry[];

	// Configuration (for checking database type, auth mode, etc.)
	config: import("./integration/runtime.js").EmDashConfig;

	// Build the admin manifest from the live database. Only used by admin
	// routes; logged-out requests don't need it. Per-request, deduplicated
	// by `requestCached`.
	getManifest: () => Promise<EmDashManifest>;

	// Co-editing rooms. Null where co-editing is off or the host can't run
	// rooms, which gives every join single-editor mode.
	rooms: import("../rooms/types.js").RuntimeRoomHost | null;

	// Clear the cached URL patterns used by `resolveEmDashPath`. Call after
	// any schema mutation that creates/updates/deletes a collection's
	// `urlPattern` so public routing picks up the change immediately.
	invalidateUrlPatternCache: () => void;

	// Sandbox runner (for marketplace plugin install/update)
	getSandboxRunner: () => import("../plugins/sandbox/types.js").SandboxRunner | null;

	// Whether sandbox bypass mode (sandbox: false) is active. Marketplace
	// install/update routes use this to skip the SANDBOX_NOT_AVAILABLE gate.
	isSandboxBypassed: () => boolean;

	// Sync marketplace plugin states (after install/update/uninstall)
	syncMarketplacePlugins: () => Promise<void>;

	// Sync registry plugin states (after install/update/uninstall)
	syncRegistryPlugins: () => Promise<void>;
	// Run install and activation hooks after the runtime loads a new plugin.
	runPluginInstallLifecycle: (pluginId: string) => Promise<void>;
	runPluginActivateLifecycle: (pluginId: string) => Promise<void>;
	runPluginUninstallLifecycle: (pluginId: string, deleteData: boolean) => Promise<void>;
	// Read settings metadata for runtime-installed plugins.
	getRuntimePluginSettingsSchema: (
		pluginId: string,
	) => Record<string, import("../plugins/types.js").SettingField> | null;
	// Read manifest-derived admin/capability metadata for runtime-installed plugins.
	getRuntimePluginManifestInfo: (
		pluginId: string,
	) => import("../api/handlers/plugins.js").RuntimePluginManifestInfo | null;
	// Synchronize runtime plugin state against the database generation before admin reads.
	refreshPluginStateIfReady: () => Promise<void>;

	// Update plugin enabled/disabled status and rebuild hook pipeline
	setPluginStatus: (
		pluginId: string,
		status: "active" | "inactive",
		generation?: bigint,
	) => Promise<void>;

	// Page contribution methods (for EmDashHead/EmDashBodyStart/EmDashBodyEnd)
	collectPageMetadata: (
		page: import("../plugins/types.js").PublicPageContext,
	) => Promise<import("../plugins/types.js").PageMetadataContribution[]>;
	collectPageFragments: (
		page: import("../plugins/types.js").PublicPageContext,
	) => Promise<import("../plugins/types.js").PageFragmentContribution[]>;

	/**
	 * Lazy missing- or empty-index repair. Search routes call this before querying
	 * without performing full row-count verification. Optional because
	 * it's only meaningful when an FTS5-capable runtime is wired in.
	 */
	ensureSearchHealthy?: () => Promise<void>;
}
