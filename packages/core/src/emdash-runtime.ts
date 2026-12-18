/**
 * EmDashRuntime - Core runtime for EmDash CMS
 *
 * Manages database, storage, plugins (trusted + sandboxed), hooks, and
 * provides handlers for content/media operations.
 *
 * Created once per worker lifetime, cached and reused across requests.
 */

import { getLocaleDir, resolveLocale } from "@emdash-cms/admin/locales/config";
import { Permissions, toRoleLevel, type RoleLevel } from "@emdash-cms/auth";
import type { Element } from "@emdash-cms/blocks";
import {
	normalizePluginPagePath,
	validateBlockResponse,
	validateContentEditorActionResponse,
	type BlockValidationPolicy,
	type PluginUiContext,
} from "@emdash-cms/blocks/server";
import { isJsonPostRouteContract } from "@emdash-cms/plugin-types";
import { Kysely, type Dialect } from "kysely";
import { devServer } from "virtual:emdash/build";
import virtualConfig from "virtual:emdash/config";
import { z } from "zod";

import { overlayDraft, saveContent, type ContentWrite } from "./api/content-save.js";
import { ErrorCode, mapErrorStatus } from "./api/errors.js";
import { buildManifestCollections, collectionsForHash } from "./api/handlers/manifest.js";
import {
	handleMediaUpload as uploadMedia,
	type MediaUploadInput,
} from "./api/handlers/media-upload.js";
import { resolveReferenceSelection } from "./api/handlers/relations.js";
import { handleRevisionEditors } from "./api/handlers/revision.js";
import {
	liveReferenceData,
	liveReferenceSelection,
	mergeStagedReferenceBaselines,
	mergeStagedReferences,
	readStagedReferences,
	STAGED_REFERENCES_BASELINE_KEY,
	STAGED_REFERENCES_KEY,
	type StagedReferenceBaselines,
	type StagedReferences,
} from "./api/handlers/staged-references.js";
import {
	LIST_CONFLICT_MESSAGE,
	listsMatch,
	type ListPreconditions,
} from "./api/list-preconditions.js";
import { getBasePath } from "./api/public-url.js";
import { encodeRev, validateRev } from "./api/rev.js";
import { resolveSiteOrigin } from "./api/site-origin.js";
import { resolveSiteTitle } from "./api/site-title.js";
import { getSiteBaseUrl } from "./api/site-url.js";
import type {
	EmDashConfig,
	PluginAdminPage,
	PluginDashboardWidget,
} from "./astro/integration/runtime.js";
import type { EmDashManifest } from "./astro/types.js";
import { getAuthMode } from "./auth/mode.js";
import { getTrustedProxyHeaders } from "./auth/trusted-proxy.js";
import { lookupContentAuthor, sendCommentNotification } from "./comments/notifications.js";
import type { ContentFieldFilters } from "./content-list-query.js";
import { findUnsupportedPortableTextMarks } from "./content/converters/mark-safety.js";
import { keepKnownFields, staleStoredKeys } from "./content/known-fields.js";
import { readStagedSlug } from "./content/staged-slug.js";
import { isSqlite } from "./database/dialect-helpers.js";
import { kyselyLogOption } from "./database/instrumentation.js";
import {
	enforceRuntimeMigrationPolicy,
	type RuntimeMigrationMode,
} from "./database/migrations/policy.js";
import {
	isLatestMigrationApplied,
	MIGRATION_RACE_WAIT_MS,
	MigrationFailedError,
	MigrationLockHeldError,
	MigrationRowLimitError,
} from "./database/migrations/runner.js";
import { AuditRepository } from "./database/repositories/audit.js";
import { CommentRepository } from "./database/repositories/comment.js";
import type { CommentStatus } from "./database/repositories/comment.js";
import { ContentRepository } from "./database/repositories/content.js";
import { MediaRepository } from "./database/repositories/media.js";
import {
	RevisionRepository,
	type Revision,
	type RevisionCredit,
	type RevisionKind,
} from "./database/repositories/revision.js";
import { selectTaxonomyDefs } from "./database/repositories/taxonomy-def.js";
import { ContentMutationConflictError } from "./database/repositories/types.js";
import type {
	ContentItem as ContentItemInternal,
	ContentDateField,
} from "./database/repositories/types.js";
// oxlint-disable-next-line no-restricted-imports -- marks astro dev, guarded in create()
import { markDevServer } from "./egress/host-fetch.js";
import type { ImageValue } from "./fields/types.js";
import { getI18nConfig, resolveContentCreateLocale } from "./i18n/config.js";
import { repairLocaleCasing } from "./i18n/repair-locale-casing.js";
import { warnAboutUnconfiguredTaxonomyLocales } from "./i18n/taxonomy-locale-diagnostic.js";
import { safeJsonSchemaToZod } from "./mcp/json-schema.js";
import { pluginToolName } from "./mcp/plugin-tool-name.js";
import { normalizeFocalPoint } from "./media/focal-point.js";
import { mediaCacheTag } from "./media/image-endpoint.js";
import { normalizeMediaValue } from "./media/normalize.js";
import { linkPortableTextFileUrls } from "./media/portable-text-file-refs.js";
import type { MediaProvider, MediaProviderCapabilities } from "./media/types.js";
import { activateMediaUsageCapture } from "./media/usage/activation.js";
import {
	deleteContentMediaUsage,
	findNonTranslatableSiblingContentIds,
	markContentMediaUsageCollectionStale,
	refreshContentMediaUsageAfterWrite,
} from "./media/usage/content-refresh.js";
import { processMediaUsageWorkAfterWrite } from "./media/usage/work-processor.js";
import {
	scheduledPolicyRejectionKey,
	toScheduledRejectionReason,
	type ScheduledPolicyRejection,
} from "./plugins/content-policy.js";
import {
	createCommentAccess,
	createTaxonomyAccessWithWrite,
	normalizeHostPattern,
} from "./plugins/context.js";
import type { ContentActionCallbacks, ContentWriteGuard } from "./plugins/context.js";
import type { PluginContentCacheInvalidator } from "./plugins/routes.js";
import {
	createSandboxedPluginProxy,
	getSandboxSaveRejectionDetails,
} from "./plugins/sandbox/proxy.js";
import { createSandboxRunnerOptions } from "./plugins/sandbox/runner-options.js";
import { getSandboxRouteErrorDetails, SandboxUnavailableError } from "./plugins/sandbox/types.js";
import type {
	SandboxedPluginInstance,
	SandboxRunner,
	SandboxRunnerFactory,
} from "./plugins/sandbox/types.js";
import type {
	ActorInfo,
	ContentActionOrigin,
	ContentSaveHookDetails,
	ContentItem as PluginContentItem,
	ResolvedPlugin,
	MediaItem,
	MediaMetadataPatch,
	PluginManifest,
	PluginCapability,
	PluginStorageConfig,
	PluginMcpManifestConfig,
	PluginEditorAction,
	PluginEditorPanel,
	PublicPageContext,
	PageMetadataContribution,
	PageFragmentContribution,
	PortableTextBlockConfig,
	FieldWidgetConfig,
	SettingField,
	UserInfo,
	CollectionCommentSettings,
	ModerationDecision,
	PluginComment,
	PluginCommentStatus,
	ContentWriteInput,
	PluginContentCreateCallback,
	VersionedContentItem,
} from "./plugins/types.js";
import { normalizePluginCapabilities, warnDeprecatedPluginCapabilities } from "./plugins/types.js";
import { recordSchedulerHeartbeatSafely } from "./scheduler-health.js";
import { inferBlockTypes } from "./schema/block-values.js";
import { primeRegisteredCollections } from "./schema/collection-slugs-cache.js";
import { isStoragelessField, isStoragelessFieldRow } from "./schema/types.js";
import type { CollectionWithFields } from "./schema/types.js";
import { AUTO_SEED_COMPLETE_OPTION } from "./seed/ownership.js";
import { isMissingTableError } from "./utils/db-errors.js";
import { hashString } from "./utils/hash.js";
import { createInitLock, type InitLock, initWithLock } from "./utils/init-lock.js";
import { createSingleFlightCache, singleFlightCached } from "./utils/single-flight-cache.js";
import { COMMIT, VERSION } from "./version.js";

const LEADING_SLASH_PATTERN = /^\//;
const LOCALE_CASING_REPAIR_OPTION = "emdash:repair_locale_casing";
const LOCALE_CASING_REPAIR_DEFERRED =
	"EmDash: The site is read-only; the locale casing repair runs at the first start-up after the mode is off";
const SETUP_COMPLETE_OPTION = "emdash:setup_complete";

const PLUGIN_COMMENT_STATUSES = new Set<string>(["approved", "pending", "spam"]);

function assertPluginCommentStatus(
	value: string,
	name: "status" | "expectedStatus",
): asserts value is PluginCommentStatus {
	if (!PLUGIN_COMMENT_STATUSES.has(value)) {
		throw Object.assign(new Error(`${name} must be one of: approved, pending, spam`), {
			code: "COMMENT_STATUS_INVALID",
		});
	}
}

function refusePluginStatusWrite(input: ContentWriteInput): void {
	if (!Object.hasOwn(input, "status")) return;
	throw Object.assign(
		new Error(
			"status cannot be set in content data; use content.publish(), content.unpublish() or content.schedule()",
		),
		{ name: "VALIDATION_ERROR", code: "VALIDATION_ERROR" },
	);
}

function getLocaleCasingRepairVersion(locales: readonly string[]): string | null {
	if (locales.length === 0) return null;
	return `1:${locales.toSorted().join(",")}`;
}

/**
 * Parse a JSON column expected to contain an array of strings.
 *
 * Throws on malformed JSON rather than returning []; callers are responsible
 * for deciding how to handle/log the error. Empty string / null inputs return
 * [] (they represent "no value"). Non-string array entries are filtered out.
 */
function parseStringArray(raw: string | null | undefined): string[] {
	if (!raw) return [];
	const parsed: unknown = JSON.parse(raw);
	if (!Array.isArray(parsed)) return [];
	return parsed.filter((v): v is string => typeof v === "string");
}

function isModerationDecision(value: unknown): value is ModerationDecision {
	if (typeof value !== "object" || value === null || !("status" in value)) return false;
	if (value.status !== "pending" && value.status !== "approved" && value.status !== "spam") {
		return false;
	}
	return !("reason" in value) || value.reason === undefined || typeof value.reason === "string";
}

type StorageIndexRegistryRow = {
	plugin_id: string;
	collection: string;
	index_name: string;
};

/** Combined result from a single-pass page contribution collection */
interface PageContributions {
	metadata: PageMetadataContribution[];
	fragments: PageFragmentContribution[];
}

import { after } from "./after.js";
import { maybeRunScheduledBackup } from "./api/handlers/backup.js";
import { changedStoragelessDataKeys, storagelessDataKeyError } from "./api/handlers/content.js";
import {
	handleContentList,
	handleContentAuthors,
	handleContentGet,
	handleContentGetIncludingTrashed,
	handleContentGetById,
	handleContentCreate,
	handleContentUpdate,
	handleContentDelete,
	handleContentDuplicate,
	handleContentRestore,
	handleContentPermanentDelete,
	handleContentListTrashed,
	handleContentCountTrashed,
	handleContentPublish,
	handleContentUnpublish,
	handleContentSchedule,
	handleContentUnschedule,
	handleScheduledPolicyRejection,
	handleContentCountScheduled,
	handleContentDiscardDraft,
	handleContentCompare,
	handleContentTranslations,
} from "./api/handlers/content.js";
import { loadBundleFromR2 } from "./api/handlers/marketplace.js";
import {
	handleMediaList,
	handleMediaGet,
	handleMediaCreate,
	handleMediaRegisterUpload,
	handleMediaUpdate,
	handleMediaReplaceMetadata,
	handleMediaDelete,
} from "./api/handlers/media.js";
import {
	handleRevisionList,
	handleRevisionGet,
	handleRevisionRestore,
} from "./api/handlers/revision.js";
import {
	runSystemCleanup,
	shouldRunSystemCleanup as shouldRunSystemCleanupNow,
} from "./cleanup.js";
import {
	DEFAULT_COMMENT_MODERATOR_PLUGIN_ID,
	defaultCommentModerate,
} from "./comments/moderator.js";
import { submitPublicComment } from "./comments/public-submission.js";
import {
	CommentStatusConflictError,
	createComment,
	moderateComment,
	type CommentCreateInput,
	type CommentCreateResult,
	type CommentHookRunner,
} from "./comments/service.js";
import { validateEncryptionKeyAtStartup } from "./config/secrets.js";
import { isReadOnlyGuardError } from "./database/read-only-guard.js";
import { OptionsRepository } from "./database/repositories/options.js";
import type { Database } from "./database/types.js";
import { getDb } from "./loader.js";
import { isRecord } from "./plugin-utils.js";
import {
	CronExecutor,
	isSiteReadOnly,
	setCronTasksEnabled,
	type InvokeCronHookFn,
} from "./plugins/cron.js";
import { definePlugin } from "./plugins/define-plugin.js";
import { DEV_CONSOLE_EMAIL_PLUGIN_ID, devConsoleEmailDeliver } from "./plugins/email-console.js";
import {
	createSmtpEmailDeliverFromDb,
	isSmtpEnvConfigured,
	SMTP_EMAIL_PLUGIN_ID,
} from "./plugins/email-smtp.js";
import { EmailPipeline } from "./plugins/email.js";
import { HookResultError } from "./plugins/hook-contract.js";
import {
	createHookPipeline,
	EXCLUSIVE_HOOK_KEY_PREFIX,
	getActiveContentSaveHookName,
	HookTimeoutError,
	resolveExclusiveHooks as resolveExclusiveHooksShared,
	type HookPipeline,
} from "./plugins/hooks.js";
import { disableRuntimePlugin, enableRuntimePlugin } from "./plugins/lifecycle.js";
import { HOOK_NAMES, normalizeManifestRoute } from "./plugins/manifest-schema.js";
import { updatePluginMediaMetadata } from "./plugins/media.js";
import { extractRequestMeta, sanitizeHeadersForSandbox } from "./plugins/request-meta.js";
import { PluginRouteRequestError } from "./plugins/route-wire.js";
import {
	buildRouteMeta,
	parseRouteInput,
	PluginRouteRegistry,
	toRouteCallerInfo,
	type RouteCallerInput,
	type RouteMeta,
} from "./plugins/routes.js";
import { setDevServer } from "./plugins/sandbox/dev-server.js";
import { isContentSaveRejection } from "./plugins/save-rejection.js";
import type { CronScheduler } from "./plugins/scheduler/types.js";
import { PluginStateRepository } from "./plugins/state.js";
import type { PluginState, PluginStateSnapshot } from "./plugins/state.js";
import {
	generateIndexName,
	getStorageIndexDefinitions,
	syncDeclaredStorageIndexes,
	type StorageIndexSyncResult,
} from "./plugins/storage-indexes.js";
import { parseReadOnlyState, READ_ONLY_OPTION } from "./read-only.js";
import { getRegistryConfigInput, resolveManifestRegistryConfig } from "./registry/config.js";
import { requestCached } from "./request-cache.js";
import { getRequestContext } from "./request-context.js";
import { notifyRoom } from "./rooms/notifications.js";
import { roomId, RoomSaveError, type EntryRef, type RuntimeRoomHost } from "./rooms/types.js";
import {
	sweepScheduledContent,
	type PublishedRef,
	type ScheduledSweepResult,
} from "./scheduled-publish.js";
import { normalizeBlocksData, resolveBlockTypes } from "./schema/block-values.js";
import { SchemaError, SchemaRegistry } from "./schema/registry.js";
import { FTSManager } from "./search/fts-manager.js";
import { invalidateSiteSettingsCache } from "./settings/index.js";
import type { Storage } from "./storage/types.js";
import {
	assertSiteWriteAllowed,
	readSiteWriteFence,
	recordSiteWrite,
	SiteWriteBlockedError,
	type SiteWriteFenceStatus,
} from "./transfer/fence.js";

const DRAFT_ONLY_UPDATE_KEYS = new Set([
	"data",
	"slug",
	"locale",
	"skipRevision",
	"references",
	"actor",
	"migrateBlocks",
	"replaceBlocks",
]);

function sameJsonValue(left: unknown, right: unknown): boolean {
	if (left === right) return true;
	if (
		typeof left === "number" &&
		typeof right === "number" &&
		Number.isNaN(left) &&
		Number.isNaN(right)
	) {
		return true;
	}
	if (left instanceof Date || right instanceof Date) {
		return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
	}
	if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
		return false;
	}
	if (Array.isArray(left) || Array.isArray(right)) {
		if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
			return false;
		}
		return left.every((item, index) => sameJsonValue(item, right[index]));
	}
	const leftEntries = Object.entries(left).filter(([, value]) => value !== undefined);
	const rightEntries = new Map(Object.entries(right).filter(([, value]) => value !== undefined));
	if (leftEntries.length !== rightEntries.size) return false;
	return leftEntries.every(
		([key, value]) => rightEntries.has(key) && sameJsonValue(value, rightEntries.get(key)),
	);
}

function normalizeDraftFieldValue(value: unknown, fieldType: string | undefined): unknown {
	if (value === undefined || value === null) return null;
	if (fieldType === "boolean") {
		if (value === true || value === 1) return true;
		if (value === false || value === 0) return false;
	}
	return value;
}

function hasDraftDataChanged(params: {
	baseData: Record<string, unknown>;
	mergedData: Record<string, unknown>;
	existingData: Record<string, unknown>;
	existingSlug: string | null;
	fieldTypes: ReadonlyMap<string, string>;
	knownFieldSlugs: ReadonlySet<string> | null;
	stagedReferences: StagedReferences | undefined;
	stagedReferenceBaselines: StagedReferenceBaselines | undefined;
}): boolean {
	const {
		baseData,
		mergedData,
		existingData,
		existingSlug,
		fieldTypes,
		knownFieldSlugs,
		stagedReferences,
		stagedReferenceBaselines,
	} = params;

	if (knownFieldSlugs) {
		for (const key of Object.keys(baseData)) {
			if (!key.startsWith("_") && !knownFieldSlugs.has(key)) return true;
		}
	}

	const keys = new Set<string>();
	for (const key of Object.keys(baseData)) {
		if (!key.startsWith("_")) keys.add(key);
	}
	for (const key of Object.keys(mergedData)) {
		if (!key.startsWith("_")) keys.add(key);
	}
	for (const key of keys) {
		const fieldType = fieldTypes.get(key);
		const baseValue = Object.hasOwn(baseData, key) ? baseData[key] : existingData[key];
		const nextValue = Object.hasOwn(mergedData, key) ? mergedData[key] : existingData[key];
		if (
			!sameJsonValue(
				normalizeDraftFieldValue(baseValue, fieldType),
				normalizeDraftFieldValue(nextValue, fieldType),
			)
		) {
			return true;
		}
	}

	const baseSlug = Object.hasOwn(baseData, "_slug") ? baseData._slug : existingSlug;
	const nextSlug = Object.hasOwn(mergedData, "_slug") ? mergedData._slug : existingSlug;
	if (!sameJsonValue(baseSlug ?? null, nextSlug ?? null)) return true;

	if (stagedReferences) {
		const prevStaged = readStagedReferences(baseData);
		for (const [fieldSlug, nextGroups] of Object.entries(stagedReferences)) {
			const prevGroups = prevStaged?.[fieldSlug] ?? stagedReferenceBaselines?.[fieldSlug] ?? [];
			if (
				prevGroups.length !== nextGroups.length ||
				prevGroups.some((group, index) => group !== nextGroups[index])
			) {
				return true;
			}
		}
	}

	return false;
}

/** Field types whose schema is an array, so a stored blank string can never validate. */
const ARRAY_FIELD_TYPES = new Set<string>(["portableText", "multiSelect", "repeater"]);
const MAX_DRAFT_STAGE_ATTEMPTS = 32;
const PLUGIN_INVOCATION_RELEASE_GRACE_MS = 60_000;

function isContentSaveHook(hookName: string | undefined): boolean {
	return hookName === "content:beforeSave" || hookName === "content:afterSave";
}

function isContentDeleteHook(hookName: string | undefined): boolean {
	return hookName === "content:beforeDelete" || hookName === "content:afterDelete";
}
/** Publish errors a scheduled retry cannot clear: the entry has to change first. */
const SCHEDULED_REFUSAL_CODES: ReadonlySet<string> = new Set(["VALIDATION_ERROR", "SLUG_CONFLICT"]);

type ContentPolicyHookName =
	| "content:beforePublish"
	| "content:beforeSchedule"
	| "content:beforeUnpublish";

interface ContentPolicyMutationOptions {
	_rev?: string;
	actor?: ActorInfo;
	origin?: ContentActionOrigin;
	pluginInvocationId?: string;
}

/** An operation the entry's room refused or couldn't hold for. */
type RoomOperationFailure = {
	success: false;
	error: { code: string; message: string };
	status?: number;
};

interface PublishOptions extends ContentPolicyMutationOptions {
	publishedAt?: string;
	requireScheduledDue?: boolean;
	expectedScheduledAt?: string;
	currentTime?: Date;
}

type ContentPolicyCheck =
	| { allowed: true; revision: string }
	| {
			allowed: false;
			revision: string;
			error: { code: string; message: string };
			cancellation?: { pluginId: string; reason: string };
	  };

/**
 * Sandboxed plugin entry from virtual module
 */
export interface SandboxedPluginEntry {
	id: string;
	displayName?: string;
	description?: string;
	version: string;
	options: Record<string, unknown>;
	code: string;
	/** Capabilities the plugin requests */
	capabilities: PluginCapability[];
	/** Allowed hosts for network:fetch */
	allowedHosts: string[];
	/** Declared storage collections */
	storage: PluginStorageConfig;
	/** Serialized MCP declarations emitted at plugin build time. */
	mcp?: PluginMcpManifestConfig;
	/** Route declarations (name + public/permission/cacheControl), used for route auth decisions */
	routes?: PluginManifest["routes"];
	/** Hook declarations this plugin implements */
	hooks?: PluginManifest["hooks"];
	/** Admin pages */
	adminPages?: Array<{ path: string; label?: string; icon?: string; group?: string }>;
	/** Dashboard widgets */
	adminWidgets?: Array<{ id: string; title?: string; size?: string }>;
	/** Saved-entry Block Kit panels. */
	editorPanels?: PluginManifest["admin"]["editorPanels"];
	/** Saved-entry host-rendered actions. */
	editorActions?: PluginManifest["admin"]["editorActions"];
	/** Settings schema for the auto-generated admin settings form */
	settingsSchema?: Record<string, SettingField>;
	/** Portable Text block types contributed to the editor (declarative Block Kit) */
	portableTextBlocks?: PortableTextBlockConfig[];
	/** Field widget types contributed for schema-field editing UIs */
	fieldWidgets?: FieldWidgetConfig[];
	/** Admin entry module */
	adminEntry?: string;
	/**
	 * Exclusive hooks this plugin should be auto-selected for.
	 * Weaker than an existing admin DB selection — config order wins when no selection exists.
	 */
	preferred?: string[];
}

export type ResolvedPluginEditorExtension =
	| {
			kind: "panel";
			extension: PluginEditorPanel;
			policy: BlockValidationPolicy;
			capabilities: readonly PluginCapability[];
	  }
	| {
			kind: "action";
			extension: PluginEditorAction;
			policy: BlockValidationPolicy;
			capabilities: readonly PluginCapability[];
	  };

export interface PluginEditorExtensionDispatch {
	ui: PluginUiContext;
	kind: "panel" | "action";
	policy: BlockValidationPolicy;
}

/**
 * Media provider entry from virtual module
 */
export interface MediaProviderEntry {
	id: string;
	name: string;
	icon?: string;
	capabilities: MediaProviderCapabilities;
	/** Factory function to create the provider instance */
	createProvider: (ctx: MediaProviderContext) => MediaProvider;
}

/**
 * Context passed to media provider factory functions
 */
export interface MediaProviderContext {
	db: Kysely<Database>;
	/**
	 * Resolver for the live connection, preferred over `db` by providers that
	 * query EmDash's database. Resolves the current request/event-scoped
	 * connection from ALS so connection-backed adapters (Postgres over
	 * Hyperdrive) don't reuse the per-isolate singleton's socket across events.
	 * Providers should resolve per operation rather than capturing `db` once.
	 * Omitted-safe: falls back to `db` for stateless adapters (D1, Node SQLite).
	 */
	getDb?: () => Kysely<Database>;
	storage: Storage | null;
}

/**
 * Builds the timer-based scheduler that drives cron ticks and maintenance.
 * Injected via `virtual:emdash/scheduler` so the platform — not core — decides
 * whether a long-lived heartbeat exists.
 */
export type CreateSchedulerFn = (executor: CronExecutor) => CronScheduler;

/** Options for a request-less scheduled-maintenance run. */
export interface ScheduledTasksOptions {
	/** Purges edge-cache tags after each collection batch the sweep publishes. */
	onPublished?: (refs: PublishedRef[]) => Promise<void>;
	invalidateContentCache?: PluginContentCacheInvalidator;
	/**
	 * Keeps the run open for content scheduled within this many milliseconds and
	 * publishes each item at its scheduled time instead of on a later run.
	 * Defaults to 0 (publish only what is already due).
	 */
	publishUpcomingWithinMs?: number;
}

/**
 * Builds the runtime's co-editing room host. Injected via
 * `virtual:emdash/rooms`, so only hosts that can run rooms load their code.
 */
export type CreateRoomHostFn = (runtime: EmDashRuntime) => RuntimeRoomHost | null;

/**
 * Dependencies injected from virtual modules (middleware reads these)
 */
export interface RuntimeDependencies {
	config: EmDashConfig;
	/** Effective migration mode, resolved once by the runtime entrypoint. */
	migrationMode?: RuntimeMigrationMode;
	plugins: ResolvedPlugin[];
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	createDialect: (config: any) => Dialect;
	/**
	 * Factory for a dialect that batches same-turn reads into one round trip
	 * ({@link EmDashRuntime.create} uses it for the cold-start read phase).
	 * Present only on batching backends (D1, DO); absent backends fall back to
	 * the singleton. Returns a fresh connection each call — it must never be the
	 * long-lived singleton, whose coalescing buffer would be shared across
	 * requests.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	createCoalescingDialect?: (config: any) => Dialect | null;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	createStorage: ((config: any) => Storage) | null;
	sandboxEnabled: boolean;
	/** sandbox: false escape hatch - load sandboxed plugins in-process */
	sandboxBypassed?: boolean;
	/**
	 * Factory for the timer-based cron/maintenance heartbeat. Supplied by the
	 * generated `virtual:emdash/scheduler` module: a `NodeCronScheduler` factory
	 * on long-lived runtimes (Node/Bun), or `null` on serverless adapters where
	 * an external driver (e.g. the Cloudflare Worker's `scheduled()` Cron
	 * Trigger) calls `runScheduledTasks()` instead. When absent or null, the
	 * runtime starts no scheduler. Keeping the platform decision in the
	 * integration means core has no adapter-specific runtime checks.
	 */
	createScheduler?: CreateSchedulerFn | null;
	/**
	 * Factory for the co-editing room host, from the generated
	 * `virtual:emdash/rooms` module. When absent or null, or when it returns
	 * null, every join gets single-editor mode.
	 */
	createRoomHost?: CreateRoomHostFn | null;
	/** Media provider entries from virtual module */
	mediaProviderEntries?: MediaProviderEntry[];
	sandboxedPluginEntries: SandboxedPluginEntry[];
	/** Factory function supplied by the active platform adapter. */
	createSandboxRunner: SandboxRunnerFactory | null;
	/** Clock used by cron scheduling, task execution, and scheduled publishing. */
	now?: () => Date;
	/** Timer used to wait for content scheduled to publish within a maintenance tick. */
	sleep?: (ms: number) => Promise<void>;
	/** Site values supplied by hosts that do not load Astro's virtual config. */
	siteInfo?: {
		name?: string;
		url?: string;
		locale?: string;
		trailingSlash?: "always" | "never" | "ignore";
	};
}

/**
 * Constructor parameters for `EmDashRuntime`.
 *
 * Production code should use `EmDashRuntime.create()` which discovers and
 * loads all parts (database, plugins, hooks, cron, etc.) and then calls the
 * constructor. Direct construction is supported for callers that already
 * have all the dependencies in hand — for example, integration tests that
 * supply a pre-migrated database and an empty plugin set.
 *
 * Every field corresponds 1:1 to internal state set on the runtime — none of
 * these are derived. If you don't have a value for one, see what `create()`
 * passes for that field as the canonical default.
 */
export interface EmDashRuntimeParts {
	installedPluginSandboxAvailable?: boolean;
	pluginStateSnapshot?: PluginStateSnapshot;
	db: Kysely<Database>;
	storage: Storage | null;
	configuredPlugins: ResolvedPlugin[];
	sandboxedPlugins: Map<string, SandboxedPluginInstance>;
	sandboxedPluginEntries: SandboxedPluginEntry[];
	hooks: HookPipeline;
	enabledPlugins: Set<string>;
	pluginStates: Map<string, string>;
	config: EmDashConfig;
	mediaProviders: Map<string, MediaProvider>;
	mediaProviderEntries: MediaProviderEntry[];
	cronExecutor: CronExecutor | null;
	cronScheduler: CronScheduler | null;
	emailPipeline: EmailPipeline | null;
	allPipelinePlugins: ResolvedPlugin[];
	pipelineFactoryOptions: {
		db: Kysely<Database>;
		getDb?: () => Kysely<Database>;
		beforeContentWrite?: ContentWriteGuard;
		contentCreate?: PluginContentCreateCallback;
		contentActions?: ContentActionCallbacks;
		now?: () => Date;
		storage?: Storage;
		commentModerate?: (
			pluginId: string,
			id: string,
			status: PluginCommentStatus,
			expectedStatus: PluginCommentStatus,
		) => Promise<PluginComment>;
		siteInfo?: {
			siteName?: string;
			siteUrl?: string;
			locale?: string;
			trailingSlash?: "always" | "never" | "ignore";
		};
	};
	runtimeDeps: RuntimeDependencies;
	pipelineRef: { current: HookPipeline };
	/** Shared with the cron executor's pause guard, so a change of state logs once. */
	noteSchedulerReadOnly?: (readOnly: boolean) => void;
	/**
	 * Configured plugins with no `_plugin_state` row that start-up left
	 * disabled because the site was read-only. They stay disabled, without an
	 * install, until the first start-up after the mode is off.
	 */
	readOnlyUninstalledPlugins?: ReadonlySet<string>;
}

/**
 * Logs once when scheduled work starts pausing because the site is read-only
 * and once when it resumes, instead of on every tick.
 */
function createSchedulerReadOnlyLog(): (readOnly: boolean) => void {
	let previous: boolean | undefined;
	return (readOnly) => {
		if (readOnly === previous) return;
		if (readOnly) {
			console.log(
				"[scheduler] The site is read-only: plugin cron, scheduled publishing, revision pruning and pending media removal are paused, and scheduled backups take one archive",
			);
		} else if (previous) {
			console.log("[scheduler] The site is no longer read-only: paused scheduled work resumes");
		}
		previous = readOnly;
	};
}

function listConflict() {
	return {
		success: false as const,
		error: { code: "LIST_CONFLICT", message: LIST_CONFLICT_MESSAGE },
	};
}

/**
 * A `ContentSaveRejectedError` carries a message the plugin wrote for the
 * editor; every other exception stays internal and is replaced by a generic
 * message so hook internals cannot leak through the API.
 */
function beforeSaveFailure(error: unknown) {
	if (isContentSaveRejection(error)) {
		const sandbox = getSandboxSaveRejectionDetails(error);
		if (sandbox) {
			return {
				success: false as const,
				error: {
					code: ErrorCode.SAVE_REJECTED,
					message: error.message,
					details: sandbox,
				},
			};
		}
		return {
			success: false as const,
			error: { code: ErrorCode.SAVE_REJECTED, message: error.message },
		};
	}
	console.error("EmDash: content:beforeSave hook failed:", error);
	return {
		success: false as const,
		error: {
			code: ErrorCode.CONTENT_HOOK_ERROR,
			message: "A plugin hook failed while saving content",
		},
	};
}

/**
 * How a draft save's revision is credited. Only an autosave replaces the draft revision it builds
 * on, and only when that one is an autosave too. An autosave names the save's editors, then the
 * names it carries from the replaced autosave (or that revision's author when it names none), once
 * each and latest first. A kept save names only the editors its caller passed, once each.
 * `replaced` is the draft revision the save builds on, or null when there is none or it is also
 * the live revision.
 */
function revisionCredit(input: {
	autosave: boolean;
	actorId: string | undefined;
	editedBy: readonly string[] | undefined;
	replaced: (RevisionCredit & { authorId: string | null }) | null;
}): { kind: RevisionKind | null; editedBy: string[] | null; replaces: boolean } {
	const { autosave, actorId, editedBy, replaced } = input;
	if (!autosave) {
		return {
			kind: null,
			editedBy: editedBy?.length ? [...new Set(editedBy)] : null,
			replaces: false,
		};
	}
	const replaces = replaced?.kind === "autosave";
	const own = editedBy ?? (actorId ? [actorId] : []);
	const carried = replaces
		? (replaced.editedBy ?? (replaced.authorId ? [replaced.authorId] : []))
		: [];
	const names = [...new Set([...own, ...carried])];
	return { kind: "autosave", editedBy: names.length > 0 ? names : null, replaces };
}

/**
 * Convert a ContentItem to Record<string, unknown> for hook consumption.
 * Hooks receive the full item as a flat record.
 */
function contentItemToRecord(item: ContentItemInternal): Record<string, unknown> {
	return { ...item };
}

function toPluginContentItem(item: ContentItemInternal): PluginContentItem {
	return {
		id: item.id,
		type: item.type,
		slug: item.slug,
		status: item.status,
		locale: item.locale,
		data: item.data,
		createdAt: item.createdAt,
		updatedAt: item.updatedAt,
		publishedAt: item.publishedAt,
		scheduledAt: item.scheduledAt,
		authorId: item.authorId,
		translationGroup: item.translationGroup,
		liveRevisionId: item.liveRevisionId,
		draftRevisionId: item.draftRevisionId,
		version: item.version,
		...(item.seo === undefined ? {} : { seo: item.seo }),
	};
}

/**
 * Db init lock reclaim deadline. Derived from the migration race wait so
 * they can't drift apart: a healthy init can legitimately block for the
 * full MIGRATION_RACE_WAIT_MS inside waitForConcurrentMigrator, plus cold
 * connect and migrator work, before it should be presumed dead. The outer
 * runtime init lock (middleware.ts) must use a strictly larger deadline —
 * it wraps create() → getDatabase() → this lock, and equal deadlines would
 * let the outer reclaim while the inner is legitimately still working.
 */
export const DB_INIT_DEADLINE_MS = MIGRATION_RACE_WAIT_MS + 20_000;

/**
 * Db cache + its init lock live on globalThis behind a Symbol: the bundler
 * can duplicate this module across SSR chunks (same reasoning as
 * request-cache.ts), and a duplicated cache/lock would mean concurrent
 * independent db inits — and duplicate migrators — per isolate.
 */
const DB_HOLDER_KEY = Symbol.for("emdash:db-cache");
interface DbHolder {
	cache: Map<string, Kysely<Database>>;
	lock: InitLock;
	/**
	 * Recent migration failures, keyed like `cache`. A failed migration is
	 * near-certain to fail again immediately (schema conflict, broken
	 * migration), and without this every request in a warm isolate would
	 * re-attempt it — on Workers with Postgres that stampedes the database
	 * through the migration advisory lock (#1744). Entries expire after
	 * DB_INIT_FAILURE_BACKOFF_MS; a successful init clears them.
	 */
	failures: Map<string, { at: number; message: string; cause?: unknown }>;
}
const globalSymbolStore = globalThis as Record<symbol, unknown>;
function getDbHolder(): DbHolder {
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis symbol slot, written only below
	let holder = globalSymbolStore[DB_HOLDER_KEY] as DbHolder | undefined;
	if (!holder) {
		holder = {
			cache: new Map<string, Kysely<Database>>(),
			lock: createInitLock(),
			failures: new Map(),
		};
		globalSymbolStore[DB_HOLDER_KEY] = holder;
	}
	// A holder created by an older copy of this module (dev-server HMR keeps
	// globalThis across reloads) may predate the failures map.
	holder.failures ??= new Map();
	return holder;
}

/**
 * After a database init fails (migrations threw), skip re-attempting for
 * this long. Cold isolates still get one attempt each, so a transient
 * failure heals on its own; a persistently failing migration is retried at
 * most once per backoff window per isolate instead of on every request.
 */
const DB_INIT_FAILURE_BACKOFF_MS = 30_000;

/** The failure a db init is still backing off from, if any. */
function activeInitFailure(holder: DbHolder, cacheKey: string) {
	const failure = holder.failures.get(cacheKey);
	if (!failure) return undefined;
	if (Date.now() - failure.at < DB_INIT_FAILURE_BACKOFF_MS) return failure;
	// Expired — drop it so the map only ever holds active backoffs.
	holder.failures.delete(cacheKey);
	return undefined;
}

/**
 * The most content rows auto mode migrates inside a deployed Worker request.
 * Datetime normalization (079) issues about one statement per row it changes,
 * a paid Worker invocation stops at 10,000 subrequests and 30 s of CPU by
 * default, and the migrations around it need some of that budget too.
 */
const WORKER_AUTO_MIGRATION_CONTENT_ROW_LIMIT = 5_000;

/** Local development enforces no Worker limits, and Node has none. */
function autoMigrationContentRowLimit(): number | undefined {
	if (import.meta.env.DEV) return undefined;
	const onWorkers =
		typeof navigator !== "undefined" &&
		typeof navigator.userAgent === "string" &&
		navigator.userAgent.includes("Cloudflare-Workers");
	return onWorkers ? WORKER_AUTO_MIGRATION_CONTENT_ROW_LIMIT : undefined;
}

/**
 * Auto-seed runs at most once per isolate per database. Its lock + "done" set
 * live on globalThis (same bundler-duplication reasoning as the db cache) so a
 * reclaimed-and-rerun `create()` can't seed a second time concurrently. The
 * lock polls rather than sharing a promise, so it is safe to await across a
 * cancelled owner in workerd.
 */
const SEED_HOLDER_KEY = Symbol.for("emdash:seed-state");
interface SeedHolder {
	done: Set<string>;
	lock: InitLock;
}
function getSeedHolder(): SeedHolder {
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis symbol slot, written only below
	let holder = globalSymbolStore[SEED_HOLDER_KEY] as SeedHolder | undefined;
	if (!holder) {
		holder = { done: new Set<string>(), lock: createInitLock() };
		globalSymbolStore[SEED_HOLDER_KEY] = holder;
	}
	return holder;
}
const storageCache = new Map<string, Storage>();
const sandboxedPluginCache = new Map<string, SandboxedPluginInstance>();
const sandboxedManifestCache = new Map<string, PluginManifest>();
/**
 * Per-tier sets of `${pluginId}:${version}` keys present in
 * `sandboxedPluginCache`. Used during sync to know which entries belong
 * to which install source so we can invalidate only what belongs to the
 * tier currently being synced.
 */
const marketplacePluginKeys = new Set<string>();
const registryPluginKeys = new Set<string>();
const INSTALLED_PLUGIN_REFRESH_RETRY_MS = 5_000;
/**
 * Manifest metadata for runtime-installed sandboxed plugins (marketplace
 * and registry both). Keyed by `pluginId`; readers don't care which
 * source the plugin came from. Named `marketplace*` for legacy reasons.
 */
const marketplaceManifestCache = new Map<
	string,
	{
		id: string;
		version: string;
		admin?: {
			pages?: PluginAdminPage[];
			widgets?: PluginDashboardWidget[];
			settingsSchema?: Record<string, SettingField>;
			editorPanels?: PluginManifest["admin"]["editorPanels"];
			editorActions?: PluginManifest["admin"]["editorActions"];
		};
		mcp?: PluginMcpManifestConfig;
		storage?: PluginManifest["storage"];
		allowedHosts?: string[];
		capabilities?: PluginCapability[];
	}
>();
/** Route metadata for sandboxed plugins: pluginId -> routeName -> RouteMeta */
const sandboxedRouteMetaCache = new Map<string, Map<string, RouteMeta>>();
let sandboxRunner: SandboxRunner | null = null;

function allowedBrowserImageHosts(
	capabilities: readonly PluginCapability[],
	allowedHosts: readonly string[],
): readonly string[] {
	if (
		capabilities.includes("network:request:unrestricted") ||
		capabilities.includes("network:fetch:any")
	) {
		return ["*"];
	}
	if (capabilities.includes("network:request") || capabilities.includes("network:fetch")) {
		return allowedHosts.flatMap((pattern) => normalizeHostPattern(pattern) ?? []);
	}
	return [];
}

/**
 * EmDashRuntime - singleton per worker
 */
export class EmDashRuntime {
	/**
	 * The singleton database instance (worker-lifetime cached).
	 * Use the `db` getter instead — it checks the request context first
	 * for per-request overrides (D1 read replica sessions, DO multi-site).
	 */
	private readonly _db: Kysely<Database>;
	readonly storage: Storage | null;
	readonly configuredPlugins: ResolvedPlugin[];
	readonly sandboxedPlugins: Map<string, SandboxedPluginInstance>;
	readonly sandboxedPluginEntries: SandboxedPluginEntry[];
	/**
	 * Schema registry bound to the current request/event-scoped connection.
	 * Built per access (SchemaRegistry just wraps a db) against `this.db`, the
	 * ALS-aware getter — never a captured snapshot of the singleton. On a
	 * connection-backed adapter (Postgres over Hyperdrive) a captured singleton
	 * would query a socket opened by an earlier event and trip workerd's
	 * cross-request I/O guard; the catch in handlers like handleContentUpdate
	 * would then silently treat a revision-enabled collection as non-revisioned
	 * and write draft edits to live columns. Same reasoning as the per-call
	 * registry in _buildManifest().
	 */
	get schemaRegistry(): SchemaRegistry {
		return new SchemaRegistry(this.db);
	}
	private _hooks!: HookPipeline;
	readonly config: EmDashConfig;
	readonly mediaProviders: Map<string, MediaProvider>;
	readonly mediaProviderEntries: MediaProviderEntry[];
	readonly cronExecutor: CronExecutor | null;
	readonly email: EmailPipeline | null;

	private cronScheduler: CronScheduler | null;
	private _rooms: RuntimeRoomHost | null = null;
	private enabledPlugins: Set<string>;
	private pluginStates: Map<string, string>;
	private readonly activePluginContentActions = new Map<string, number>();
	private readonly pendingPluginAfterHooks = new Map<string, Array<() => Promise<void>>>();
	private readonly activePluginInvocations = new Set<string>();
	/** Timed-out sandbox invocations whose later actions must schedule hooks without another flush. */
	private readonly releasedPluginInvocations = new Set<string>();
	private readonly pluginInvocationCacheInvalidators = new Map<
		string,
		PluginContentCacheInvalidator
	>();
	/** The hook each running sandbox hook invocation was started for, by invocation key. */
	private readonly pluginInvocationHooks = new Map<string, string>();
	private pluginContentCacheInvalidator?: PluginContentCacheInvalidator;

	/**
	 * Isolate-lifetime guard so FTS indexes are verified at most once per
	 * worker rather than on every admin request. See ensureSearchHealthy().
	 * Uses the poison-immune single-flight cache (never a shared awaitable
	 * promise) so a cancelled first caller can't wedge later ones.
	 */
	private readonly _searchHealthCache = createSingleFlightCache<void>();

	/** Current hook pipeline. Use the `hooks` getter for external access. */
	get hooks(): HookPipeline {
		return this._hooks;
	}

	/** All plugins eligible for the hook pipeline (includes built-in plugins).
	 *  Stored so we can rebuild the pipeline when plugins are enabled/disabled. */
	private allPipelinePlugins: ResolvedPlugin[];
	/**
	 * Plugin IDs whose declared storage indexes have been materialized without
	 * errors. Per-plugin tracking lets retries target only the plugins that
	 * failed a previous synchronization, and it keeps newly-installed plugins
	 * from being treated as ready before their own indexes exist.
	 */
	private storageIndexesReady = new Set<string>();
	private readonly pluginStateLock = createInitLock();
	private appliedPluginGeneration = -1n;
	private pluginStateSnapshot?: PluginStateSnapshot;
	private installedPluginSandboxAvailable: boolean;
	// Cache changes can outlive a cancelled or superseded pipeline rebuild.
	private pluginPipelineDirty = false;
	private readonly pluginRefreshFailures = new Map<
		string,
		{ stateKey: string; retryAt: number; error: unknown }
	>();
	private readonly storageIndexSyncStates = new Map<
		string,
		{
			lock: InitLock;
			needsReconciliation: boolean;
			pendingDrops: number;
			lastFailure?: { declaration: object };
		}
	>();
	/** Factory options for the hook pipeline context factory */
	private pipelineFactoryOptions: {
		db: Kysely<Database>;
		getDb?: () => Kysely<Database>;
		beforeContentWrite?: ContentWriteGuard;
		contentCreate?: PluginContentCreateCallback;
		contentActions?: ContentActionCallbacks;
		now?: () => Date;
		storage?: Storage;
		commentModerate?: (
			pluginId: string,
			id: string,
			status: PluginCommentStatus,
			expectedStatus: PluginCommentStatus,
		) => Promise<PluginComment>;
		siteInfo?: {
			siteName?: string;
			siteUrl?: string;
			locale?: string;
			trailingSlash?: "always" | "never" | "ignore";
		};
	};
	/** Dependencies needed for exclusive hook resolution */
	private runtimeDeps: RuntimeDependencies;
	/** Mutable ref for the cron invokeCronHook closure to read the current pipeline */
	private pipelineRef!: { current: HookPipeline };
	private readonly noteSchedulerReadOnly: (readOnly: boolean) => void;
	private readonly readOnlyUninstalledPlugins: ReadonlySet<string>;
	private readonly commentModerationInProgress = new Set<string>();

	/**
	 * Get the database instance for the current request.
	 *
	 * Checks the ALS-based request context first — middleware sets a
	 * per-request Kysely instance there for D1 read replica sessions
	 * or DO preview databases. Falls back to the singleton instance.
	 */
	get db(): Kysely<Database> {
		const ctx = getRequestContext();
		if (ctx?.db) {
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- db in context is set by middleware with correct type
			return ctx.db as Kysely<Database>;
		}
		return this._db;
	}

	/** Co-editing rooms, or null where co-editing is off or this host can't run rooms. */
	get rooms(): RuntimeRoomHost | null {
		return this._rooms;
	}

	/** Bind the platform cache provider used by plugin actions, including request-less cron hooks. */
	setPluginContentCacheInvalidator(
		invalidateContentCache: PluginContentCacheInvalidator | undefined,
	): void {
		this.pluginContentCacheInvalidator = invalidateContentCache;
	}

	constructor(parts: EmDashRuntimeParts) {
		this.installedPluginSandboxAvailable = parts.installedPluginSandboxAvailable ?? false;
		this.pluginStateSnapshot = parts.pluginStateSnapshot;
		this.appliedPluginGeneration = parts.pluginStateSnapshot?.generation ?? -1n;
		this._db = parts.db;
		this.storage = parts.storage;
		this.configuredPlugins = parts.configuredPlugins;
		this.sandboxedPlugins = parts.sandboxedPlugins;
		this.sandboxedPluginEntries = parts.sandboxedPluginEntries;
		this._hooks = parts.hooks;
		this.enabledPlugins = parts.enabledPlugins;
		this.pluginStates = parts.pluginStates;
		this.config = parts.config;
		this.mediaProviders = parts.mediaProviders;
		this.mediaProviderEntries = parts.mediaProviderEntries;
		this.cronExecutor = parts.cronExecutor;
		this.cronScheduler = parts.cronScheduler;
		this.email = parts.emailPipeline;
		this.allPipelinePlugins = parts.allPipelinePlugins;
		this.pipelineFactoryOptions = parts.pipelineFactoryOptions;
		this.runtimeDeps = parts.runtimeDeps;
		this.pipelineRef = parts.pipelineRef;
		this.noteSchedulerReadOnly = parts.noteSchedulerReadOnly ?? createSchedulerReadOnlyLog();
		this.readOnlyUninstalledPlugins = parts.readOnlyUninstalledPlugins ?? new Set();
	}

	/**
	 * Get the sandbox runner instance (for marketplace install/update)
	 */
	getSandboxRunner(): SandboxRunner | null {
		return sandboxRunner;
	}

	/**
	 * Whether the sandbox bypass mode (sandbox: false) is active.
	 * Marketplace install/update handlers use this to skip the
	 * SANDBOX_NOT_AVAILABLE gate, since the bypass path loads
	 * marketplace plugins in-process via syncMarketplacePlugins().
	 */
	isSandboxBypassed(): boolean {
		return this.runtimeDeps.sandboxBypassed === true;
	}

	/**
	 * Publish any content whose scheduled time has passed.
	 * Returns the items promoted so callers can invalidate their cache tags.
	 */
	async publishScheduled(): Promise<PublishedRef[]> {
		const { published } = await this.publishScheduledWithFence();
		return published;
	}

	/**
	 * @param fence The site write fence, when the caller has just read it;
	 *   read here otherwise.
	 */
	private async publishScheduledWithFence(
		onPublished?: (refs: PublishedRef[]) => Promise<void>,
		upcomingUntil?: Date,
		currentTime: Date = this.runtimeDeps.now?.() ?? new Date(),
		fence?: SiteWriteFenceStatus,
	): Promise<ScheduledSweepResult> {
		const status = fence ?? (await readSiteWriteFence(this.db));
		if (status.error) throw new SiteWriteBlockedError(status.error);
		const invalidate = this.pluginContentCacheInvalidator;
		const result = await sweepScheduledContent(this.db, {
			publish: (collection, id, options) =>
				this.handleContentPublish(collection, id, {
					...options,
					origin: { source: "scheduler" },
				}),
			onPublished:
				onPublished ??
				(invalidate
					? (refs) =>
							invalidate([...new Set(refs.flatMap(({ collection, id }) => [collection, id]))])
					: undefined),
			currentTime,
			upcomingUntil,
		});
		if (result.published.length > 0 && status.exportRunning) await recordSiteWrite(this.db);
		return result;
	}

	/**
	 * Waits for each upcoming scheduled time up to `until` and sweeps again at
	 * that moment, so content goes live on time even when the next platform
	 * tick starts late. The sweep's fence re-checks every item, so a concurrent
	 * tick racing for the same item publishes it once.
	 */
	private async publishAtScheduledTimes(
		first: Date,
		until: Date,
		onPublished?: (refs: PublishedRef[]) => Promise<void>,
	): Promise<PublishedRef[]> {
		const now = () => this.runtimeDeps.now?.() ?? new Date();
		const sleep =
			this.runtimeDeps.sleep ??
			((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
		const published: PublishedRef[] = [];
		let next: Date | null = first;
		while (next) {
			// A timer can fire slightly early, so re-check the clock before sweeping.
			let currentTime = now();
			for (let attempt = 0; currentTime < next && attempt < 3; attempt++) {
				await sleep(next.getTime() - currentTime.getTime());
				currentTime = now();
			}
			if (currentTime < next) break;
			const fence = await readSiteWriteFence(this.db);
			if (fence.readOnly) {
				this.noteSchedulerReadOnly(true);
				break;
			}
			const result = await this.publishScheduledWithFence(onPublished, until, currentTime, fence);
			published.push(...result.published);
			// A `scheduled_at` stored in a non-canonical format can sort after the
			// current time while parsing to a time at or before it.
			if (result.nextScheduledAt && result.nextScheduledAt <= currentTime) break;
			next = result.nextScheduledAt;
		}
		return published;
	}

	/**
	 * Run the scheduled-maintenance batch: cron tasks, scheduled publishing,
	 * and hourly system cleanup. For request-less drivers — the Cloudflare
	 * `scheduled()` handler invokes this from a Cron Trigger. (On Node the
	 * timer-based scheduler drives the same work itself.)
	 *
	 * Full cleanup runs only on the top of the hour so per-minute work stays
	 * proportional to what is due; the heartbeat and scheduled publish sweep
	 * still run every tick.
	 *
	 * Each step is independent and non-fatal. Returns the content promoted
	 * by the publishing sweep so the caller can purge edge-cache tags.
	 *
	 * `onPublished` (optional) is awaited after each collection's batch so a
	 * request-less driver can invalidate edge-cache tags incrementally rather
	 * than only after the whole sweep — bounding stale-cache exposure if the
	 * runtime is killed mid-sweep.
	 */
	async runScheduledTasks(
		options: ScheduledTasksOptions = {},
	): Promise<{ published: PublishedRef[] }> {
		const { published } = await this.runScheduledTasksWithStats(options);
		return { published };
	}

	async runScheduledTasksWithStats(
		options: ScheduledTasksOptions = {},
	): Promise<{ processed: number; published: PublishedRef[] }> {
		if (options.invalidateContentCache) {
			this.pluginContentCacheInvalidator = options.invalidateContentCache;
		}

		// Try to materialize plugin-declared indexes before any scheduled plugin
		// work runs. A partial result leaves failed plugins unmarked so the next
		// tick retries them.
		try {
			await this.ensureStorageIndexesSynced();
		} catch (error) {
			console.error("[plugins] Storage index sync failed:", error);
		}

		const currentTime = this.runtimeDeps.now?.() ?? new Date();
		const requestedWindowMs = options.publishUpcomingWithinMs ?? 0;
		const upcomingWindowMs = Number.isFinite(requestedWindowMs) ? requestedWindowMs : 0;
		const upcomingUntil =
			upcomingWindowMs > 0 ? new Date(currentTime.getTime() + upcomingWindowMs) : undefined;

		// Plugin cron runs alongside maintenance, as it does on the Node scheduler,
		// so a slow task cannot hold up a scheduled publication.
		const [processed, { published }] = await Promise.all([
			this.runCronTick(),
			this.runScheduledMaintenanceTick(
				{ onPublished: options.onPublished, upcomingUntil },
				currentTime,
			),
		]);

		return { processed, published };
	}

	private async runCronTick(): Promise<number> {
		if (!this.cronExecutor) return 0;
		let processed = 0;
		try {
			processed = await this.cronExecutor.tick();
		} catch (error) {
			console.error("[cron] Tick failed:", error);
		}
		try {
			await this.cronExecutor.recoverStaleLocks();
		} catch (error) {
			console.error("[cron] Stale lock recovery failed:", error);
		}
		return processed;
	}

	/**
	 * Time-gated maintenance pass shared by Cloudflare `scheduled()` and the
	 * Node timer scheduler. Scheduled publishing and the heartbeat check run every
	 * tick; the heavier bookkeeping cleanups run only on the top of the hour so
	 * per-minute work stays proportional to what is actually due. This keeps the
	 * cold-start CPU budget on Workers Free from being consumed by cleanup
	 * queries on every quiet-hours tick.
	 */
	private async runScheduledMaintenanceTick(
		options: {
			onPublished?: (refs: PublishedRef[]) => Promise<void>;
			upcomingUntil?: Date;
		},
		currentTime: Date,
	): Promise<{ published: PublishedRef[] }> {
		const fence = await readSiteWriteFence(this.db);
		const { readOnly } = fence;
		if (fence.error?.code !== "TRANSFER_FENCE_CHECK_FAILED") {
			this.noteSchedulerReadOnly(readOnly !== null);
		}
		let sweep: ScheduledSweepResult = { published: [], nextScheduledAt: null };
		if (!readOnly) {
			try {
				sweep = await this.publishScheduledWithFence(
					options.onPublished,
					options.upcomingUntil,
					currentTime,
					fence,
				);
			} catch (error) {
				console.error("[scheduled-publish] Sweep failed:", error);
			}
		}

		// Runs alongside the maintenance below so slow cleanup or backups cannot
		// delay content scheduled within the window.
		const upcoming =
			options.upcomingUntil && sweep.nextScheduledAt
				? this.publishAtScheduledTimes(
						sweep.nextScheduledAt,
						options.upcomingUntil,
						options.onPublished,
					).catch((error: unknown) => {
						console.error("[scheduled-publish] Upcoming publication failed:", error);
						return [];
					})
				: undefined;

		await this.runSystemCleanupIfDue(currentTime, readOnly !== null);

		// Retry any plugin storage-index sync that did not complete earlier in
		// this tick or in a previous tick.
		try {
			await this.ensureStorageIndexesSynced();
		} catch (error) {
			console.error("[plugins] Storage index sync failed:", error);
		}

		// Never throws; no-op unless scheduled backups are enabled and due.
		await maybeRunScheduledBackup(this.db, this.storage ?? undefined, readOnly);
		await recordSchedulerHeartbeatSafely(this.db, currentTime);

		const published = [...sweep.published];
		if (upcoming) published.push(...(await upcoming));
		return { published };
	}

	private lastSystemCleanupAt: Date | null = null;

	private shouldRunSystemCleanup(currentTime: Date): boolean {
		return shouldRunSystemCleanupNow(currentTime, this.lastSystemCleanupAt);
	}

	private async runSystemCleanupIfDue(currentTime: Date, readOnly: boolean): Promise<void> {
		if (!this.shouldRunSystemCleanup(currentTime)) return;
		this.lastSystemCleanupAt = currentTime;
		try {
			await runSystemCleanup(
				this.db,
				this.storage ?? undefined,
				this.pluginContentCacheInvalidator,
				{ readOnly },
			);
		} catch (error) {
			console.error("[cleanup] System cleanup failed:", error);
		}
		if (this._rooms) {
			try {
				await this._rooms.expireIdle();
			} catch (error) {
				console.error("[co-editing] Hourly room drop failed:", error);
			}
		}
	}

	/**
	 * Build the deduplicated set of plugins that may declare storage indexes.
	 * Includes configured/trusted plugins, adapted sandboxed plugins, and cached
	 * marketplace/registry manifests for plugins that may not have been loaded
	 * into the pipeline yet.
	 */
	private getStorageIndexPlugins(): Map<
		string,
		{
			id: string;
			storage?: Record<
				string,
				{ indexes: Array<string | string[]>; uniqueIndexes?: Array<string | string[]> }
			>;
		}
	> {
		const map = new Map<
			string,
			{
				id: string;
				storage?: Record<
					string,
					{ indexes: Array<string | string[]>; uniqueIndexes?: Array<string | string[]> }
				>;
			}
		>();
		for (const plugin of this.allPipelinePlugins) {
			map.set(plugin.id, plugin);
		}
		for (const manifest of marketplaceManifestCache.values()) {
			if (!map.has(manifest.id)) {
				map.set(manifest.id, manifest);
			}
		}
		return map;
	}

	private async runStorageIndexSync(
		pluginId: string,
		isCurrentClaim: () => boolean,
		syncState: { needsReconciliation: boolean; pendingDrops: number },
		readRegistry?: () => Promise<StorageIndexRegistryRow[]>,
	): Promise<StorageIndexSyncResult> {
		const candidates = [...this.getStorageIndexPlugins().values()].filter(
			(plugin) => !this.storageIndexesReady.has(plugin.id) && plugin.id === pluginId,
		);
		const errors: StorageIndexSyncResult["errors"] = [];
		// Reclamation cannot cancel an issued statement, but must stop an old pass
		// from issuing more DDL or registry writes after its replacement takes over.
		const db = this.db.withPlugin({
			transformQuery: ({ node }) => {
				if (!isCurrentClaim()) {
					// An already-issued DROP may finish after the replacement's pass.
					syncState.needsReconciliation = true;
					this.storageIndexesReady.delete(pluginId);
					throw new Error("Storage index synchronization superseded");
				}
				return node;
			},
			transformResult: async ({ result }) => result,
		});

		for (const plugin of candidates) {
			try {
				const stored = readRegistry
					? (await readRegistry()).filter((row) => row.plugin_id === plugin.id)
					: await db
							.selectFrom("_plugin_indexes")
							.select(["collection", "index_name"])
							.where("plugin_id", "=", plugin.id)
							.execute();
				// A reclaimed owner must not resume DDL after its replacement has synchronized.
				if (!isCurrentClaim()) continue;
				const storage = { ...plugin.storage };
				const expected = new Map<string, Set<string>>();
				for (const [collection, config] of Object.entries(storage)) {
					expected.set(
						collection,
						new Set(
							getStorageIndexDefinitions(config.indexes, config).map((entry) =>
								generateIndexName(plugin.id, collection, entry.fields, {
									unique: entry.unique,
								}),
							),
						),
					);
				}
				let hasExtra = false;
				for (const row of stored) {
					if (!expected.get(row.collection)?.delete(row.index_name)) hasExtra = true;
					// Removed collections still need their old indexes dropped.
					if (!Object.hasOwn(storage, row.collection)) storage[row.collection] = { indexes: [] };
				}
				const hasMissing = [...expected.values()].some((names) => names.size > 0);
				if (syncState.needsReconciliation || hasExtra || hasMissing) {
					// A cancelled DROP can leave its registry row behind. Until a full
					// pass finishes, registry names alone cannot establish readiness.
					syncState.needsReconciliation = true;
					const result = await syncDeclaredStorageIndexes(db, [{ id: plugin.id, storage }], {
						trackDrop: async (drop) => {
							syncState.pendingDrops++;
							try {
								return await drop();
							} finally {
								syncState.pendingDrops--;
							}
						},
					});
					errors.push(...result.errors);
					if (!result.ok) continue;
					if (isCurrentClaim()) syncState.needsReconciliation = false;
				}

				// A version change can invalidate a pass while its database work is in flight.
				if (
					isCurrentClaim() &&
					syncState.pendingDrops === 0 &&
					this.getStorageIndexPlugins().get(plugin.id) === plugin
				) {
					this.storageIndexesReady.add(plugin.id);
				}
			} catch (error) {
				console.error(`[plugins] Failed to check storage indexes for ${plugin.id}:`, error);
				errors.push({
					pluginId: plugin.id,
					collection: "(sync)",
					index: "(sync)",
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}

		return { ok: errors.length === 0, errors };
	}

	private invalidateStorageIndexReadiness(pluginId: string): void {
		// Preserve the lock so a version change alone cannot start overlapping DDL.
		this.storageIndexesReady.delete(pluginId);
	}

	/**
	 * Ensure declared storage indexes are ready before state-changing plugin
	 * work runs. Returns `true` only when the requested plugin (or all plugins,
	 * when no ID is given) has been successfully synchronized. Uses a single
	 * reclaimable lock per plugin. Waiters poll readiness rather than awaiting
	 * another request's promise, which can be stranded by cancellation on Workers.
	 */
	async ensureStorageIndexesSynced(pluginId?: string): Promise<boolean> {
		if (pluginId) return this.ensurePluginStorageIndexesSynced(pluginId);

		// Keep the snapshot local to this pass so later retries and version
		// changes cannot reuse its registry rows.
		let registry: Promise<StorageIndexRegistryRow[]> | undefined;
		const readRegistry = () =>
			(registry ??= this.db
				.selectFrom("_plugin_indexes")
				.select(["plugin_id", "collection", "index_name"])
				.execute());
		const results = await Promise.all(
			Array.from(this.getStorageIndexPlugins().keys(), (id) =>
				this.ensurePluginStorageIndexesSynced(id, readRegistry),
			),
		);
		return results.every(Boolean);
	}

	private async ensurePluginStorageIndexesSynced(
		pluginId: string,
		readRegistry?: () => Promise<StorageIndexRegistryRow[]>,
	): Promise<boolean> {
		if (this.storageIndexesReady.has(pluginId)) return true;

		const declaration = this.getStorageIndexPlugins().get(pluginId);
		if (!declaration) return false;
		let state = this.storageIndexSyncStates.get(pluginId);
		if (!state) {
			state = { lock: createInitLock(), needsReconciliation: false, pendingDrops: 0 };
			this.storageIndexSyncStates.set(pluginId, state);
		}
		const syncState = state;
		const failureAtCall = syncState.lastFailure;
		const isReady = () =>
			this.getStorageIndexPlugins().get(pluginId) === declaration &&
			this.storageIndexesReady.has(pluginId);

		try {
			return await initWithLock(
				syncState.lock,
				() => {
					if (this.getStorageIndexPlugins().get(pluginId) !== declaration) return false;
					if (isReady()) return true;
					// Share a failed attempt with existing waiters, but let later calls retry.
					if (
						syncState.lastFailure !== failureAtCall &&
						syncState.lastFailure?.declaration === declaration
					)
						return false;
					return null;
				},
				async (isCurrentClaim) => {
					// An issued DROP can still execute even if its request never resumes.
					// Reclaiming the JS lock cannot fence that database-side operation.
					if (syncState.pendingDrops > 0) return false;
					await this.runStorageIndexSync(pluginId, isCurrentClaim, syncState, readRegistry);
					const ready = isReady();
					if (isCurrentClaim() && !ready) syncState.lastFailure = { declaration };
					return ready;
				},
				{ anchor: (promise) => after(() => promise) },
			);
		} catch (error) {
			console.error(`[plugins] Storage index sync failed for ${pluginId}:`, error);
			return false;
		}
	}

	/**
	 * Stop the cron scheduler gracefully.
	 * Call during worker shutdown or hot-reload.
	 */
	async stopCron(): Promise<void> {
		if (this.cronScheduler) {
			await this.cronScheduler.stop();
		}
	}

	/** Stop background work and discard loaded sandbox isolates. */
	async shutdown(): Promise<void> {
		await this._rooms?.shutdown();
		await this.stopCron();
		sandboxRunner?.setCommentModerate?.(null);
		await sandboxRunner?.terminateAll();
		sandboxRunner = null;
		sandboxedPluginCache.clear();
		sandboxedManifestCache.clear();
		sandboxedRouteMetaCache.clear();
		marketplaceManifestCache.clear();
		marketplacePluginKeys.clear();
		registryPluginKeys.clear();
	}

	/**
	 * Update in-memory plugin status and rebuild the hook pipeline.
	 *
	 * Rebuilding the pipeline ensures disabled plugins' hooks stop firing
	 * and re-enabled plugins' hooks start firing again without a restart.
	 * Exclusive hook selections are re-resolved after each rebuild.
	 */
	async setPluginStatus(
		pluginId: string,
		status: "active" | "inactive",
		generation?: bigint,
	): Promise<void> {
		const repo = new PluginStateRepository(this.db);
		await this.withPluginStateLock(async (isCurrentClaim) => {
			const previousPlugin = this.allPipelinePlugins.find((plugin) => plugin.id === pluginId);
			const deactivation =
				status === "inactive" && this.isPluginEnabled(pluginId) && previousPlugin
					? { plugin: previousPlugin, pipeline: this._hooks }
					: undefined;
			try {
				let snapshot: PluginStateSnapshot | undefined;
				if (generation !== undefined) {
					snapshot = await repo.getSnapshot();
					if (!isCurrentClaim()) return;
					if (
						this.pluginStateSnapshot &&
						this.pluginStateSnapshot.generation > snapshot.generation
					) {
						snapshot = this.pluginStateSnapshot;
					}
					if (snapshot.generation < generation)
						throw new Error("Plugin snapshot precedes the committed mutation");
					if (snapshot.states.find((state) => state.pluginId === pluginId)?.status !== status) {
						await this.applyPluginStateSnapshot(snapshot, isCurrentClaim, pluginId);
						return;
					}
				}
				await this.updatePluginStatus(pluginId, status, isCurrentClaim, snapshot, deactivation);
				if (isCurrentClaim() && snapshot)
					await this.applyPluginStateSnapshot(snapshot, isCurrentClaim, pluginId);
			} catch (error) {
				if (isCurrentClaim()) throw error;
				// Activation callers roll back on errors; a superseded owner must not undo newer state.
			}
		});
	}

	private async updatePluginStatus(
		pluginId: string,
		status: "active" | "inactive",
		isCurrentClaim: () => boolean,
		snapshot?: PluginStateSnapshot,
		deactivation?: { plugin: ResolvedPlugin; pipeline: HookPipeline },
	): Promise<void> {
		this.pluginStates.set(pluginId, status);
		this.pluginPipelineDirty = true;
		if (status === "active") {
			try {
				await this.pluginForStatusLifecycle(pluginId, isCurrentClaim, snapshot);
				if (!isCurrentClaim()) return;
				this.setSandboxedPluginActive(pluginId, true);
				this.enabledPlugins.add(pluginId);
				await this.finishPluginPipeline(isCurrentClaim);
				if (!isCurrentClaim()) return;
				const results = await this._hooks.runPluginActivate(pluginId);
				if (!isCurrentClaim()) return;
				const failure = results.find((result) => !result.success);
				if (failure) throw failure.error ?? new Error("Plugin activation failed");
			} catch (error) {
				if (!isCurrentClaim()) return;
				this.pluginStates.set(pluginId, "inactive");
				this.setSandboxedPluginActive(pluginId, false);
				this.enabledPlugins.delete(pluginId);
				this.pluginPipelineDirty = true;
				await this.finishPluginPipeline(isCurrentClaim);
				throw error;
			}
		} else {
			try {
				const plugin = await this.pluginForStatusLifecycle(
					pluginId,
					isCurrentClaim,
					snapshot,
					false,
				);
				if (!isCurrentClaim()) return;
				// Snapshot reconciliation may already have disabled this isolate; cleanup still needs its capabilities.
				this.setSandboxedPluginActive(pluginId, true);
				const pipeline =
					deactivation && deactivation.plugin === plugin
						? deactivation.pipeline
						: plugin
							? this.statusLifecyclePipeline(plugin)
							: this._hooks;
				await pipeline.runPluginDeactivate(pluginId);
			} finally {
				if (isCurrentClaim()) {
					this.setSandboxedPluginActive(pluginId, false);
					this.enabledPlugins.delete(pluginId);
					for (const key of [...registryPluginKeys, ...marketplacePluginKeys]) {
						if (key.slice(0, key.lastIndexOf(":")) === pluginId) {
							await this.discardRuntimePlugin(key, isCurrentClaim);
						}
					}
					await this.finishPluginPipeline(isCurrentClaim);
				}
			}
		}
	}

	private async pluginForStatusLifecycle(
		pluginId: string,
		isCurrentClaim: () => boolean,
		snapshot = this.pluginStateSnapshot,
		required = true,
	): Promise<ResolvedPlugin | undefined> {
		const state = snapshot?.states.find((item) => item.pluginId === pluginId);
		const matches = (plugin: ResolvedPlugin) =>
			plugin.id === pluginId &&
			(!state ||
				!this.isRuntimePluginState(state) ||
				plugin.version === this.runtimePluginVersion(state));
		let plugin = this.allPipelinePlugins.find(matches);
		if (!plugin && snapshot && state && this.isRuntimePluginState(state)) {
			if (this.runtimeDeps.sandboxBypassed) {
				if (!required && state.source === "marketplace" && this.storage) {
					try {
						const bundle = await loadBundleFromR2(
							this.storage,
							pluginId,
							this.runtimePluginVersion(state),
						);
						if (!isCurrentClaim()) return;
						if (bundle) {
							const restored = await this.adaptBypassedRuntimePlugin(bundle);
							if (isCurrentClaim()) return restored;
						}
					} catch (error) {
						console.warn(`EmDash: Bypassed teardown unavailable for ${pluginId}:`, error);
					}
				}
				return;
			}
			if (!this.installedPluginSandboxAvailable || !this.storage || !sandboxRunner) return;
			await this.retryRuntimePlugins(snapshot, isCurrentClaim, pluginId, true);
			if (!isCurrentClaim()) return;
			plugin = this.allPipelinePlugins.find(matches);
			if (!plugin) {
				const error =
					this.pluginRefreshFailures.get(pluginId)?.error ??
					new Error("Plugin lifecycle is unavailable");
				if (required) throw error;
				console.warn(`EmDash: Skipping unavailable deactivation cleanup for ${pluginId}:`, error);
			}
		}
		return plugin;
	}

	private statusLifecyclePipeline(plugin: ResolvedPlugin): HookPipeline {
		const pipeline = createHookPipeline([plugin], this.pipelineFactoryOptions);
		pipeline.setContextFactory({
			emailPipeline: this.email ?? undefined,
			cronReschedule: () => this.cronScheduler?.reschedule(),
		});
		return pipeline;
	}

	private setSandboxedPluginActive(pluginId: string, active: boolean): void {
		for (const [key, plugin] of this.sandboxedPlugins) {
			if (key.slice(0, key.lastIndexOf(":")) === pluginId) {
				plugin.setActive?.(active);
			}
		}
	}

	async handlePluginEnable(pluginId: string) {
		return enableRuntimePlugin(this, pluginId);
	}

	async handlePluginDisable(pluginId: string) {
		return disableRuntimePlugin(this, pluginId);
	}

	/** Run teardown before bundle deletion, including plugins already disabled in this isolate. */
	async runPluginUninstallLifecycle(pluginId: string, deleteData: boolean): Promise<void> {
		try {
			await this.withPluginStateLock(async (isCurrentClaim) => {
				let warned = false;
				const current = () => {
					const held = isCurrentClaim();
					if (!held && !warned) {
						warned = true;
						console.warn(
							`EmDash: Uninstall cleanup for ${pluginId} was superseded; remaining cleanup was skipped`,
						);
					}
					return held;
				};
				let snapshot = await new PluginStateRepository(this.db).getSnapshot();
				if (!current()) return;
				if (this.pluginStateSnapshot && this.pluginStateSnapshot.generation > snapshot.generation) {
					snapshot = this.pluginStateSnapshot;
				}
				await this.applyPluginStateSnapshot(snapshot, current, pluginId);
				if (!current()) return;
				const active =
					snapshot.states.find((state) => state.pluginId === pluginId)?.status === "active";
				try {
					const plugin = await this.pluginForStatusLifecycle(pluginId, current, snapshot, false);
					if (!current()) return;
					const pipeline = plugin ? this.statusLifecyclePipeline(plugin) : this._hooks;
					this.setSandboxedPluginActive(pluginId, true);
					if (active) {
						try {
							await pipeline.runPluginDeactivate(pluginId);
						} catch (error) {
							console.error(
								`EmDash: Plugin ${pluginId} deactivate hook failed during uninstall:`,
								error,
							);
						}
					}
					if (!current()) return;
					const results = await pipeline.runPluginUninstall(pluginId, deleteData);
					if (results.length === 0) {
						await this.findSandboxedPlugin(pluginId)?.invokeHook("plugin:uninstall", {
							deleteData,
						});
					}
				} finally {
					if (current()) {
						this.setSandboxedPluginActive(pluginId, active);
						if (!active) {
							for (const key of [...registryPluginKeys, ...marketplacePluginKeys]) {
								if (key.slice(0, key.lastIndexOf(":")) === pluginId)
									await this.discardRuntimePlugin(key, current);
							}
						}
						await this.finishPluginPipeline(current);
					}
				}
			});
		} catch (error) {
			console.error(`EmDash: Plugin ${pluginId} uninstall hook failed:`, error);
		}
	}

	async runPluginInstallLifecycle(pluginId: string): Promise<void> {
		await this._hooks.runPluginInstall(pluginId);
		await this._hooks.runPluginActivate(pluginId);
	}

	async runPluginActivateLifecycle(pluginId: string): Promise<void> {
		await this._hooks.runPluginActivate(pluginId);
	}

	/**
	 * Run install → activate once for each loaded plugin registered in the
	 * integration config that has no `_plugin_state` row.
	 *
	 * Only the isolate whose insert creates the row runs the hooks. A plugin
	 * whose own hooks fail is recorded as inactive rather than retried on later
	 * boots; re-enabling it from the admin runs `plugin:activate`. Sandbox
	 * unavailability leaves no state so the next boot can retry.
	 */
	private async installUnrecordedConfigPlugins(
		configPlugins: ResolvedPlugin[],
		recordedStates: ReadonlyMap<string, string>,
	): Promise<void> {
		const stateRepo = new PluginStateRepository(this.db);
		const failed: ResolvedPlugin[] = [];
		let sandboxReadinessFailed = false;
		let sandboxReadiness: Promise<void> | undefined;
		const recordFailure = async (
			plugin: ResolvedPlugin,
			hook: string,
			error: Error | undefined,
		) => {
			if (
				this.sandboxedPlugins.has(`${plugin.id}:${plugin.version}`) &&
				(error?.name === "SandboxUnavailableError" ||
					(error instanceof HookTimeoutError && sandboxRunner && !sandboxRunner.isHealthy()))
			) {
				sandboxReadiness = undefined;
				await stateRepo.delete(plugin.id, {
					version: plugin.version,
					source: "config",
					status: "active",
				});
				this.pluginStates.delete(plugin.id);
				console.warn(
					`EmDash: Sandbox unavailable for config plugin "${plugin.id}"; retrying on next boot:`,
					error,
				);
				return;
			}
			console.error(
				`EmDash: ${hook} failed for config plugin "${plugin.id}"; disabling it:`,
				error,
			);
			failed.push(plugin);
		};

		for (const plugin of configPlugins) {
			if (recordedStates.has(plugin.id)) continue;

			try {
				if (
					this.sandboxedPlugins.has(`${plugin.id}:${plugin.version}`) &&
					(plugin.hooks["plugin:install"] || plugin.hooks["plugin:activate"])
				) {
					if (sandboxReadinessFailed) continue;
					try {
						// Readiness has its own deadline, not the hook's execution budget.
						await (sandboxReadiness ??=
							sandboxRunner?.ensureRunning?.({ waitForPendingRestart: true }) ?? Promise.resolve());
						if (sandboxRunner && !sandboxRunner.isHealthy()) {
							throw new SandboxUnavailableError(
								plugin.id,
								sandboxRunner.unavailableReason?.() ?? "not ready",
							);
						}
					} catch (error) {
						sandboxReadinessFailed = true;
						console.warn(
							`EmDash: Sandbox not ready for config plugin "${plugin.id}"; retrying on next boot:`,
							error,
						);
						continue;
					}
				}
				if (!(await stateRepo.createActiveIfAbsent(plugin.id, plugin.version, "config"))) continue;
				this.pluginStates.set(plugin.id, "active");

				const install = await this._hooks.runPluginInstall(plugin.id);
				const installFailure = install.find((result) => !result.success);
				if (installFailure) {
					await recordFailure(plugin, "plugin:install", installFailure.error);
					continue;
				}

				if (
					this.sandboxedPlugins.has(`${plugin.id}:${plugin.version}`) &&
					plugin.hooks["plugin:activate"] &&
					sandboxRunner &&
					!sandboxRunner.isHealthy()
				) {
					await recordFailure(
						plugin,
						"plugin:activate",
						new SandboxUnavailableError(
							plugin.id,
							sandboxRunner.unavailableReason?.() ?? "not ready",
						),
					);
					continue;
				}
				const activate = await this._hooks.runPluginActivate(plugin.id);
				const activateFailure = activate.find((result) => !result.success);
				if (activateFailure) {
					await recordFailure(plugin, "plugin:activate", activateFailure.error);
				}
			} catch (error) {
				console.error(`EmDash: Config plugin "${plugin.id}" install/activate failed:`, error);
			}
		}

		if (failed.length === 0) return;
		for (const plugin of failed) {
			try {
				await stateRepo.disable(plugin.id, plugin.version);
				await setCronTasksEnabled(this.db, plugin.id, false);
			} catch (error) {
				console.error(`EmDash: Failed to record config plugin "${plugin.id}" as disabled:`, error);
			}
			this.pluginStates.set(plugin.id, "inactive");
			this.setSandboxedPluginActive(plugin.id, false);
			this.enabledPlugins.delete(plugin.id);
		}
		await this.rebuildHookPipeline();
	}

	/**
	 * Rebuild the hook pipeline from the current set of enabled plugins.
	 *
	 * Filters `allPipelinePlugins` to only those in `enabledPlugins`,
	 * creates a fresh HookPipeline, re-resolves exclusive hook selections,
	 * and re-wires the context factory so existing references (cron
	 * callbacks, email pipeline) use the new pipeline.
	 */
	private async rebuildHookPipeline(isCurrentClaim: () => boolean = () => true): Promise<void> {
		const enabledList = this.allPipelinePlugins.filter((p) => this.enabledPlugins.has(p.id));
		const newPipeline = createHookPipeline(enabledList, this.pipelineFactoryOptions);

		// Re-resolve exclusive hooks against the new pipeline
		await EmDashRuntime.resolveExclusiveHooks(newPipeline, this.db, this.runtimeDeps);
		if (!isCurrentClaim()) return;

		// Carry over context factory options from the old pipeline so that
		// email, cron reschedule, and other wired-in options are preserved.
		// The old pipeline's contextFactoryOptions were built up incrementally
		// via setContextFactory calls during create(). We replay them here.
		if (this.email) {
			// db/getDb are already wired by createHookPipeline above (they live in
			// pipelineFactoryOptions), so the merge only adds emailPipeline.
			newPipeline.setContextFactory({ emailPipeline: this.email });
		}
		newPipeline.setContextFactory({
			// Plugin schedules remain database-backed when no in-process scheduler
			// exists; an external trigger is responsible for invoking due tasks.
			cronReschedule: () => this.cronScheduler?.reschedule(),
		});

		// Update the email pipeline to use the new hook pipeline
		if (this.email) {
			this.email.setPipeline(newPipeline);
		}

		// Update the mutable ref so the cron closure dispatches through
		// the new pipeline without needing to reconstruct the CronExecutor.
		this.pipelineRef.current = newPipeline;

		this._hooks = newPipeline;
	}

	/** Reconcile locally committed marketplace mutations through the shared state lock. */
	async syncMarketplacePlugins(): Promise<void> {
		if (!this.config.marketplace) return;
		await this.syncPluginState();
	}

	/** Reconcile locally committed registry mutations through the shared state lock. */
	async syncRegistryPlugins(): Promise<void> {
		if (!getRegistryConfigInput(this.config.registry)) return;
		await this.syncPluginState();
	}

	private withPluginStateLock<T>(run: (isCurrentClaim: () => boolean) => Promise<T>): Promise<T> {
		return initWithLock(this.pluginStateLock, () => null, run, {
			anchor: (promise) => after(() => promise),
		});
	}

	private async syncPluginState(): Promise<void> {
		const repo = new PluginStateRepository(this.db);
		const writtenGeneration = repo.getLastWrittenGeneration();
		if (!this.runtimeDeps.sandboxBypassed && sandboxRunner) {
			this.installedPluginSandboxAvailable = sandboxRunner.isAvailable();
		}
		try {
			await this.withPluginStateLock(async (isCurrentClaim) => {
				const snapshot = await repo.getSnapshot();
				if (!isCurrentClaim()) return;
				if (writtenGeneration !== undefined && snapshot.generation < writtenGeneration) {
					throw new Error("Plugin snapshot precedes the committed mutation");
				}
				await this.applyPluginStateSnapshot(snapshot, isCurrentClaim);
				if (!isCurrentClaim()) return;
				if (this.pluginStateSnapshot) {
					await this.retryRuntimePlugins(this.pluginStateSnapshot, isCurrentClaim);
				}
				await this.finishPluginPipeline(isCurrentClaim);
			});
		} catch (error) {
			console.error("EmDash: Failed to synchronize plugin state:", error);
		}
	}

	/** Whether route lookup may need runtime-installed plugin state. Does no I/O. */
	mayNeedInstalledPluginRefresh(pluginId: string): boolean {
		if (this.runtimeDeps.sandboxBypassed || !this.storage || !this.installedPluginSandboxAvailable)
			return false;
		if (!this.config.marketplace && !getRegistryConfigInput(this.config.registry)) return false;
		return !(
			this.sandboxedPluginEntries.some((entry) => entry.id === pluginId) ||
			(this.configuredPlugins.some((plugin) => plugin.id === pluginId) &&
				!marketplaceManifestCache.has(pluginId))
		);
	}

	/** Refresh route state before authentication without polling on ordinary pages. */
	async refreshInstalledPluginRoute(pluginId: string): Promise<void> {
		if (!this.mayNeedInstalledPluginRefresh(pluginId)) return;
		await this.refreshPluginState(pluginId);
	}

	/** Apply newer generation-tagged snapshots; callers choose their freshness boundary. */
	async refreshPluginState(requestedPluginId?: string): Promise<void> {
		const repo = new PluginStateRepository(this.db);
		const generation = await repo.getGeneration();
		const pending = this.pluginStateSnapshot;
		if (
			generation > this.appliedPluginGeneration ||
			(pending && pending.generation > this.appliedPluginGeneration) ||
			this.pluginPipelineDirty ||
			(requestedPluginId
				? this.needsPluginRetry(requestedPluginId)
				: pending?.states.some((state) => this.needsPluginRetry(state.pluginId)))
		) {
			await this.withPluginStateLock(async (isCurrentClaim) => {
				let snapshot = this.pluginStateSnapshot;
				if (!snapshot || generation > snapshot.generation) {
					snapshot = await repo.getSnapshot();
					if (!isCurrentClaim()) return;
					if (snapshot.generation < generation) {
						throw new Error("Plugin snapshot precedes its generation");
					}
				}
				await this.applyPluginStateSnapshot(snapshot, isCurrentClaim, requestedPluginId);
				if (!isCurrentClaim()) return;
				if (this.pluginStateSnapshot) {
					await this.retryRuntimePlugins(
						this.pluginStateSnapshot,
						isCurrentClaim,
						requestedPluginId,
					);
				}
				await this.finishPluginPipeline(isCurrentClaim);
			});
		}
		if (requestedPluginId) {
			const state = this.pluginStateSnapshot?.states.find(
				(item) => item.pluginId === requestedPluginId,
			);
			if (state?.status === "active") {
				const failure = this.pluginRefreshFailures.get(requestedPluginId);
				if (failure?.stateKey === this.pluginStateFingerprint(state)) throw failure.error;
			}
		}
	}

	private pluginStateFingerprint(state: PluginState): string {
		return JSON.stringify([
			state.source,
			state.status,
			state.version,
			state.marketplaceVersion,
			state.installedAt,
			state.activatedAt,
			state.deactivatedAt,
		]);
	}

	private runtimePluginVersion(state: PluginState): string {
		return state.source === "marketplace"
			? (state.marketplaceVersion ?? state.version)
			: state.version;
	}

	private isRuntimePluginState(state: PluginState): boolean {
		return (
			(state.source === "marketplace" && !!this.config.marketplace) ||
			(state.source === "registry" && !!getRegistryConfigInput(this.config.registry))
		);
	}

	private needsPluginRetry(pluginId: string): boolean {
		const state = this.pluginStateSnapshot?.states.find((item) => item.pluginId === pluginId);
		if (!state || state.status !== "active" || !this.isRuntimePluginState(state)) return false;
		const failure = this.pluginRefreshFailures.get(pluginId);
		if (failure?.stateKey === this.pluginStateFingerprint(state) && Date.now() < failure.retryAt)
			return false;
		return !sandboxedPluginCache.has(`${pluginId}:${this.runtimePluginVersion(state)}`);
	}

	private async finishPluginPipeline(isCurrentClaim: () => boolean): Promise<void> {
		if (this.pluginPipelineDirty) {
			await this.rebuildHookPipeline(isCurrentClaim);
			if (!isCurrentClaim()) throw new Error("Plugin synchronization was superseded");
			this.pluginPipelineDirty = false;
		}
	}

	private async applyPluginStateSnapshot(
		snapshot: PluginStateSnapshot,
		isCurrentClaim: () => boolean,
		requestedPluginId?: string,
	): Promise<void> {
		if (!isCurrentClaim()) return;
		if (this.pluginStateSnapshot && snapshot.generation < this.pluginStateSnapshot.generation) {
			snapshot = this.pluginStateSnapshot;
		}
		const states = new Map(snapshot.states.map((state) => [state.pluginId, state]));
		if (snapshot.generation <= this.appliedPluginGeneration) {
			if (!this.runtimeDeps.sandboxBypassed)
				await this.discardInactiveRuntimePlugins(states, isCurrentClaim);
			return;
		}
		this.pluginStateSnapshot = snapshot;
		for (const pluginId of this.pluginStates.keys()) {
			if (states.has(pluginId) || this.readOnlyUninstalledPlugins.has(pluginId)) continue;
			this.pluginStates.delete(pluginId);
			this.pluginRefreshFailures.delete(pluginId);
			const configured =
				this.runtimeDeps.plugins.some((plugin) => plugin.id === pluginId) ||
				this.sandboxedPluginEntries.some((plugin) => plugin.id === pluginId);
			if (this.enabledPlugins.has(pluginId) !== configured) this.pluginPipelineDirty = true;
			if (configured) this.enabledPlugins.add(pluginId);
			else this.enabledPlugins.delete(pluginId);
			this.setSandboxedPluginActive(pluginId, configured);
		}
		for (const state of snapshot.states) {
			const enabled = state.status === "active";
			if (this.enabledPlugins.has(state.pluginId) !== enabled) this.pluginPipelineDirty = true;
			this.pluginStates.set(state.pluginId, state.status);
			if (enabled) this.enabledPlugins.add(state.pluginId);
			else this.enabledPlugins.delete(state.pluginId);
			this.setSandboxedPluginActive(state.pluginId, enabled);
			const failure = this.pluginRefreshFailures.get(state.pluginId);
			if (failure && failure.stateKey !== this.pluginStateFingerprint(state)) {
				this.pluginRefreshFailures.delete(state.pluginId);
			}
		}

		if (this.runtimeDeps.sandboxBypassed) {
			if (this.config.marketplace) {
				await this.syncMarketplacePluginsBypassed(snapshot.states, isCurrentClaim);
			}
		} else {
			await this.discardInactiveRuntimePlugins(states, isCurrentClaim);
			await this.retryRuntimePlugins(snapshot, isCurrentClaim, requestedPluginId);
		}
		await this.finishPluginPipeline(isCurrentClaim);
		if (!isCurrentClaim()) throw new Error("Plugin synchronization was superseded");
		this.appliedPluginGeneration = snapshot.generation;
	}

	private async discardInactiveRuntimePlugins(
		states: ReadonlyMap<string, PluginState>,
		isCurrentClaim: () => boolean,
	): Promise<void> {
		for (const key of [...registryPluginKeys, ...marketplacePluginKeys]) {
			const pluginId = key.slice(0, key.lastIndexOf(":"));
			const desired = states.get(pluginId);
			const source = registryPluginKeys.has(key) ? "registry" : "marketplace";
			if (
				desired?.status === "active" &&
				this.isRuntimePluginState(desired) &&
				desired.source === source
			)
				continue;
			await this.discardRuntimePlugin(key, isCurrentClaim);
		}
	}

	private async discardRuntimePlugin(key: string, isCurrentClaim: () => boolean): Promise<void> {
		const pluginId = key.slice(0, key.lastIndexOf(":"));
		try {
			const instance = sandboxedPluginCache.get(key);
			instance?.setActive?.(false);
			await instance?.terminate();
		} catch (error) {
			console.warn(`EmDash: Failed to terminate sandboxed plugin ${key}:`, error);
		}
		if (!isCurrentClaim()) throw new Error("Plugin synchronization was superseded");
		sandboxedPluginCache.delete(key);
		sandboxedManifestCache.delete(key);
		this.sandboxedPlugins.delete(key);
		registryPluginKeys.delete(key);
		marketplacePluginKeys.delete(key);
		sandboxedRouteMetaCache.delete(pluginId);
		marketplaceManifestCache.delete(pluginId);
		this.removePluginFromLists(pluginId);
		this.pluginPipelineDirty = true;
	}

	private async retryRuntimePlugins(
		snapshot: PluginStateSnapshot,
		isCurrentClaim: () => boolean,
		requestedPluginId?: string,
		includeInactive = false,
	): Promise<void> {
		if (
			this.runtimeDeps.sandboxBypassed ||
			!this.storage ||
			!sandboxRunner ||
			!this.installedPluginSandboxAvailable
		)
			return;
		for (const state of snapshot.states) {
			if (requestedPluginId && state.pluginId !== requestedPluginId) continue;
			if ((!includeInactive && state.status !== "active") || !this.isRuntimePluginState(state))
				continue;
			const pluginId = state.pluginId;
			const version = this.runtimePluginVersion(state);
			const key = `${pluginId}:${version}`;
			if (sandboxedPluginCache.has(key)) continue;
			const stateKey = this.pluginStateFingerprint(state);
			const failed = this.pluginRefreshFailures.get(pluginId);
			if (failed?.stateKey === stateKey && Date.now() < failed.retryAt) continue;
			try {
				const bundle = await loadBundleFromR2(
					this.storage,
					pluginId,
					version,
					state.source === "registry" ? "registry" : "marketplace",
				);
				if (!isCurrentClaim()) throw new Error("Plugin synchronization was superseded");
				if (!bundle) throw new Error(`Plugin bundle unavailable: ${pluginId}@${version}`);
				const loaded = await sandboxRunner.load(bundle.manifest, bundle.backendCode);
				if (!isCurrentClaim()) {
					if (sandboxedPluginCache.get(key) !== loaded) await loaded.terminate();
					throw new Error("Plugin synchronization was superseded");
				}
				for (const previous of [...registryPluginKeys, ...marketplacePluginKeys]) {
					if (previous !== key && previous.slice(0, previous.lastIndexOf(":")) === pluginId) {
						await this.discardRuntimePlugin(previous, isCurrentClaim);
					}
				}
				this.invalidateStorageIndexReadiness(pluginId);
				sandboxedPluginCache.set(key, loaded);
				sandboxedManifestCache.set(key, bundle.manifest);
				this.sandboxedPlugins.set(key, loaded);
				this.allPipelinePlugins.push(createSandboxedPluginProxy(bundle.manifest, loaded));
				(state.source === "registry" ? registryPluginKeys : marketplacePluginKeys).add(key);
				this.pluginRefreshFailures.delete(pluginId);
				this.pluginPipelineDirty = true;
				marketplaceManifestCache.set(pluginId, {
					id: bundle.manifest.id,
					version: bundle.manifest.version,
					admin: bundle.manifest.admin,
					mcp: bundle.manifest.mcp,
					storage: bundle.manifest.storage,
					allowedHosts: bundle.manifest.allowedHosts,
					capabilities: bundle.manifest.capabilities,
				});
				const routeMeta = new Map<string, RouteMeta>();
				for (const entry of bundle.manifest.routes) {
					const normalized = normalizeManifestRoute(entry);
					routeMeta.set(normalized.name, buildRouteMeta(normalized));
				}
				if (routeMeta.size > 0) sandboxedRouteMetaCache.set(pluginId, routeMeta);
				else sandboxedRouteMetaCache.delete(pluginId);
			} catch (error) {
				if (!isCurrentClaim()) throw error;
				this.pluginRefreshFailures.set(pluginId, {
					stateKey,
					retryAt: Date.now() + INSTALLED_PLUGIN_REFRESH_RETRY_MS,
					error,
				});
				console.error(`EmDash: Failed to load plugin ${pluginId}@${version}:`, error);
			}
		}
	}

	/**
	 * Remove a plugin from the in-memory pipeline lists by ID.
	 * Mutates allPipelinePlugins and configuredPlugins in place.
	 */
	private removePluginFromLists(pluginId: string): void {
		this.invalidateStorageIndexReadiness(pluginId);
		const allIdx = this.allPipelinePlugins.findIndex((p) => p.id === pluginId);
		if (allIdx !== -1) {
			this.allPipelinePlugins.splice(allIdx, 1);
			this.pluginPipelineDirty = true;
		}
		const configIdx = this.configuredPlugins.findIndex((p) => p.id === pluginId);
		if (configIdx !== -1) this.configuredPlugins.splice(configIdx, 1);
	}

	/**
	 * Sync marketplace plugin metadata in sandbox: false bypass mode.
	 *
	 * In bypass mode the noop runner can't load plugins, but admin pages,
	 * widgets, and route metadata still need to refresh in-process when an
	 * admin installs/updates/uninstalls a marketplace plugin. Otherwise the
	 * admin UI shows stale data until the server restarts.
	 *
	 * Lifecycle hooks belong to the mutation owner, not snapshot materialization.
	 *
	 * Known limitation: bypass plugins are loaded via `import(dataUrl)`,
	 * which Node's ESM cache keys on the full URL. Updates create fresh
	 * module objects, but old ones remain cached for the worker's lifetime.
	 * In practice this is a few KB per update — only matters for sites with
	 * very frequent marketplace updates running long-lived processes. The
	 * fix would be vm.SourceTextModule for explicit lifecycle management.
	 */
	private async syncMarketplacePluginsBypassed(
		states: readonly PluginState[],
		isCurrentClaim: () => boolean,
	): Promise<void> {
		if (!this.storage) return;
		try {
			const marketplaceStates = states.filter((state) => state.source === "marketplace");

			const desired = new Map<string, string>();
			for (const state of marketplaceStates) {
				this.pluginStates.set(state.pluginId, state.status);
				if (state.status === "active") {
					this.enabledPlugins.add(state.pluginId);
				} else {
					this.enabledPlugins.delete(state.pluginId);
				}
				if (state.status !== "active") continue;
				desired.set(state.pluginId, state.marketplaceVersion ?? state.version);
			}

			// Drop metadata for plugins no longer active.
			const toRemove: string[] = [];
			for (const pluginId of marketplaceManifestCache.keys()) {
				if (!desired.has(pluginId)) toRemove.push(pluginId);
			}
			for (const pluginId of toRemove) {
				if (!isCurrentClaim()) throw new Error("Plugin synchronization was superseded");
				marketplaceManifestCache.delete(pluginId);
				sandboxedRouteMetaCache.delete(pluginId);
				// Remove from pipeline lists too (mutate in place since the
				// arrays are readonly references but mutable contents)
				this.removePluginFromLists(pluginId);
				this.enabledPlugins.delete(pluginId);
			}

			// Load plugin code, adapt as trusted plugins, and add to pipeline lists
			for (const [pluginId, version] of desired) {
				if (
					marketplaceManifestCache.get(pluginId)?.version === version &&
					this.configuredPlugins.some(
						(plugin) => plugin.id === pluginId && plugin.version === version,
					)
				)
					continue;
				const bundle = await loadBundleFromR2(this.storage, pluginId, version);
				if (!isCurrentClaim()) throw new Error("Plugin synchronization was superseded");
				if (!bundle) {
					console.warn(`EmDash: Marketplace plugin ${pluginId}@${version} not found in R2`);
					continue;
				}
				marketplaceManifestCache.set(pluginId, {
					id: bundle.manifest.id,
					version: bundle.manifest.version,
					admin: bundle.manifest.admin,
					mcp: bundle.manifest.mcp,
					storage: bundle.manifest.storage,
					allowedHosts: bundle.manifest.allowedHosts,
					capabilities: bundle.manifest.capabilities,
				});
				if (bundle.manifest.routes.length > 0) {
					const routeMetaMap = new Map<string, RouteMeta>();
					for (const entry of bundle.manifest.routes) {
						const normalized = normalizeManifestRoute(entry);
						routeMetaMap.set(normalized.name, buildRouteMeta(normalized));
					}
					sandboxedRouteMetaCache.set(pluginId, routeMetaMap);
				} else {
					sandboxedRouteMetaCache.delete(pluginId);
				}

				// Skip if already in the pipeline at this version
				const existing = this.allPipelinePlugins.find((p) => p.id === pluginId);
				if (existing && existing.version === bundle.manifest.version) continue;

				this.invalidateStorageIndexReadiness(pluginId);
				// Remove any older version
				if (existing) {
					this.removePluginFromLists(pluginId);
				}

				try {
					const adapted = await this.adaptBypassedRuntimePlugin(bundle);
					if (!isCurrentClaim()) throw new Error("Plugin synchronization was superseded");
					this.pluginPipelineDirty = true;
					this.allPipelinePlugins.push(adapted);
					this.configuredPlugins.push(adapted);
					this.enabledPlugins.add(adapted.id);
				} catch (error) {
					console.error(
						`EmDash: Failed to load marketplace plugin ${pluginId}@${version} in-process:`,
						error,
					);
				}
			}
		} catch (error) {
			console.error("EmDash: Failed to sync marketplace plugins (bypass):", error);
		}
	}

	private async adaptBypassedRuntimePlugin(bundle: {
		manifest: PluginManifest;
		backendCode: string;
	}): Promise<ResolvedPlugin> {
		const { adaptSandboxEntry } = await import("./plugins/adapt-sandbox-entry.js");
		const dataUrl = `data:text/javascript;base64,${Buffer.from(bundle.backendCode).toString("base64")}`;
		// Dynamic data: import returns `any` from a base64-encoded module.
		// We trust the bundle to be shaped like a plugin (built by plugin-cli);
		// adaptSandboxEntry then validates fields it cares about.
		// eslint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- dynamic module from trusted bundle
		const pluginModule = (await import(/* @vite-ignore */ dataUrl)) as Record<string, unknown>;
		const pluginDef = (pluginModule.default ?? pluginModule) as Parameters<
			typeof adaptSandboxEntry
		>[0];
		return adaptSandboxEntry(pluginDef, {
			id: bundle.manifest.id,
			version: bundle.manifest.version,
			entrypoint: "",
			capabilities: bundle.manifest.capabilities ?? [],
			allowedHosts: bundle.manifest.allowedHosts ?? [],
			// eslint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- adaptSandboxEntry copies storage through
			storage: (bundle.manifest.storage ?? {}) as never,
			adminPages: bundle.manifest.admin?.pages,
			adminWidgets: bundle.manifest.admin?.widgets?.map((w) => ({
				id: w.id,
				title: w.title,
				size: w.size === "full" || w.size === "half" || w.size === "third" ? w.size : undefined,
			})),
			settingsSchema: bundle.manifest.admin?.settingsSchema,
			editorPanels: bundle.manifest.admin?.editorPanels,
			editorActions: bundle.manifest.admin?.editorActions,
			mcp: bundle.manifest.mcp,
		});
	}

	/**
	 * Create and initialize the runtime
	 */
	static async create(
		deps: RuntimeDependencies,
		timings?: Array<{ name: string; dur: number; desc?: string }>,
	): Promise<EmDashRuntime> {
		setDevServer(import.meta.env.DEV && devServer);
		if (import.meta.env.DEV && devServer) markDevServer();
		// Helper: time a phase and push into the shared timings array when
		// provided. Uses performance.now() — monotonic across async boundaries.
		// No-op when `timings` wasn't passed (preserves backwards compatibility
		// with callers that don't care about per-phase breakdown).
		const phase = async <T>(name: string, desc: string, fn: () => Promise<T>): Promise<T> => {
			if (!timings) return fn();
			const t0 = performance.now();
			try {
				return await fn();
			} finally {
				timings.push({ name, dur: performance.now() - t0, desc });
			}
		};

		// Validate EMDASH_ENCRYPTION_KEY once here so a malformed value
		// surfaces in startup logs. Plugin secret-setting operations re-read
		// the key and fail closed at their own boundary, so validation here
		// does not block unrelated request paths.
		await phase("rt.secrets", "Validate encryption key", () => validateEncryptionKeyAtStartup());

		// FTS verify/repair is deferred off the cold-start hot path.
		// See EmDashRuntime.ensureSearchHealthy().

		// Initialize storage (sync)
		const storage = EmDashRuntime.getStorage(deps);

		const configuredLocales: string[] =
			virtualConfig?.i18n?.locales ?? getI18nConfig()?.locales ?? [];
		const localeCasingRepairVersion = getLocaleCasingRepairVersion(configuredLocales);

		// Seeding must only touch the configured singleton, never a borrowed
		// per-request db (playground / DO preview) or the loader-fallback db.
		const reqCtx = getRequestContext();
		const ownsConfiguredDb = !!deps.config.database && !(reqCtx?.dbIsIsolated && reqCtx.db);

		// Run the init reads on a coalescing connection so the concurrent
		// same-turn reads flush as one batch() round trip. The singleton can't:
		// its plain SqliteAdapter reports supportsMultipleConnections=false, so
		// Kysely's connection mutex serializes concurrent reads into N round
		// trips. The connection is per-init and discarded — the long-lived
		// singleton must never coalesce or one request's reads could land in
		// another's batch. Backends without a coalescing dialect (Node/SQLite)
		// fall back to the singleton, where serialization costs nothing.
		let coalescingDb: Kysely<Database> | undefined;
		let readDbDisposable: Kysely<Database> | undefined;
		const disposeReadDb = async () => {
			const disposable = readDbDisposable;
			readDbDisposable = undefined;
			if (!disposable) return;
			try {
				await disposable.destroy();
			} catch {
				// Non-fatal — the underlying binding is shared and needs no teardown.
			}
		};
		if (ownsConfiguredDb && deps.createCoalescingDialect && deps.config.database) {
			try {
				const dialect = deps.createCoalescingDialect(deps.config.database.config);
				if (dialect) {
					coalescingDb = new Kysely<Database>({ dialect, log: kyselyLogOption() });
					readDbDisposable = coalescingDb;
				}
			} catch {
				// Fall back to the singleton below.
			}
		}
		let missingManualSchemaError: unknown;
		const captureMissingManualSchema = (error: unknown) => {
			if ((deps.migrationMode ?? "auto") === "manual" && isMissingTableError(error)) {
				missingManualSchemaError ??= error;
			}
		};

		const readSiteInfo = async (readDb: Kysely<Database>) => {
			const rows = await readDb
				.selectFrom("options")
				.select(["name", "value"])
				.where("name", "in", [
					"site:title",
					"emdash:site_title",
					"site:url",
					"emdash:site_url",
					"emdash:locale",
					LOCALE_CASING_REPAIR_OPTION,
					AUTO_SEED_COMPLETE_OPTION,
					SETUP_COMPLETE_OPTION,
					READ_ONLY_OPTION,
				])
				.execute();
			const siteOpts = new Map<string, unknown>();
			for (const row of rows) {
				if (row.name !== READ_ONLY_OPTION) siteOpts.set(row.name, JSON.parse(row.value));
			}
			const readOnlyState = parseReadOnlyState(
				rows.find((row) => row.name === READ_ONLY_OPTION)?.value,
			);
			const siteTitle = resolveSiteTitle(
				siteOpts.get("site:title"),
				siteOpts.get("emdash:site_title"),
			);
			const siteUrl = resolveSiteOrigin({
				config: deps.config,
				siteUrlSetting: siteOpts.get("site:url"),
				setupUrl: siteOpts.get("emdash:site_url"),
			});
			const locale = siteOpts.get("emdash:locale");
			const repairVersion = siteOpts.get(LOCALE_CASING_REPAIR_OPTION);
			return {
				siteInfo: {
					siteName: deps.siteInfo?.name ?? siteTitle,
					siteUrl: deps.siteInfo?.url ?? siteUrl,
					locale: deps.siteInfo?.locale ?? (typeof locale === "string" ? locale : undefined),
					// trailingSlash is a build-time Astro routing decision, not a
					// user-editable setting, so it comes from the Astro config
					// (virtual:emdash/config), not the options table.
					trailingSlash: deps.siteInfo?.trailingSlash ?? virtualConfig?.trailingSlash,
				},
				storedLocaleCasingRepairVersion:
					typeof repairVersion === "string" ? repairVersion : undefined,
				seedComplete: siteOpts.get(AUTO_SEED_COMPLETE_OPTION) === true,
				setupDone: siteOpts.get(SETUP_COMPLETE_OPTION) === true,
				readOnly: readOnlyState !== null,
			};
		};

		// Each pass returns its own results, so a pass that runs again after
		// migrations replaces the first pass's results whole.
		const runColdStartReads = async (readDb: Kysely<Database>) => {
			const reads: {
				pluginStates: Map<string, string>;
				pluginStatesRead: boolean;
				installedPluginStates: PluginState[];
				pluginStateSnapshot?: PluginStateSnapshot;
				exclusiveHookSelections?: Map<string, string | undefined>;
				site?: Awaited<ReturnType<typeof readSiteInfo>>;
				seedCollectionsReadable: boolean;
			} = {
				pluginStates: new Map(),
				pluginStatesRead: false,
				installedPluginStates: [],
				seedCollectionsReadable: false,
			};
			const coldStartReads: Array<Promise<void>> = [
				phase("rt.plugins", "Plugin states", async () => {
					try {
						const snapshot = await new PluginStateRepository(readDb).getSnapshot();
						reads.pluginStates = new Map(
							snapshot.states.map((state) => [state.pluginId, state.status]),
						);
						reads.pluginStatesRead = true;
						reads.pluginStateSnapshot = snapshot;
						reads.installedPluginStates = snapshot.states.filter(
							(state) => state.source === "marketplace" || state.source === "registry",
						);
					} catch (error) {
						captureMissingManualSchema(error);
						// _plugin_state may not exist yet on a pre-migration db.
					}
				}),
				phase("rt.site", "Site info options", async () => {
					try {
						reads.site = await readSiteInfo(readDb);
					} catch (error) {
						captureMissingManualSchema(error);
						// options may not exist yet on a pre-migration db.
					}
				}),
				phase("rt.hookselections", "Exclusive hook selections", async () => {
					// Built-in and sandboxed providers register after these reads, so
					// only configured plugins' hooks and the always-present
					// comment:moderate and email:deliver are known here. Hook
					// resolution reads the rest.
					const keys = Array.from(
						new Set([
							"comment:moderate",
							"email:deliver",
							...deps.plugins.flatMap((plugin) =>
								Object.entries(plugin.hooks)
									.filter(([, hook]) => hook?.exclusive)
									.map(([name]) => name),
							),
						]),
						(name) => `${EXCLUSIVE_HOOK_KEY_PREFIX}${name}`,
					);
					try {
						const stored = await new OptionsRepository(readDb).getMany<string>(keys);
						reads.exclusiveHookSelections = new Map(keys.map((key) => [key, stored.get(key)]));
					} catch (error) {
						captureMissingManualSchema(error);
						// Hook resolution reads the selections itself when this fails.
					}
				}),
			];

			if (ownsConfiguredDb) {
				coldStartReads.push(
					phase("rt.seedcheck", "Auto-seed gate", async () => {
						try {
							// Selecting the slugs instead of COUNT(*) costs the same
							// round trip and primes the registered-collections cache,
							// so the first render on this isolate skips its own lookup.
							const collectionRows = await readDb
								.selectFrom("_emdash_collections")
								.select("slug")
								.execute();
							primeRegisteredCollections(collectionRows.map((row) => row.slug));
							reads.seedCollectionsReadable = true;
						} catch (error) {
							captureMissingManualSchema(error);
							// Leave collections unreadable so a read failure never triggers
							// a seed onto a half-built db.
						}
					}),
				);
			}

			await Promise.all(coldStartReads);
			return reads;
		};

		// The latest-migration check rides in the cold-start batch on the
		// coalescing connection instead of costing its own round trip first. In
		// auto mode the policy uses it for its fast path. Reads in a batch whose
		// check passed saw a fully migrated schema; otherwise they run again
		// once the policy has finished.
		let migrationsCurrent = false;
		let foldedColdStartReads: ReturnType<typeof runColdStartReads> | undefined;
		let latestMigrationApplied: Promise<boolean | null | undefined> | undefined;
		// Only fold when getDatabase will actually initialize: a cached db needs
		// no check, and during a backoff getDatabase throws without touching the
		// database, so neither should the reads.
		if (
			coalescingDb &&
			(deps.migrationMode ?? "auto") === "auto" &&
			EmDashRuntime.databaseNeedsInit(deps)
		) {
			// A read error leaves the policy to retry the check itself.
			latestMigrationApplied = isLatestMigrationApplied(coalescingDb).catch(() => undefined);
			foldedColdStartReads = runColdStartReads(coalescingDb);
		}

		// Initialize the database and enforce its configured migration policy.
		let db: Kysely<Database>;
		try {
			db = await phase("rt.db", "DB init + migration policy", async () => {
				const latestApplied = await latestMigrationApplied;
				migrationsCurrent = latestApplied === true;
				return EmDashRuntime.getDatabase(deps, { latestMigrationApplied: latestApplied });
			});
		} catch (error) {
			// Drain the folded reads without letting a secondary read failure
			// replace the migration/init error we want to report.
			await foldedColdStartReads?.catch(() => undefined);
			await disposeReadDb();
			throw error;
		}

		// Resolver for the live connection, mirroring the `get db()` getter
		// below (which can't be used here — the runtime instance doesn't exist
		// yet). Long-lived subsystems built during create() (cron executor,
		// plugin context factory, media providers) capture this resolver rather
		// than the `db` snapshot, so a connection-backed adapter (Postgres over
		// Hyperdrive) serves their queries from the current request/event-scoped
		// connection in ALS instead of the per-isolate singleton — whose socket
		// belongs to an earlier request and would trip workerd's cross-request
		// I/O guard. Stateless adapters (D1, Node SQLite) set no ALS db on most
		// paths, so this falls back to the singleton: unchanged behavior.
		const resolveDb = (): Kysely<Database> => {
			const ctx = getRequestContext();
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- ALS db is typed unknown to avoid a circular import; middleware always sets a Kysely<Database>
			return (ctx?.db as Kysely<Database> | undefined) ?? db;
		};

		const readDb = coalescingDb ?? db;
		const foldedReads = await foldedColdStartReads;
		const reads =
			foldedReads && migrationsCurrent
				? foldedReads
				: await runColdStartReads(foldedReads ? db : readDb);
		const {
			pluginStates,
			pluginStatesRead,
			installedPluginStates,
			exclusiveHookSelections,
			seedCollectionsReadable,
		} = reads;
		let siteInfo = reads.site?.siteInfo;
		const storedLocaleCasingRepairVersion = reads.site?.storedLocaleCasingRepairVersion;
		// "Already complete" by default so a read failure (e.g. tables absent on a
		// pre-migration db) skips seeding rather than seeding a half-built db.
		const seedComplete = reads.site?.seedComplete ?? true;
		const setupDone = reads.site?.setupDone ?? true;
		if (missingManualSchemaError) {
			await disposeReadDb();
			throw missingManualSchemaError;
		}

		if (
			localeCasingRepairVersion &&
			(configuredLocales.some(
				(locale) => locale.includes("-") || locale !== locale.toLowerCase(),
			) ||
				storedLocaleCasingRepairVersion !== undefined) &&
			storedLocaleCasingRepairVersion !== localeCasingRepairVersion
		) {
			if (reads.site?.readOnly) {
				console.log(LOCALE_CASING_REPAIR_DEFERRED);
			} else {
				await phase("rt.locale", "Repair locale casing", async () => {
					try {
						await repairLocaleCasing(db, configuredLocales);
						await new OptionsRepository(db).set(
							LOCALE_CASING_REPAIR_OPTION,
							localeCasingRepairVersion,
						);
					} catch (error) {
						if (!isReadOnlyGuardError(error)) throw error;
						console.log(LOCALE_CASING_REPAIR_DEFERRED);
					}
				});
			}
		}

		// Auto-seed the default schema for a first load that skipped the setup
		// wizard (the wizard and dev-bypass apply seeds explicitly). Run under a
		// per-isolate lock keyed by the configured db so a reclaimed-and-rerun
		// create() can't apply the seed a second time concurrently.
		if (seedCollectionsReadable && !seedComplete && !setupDone) {
			try {
				const activation = await activateMediaUsageCapture(db, { writersDrained: true });
				if (activation.outcome !== "active") {
					throw new Error("Fresh-site media usage activation did not complete");
				}
			} catch (error) {
				await disposeReadDb();
				throw error;
			}
			const seedKey = deps.config.database?.entrypoint ?? "default";
			const seedHolder = getSeedHolder();
			try {
				await initWithLock(
					seedHolder.lock,
					() => (seedHolder.done.has(seedKey) ? true : undefined),
					async () => {
						const { applySeed } = await import("./seed/apply.js");
						const { loadSeed } = await import("./seed/load.js");
						const { validateSeed } = await import("./seed/validate.js");

						const seed = await loadSeed();
						const validation = validateSeed(seed, { validateContent: false });
						if (!validation.valid) return false;

						const seedResult = await applySeed(db, seed, { onConflict: "skip" });
						await new OptionsRepository(db).set(AUTO_SEED_COMPLETE_OPTION, true);
						console.log("Auto-seeded default collections");
						if (seedResult.taxonomies.skipped > 0) {
							console.warn(
								`[auto-seed] Kept ${seedResult.taxonomies.skipped} existing taxonomy definition(s) instead of the seed's. Edit them in the admin, or run \`emdash seed <file> --on-conflict update\` to replace them (this also overwrites other seeded records).`,
							);
						}
						seedHolder.done.add(seedKey);
						return true;
					},
					{ deadlineMs: DB_INIT_DEADLINE_MS, anchor: (promise) => after(() => promise) },
				);
				// The site-info read ran before the seed wrote its defaults to `db`, so
				// refresh from `db` rather than the coalescing read connection.
				try {
					siteInfo = (await readSiteInfo(db)).siteInfo;
				} catch {
					// Non-fatal — plugin context falls back to undefined fields.
				}
			} catch {
				// Non-fatal — a failed seed (e.g. missing seed module) leaves the
				// site un-seeded; a later request retries.
			}
		}

		// The read connection is single-use; everything below uses the singleton.
		await disposeReadDb();

		// A configured plugin with no state row counts as enabled once start-up
		// installs it. Its install and activate hooks write plugin data, so while
		// the site is read-only it stays disabled instead. The cold-start read can
		// come from a replica, so the decision re-reads the flag on the
		// singleton, which reads the primary database.
		const readOnlyUninstalledPlugins = new Set<string>();
		const unrecordedConfigPlugins =
			ownsConfiguredDb && pluginStatesRead
				? [...deps.plugins, ...deps.sandboxedPluginEntries]
						.map((plugin) => plugin.id)
						.filter((pluginId) => !pluginStates.has(pluginId))
				: [];
		if (unrecordedConfigPlugins.length > 0) {
			let readOnly = reads.site?.readOnly ?? false;
			try {
				readOnly = await isSiteReadOnly(db);
			} catch (error) {
				console.warn("EmDash: Failed to re-read read-only mode on the primary database:", error);
			}
			if (readOnly) {
				for (const pluginId of unrecordedConfigPlugins) {
					readOnlyUninstalledPlugins.add(pluginId);
					pluginStates.set(pluginId, "inactive");
				}
				console.log(
					`EmDash: The site is read-only; newly configured plugins stay disabled until the first start-up after the mode is off: ${[...readOnlyUninstalledPlugins].join(", ")}`,
				);
			}
		}

		const enabledPlugins = new Set<string>();
		for (const plugin of deps.plugins) {
			const status = pluginStates.get(plugin.id);
			if (status === undefined || status === "active") {
				enabledPlugins.add(plugin.id);
			}
		}

		// Build the full list of pipeline-eligible plugins: all configured
		// plugins (regardless of current enabled status) plus built-in plugins.
		// rebuildHookPipeline() filters this to only enabled plugins.
		const allPipelinePlugins: ResolvedPlugin[] = [...deps.plugins];

		// Collected bypassed plugins (sandbox: false escape hatch).
		// These need to be added to BOTH the pipeline (for hooks) AND the
		// configuredPlugins list (for route dispatch).
		const bypassedPluginsList: ResolvedPlugin[] = [];

		// Under `astro dev`, register a built-in console email provider.
		// It participates in exclusive hook resolution like any other plugin —
		// auto-selected when it's the sole provider, overridden when a real one is configured.
		// Built output never registers it, whatever NODE_ENV the build had, so
		// email is not silently dropped in a deployment.
		if (import.meta.env.DEV && devServer) {
			try {
				const devConsolePlugin = definePlugin({
					id: DEV_CONSOLE_EMAIL_PLUGIN_ID,
					version: "0.0.0",
					capabilities: ["hooks.email-transport:register"],
					hooks: {
						"email:deliver": {
							exclusive: true,
							handler: devConsoleEmailDeliver,
						},
					},
				});
				allPipelinePlugins.push(devConsolePlugin);
				// Built-in plugins are always enabled
				enabledPlugins.add(devConsolePlugin.id);
			} catch (error) {
				console.warn("[email] Failed to register dev console email provider:", error);
			}
		}

		// Register the built-in SMTP email provider, even unconfigured, so it
		// appears in the Settings → Email provider list. The handler loads its
		// config (DB first, env fallback) on every send. Secrets read
		// process.env only: import.meta.env is inlined at build time.
		try {
			const smtpPlugin = definePlugin({
				id: SMTP_EMAIL_PLUGIN_ID,
				version: "1.0.0",
				capabilities: ["hooks.email-transport:register"],
				hooks: {
					"email:deliver": {
						exclusive: true,
						// EHLO, STARTTLS, AUTH and DATA over the public internet need far
						// more than the 5s default hook timeout.
						timeout: 30_000,
						handler: createSmtpEmailDeliverFromDb(
							resolveDb,
							process.env.EMDASH_ENCRYPTION_KEY ?? null,
						),
					},
				},
			});
			allPipelinePlugins.push(smtpPlugin);
			enabledPlugins.add(smtpPlugin.id);
		} catch (error) {
			console.warn("[email] Failed to register SMTP email provider:", error);
		}

		// Register built-in default comment moderator.
		// Always present as a fallback: exclusive hook resolution selects a
		// single plugin moderator (e.g. AI moderation) over it unless the site
		// has already stored a comment:moderate selection.
		try {
			const defaultModeratorPlugin = definePlugin({
				id: DEFAULT_COMMENT_MODERATOR_PLUGIN_ID,
				version: "0.0.0",
				capabilities: ["users:read"],
				hooks: {
					"comment:moderate": {
						exclusive: true,
						handler: defaultCommentModerate,
					},
				},
			});
			allPipelinePlugins.push(defaultModeratorPlugin);
			// Built-in plugins are always enabled
			enabledPlugins.add(defaultModeratorPlugin.id);
		} catch (error) {
			console.warn("[comments] Failed to register default moderator:", error);
		}

		// sandbox: false escape hatch - load sandboxed plugin entries in-process
		// as trusted plugins (no isolation) so they participate in the hook pipeline.
		// Block this on Cloudflare Workers where dynamic import(dataUrl) is not
		// available and running untrusted code in-process is a security risk.
		if (deps.sandboxBypassed && deps.sandboxedPluginEntries.length > 0) {
			const isCfWorkers =
				typeof navigator !== "undefined" &&
				typeof navigator.userAgent === "string" &&
				navigator.userAgent.includes("Cloudflare-Workers");
			if (isCfWorkers) {
				throw new Error(
					"sandbox: false is not supported in Cloudflare Workers. " +
						"Remove the sandbox: false option or use the Cloudflare sandbox runner.",
				);
			}
			console.info(
				"EmDash: Sandbox disabled (sandbox: false). " +
					"Sandboxed plugins will run in-process without isolation.",
			);
			const bypassedPlugins = await EmDashRuntime.loadBypassedPlugins(deps.sandboxedPluginEntries);
			for (const plugin of bypassedPlugins) {
				allPipelinePlugins.push(plugin);
				bypassedPluginsList.push(plugin);
				// Respect plugin state: only enable if active or no record exists.
				// Plugins an admin previously disabled should stay disabled.
				const status = pluginStates.get(plugin.id);
				if (status === undefined || status === "active") {
					enabledPlugins.add(plugin.id);
				}
			}
		}

		// In bypass mode, also load marketplace plugins from R2 as trusted
		// in-process plugins BEFORE pipeline creation. They need to be in the
		// pipeline to participate in hook dispatch.
		if (deps.sandboxBypassed && deps.config.marketplace && storage) {
			const marketplaceBypassed = await EmDashRuntime.loadMarketplacePluginsBypassed(
				storage,
				installedPluginStates,
			);
			for (const plugin of marketplaceBypassed) {
				allPipelinePlugins.push(plugin);
				bypassedPluginsList.push(plugin);
				const status = pluginStates.get(plugin.id);
				if (status === undefined || status === "active") {
					enabledPlugins.add(plugin.id);
				}
			}
		}

		// Load sandboxed plugins (build-time, sandbox runner path)
		const sandboxedPluginPool = await phase("rt.sandbox", "Sandboxed plugins", () =>
			EmDashRuntime.loadSandboxedPlugins(deps, db, storage, siteInfo),
		);
		for (const [key, plugin] of sandboxedPluginPool) {
			const pluginId = key.slice(0, key.lastIndexOf(":"));
			const status = pluginStates.get(pluginId);
			plugin.setActive?.(status === undefined || status === "active");
		}

		// Cold-start: load marketplace- and registry-installed plugins from
		// site R2 via the sandbox runner. The two tiers only depend on the
		// sandbox phase above, not on each other, so when both are enabled
		// they run concurrently instead of paying two sequential loads.
		// In bypass mode marketplace plugins were already handled above.
		const installedTierPhases: Promise<boolean>[] = [];
		if (deps.config.marketplace && storage && !deps.sandboxBypassed) {
			installedTierPhases.push(
				phase("rt.market", "Marketplace plugins", () =>
					EmDashRuntime.loadInstalledSandboxedPlugins(
						"marketplace",
						db,
						storage,
						deps,
						sandboxedPluginPool,
						installedPluginStates,
						siteInfo,
					),
				),
			);
		}

		// Cold-start: load registry-installed plugins from site R2
		if (getRegistryConfigInput(deps.config.registry) && storage) {
			installedTierPhases.push(
				phase("rt.registry", "Registry plugins", () =>
					EmDashRuntime.loadInstalledSandboxedPlugins(
						"registry",
						db,
						storage,
						deps,
						sandboxedPluginPool,
						installedPluginStates,
						siteInfo,
					),
				),
			);
		}
		const installedPluginSandboxAvailable = (await Promise.all(installedTierPhases)).some(Boolean);

		const configuredSandboxIds = new Set(deps.sandboxedPluginEntries.map((entry) => entry.id));
		const sandboxedPlugins = new Map(
			[...sandboxedPluginPool].filter(([pluginKey]) => {
				const pluginId = pluginKey.slice(0, pluginKey.lastIndexOf(":"));
				return configuredSandboxIds.has(pluginId) || pluginStates.get(pluginId) === "active";
			}),
		);

		// Add isolate-backed proxies to the same host pipeline as trusted
		// plugins. The proxy carries only manifest metadata and RPC handlers;
		// plugin code remains inside the configured runner.
		for (const [pluginKey, instance] of sandboxedPlugins) {
			const manifest = sandboxedManifestCache.get(pluginKey);
			if (!manifest) continue;
			allPipelinePlugins.push(createSandboxedPluginProxy(manifest, instance));
			const status = pluginStates.get(manifest.id);
			if (status === undefined || status === "active") enabledPlugins.add(manifest.id);
		}

		// Create hook pipeline. getDb travels here (not just via the email
		// setContextFactory call below) so it survives rebuildHookPipeline(),
		// which reconstructs the factory from pipelineFactoryOptions. Without it,
		// toggling a plugin on an email-less deployment would silently revert
		// plugin contexts to the singleton db — re-breaking connection-backed
		// adapters. See #1622.
		const runtimeRef: { current: EmDashRuntime | null } = { current: null };
		const requireRuntime = (): EmDashRuntime => {
			if (!runtimeRef.current) throw new Error("EmDash runtime is not ready");
			return runtimeRef.current;
		};
		const { contentActions, contentCreate } = EmDashRuntime.sandboxContentCallbacks(
			requireRuntime,
			() => runtimeRef.current,
		);
		const pipelineFactoryOptions = {
			db,
			getDb: resolveDb,
			beforeContentWrite: () => assertSiteWriteAllowed(resolveDb()),
			contentActions,
			now: deps.now,
			storage: storage ?? undefined,
			imagePlaceholders: deps.config.imagePlaceholders ?? true,
			siteInfo,
			commentModerate: (
				pluginId: string,
				id: string,
				status: PluginCommentStatus,
				expectedStatus: PluginCommentStatus,
			) => {
				const current = runtimeRef.current;
				if (!current) throw new Error("Comment moderation is unavailable during runtime startup");
				return current.handlePluginCommentModerate(pluginId, id, status, expectedStatus);
			},
		};
		const enabledPluginList = allPipelinePlugins.filter((p) => enabledPlugins.has(p.id));
		const pipeline = createHookPipeline(enabledPluginList, pipelineFactoryOptions);

		// Initialize media providers
		const mediaProviders = new Map<string, MediaProvider>();
		const mediaProviderEntries = deps.mediaProviderEntries ?? [];
		const providerContext: MediaProviderContext = { db, storage, getDb: resolveDb };

		for (const entry of mediaProviderEntries) {
			try {
				const provider = entry.createProvider(providerContext);
				mediaProviders.set(entry.id, provider);
			} catch (error) {
				console.warn(`Failed to initialize media provider "${entry.id}":`, error);
			}
		}

		// Resolve exclusive hooks — auto-select providers and sync with DB
		await phase("rt.hooks", "Exclusive hook resolution", () =>
			EmDashRuntime.resolveExclusiveHooks(pipeline, db, deps, exclusiveHookSelections),
		);

		// ── Email pipeline ───────────────────────────────────────────────
		// The email pipeline orchestrates beforeSend → deliver → afterSend.
		// The dev console provider was registered above and will be auto-selected
		// by resolveExclusiveHooks if it's the sole email:deliver provider.
		const emailPipeline = new EmailPipeline(pipeline);

		// Wire email send into sandbox runner (created earlier but without
		// email pipeline since it didn't exist yet)
		if (sandboxRunner) {
			sandboxRunner.setEmailSend((message, pluginId) => emailPipeline.send(message, pluginId));
		}

		// ── Cron system ──────────────────────────────────────────────────
		// Create executor with a hook dispatch function that uses the pipeline.
		// The callback reads from a mutable ref so that rebuildHookPipeline()
		// can swap the pipeline without reconstructing the CronExecutor.
		const pipelineRef = { current: pipeline };
		const invokeCronHook: InvokeCronHookFn = async (pluginId, event) => {
			const result = await pipelineRef.current.invokeCronHook(pluginId, event);
			if (!result.success && result.error) {
				throw result.error;
			}
		};

		// Wire email pipeline into context factory (independent of cron —
		// must not be inside the cron try/catch or ctx.email breaks when cron fails).
		// db/getDb were already set via pipelineFactoryOptions above; merge only
		// adds emailPipeline.
		pipeline.setContextFactory({ emailPipeline });

		let cronExecutor: CronExecutor | null = null;
		let cronScheduler: CronScheduler | null = null;
		const noteSchedulerReadOnly = createSchedulerReadOnlyLog();
		// Populated with the constructed runtime just before this method returns,
		// so the timer scheduler's cleanup can route scheduled publishing through
		// the runtime wrapper (firing content:afterPublish hooks). The first tick
		// is ≥1s out, well after the synchronous assignment below.
		await phase("rt.cron", "Cron init", async () => {
			try {
				cronExecutor = new CronExecutor(resolveDb, invokeCronHook, deps.now, async () => {
					const readOnly = await isSiteReadOnly(resolveDb());
					noteSchedulerReadOnly(readOnly);
					return readOnly;
				});
				// Plugin schedules are always database-backed. On long-lived runtimes this
				// callback also wakes the timer; on Cloudflare the external Cron Trigger
				// drives execution, so rescheduling is intentionally a no-op.
				pipeline.setContextFactory({
					cronReschedule: () => cronScheduler?.reschedule(),
				});

				// The platform decides whether a long-lived timer heartbeat exists.
				// `createScheduler` is injected by the generated virtual:emdash/scheduler
				// module: a NodeCronScheduler factory on Node/Bun, or null on serverless
				// adapters (e.g. Cloudflare) where the Worker's `scheduled()` handler
				// drives runScheduledTasks() instead. No adapter check lives here.
				if (deps.createScheduler) {
					const scheduler = deps.createScheduler(cronExecutor);
					cronScheduler = scheduler;

					// Run scheduled publishing and system cleanup alongside each tick.
					// The heavier bookkeeping cleanup is time-gated to once per hour;
					// per-minute work stays limited to publishing, cron tasks, and the
					// heartbeat so cold isolates on tight CPU budgets don't pay for
					// full cleanup on every quiet-hours tick.
					scheduler.setSystemCleanup(async () => {
						const runtime = runtimeRef.current;
						if (!runtime) return;
						const currentTime = deps.now?.() ?? new Date();
						try {
							await runtime.runScheduledMaintenanceTick({}, currentTime);
						} catch (error) {
							console.error("[scheduled] Maintenance tick failed:", error);
						}
					});
					// start() is void on the timer scheduler but the interface
					// allows a promise (alarm-backed schedulers); we don't block on it.
					void scheduler.start();
				}
			} catch (error) {
				console.warn("[cron] Failed to initialize cron system:", error);
				// Non-fatal — CMS works without cron
			}
		});
		sandboxRunner?.setCronReschedule?.(() => cronScheduler?.reschedule());

		const runtime = new EmDashRuntime({
			installedPluginSandboxAvailable,
			pluginStateSnapshot: reads.pluginStateSnapshot,
			db,
			storage,
			// Include bypassed sandboxed plugins in configuredPlugins so route
			// dispatch can find them under sandbox: false (they're treated as
			// trusted plugins for the duration of the bypass).
			configuredPlugins: [...deps.plugins, ...bypassedPluginsList],
			sandboxedPlugins,
			sandboxedPluginEntries: deps.sandboxedPluginEntries,
			hooks: pipeline,
			enabledPlugins,
			pluginStates,
			config: deps.config,
			mediaProviders,
			mediaProviderEntries,
			cronExecutor,
			cronScheduler,
			emailPipeline,
			allPipelinePlugins,
			pipelineFactoryOptions,
			runtimeDeps: deps,
			pipelineRef,
			noteSchedulerReadOnly,
			readOnlyUninstalledPlugins,
		});
		runtime.pipelineFactoryOptions.contentCreate = contentCreate;
		pipeline.setContextFactory({ contentCreate });
		sandboxRunner?.setContentCreate?.(contentCreate);
		// Hand the constructed instance to the scheduler-cleanup closure so the
		// timer-driven sweep can fire publish hooks (see runtimeRef above).
		runtimeRef.current = runtime;
		sandboxRunner?.setCommentModerate?.((pluginId, id, status, expectedStatus) =>
			runtime.handlePluginCommentModerate(pluginId, id, status, expectedStatus),
		);
		sandboxRunner?.setContentActions?.(contentActions);

		if (ownsConfiguredDb && pluginStatesRead) {
			// A sandbox that failed to load must not consume its first-install guard.
			const configPlugins = [
				...deps.plugins,
				...allPipelinePlugins.filter((plugin) => configuredSandboxIds.has(plugin.id)),
			];
			await phase("rt.lifecycle", "Config plugin install/activate", () =>
				runtime.installUnrecordedConfigPlugins(configPlugins, new Map(pluginStates)),
			);
		}

		runtime._rooms = deps.createRoomHost?.(runtime) ?? null;
		return runtime;
	}

	/**
	 * Get a media provider by ID
	 */
	getMediaProvider(providerId: string): MediaProvider | undefined {
		return this.mediaProviders.get(providerId);
	}

	/**
	 * Get all media provider entries (for admin UI)
	 */
	getMediaProviderList(): Array<{
		id: string;
		name: string;
		icon?: string;
		capabilities: MediaProviderCapabilities;
	}> {
		return this.mediaProviderEntries.map((e) => ({
			id: e.id,
			name: e.name,
			icon: e.icon,
			capabilities: e.capabilities,
		}));
	}

	/**
	 * Whether getDatabase would initialize the configured database: it isn't
	 * cached yet and isn't backing off after a failed init.
	 */
	private static databaseNeedsInit(deps: RuntimeDependencies): boolean {
		const dbConfig = deps.config.database;
		if (!dbConfig) return false;
		const holder = getDbHolder();
		return (
			!holder.cache.has(dbConfig.entrypoint) && !activeInitFailure(holder, dbConfig.entrypoint)
		);
	}

	/**
	 * Get or create database instance
	 *
	 * `latestMigrationApplied` is a check the caller already ran against this
	 * database; the migration policy uses it rather than reading its own.
	 */
	private static async getDatabase(
		deps: RuntimeDependencies,
		options?: { latestMigrationApplied?: boolean | null },
	): Promise<Kysely<Database>> {
		// Only use the per-request `ctx.db` when it's an isolated instance
		// (playground / DO preview). Plain D1 Sessions set `ctx.db` on every
		// anonymous request — if we captured one of those session-bound
		// Kyselys into the cached runtime, every request would accidentally
		// share one request's session. The configured `deps.createDialect`
		// path gives us a fresh singleton instead.
		const ctx = getRequestContext();
		if (ctx?.dbIsIsolated && ctx.db) {
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- db in context is typed as unknown to avoid circular deps
			return ctx.db as Kysely<Database>;
		}

		const dbConfig = deps.config.database;

		// If no database configured in integration, try to get from loader
		if (!dbConfig) {
			try {
				return await getDb();
			} catch {
				throw new Error(
					"EmDash database not configured. Either configure database in astro.config.mjs or use emdashLoader in live.config.ts",
				);
			}
		}

		const cacheKey = dbConfig.entrypoint;

		// Waiters poll the cache rather than sharing the initializing request's
		// promise: if the request that owns the init is cancelled mid-await
		// (e.g. client disconnect during cold migrations), a shared promise
		// never settles — and the owner's `finally` that would clear it never
		// runs — deadlocking every later request in the isolate. Prevention:
		// the in-flight init is anchored via after()/waitUntil so a cancelled
		// owner's init still completes and populates the cache. Net: a stale
		// lock is reclaimed after a deadline.
		const holder = getDbHolder();

		const throwIfBackingOff = () => {
			const failure = activeInitFailure(holder, cacheKey);
			if (!failure) return;
			throw new Error(
				`Database initialization is backing off after a recent migration failure: ${failure.message}`,
				{ cause: failure.cause },
			);
		};
		throwIfBackingOff();

		return initWithLock(
			holder.lock,
			() => holder.cache.get(cacheKey),
			async (isCurrentClaim) => {
				// Re-check under the lock: a request that entered the wait loop
				// before the failure was recorded must not immediately re-run
				// the failing migration when the lock frees up.
				throwIfBackingOff();

				const dialect = deps.createDialect(dbConfig.config);
				const db = new Kysely<Database>({ dialect, log: kyselyLogOption() });

				try {
					await enforceRuntimeMigrationPolicy(db, deps.migrationMode ?? "auto", {
						contentRowLimit: autoMigrationContentRowLimit(),
						latestMigrationApplied: options?.latestMigrationApplied,
					});
				} catch (error) {
					// Only a failed migration run, a lock its holder left behind, or
					// content migrations too large for a request back off. Waiting
					// behind a slow concurrent migrator, pending migrations in check
					// mode, and errors from the applied-migration check on an
					// up-to-date database (a lost connection, an unavailable replica)
					// stay retryable, so the next request tries again.
					if (
						error instanceof MigrationFailedError ||
						error instanceof MigrationLockHeldError ||
						error instanceof MigrationRowLimitError
					) {
						holder.failures.set(cacheKey, {
							at: Date.now(),
							message: error.message,
							cause: error,
						});
					}
					// Every attempt builds a fresh dialect/pool; close it or each
					// failed init leaks its connection(s) (#1744 observed these
					// piling up as idle Postgres connections).
					await db.destroy().catch(() => {});
					throw error;
				}
				holder.failures.delete(cacheKey);

				// Note: legacy installs may carry a stray `emdash:manifest_cache`
				// row in the options table from versions that persisted a JSON
				// manifest. The runtime no longer reads or writes it. We do not
				// proactively delete it: the row is a few hundred bytes of dead
				// weight and is never on the read path, whereas a one-shot
				// cleanup-flag check costs an extra `options.get()` on every
				// isolate cold boot forever. Cheaper to leave it.

				// This returns a migrated but possibly unseeded db; create() runs
				// the seed gate and applies the seed, batched with its other init
				// reads.

				// Publish only while still the current owner: a reclaimed slow
				// init must not flip the cached Kysely identity back after the
				// reclaimer has published its own. The unpublished instance is
				// still returned and fully valid for the request that built it.
				if (isCurrentClaim()) {
					holder.cache.set(cacheKey, db);
				}
				return db;
			},
			{
				deadlineMs: DB_INIT_DEADLINE_MS,
				anchor: (promise) => after(() => promise),
			},
		);
	}

	/**
	 * Get or create storage instance
	 */
	static getStorage(deps: RuntimeDependencies): Storage | null {
		const storageConfig = deps.config.storage;
		if (!storageConfig || !deps.createStorage) {
			return null;
		}

		const cacheKey = storageConfig.entrypoint;
		const cached = storageCache.get(cacheKey);
		if (cached) {
			return cached;
		}

		const storage = deps.createStorage(storageConfig.config);
		storageCache.set(cacheKey, storage);
		return storage;
	}

	/**
	 * Load sandboxed plugin entries as trusted in-process plugins.
	 * Used by the sandbox: false debugging escape hatch.
	 *
	 * Imports each plugin's bundled ESM code via a data URL, adapts it
	 * with adaptSandboxEntry, and returns ResolvedPlugin objects ready
	 * to be merged into the pipeline plugin list.
	 */
	private static async loadBypassedPlugins(
		entries: SandboxedPluginEntry[],
	): Promise<ResolvedPlugin[]> {
		const { adaptSandboxEntry } = await import("./plugins/adapt-sandbox-entry.js");
		const plugins: ResolvedPlugin[] = [];
		for (const entry of entries) {
			try {
				const dataUrl = `data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`;
				// eslint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- dynamic module from trusted bundle (built by plugin-cli); adaptSandboxEntry validates required fields.
				const pluginModule = (await import(/* @vite-ignore */ dataUrl)) as Record<string, unknown>;
				const pluginDef = (pluginModule.default ?? pluginModule) as Parameters<
					typeof adaptSandboxEntry
				>[0];
				// PluginDescriptor.storage's TypeScript type is narrower than what
				// adaptSandboxEntry actually accepts at runtime — it copies indexes
				// through to PluginStorageConfig which supports composite indexes
				// (string[][]). Pass the raw entry.storage with a structural cast
				// to preserve composite index declarations.
				// eslint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- adaptSandboxEntry copies storage through to PluginStorageConfig which supports composite indexes
				// Preserve admin metadata so plugin-management APIs can derive
				// hasAdminPages / hasDashboardWidgets correctly. Without this,
				// the admin UI hides Configure links and dashboard widgets for
				// bypassed plugins even though they declared them.
				// SandboxedPluginEntry uses looser types than PluginDescriptor
				// (label?, size: string), so coerce to the descriptor shape.
				const adminPages = entry.adminPages?.map((p) => ({
					path: p.path,
					label: p.label ?? p.path,
					icon: p.icon,
					group: p.group,
				}));
				const adminWidgets:
					| Array<{
							id: string;
							title?: string;
							size?: "full" | "half" | "third";
					  }>
					| undefined = entry.adminWidgets?.map((w) => {
					const size: "full" | "half" | "third" | undefined =
						w.size === "full" || w.size === "half" || w.size === "third" ? w.size : undefined;
					return { id: w.id, title: w.title, size };
				});
				const resolved = adaptSandboxEntry(pluginDef, {
					id: entry.id,
					version: entry.version,
					entrypoint: "",
					capabilities: entry.capabilities,
					allowedHosts: entry.allowedHosts,
					// eslint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- adaptSandboxEntry copies storage through
					storage: entry.storage as never,
					adminPages,
					adminWidgets,
					settingsSchema: entry.settingsSchema,
					portableTextBlocks: entry.portableTextBlocks,
					fieldWidgets: entry.fieldWidgets,
					editorPanels: entry.editorPanels,
					editorActions: entry.editorActions,
					mcp: entry.mcp,
				});
				plugins.push(resolved);
				console.log(
					`EmDash: Loaded plugin ${entry.id}:${entry.version} in-process (sandbox bypassed)`,
				);
			} catch (error) {
				console.error(`EmDash: Failed to load sandboxed plugin ${entry.id} in-process:`, error);
			}
		}
		return plugins;
	}

	/**
	 * Load sandboxed plugins using SandboxRunner
	 */
	private static async loadSandboxedPlugins(
		deps: RuntimeDependencies,
		db: Kysely<Database>,
		mediaStorage?: Storage | null,
		siteInfo?: {
			siteName?: string;
			siteUrl?: string;
			locale?: string;
			trailingSlash?: "always" | "never" | "ignore";
		},
	): Promise<Map<string, SandboxedPluginInstance>> {
		// Check if sandboxing is enabled
		if (!deps.sandboxEnabled) {
			return sandboxedPluginCache;
		}

		// Create sandbox runner if not exists
		if (!sandboxRunner && deps.createSandboxRunner) {
			sandboxRunner = deps.createSandboxRunner(
				createSandboxRunnerOptions(
					{
						db,
						database: deps.config.database,
						beforeContentWrite: () => assertSiteWriteAllowed(db),
						taxonomyWrite: createTaxonomyAccessWithWrite(db),
						now: deps.now,
						mediaStorage: mediaStorage
							? {
									upload: (opts) =>
										mediaStorage.upload({
											key: opts.key,
											body: opts.body,
											contentType: opts.contentType,
										}),
									download: (key) => mediaStorage.download(key),
									delete: (key) => mediaStorage.delete(key),
								}
							: undefined,
					},
					siteInfo,
				),
			);
		}

		if (!sandboxRunner) {
			return sandboxedPluginCache;
		}

		// Check if the runner is actually available (has required bindings).
		// Warn regardless of whether there are plugins to load, so operators
		// see the issue even if no marketplace plugins are installed yet.
		if (!sandboxRunner.isAvailable()) {
			const reason = sandboxRunner.unavailableReason?.();
			console.warn(
				reason
					? `EmDash: Plugin sandbox is configured but not available on this platform: ${reason}. ` +
							"Sandboxed plugins will not be loaded."
					: "EmDash: Plugin sandbox is configured but not available on this platform. " +
							"Sandboxed plugins will not be loaded. " +
							"If using @emdash-cms/sandbox-workerd/sandbox, ensure workerd is installed.",
			);
			return sandboxedPluginCache;
		}

		if (deps.sandboxedPluginEntries.length === 0) {
			return sandboxedPluginCache;
		}

		// sandbox: false escape hatch is handled separately (before pipeline
		// creation) via loadBypassedPlugins. If we somehow reach here with the
		// flag set, just return — the plugins are already in the trusted pipeline.
		if (deps.sandboxBypassed) {
			return sandboxedPluginCache;
		}

		// Load each sandboxed plugin via sandbox runner
		for (const entry of deps.sandboxedPluginEntries) {
			const pluginKey = `${entry.id}:${entry.version}`;
			if (sandboxedPluginCache.has(pluginKey)) {
				continue;
			}

			try {
				const adminPages = entry.adminPages?.map((page) => ({
					path: page.path,
					label: page.label ?? page.path,
					icon: page.icon,
					group: page.group,
				}));
				const adminWidgets: PluginDashboardWidget[] | undefined = entry.adminWidgets?.map(
					(widget) => ({
						id: widget.id,
						title: widget.title,
						size:
							widget.size === "full" || widget.size === "half" || widget.size === "third"
								? widget.size
								: undefined,
					}),
				);
				warnDeprecatedPluginCapabilities(entry.id, entry.capabilities ?? []);
				const capabilities = normalizePluginCapabilities(entry.capabilities ?? []);

				// Build manifest from entry's declared config
				const manifest: PluginManifest = {
					id: entry.id,
					version: entry.version,
					capabilities,
					allowedHosts: entry.allowedHosts ?? [],
					storage: entry.storage ?? {},
					// Descriptors built before hook metadata was emitted must keep
					// working. Invoking an absent hook is a no-op in both runners.
					hooks: entry.hooks ?? [...HOOK_NAMES],
					routes: entry.routes ?? [],
					admin: {
						pages: adminPages,
						widgets: adminWidgets,
						settingsSchema: entry.settingsSchema,
						portableTextBlocks: entry.portableTextBlocks,
						fieldWidgets: entry.fieldWidgets,
						editorPanels: entry.editorPanels,
						editorActions: entry.editorActions,
					},
					mcp: entry.mcp,
				};

				const plugin = await sandboxRunner.load(manifest, entry.code);
				sandboxedPluginCache.set(pluginKey, plugin);
				sandboxedManifestCache.set(pluginKey, manifest);
				console.log(
					`EmDash: Loaded sandboxed plugin ${pluginKey} with capabilities: [${manifest.capabilities.join(", ")}]`,
				);

				if (manifest.routes.length > 0) {
					const routeMetaMap = new Map<string, RouteMeta>();
					for (const routeEntry of manifest.routes) {
						const normalized = normalizeManifestRoute(routeEntry);
						routeMetaMap.set(normalized.name, buildRouteMeta(normalized));
					}
					sandboxedRouteMetaCache.set(entry.id, routeMetaMap);
				} else {
					sandboxedRouteMetaCache.delete(entry.id);
				}
			} catch (error) {
				console.error(`EmDash: Failed to load sandboxed plugin ${entry.id}:`, error);
			}
		}

		return sandboxedPluginCache;
	}

	/**
	 * Cold-start load of all active sandboxed plugins for one install
	 * tier (marketplace or registry) from site-local R2.
	 *
	 * Mirrors the runtime snapshot reconciler but runs once at runtime
	 * creation, before request traffic arrives; the sync method runs on
	 * demand after install / update / uninstall handlers. `states` are the
	 * `_plugin_state` rows read in the cold-start batch.
	 */
	private static async loadInstalledSandboxedPlugins(
		source: "marketplace" | "registry",
		db: Kysely<Database>,
		storage: Storage,
		deps: RuntimeDependencies,
		cache: Map<string, SandboxedPluginInstance>,
		states: readonly PluginState[],
		siteInfo?: {
			siteName?: string;
			siteUrl?: string;
			locale?: string;
			trailingSlash?: "always" | "never" | "ignore";
		},
	): Promise<boolean> {
		// Ensure sandbox runner exists with media storage wired up.
		// (storage here is the media Storage adapter from the runtime.)
		if (!sandboxRunner && deps.createSandboxRunner) {
			sandboxRunner = deps.createSandboxRunner(
				createSandboxRunnerOptions(
					{
						db,
						database: deps.config.database,
						beforeContentWrite: () => assertSiteWriteAllowed(db),
						taxonomyWrite: createTaxonomyAccessWithWrite(db),
						now: deps.now,
						mediaStorage: {
							upload: (opts) =>
								storage.upload({
									key: opts.key,
									body: opts.body,
									contentType: opts.contentType,
								}),
							download: (key) => storage.download(key),
							delete: (key) => storage.delete(key),
						},
					},
					siteInfo,
				),
			);
		}
		// In sandbox bypass mode, marketplace plugins are loaded in-process
		// BEFORE pipeline creation by EmDashRuntime.create(). Skip here.
		if (deps.sandboxBypassed) return false;

		if (!sandboxRunner || !sandboxRunner.isAvailable()) {
			return false;
		}

		const keySet = source === "marketplace" ? marketplacePluginKeys : registryPluginKeys;

		for (const plugin of states.filter((state) => state.source === source)) {
			if (plugin.status !== "active") continue;

			// Marketplace plugins record the live version in
			// `marketplaceVersion`; registry plugins use `version` directly.
			const version =
				source === "marketplace" ? (plugin.marketplaceVersion ?? plugin.version) : plugin.version;
			const pluginKey = `${plugin.pluginId}:${version}`;

			// Skip if already loaded (shouldn't happen, but guard)
			if (cache.has(pluginKey)) continue;

			try {
				const bundle = await loadBundleFromR2(storage, plugin.pluginId, version, source);
				if (!bundle) {
					console.warn(`EmDash: ${source} plugin ${plugin.pluginId}@${version} not found in R2`);
					continue;
				}

				const loaded = await sandboxRunner.load(bundle.manifest, bundle.backendCode);
				cache.set(pluginKey, loaded);
				sandboxedManifestCache.set(pluginKey, bundle.manifest);
				keySet.add(pluginKey);

				// Cache manifest admin config for getManifest()
				marketplaceManifestCache.set(plugin.pluginId, {
					id: bundle.manifest.id,
					version: bundle.manifest.version,
					admin: bundle.manifest.admin,
					mcp: bundle.manifest.mcp,
					storage: bundle.manifest.storage,
					allowedHosts: bundle.manifest.allowedHosts,
					capabilities: bundle.manifest.capabilities,
				});

				// Cache route metadata from manifest for auth decisions
				if (bundle.manifest.routes.length > 0) {
					const routeMeta = new Map<string, RouteMeta>();
					for (const entry of bundle.manifest.routes) {
						const normalized = normalizeManifestRoute(entry);
						routeMeta.set(normalized.name, buildRouteMeta(normalized));
					}
					sandboxedRouteMetaCache.set(plugin.pluginId, routeMeta);
				}

				console.log(
					`EmDash: Loaded ${source} plugin ${pluginKey} with capabilities: [${bundle.manifest.capabilities.join(", ")}]`,
				);
			} catch (error) {
				console.error(`EmDash: Failed to load ${source} plugin ${plugin.pluginId}:`, error);
			}
		}
		return true;
	}

	/**
	 * Cold-start: load marketplace plugins in bypass mode (sandbox: false).
	 *
	 * Each active marketplace bundle is read, evaluated via data URL, adapted
	 * with adaptSandboxEntry, and returned as a ResolvedPlugin. The caller is
	 * responsible for merging these into allPipelinePlugins / configuredPlugins
	 * BEFORE the hook pipeline is created, so hooks and routes register in
	 * the trusted pipeline.
	 *
	 * Also caches manifest and route metadata so admin UI / getManifest() work.
	 *
	 * Returns ResolvedPlugins to be merged into the pipeline.
	 */
	private static async loadMarketplacePluginsBypassed(
		storage: Storage,
		states: readonly PluginState[],
	): Promise<ResolvedPlugin[]> {
		const resolved: ResolvedPlugin[] = [];
		const marketplacePlugins = states.filter((state) => state.source === "marketplace");
		if (marketplacePlugins.length === 0) return resolved;

		console.info(
			"EmDash: Sandbox disabled (sandbox: false). " +
				"Marketplace plugins will run in-process without isolation.",
		);

		const { adaptSandboxEntry } = await import("./plugins/adapt-sandbox-entry.js");

		for (const plugin of marketplacePlugins) {
			if (plugin.status !== "active") continue;
			const version = plugin.marketplaceVersion ?? plugin.version;
			try {
				const bundle = await loadBundleFromR2(storage, plugin.pluginId, version);
				if (!bundle) {
					console.warn(`EmDash: Marketplace plugin ${plugin.pluginId}@${version} not found in R2`);
					continue;
				}

				// Cache manifest and route metadata for admin UI and route auth
				marketplaceManifestCache.set(plugin.pluginId, {
					id: bundle.manifest.id,
					version: bundle.manifest.version,
					admin: bundle.manifest.admin,
					mcp: bundle.manifest.mcp,
					storage: bundle.manifest.storage,
					allowedHosts: bundle.manifest.allowedHosts,
					capabilities: bundle.manifest.capabilities,
				});
				if (bundle.manifest.routes.length > 0) {
					const routeMeta = new Map<string, RouteMeta>();
					for (const entry of bundle.manifest.routes) {
						const normalized = normalizeManifestRoute(entry);
						routeMeta.set(normalized.name, buildRouteMeta(normalized));
					}
					sandboxedRouteMetaCache.set(plugin.pluginId, routeMeta);
				}

				// Evaluate the bundled ESM and adapt it as a trusted plugin
				const dataUrl = `data:text/javascript;base64,${Buffer.from(bundle.backendCode).toString("base64")}`;
				// eslint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- dynamic module from trusted bundle (built by plugin-cli); adaptSandboxEntry validates required fields.
				const pluginModule = (await import(/* @vite-ignore */ dataUrl)) as Record<string, unknown>;
				const pluginDef = (pluginModule.default ?? pluginModule) as Parameters<
					typeof adaptSandboxEntry
				>[0];
				const adapted = adaptSandboxEntry(pluginDef, {
					id: bundle.manifest.id,
					version: bundle.manifest.version,
					entrypoint: "",
					capabilities: bundle.manifest.capabilities ?? [],
					allowedHosts: bundle.manifest.allowedHosts ?? [],
					// eslint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- adaptSandboxEntry copies storage through
					storage: (bundle.manifest.storage ?? {}) as never,
					adminPages: bundle.manifest.admin?.pages,
					adminWidgets: bundle.manifest.admin?.widgets?.map((w) => ({
						id: w.id,
						title: w.title,
						size: w.size === "full" || w.size === "half" || w.size === "third" ? w.size : undefined,
					})),
					settingsSchema: bundle.manifest.admin?.settingsSchema,
					editorPanels: bundle.manifest.admin?.editorPanels,
					editorActions: bundle.manifest.admin?.editorActions,
					mcp: bundle.manifest.mcp,
				});
				resolved.push(adapted);
				console.log(
					`EmDash: Loaded marketplace plugin ${plugin.pluginId}@${version} in-process (sandbox bypassed)`,
				);
			} catch (error) {
				console.error(
					`EmDash: Failed to load marketplace plugin ${plugin.pluginId} in-process:`,
					error,
				);
			}
		}
		return resolved;
	}

	/**
	 * Resolve exclusive hook selections on startup.
	 *
	 * Delegates to the shared resolveExclusiveHooks() in hooks.ts.
	 * The runtime version considers all pipeline providers as "active" since
	 * the pipeline was already built from only active/enabled plugins.
	 */
	private static async resolveExclusiveHooks(
		pipeline: HookPipeline,
		db: Kysely<Database>,
		deps: RuntimeDependencies,
		storedSelections?: ReadonlyMap<string, string | undefined>,
	): Promise<void> {
		const exclusiveHookNames = pipeline.getRegisteredExclusiveHooks();
		if (exclusiveHookNames.length === 0) return;

		let optionsRepo: OptionsRepository;
		try {
			optionsRepo = new OptionsRepository(db);
		} catch {
			return; // Options table may not exist yet
		}

		// Build preferred hints from sandboxed plugin entries
		const preferredHints = new Map<string, string[]>();
		for (const entry of deps.sandboxedPluginEntries) {
			if (entry.preferred && entry.preferred.length > 0) {
				preferredHints.set(entry.id, entry.preferred);
			}
		}

		// The pipeline was created from only enabled plugins, so all providers
		// in it are active. The isActive check always returns true.
		const smtpFromEnv = isSmtpEnvConfigured();
		await resolveExclusiveHooksShared({
			pipeline,
			isActive: () => true,
			getOption: (key) => optionsRepo.get<string>(key),
			getOptions: async (keys) => {
				const unread = keys.filter((key) => !storedSelections?.has(key));
				const selections =
					unread.length > 0 ? await optionsRepo.getMany<string>(unread) : new Map<string, string>();
				for (const key of keys) {
					const value = storedSelections?.get(key);
					if (value !== undefined) selections.set(key, value);
				}
				return selections;
			},
			setOption: (key, value) => optionsRepo.set(key, value),
			deleteOption: async (key) => {
				await optionsRepo.delete(key);
			},
			preferredHints,
			// Env-configured SMTP gives way to an email plugin. Without env config,
			// SMTP serves email only once selected in Settings → Email.
			fallbackProviders: new Set([
				DEFAULT_COMMENT_MODERATOR_PLUGIN_ID,
				...(smtpFromEnv ? [SMTP_EMAIL_PLUGIN_ID] : []),
				DEV_CONSOLE_EMAIL_PLUGIN_ID,
			]),
			manualProviders: smtpFromEnv ? undefined : new Set([SMTP_EMAIL_PLUGIN_ID]),
		});
	}

	// =========================================================================
	// Manifest
	// =========================================================================

	/**
	 * Build the admin manifest from the live database.
	 *
	 * Used by the admin UI (sidebar collections, content editor field
	 * dispatch, manifest endpoint) and by WordPress import — it's never
	 * read on a public request, so this isn't on any anonymous hot path.
	 *
	 * No cross-request cache. The previous worker-isolate cache produced
	 * a class of cross-isolate staleness bugs (#776, #873, #876, #877)
	 * because Cloudflare Workers keeps multiple warm isolates per region
	 * and there's no fan-out primitive to invalidate them in step. The
	 * cache existed to amortize an N+1 schema query pattern; now that
	 * `listCollectionsWithFields()` does the same work in two queries,
	 * the rebuild is fast enough to pay on every admin request.
	 *
	 * Within a single request, `requestCached` deduplicates concurrent
	 * callers (the manifest endpoint and an admin SSR template, say).
	 */
	getManifest(): Promise<EmDashManifest> {
		return requestCached("emdash:manifest", () => this._buildManifest());
	}

	/**
	 * Build the manifest from the database.
	 *
	 * Constant query shapes via `listCollectionsWithFields()` — one query
	 * for collections, one batched query for fields (chunked at
	 * `SQL_BATCH_SIZE` collection IDs to stay under D1's bound-parameter
	 * limit). Typical sites stay well under the chunk threshold, so this
	 * is two queries in practice; never N+1.
	 */
	private async _buildManifest(): Promise<EmDashManifest> {
		// Build collections from the live database.
		// Use this.db (ALS-aware getter) so playground mode picks up the
		// per-session DO database instead of the hardcoded singleton.
		const manifestCollections = await buildManifestCollections({}, this.db);

		// Build plugins manifest
		const manifestPlugins: Record<
			string,
			{
				version?: string;
				enabled?: boolean;
				sandboxed?: boolean;
				adminMode?: "react" | "blocks" | "none";
				adminPages?: Array<{ path: string; label?: string; icon?: string; group?: string }>;
				dashboardWidgets?: Array<{
					id: string;
					title?: string;
					size?: string;
				}>;
				portableTextBlocks?: Array<{
					type: string;
					label: string;
					icon?: string;
					description?: string;
					placeholder?: string;
					fields?: Element[];
					category?: string;
				}>;
				fieldWidgets?: Array<{
					name: string;
					label: string;
					fieldTypes: string[];
					elements?: Element[];
				}>;
				editorPanels?: PluginManifest["admin"]["editorPanels"];
				editorActions?: PluginManifest["admin"]["editorActions"];
			}
		> = {};

		for (const plugin of this.configuredPlugins) {
			const status = this.pluginStates.get(plugin.id);
			const enabled = status === undefined || status === "active";

			// Determine admin mode: has admin entry → react, has pages/widgets → blocks, else none
			const hasAdminEntry = !!plugin.admin?.entry;
			const hasAdminPages = (plugin.admin?.pages?.length ?? 0) > 0;
			const hasWidgets = (plugin.admin?.widgets?.length ?? 0) > 0;
			const hasEditorExtensions =
				(plugin.admin?.editorPanels?.length ?? 0) > 0 ||
				(plugin.admin?.editorActions?.length ?? 0) > 0;
			let adminMode: "react" | "blocks" | "none" = "none";
			if (hasAdminEntry) {
				adminMode = "react";
			} else if (hasAdminPages || hasWidgets || hasEditorExtensions) {
				adminMode = "blocks";
			}

			manifestPlugins[plugin.id] = {
				version: plugin.version,
				enabled,
				adminMode,
				adminPages: plugin.admin?.pages ?? [],
				dashboardWidgets: plugin.admin?.widgets ?? [],
				portableTextBlocks: plugin.admin?.portableTextBlocks,
				fieldWidgets: plugin.admin?.fieldWidgets,
				editorPanels: plugin.admin?.editorPanels,
				editorActions: plugin.admin?.editorActions,
			};
		}

		// Add sandboxed plugins (use entries for admin config)
		for (const entry of this.sandboxedPluginEntries) {
			const status = this.pluginStates.get(entry.id);
			const enabled = status === undefined || status === "active";

			const hasAdminPages = (entry.adminPages?.length ?? 0) > 0;
			const hasWidgets = (entry.adminWidgets?.length ?? 0) > 0;
			const hasEditorExtensions =
				(entry.editorPanels?.length ?? 0) > 0 || (entry.editorActions?.length ?? 0) > 0;

			manifestPlugins[entry.id] = {
				version: entry.version,
				enabled,
				sandboxed: true,
				// `adminMode` reflects only admin pages/widgets. A plugin can
				// contribute portableTextBlocks/fieldWidgets with adminMode "none" —
				// the admin reads those from the manifest regardless, so don't gate
				// admin contributions on `adminMode`.
				adminMode: hasAdminPages || hasWidgets || hasEditorExtensions ? "blocks" : "none",
				adminPages: entry.adminPages ?? [],
				dashboardWidgets: entry.adminWidgets ?? [],
				portableTextBlocks: entry.portableTextBlocks,
				fieldWidgets: entry.fieldWidgets,
				editorPanels: entry.editorPanels,
				editorActions: entry.editorActions,
			};
		}

		// Add marketplace-installed plugins (dynamically loaded from R2)
		for (const [pluginId, meta] of marketplaceManifestCache) {
			// Skip if already included from build-time config
			if (manifestPlugins[pluginId]) continue;

			const status = this.pluginStates.get(pluginId);
			const enabled = status === "active";

			const pages = meta.admin?.pages;
			const widgets = meta.admin?.widgets;
			const hasAdminPages = (pages?.length ?? 0) > 0;
			const hasWidgets = (widgets?.length ?? 0) > 0;
			const hasEditorExtensions =
				(meta.admin?.editorPanels?.length ?? 0) > 0 || (meta.admin?.editorActions?.length ?? 0) > 0;

			manifestPlugins[pluginId] = {
				version: meta.version,
				enabled,
				sandboxed: true,
				adminMode: hasAdminPages || hasWidgets || hasEditorExtensions ? "blocks" : "none",
				adminPages: pages ?? [],
				dashboardWidgets: widgets ?? [],
				editorPanels: meta.admin?.editorPanels,
				editorActions: meta.admin?.editorActions,
			};
		}

		// Build taxonomies from database
		let manifestTaxonomies: Array<{
			id: string;
			name: string;
			label: string;
			labelSingular?: string;
			hierarchical: boolean;
			collections: string[];
			locale: string;
			translationGroup: string;
		}> = [];
		let taxonomyDefinitionLocales: string[] = [];
		try {
			const rows = await selectTaxonomyDefs(this.db).orderBy("d.name").execute();
			taxonomyDefinitionLocales = rows.map((row) => row.locale);
			manifestTaxonomies = rows.map((row) => ({
				id: row.id,
				name: row.name,
				label: row.label,
				labelSingular: row.label_singular ?? undefined,
				hierarchical: row.hierarchical === 1,
				collections: parseStringArray(row.collections).toSorted(),
				locale: row.locale,
				translationGroup: row.translation_group ?? row.id,
			}));
		} catch (error) {
			console.debug("EmDash: Could not load taxonomy definitions:", error);
		}

		try {
			const configuredLocales = virtualConfig?.i18n?.locales ?? getI18nConfig()?.locales ?? [];
			await warnAboutUnconfiguredTaxonomyLocales(
				this.db,
				configuredLocales,
				taxonomyDefinitionLocales,
			);
		} catch (error) {
			console.warn("[i18n] taxonomy locale diagnostic failed:", error);
		}

		// Build manifest hash
		const manifestHash = await hashString(
			JSON.stringify(collectionsForHash(manifestCollections)) +
				JSON.stringify(manifestPlugins) +
				JSON.stringify(manifestTaxonomies),
		);

		// Determine auth mode
		const authMode = getAuthMode(this.config);
		const authModeValue = authMode.type === "external" ? authMode.providerType : "passkey";

		// Include i18n config if enabled (read from virtual module to avoid SSR module singleton mismatch)
		const i18nConfig = virtualConfig?.i18n ?? getI18nConfig();
		const i18n =
			i18nConfig && i18nConfig.locales && i18nConfig.locales.length > 1
				? {
						defaultLocale: i18nConfig.defaultLocale,
						locales: i18nConfig.locales,
						prefixDefaultLocale: i18nConfig.prefixDefaultLocale,
					}
				: undefined;

		const { registry, error: registryConfigurationError } = resolveManifestRegistryConfig(
			getRegistryConfigInput(this.config.registry),
		);
		if (registryConfigurationError) {
			console.error(
				`EmDash registry configuration error in ${registryConfigurationError.field} (${registryConfigurationError.code})`,
			);
		}

		return {
			version: VERSION,
			commit: COMMIT,
			astroVersion: this.config.astroVersion,
			hash: manifestHash,
			collections: manifestCollections,
			plugins: manifestPlugins,
			taxonomies: manifestTaxonomies,
			authMode: authModeValue,
			i18n,
			basePath: getBasePath(),
			contentLocale: {
				defaultLocale: i18nConfig?.defaultLocale ?? "en",
				implicit: i18nConfig === null,
			},
			marketplace: !!this.config.marketplace,
			sandboxEnabled: this.runtimeDeps.sandboxEnabled && this.runtimeDeps.sandboxBypassed !== true,
			registry,
			registryConfigurationError,
		};
	}

	/**
	 * Whether read-only mode is on, read on the primary database. On SQLite,
	 * libSQL and D1 that is the singleton: a request's scoped db can be a D1
	 * session that reads a replica, while the singleton goes through the plain
	 * binding. Elsewhere the singleton's connection can belong to an earlier
	 * request, so the request's own db is used, which for EmDash routes reads
	 * the primary uncached.
	 */
	async isSiteReadOnlyOnPrimary(): Promise<boolean> {
		const usesRequestDb = getRequestContext()?.dbIsIsolated || !isSqlite(this._db);
		return isSiteReadOnly(usesRequestDb ? this.db : this._db);
	}

	/**
	 * Repair missing or empty FTS indexes on demand, at most once per worker
	 * lifetime. Search endpoints check existence and emptiness only: row-count
	 * verification scans entire content and FTS tables on D1, even for healthy indexes.
	 * Full drift checks remain available through FTSManager.verifyAndRepairAll().
	 *
	 * Uses the runtime's singleton database (`this._db`) rather than the
	 * request-scoped DB. Verify reads only, but `rebuildIndex` writes, and
	 * a GET search request on D1 carries a `first-unconstrained` session
	 * that's free to route at a read replica — unsafe for writes. The
	 * singleton always goes through the default binding, which the D1
	 * adapter will promote to `first-primary` for write statements.
	 *
	 * Safe to call concurrently: repeated callers share the same in-flight
	 * promise. Errors are swallowed internally so callers don't need to
	 * defend against FTS not existing yet (pre-setup).
	 */
	async ensureSearchHealthy(): Promise<void> {
		// Non-SQLite has no FTS to verify; the check is a cheap synchronous
		// branch, no need to cache it.
		if (!isSqlite(this._db)) return;
		try {
			await singleFlightCached(
				this._searchHealthCache,
				async () => {
					try {
						const ftsManager = new FTSManager(this._db);
						const repaired = await ftsManager.verifyAndRepairAll({ checkRowCounts: false });
						if (repaired > 0) {
							console.log(`Repaired ${repaired} missing or empty FTS index(es)`);
						}
					} catch {
						// FTS tables may not exist yet (pre-setup). Non-fatal — cache
						// the "checked" state regardless so we don't re-scan.
					}
				},
				{ anchor: (promise) => after(() => promise), ownerTimeoutMs: 30_000 },
			);
		} catch {
			// This check is best-effort and must never fail the calling request.
			// The inner body already swallows verify errors; this guards the
			// outer failure modes (owner timeout, waiter give-up) so a slow FTS
			// scan degrades to "unverified", not a 500 on admin/search routes.
		}
	}

	// =========================================================================
	// Content Handlers
	// =========================================================================

	async handleContentList(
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
			dateField?: ContentDateField;
			dateFrom?: string;
			dateTo?: string;
			bylines?: string[];
			bylinesNone?: boolean;
			includeInferredBylines?: boolean;
			fieldFilters?: ContentFieldFilters;
		},
	) {
		return handleContentList(this.db, collection, params);
	}

	async handleContentAuthors(collection: string, options?: { includeEmail?: boolean }) {
		return handleContentAuthors(this.db, collection, options);
	}

	async handleContentGet(
		collection: string,
		id: string,
		locale?: string,
		referenceOptions?: { includeDrafts: boolean },
		draftOptions?: { includeStagedSlug?: boolean },
	) {
		const result = await handleContentGet(this.db, collection, id, locale, referenceOptions);
		return this.hydrateDraftData(result, draftOptions);
	}

	async handleContentGetById(collection: string, id: string) {
		return handleContentGetById(this.db, collection, id);
	}

	async handleContentGetIncludingTrashed(collection: string, id: string, locale?: string) {
		const result = await handleContentGetIncludingTrashed(this.db, collection, id, locale);
		return this.hydrateDraftData(result);
	}

	/**
	 * Resolve the entry a write targets. A slug shared by more than one locale
	 * fails with AMBIGUOUS_LOCALE unless `locale` is given.
	 */
	async handleContentGetForWrite(
		collection: string,
		id: string,
		locale?: string,
		options: { includeTrashed?: boolean } = {},
	) {
		const result = options.includeTrashed
			? await handleContentGetIncludingTrashed(this.db, collection, id, locale, {
					refuseAmbiguousSlug: true,
				})
			: await handleContentGet(this.db, collection, id, locale, undefined, {
					refuseAmbiguousSlug: true,
				});
		return this.hydrateDraftData(result);
	}

	/**
	 * If the response item has a `draftRevisionId`, replace `item.data` with
	 * the draft revision's data and expose the original published values as
	 * `liveData`. This makes the content_get / content_update round-trip
	 * intuitive — read returns the latest content the caller has saved
	 * (their pending draft), with the previously-published values still
	 * accessible for compare-style flows.
	 *
	 * No-op when no draft exists or the response is an error.
	 */
	private async hydrateDraftData<T>(
		result: T,
		options: { includeStagedSlug?: boolean; strict?: boolean; stagedRevision?: Revision } = {},
	): Promise<T> {
		if (!result || typeof result !== "object") return result;
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- shape probed below
		const r = result as {
			success?: boolean;
			data?: { item?: Record<string, unknown> };
		};
		if (!r.success || !r.data?.item) return result;
		const item = r.data.item;
		const draftRevisionId = typeof item.draftRevisionId === "string" ? item.draftRevisionId : null;
		if (!draftRevisionId) return result;
		try {
			const revision =
				options.stagedRevision?.id === draftRevisionId
					? options.stagedRevision
					: await new RevisionRepository(this.db).findById(draftRevisionId);
			if (!revision) {
				if (options.strict) throw new Error(`Draft revision not found: ${draftRevisionId}`);
				return result;
			}
			const liveData =
				item.data && typeof item.data === "object"
					? // eslint-disable-next-line typescript/no-unsafe-type-assertion -- narrowed to object above
						(item.data as Record<string, unknown>)
					: {};
			// Strip leading-underscore keys (`_slug`, `_rev`, etc.) from the
			// revision data — those are handler-internal markers and don't
			// belong in the surfaced `data` field. Match syncDataColumns at
			// content.ts:~1119.
			const revisionData: Record<string, unknown> = {};
			for (const [key, value] of Object.entries(revision.data)) {
				if (!key.startsWith("_")) revisionData[key] = value;
			}
			const mergedData = { ...liveData, ...revisionData };
			// Return a clone rather than mutating in place. The response
			// object isn't retained by the runtime today, but a future
			// request-cache layer would observe stale-after-mutation bugs;
			// cloning closes that footgun.
			// `r.data` was narrowed to `{ item?: ... }` at the top of this
			// method; spread its other keys (e.g. `_rev`) alongside the
			// hydrated item without going back through `unknown`.
			const stagedSlug = readStagedSlug(revision.data);
			return {
				...result,
				// eslint-disable-next-line typescript/no-unsafe-type-assertion -- shape preserved; result has been narrowed to the {success,data:{item}} envelope
				data: {
					...r.data,
					item: {
						...item,
						...(options.includeStagedSlug && stagedSlug !== undefined ? { slug: stagedSlug } : {}),
						data: mergedData,
						liveData,
					},
				},
			};
		} catch (error) {
			if (options.strict) throw error;
			// Non-fatal — fall back to the unhydrated response. Log so the
			// failure isn't completely silent (the response will look stale
			// to the caller but no error is raised).
			console.error("[emdash] draft hydration failed:", error);
			return result;
		}
	}

	async handleContentCreate(
		collection: string,
		body: {
			data: Record<string, unknown>;
			seo?: ContentWriteInput["seo"];
			slug?: string | null;
			status?: string;
			authorId?: string;
			bylines?: Array<{ bylineId: string; roleLabel?: string | null }>;
			locale?: string;
			translationOf?: string;
			taxonomies?: Record<string, string[]>;
			references?: Record<string, string[]>;
			actor?: ActorInfo;
			migrateBlocks?: boolean;
			replaceBlocks?: boolean;
		},
		options: { skipSaveHooks?: boolean; excludeAfterSavePluginId?: string } = {},
	) {
		const actor = body.actor ? { ...body.actor } : undefined;
		let locale: string;
		try {
			locale = resolveContentCreateLocale(body.locale);
		} catch (error) {
			return {
				success: false as const,
				error: {
					code: "VALIDATION_ERROR",
					message: error instanceof Error ? error.message : "Invalid locale",
				},
			};
		}

		let translationSource: ContentItemInternal | null = null;
		let sharedFieldSlugs: string[] = [];
		if (body.translationOf) {
			const repo = new ContentRepository(this.db);
			const source = await repo.findById(collection, body.translationOf);
			if (!source) {
				return {
					success: false as const,
					error: { code: "NOT_FOUND", message: "Translation source content not found" },
				};
			}
			translationSource = source;
			sharedFieldSlugs = (
				await this.db
					.selectFrom("_emdash_fields as field")
					.innerJoin("_emdash_collections as collection", "collection.id", "field.collection_id")
					.select(["field.slug", "field.type", "field.validation"])
					.where("collection.slug", "=", collection)
					.where("field.translatable", "=", 0)
					.execute()
			)
				// A storage-less field has nothing in `data` worth sharing: its
				// selection is keyed by translation group, so every translation
				// already reads the same edges. What the source row does carry under
				// that slug is the frozen column a field bound after the fact left
				// behind, and copying it would send a key `data` no longer accepts.
				.filter((field) => !isStoragelessFieldRow(field))
				.map((field) => field.slug);
			const siblings = await repo.findTranslations(
				collection,
				source.translationGroup ?? source.id,
			);
			if (siblings.some((sibling) => sibling.locale?.toLowerCase() === locale.toLowerCase())) {
				return {
					success: false as const,
					error: {
						code: "CONFLICT",
						message: `Translation already exists in locale "${locale}" for this content item`,
					},
				};
			}
		}

		const saveHookDetails = {
			locale,
			...(body.translationOf ? { translationOf: body.translationOf } : {}),
			...(actor ? { editedBy: [actor.id] } : {}),
		};

		const collectionInfo = await this.schemaRegistry
			.getCollectionWithFields(collection)
			.catch(() => null);

		// Run beforeSave hooks (trusted plugins)
		let processedData = body.data;
		let hookSlug: string | undefined;
		if (!options.skipSaveHooks && this.hooks.hasHooks("content:beforeSave")) {
			const hookData = collectionInfo
				? await inferBlockTypes(collectionInfo, body.data, () =>
						Promise.resolve(translationSource?.data),
					)
				: body.data;
			try {
				const hookResult = await this.hooks.runContentBeforeSave(
					hookData,
					collection,
					true,
					undefined,
					actor,
					saveHookDetails,
					collectionInfo ? new Set(collectionInfo.fields.map((field) => field.slug)) : undefined,
				);
				processedData = hookResult.content;
				hookSlug = hookResult.slug;
			} catch (error) {
				return beforeSaveFailure(error);
			}
		}

		if (translationSource) {
			processedData = { ...processedData };
			for (const slug of sharedFieldSlugs) {
				if (Object.hasOwn(translationSource.data, slug)) {
					processedData[slug] = translationSource.data[slug];
				} else {
					delete processedData[slug];
				}
			}
		}
		const resolvedBlockTypes = collectionInfo?.fields.some((field) => field.type === "blocks")
			? await resolveBlockTypes(this.db)
			: undefined;
		if (collectionInfo) {
			try {
				processedData = await normalizeBlocksData(
					this.db,
					collectionInfo,
					processedData,
					translationSource?.data,
					{
						migrateBlocks: body.migrateBlocks,
						replaceBlocks: body.replaceBlocks,
					},
					false,
					resolvedBlockTypes,
				);
			} catch (error) {
				if (error instanceof SchemaError) {
					return {
						success: false as const,
						error: { code: error.code, message: error.message, details: error.details },
					};
				}
				throw error;
			}
		}

		processedData = await this.normalizeFieldValues(
			collection,
			processedData,
			collectionInfo,
			resolvedBlockTypes,
		);

		// Validate against the collection schema. Hook output is validated
		// rather than `body.data` so plugins that mutate field values can't
		// sneak invalid data past.
		const { validateContentData } = await import("./api/handlers/validation.js");
		const validation = await validateContentData(this.db, collection, processedData, {
			partial: false,
			collectionWithFields: collectionInfo,
		});
		if (!validation.ok) {
			return {
				success: false as const,
				error: validation.error,
			};
		}

		// Create the content
		const {
			actor: _discardedActor,
			migrateBlocks: _discardedMigrateBlocks,
			replaceBlocks: _discardedReplaceBlocks,
			...contentBody
		} = body;
		const result = await handleContentCreate(this.db, collection, {
			...contentBody,
			...(hookSlug === undefined ? {} : { slug: hookSlug }),
			data: processedData,
			locale,
			authorId: body.authorId,
			bylines: body.bylines,
		});
		if (result.success && result.data) {
			await this.refreshContentUsageAfterSuccessfulWrite(collection, [result.data.item.id]);
		}

		// Run afterSave hooks (fire-and-forget)
		if (!options.skipSaveHooks && result.success && result.data) {
			this.runAfterSaveHooks(
				contentItemToRecord(result.data.item),
				collection,
				true,
				actor,
				options.excludeAfterSavePluginId,
				{ ...saveHookDetails, locale: result.data.item.locale ?? locale },
			);
		}

		return result;
	}

	async handleContentUpdate(
		collection: string,
		id: string,
		body: {
			data?: Record<string, unknown>;
			slug?: string | null;
			status?: string;
			authorId?: string | null;
			bylines?: Array<{ bylineId: string; roleLabel?: string | null }>;
			seo?: {
				title?: string | null;
				description?: string | null;
				image?: string | null;
				canonical?: string | null;
				noIndex?: boolean;
			};
			taxonomies?: Record<string, string[]>;
			references?: Record<string, string[]>;
			/** The lists this save was based on. A stored list that differs fails it with `LIST_CONFLICT`. */
			expected?: ListPreconditions;
			publishedAt?: string | null;
			locale?: string;
			/** Replace the previous autosave revision after staging this save. */
			skipRevision?: boolean;
			_rev?: string;
			/**
			 * Acting user for this save. Used for revision attribution and
			 * passed to content hooks; never changes entry ownership.
			 */
			actor?: ActorInfo;
			/** Users whose edits this save holds, latest first. Defaults to the actor alone. */
			editedBy?: readonly string[];
			migrateBlocks?: boolean;
			replaceBlocks?: boolean;
		},
		/** `exactId` addresses the entry by its ID only, never by slug. */
		options: { skipSaveHooks?: boolean; exactId?: boolean } = {},
	) {
		const actor = body.actor ? { ...body.actor } : undefined;
		const exactId = { exactId: options.exactId === true };

		// Resolve slug → ID if needed (before any lookups)
		const repo = new ContentRepository(this.db);
		const resolvedItem = exactId.exactId
			? await repo.findById(collection, id)
			: await repo.findByIdOrSlug(collection, id, body.locale);
		const resolvedId = resolvedItem?.id ?? id;
		// The entry's draft revision as read before any write here, shared by the steps that read it.
		const draftBaseReads = new Map<string, ReturnType<RevisionRepository["findDraftBase"]>>();
		const loadFirstDraftBase = (revisionId: string) => {
			let read = draftBaseReads.get(revisionId);
			if (!read) {
				read = new RevisionRepository(this.db).findDraftBase(revisionId);
				read.catch(() => draftBaseReads.delete(revisionId));
				draftBaseReads.set(revisionId, read);
			}
			return read;
		};
		const checksLists = Boolean(body.expected?.bylines || body.expected?.references);

		// Validate _rev early — before draft revision writes which modify the version.
		// The draft UPDATE is conditioned on the row checked here, and the token
		// reaches the column handler only when no draft revision was staged, since
		// staging advances the version the token encodes.
		if (body._rev) {
			if (!resolvedItem) {
				return {
					success: false as const,
					error: { code: "NOT_FOUND", message: `Content item not found: ${id}` },
				};
			}
			const revCheck = validateRev(body._rev, resolvedItem);
			if (!revCheck.valid) {
				if (checksLists) return listConflict();
				return {
					success: false as const,
					error: { code: "CONFLICT", message: revCheck.message },
				};
			}
		}
		const {
			_rev: _discardedRev,
			actor: _discardedActor,
			editedBy: passedEditors,
			migrateBlocks,
			replaceBlocks,
			expected,
			...bodyWithoutRev
		} = body;
		// The lists are compared once, so every write below is conditioned on the entry as it was
		// read before them: a write in between changes its version.
		let revGuard = body._rev;
		if (expected && checksLists) {
			if (!resolvedItem) {
				return {
					success: false as const,
					error: { code: "NOT_FOUND", message: `Content item not found: ${id}` },
				};
			}
			if (!(await listsMatch(this.db, collection, resolvedItem, expected))) return listConflict();
			revGuard ??= encodeRev(resolvedItem);
		}
		const editedBy = passedEditors?.length ? [...new Set(passedEditors)] : undefined;
		const blockWriteOptions = { migrateBlocks, replaceBlocks };
		const saveHookEditors: ContentSaveHookDetails = {
			editedBy: editedBy ?? (actor ? [actor.id] : undefined),
		};

		// Loaded once and threaded through normalization, the stale-key drop and the draft
		// merge below: each of those needs the field list and the registry does not cache.
		// Slug-only and reference-only saves also need the collection's revision support.
		let collectionInfo: CollectionWithFields | null = null;
		if (bodyWithoutRev.data || bodyWithoutRev.references || bodyWithoutRev.slug !== undefined) {
			try {
				collectionInfo = await this.schemaRegistry.getCollectionWithFields(collection);
			} catch (error) {
				console.error("Content update error:", error);
				return {
					success: false as const,
					error: { code: "CONTENT_UPDATE_ERROR", message: "Failed to update content" },
				};
			}
		}
		const knownFieldSlugs = new Set((collectionInfo?.fields ?? []).map((f) => f.slug));
		// Staging a draft and writing live columns are two writes, so a list conflict between them
		// would leave the draft staged. A save based on a read of the lists makes only one of them.
		if (
			checksLists &&
			collectionInfo?.supports?.includes("revisions") &&
			Object.entries(bodyWithoutRev).some(
				([key, value]) => value !== undefined && !DRAFT_ONLY_UPDATE_KEYS.has(key),
			)
		) {
			return {
				success: false as const,
				error: {
					code: "VALIDATION_ERROR",
					message:
						"A save with `expected` can't change draft and live values together in a collection with revisions. Send them as two saves.",
				},
			};
		}

		// A collection that keeps drafts merges `data` into a revision instead of
		// writing columns, so a reference field's slug would land in the revision
		// JSON and never reach the check the column writer's own path makes. Both
		// operands are already in hand here, so the check costs nothing.
		if (bodyWithoutRev.data && collectionInfo) {
			const storageless = new Set(
				collectionInfo.fields.filter(isStoragelessField).map((field) => field.slug),
			);
			const changed = changedStoragelessDataKeys(
				storageless,
				bodyWithoutRev.data,
				resolvedItem?.data ?? {},
			);
			if (changed.length > 0) return storagelessDataKeyError(changed);
		}

		const submittedData =
			bodyWithoutRev.data ?? (bodyWithoutRev.slug !== undefined ? {} : undefined);
		let processedData = submittedData;
		let resolvedBlockTypes: Awaited<ReturnType<typeof resolveBlockTypes>> | undefined;
		if (submittedData) {
			if (!options.skipSaveHooks && this.hooks.hasHooks("content:beforeSave")) {
				const hookData = collectionInfo
					? await inferBlockTypes(collectionInfo, submittedData, async () => {
							if (resolvedItem?.draftRevisionId && collectionInfo.supports?.includes("revisions")) {
								const draft = await loadFirstDraftBase(resolvedItem.draftRevisionId);
								return draft?.data ?? resolvedItem.data;
							}
							return resolvedItem?.data;
						})
					: submittedData;
				try {
					const hookResult = await this.hooks.runContentBeforeSave(
						hookData,
						collection,
						false,
						resolvedItem?.id,
						actor,
						resolvedItem?.locale
							? { ...saveHookEditors, locale: resolvedItem.locale }
							: saveHookEditors,
						collectionInfo ? knownFieldSlugs : undefined,
					);
					processedData = hookResult.content;
					if (hookResult.slug !== undefined) bodyWithoutRev.slug = hookResult.slug;
				} catch (error) {
					return beforeSaveFailure(error);
				}
			}

			processedData = await this.normalizeFieldValues(
				collection,
				processedData!,
				collectionInfo,
				undefined,
				false,
			);

			// Drop unknown field keys the entry already stores (e.g. a deleted field
			// stranded in a draft revision) before validation, while still rejecting
			// unknown keys the entry has never stored.
			if (collectionInfo?.fields) {
				processedData = await this.dropUnknownKeysAlreadyStored(
					processedData,
					resolvedItem,
					knownFieldSlugs,
					loadFirstDraftBase,
				);
			}
			if (
				collectionInfo?.fields.some(
					(field) => field.type === "blocks" && Object.hasOwn(processedData!, field.slug),
				)
			) {
				resolvedBlockTypes = await resolveBlockTypes(this.db);
			}

			if (!collectionInfo?.supports?.includes("revisions")) {
				if (collectionInfo) {
					try {
						processedData = await normalizeBlocksData(
							this.db,
							collectionInfo,
							processedData,
							resolvedItem?.data,
							blockWriteOptions,
							true,
							resolvedBlockTypes,
						);
						processedData = await this.normalizeFieldValues(
							collection,
							processedData,
							collectionInfo,
							resolvedBlockTypes,
						);
					} catch (error) {
						if (error instanceof SchemaError) {
							return {
								success: false as const,
								error: { code: error.code, message: error.message, details: error.details },
							};
						}
						throw error;
					}
				}
				const { validateContentData } = await import("./api/handlers/validation.js");
				const validation = await validateContentData(this.db, collection, processedData, {
					partial: true,
					collectionWithFields: collectionInfo,
				});
				if (!validation.ok) {
					return {
						success: false as const,
						error: validation.error,
					};
				}
			}
		}

		// Draft-aware revision handling (if collection supports revisions)
		// Content table columns = published data (never written by saves).
		// Draft data lives only in the revisions table.
		let usesDraftRevisions = false;
		let draftStorageChanged = false;
		let stagedWrite: ContentWrite | undefined;
		let stagedRevision: Revision | undefined;
		if (processedData || bodyWithoutRev.references) {
			if (collectionInfo?.supports?.includes("revisions")) {
				usesDraftRevisions = true;

				// Resolve a pending selection to translation groups before it is
				// staged, so a bad id or an over-long selection fails this save the
				// way a direct link write would, and publication has nothing left to
				// resolve.
				let stagedReferences: StagedReferences | undefined;
				let stagedReferenceBaselines: StagedReferenceBaselines | undefined;
				if (bodyWithoutRev.references) {
					stagedReferences = {};
					let entryGroup: string | undefined;
					for (const [fieldSlug, selectedIds] of Object.entries(bodyWithoutRev.references)) {
						const resolved = await resolveReferenceSelection(
							this.db,
							collection,
							resolvedId,
							fieldSlug,
							selectedIds,
						);
						if (!resolved.success) {
							return { success: false as const, error: resolved.error };
						}
						stagedReferences[fieldSlug] = resolved.data.groups;
						entryGroup = resolved.data.entryGroup;
					}
					if (entryGroup) {
						const liveSelection = await liveReferenceSelection(this.db, collection, entryGroup);
						stagedReferenceBaselines = {};
						for (const fieldSlug of Object.keys(stagedReferences)) {
							stagedReferenceBaselines[fieldSlug] = liveSelection[fieldSlug] ?? [];
						}
					}
				}

				const fieldTypes = new Map(
					(collectionInfo?.fields ?? []).map((field) => [field.slug, field.type]),
				);
				const revisionRepo = new RevisionRepository(this.db);
				// Staging is conditioned on the row's version and updatedAt, so the first attempt can
				// stage against the row read above: a write since then fails it, which returns CONFLICT
				// for a `_rev` save and otherwise retries against a fresh read.
				let existing = resolvedItem;

				for (let attempt = 0; existing && attempt < MAX_DRAFT_STAGE_ATTEMPTS; attempt++) {
					const draftBase = existing.draftRevisionId
						? await (attempt === 0
								? loadFirstDraftBase(existing.draftRevisionId)
								: revisionRepo.findDraftBase(existing.draftRevisionId))
						: null;
					const baseData = draftBase?.data ?? existing.data;
					let attemptData = processedData ?? {};
					try {
						attemptData = await normalizeBlocksData(
							this.db,
							collectionInfo,
							attemptData,
							baseData,
							blockWriteOptions,
							true,
							resolvedBlockTypes,
						);
						attemptData = await this.normalizeFieldValues(
							collection,
							attemptData,
							collectionInfo,
							resolvedBlockTypes,
						);
					} catch (error) {
						if (error instanceof SchemaError) {
							return {
								success: false as const,
								error: { code: error.code, message: error.message, details: error.details },
							};
						}
						throw error;
					}
					const { validateContentData } = await import("./api/handlers/validation.js");
					const validation = await validateContentData(this.db, collection, attemptData, {
						partial: true,
						collectionWithFields: collectionInfo,
					});
					if (!validation.ok) {
						return { success: false as const, error: validation.error };
					}

					// Written without the keys the collection has no field for, so an entry
					// carrying a deleted field's value sheds it on its next save instead of
					// carrying it through every revision that follows.
					const mergedData = collectionInfo?.fields
						? keepKnownFields({ ...baseData, ...attemptData }, knownFieldSlugs)
						: { ...baseData, ...attemptData };
					if (bodyWithoutRev.slug !== undefined) {
						mergedData._slug = bodyWithoutRev.slug;
					}
					if (stagedReferences) {
						mergedData[STAGED_REFERENCES_KEY] = mergeStagedReferences(baseData, stagedReferences);
					}
					if (stagedReferenceBaselines) {
						mergedData[STAGED_REFERENCES_BASELINE_KEY] = mergeStagedReferenceBaselines(
							baseData,
							stagedReferenceBaselines,
						);
					}

					if (
						!hasDraftDataChanged({
							baseData,
							mergedData,
							existingData: existing.data,
							existingSlug: existing.slug,
							fieldTypes,
							knownFieldSlugs: collectionInfo?.fields ? knownFieldSlugs : null,
							stagedReferences,
							stagedReferenceBaselines,
						})
					) {
						if (
							draftBase?.kind === "autosave" &&
							existing.draftRevisionId !== existing.liveRevisionId &&
							bodyWithoutRev.skipRevision !== true
						) {
							const marked = await repo.markDraftRevisionKept(collection, resolvedId, existing);
							if (!marked) {
								const current = await repo.findById(collection, resolvedId);
								if (!current) {
									existing = null;
									break;
								}
								if (
									current.version !== existing.version ||
									current.updatedAt !== existing.updatedAt
								) {
									if (checksLists) return listConflict();
									if (body._rev || attempt === MAX_DRAFT_STAGE_ATTEMPTS - 1) {
										const error = new ContentMutationConflictError();
										return {
											success: false as const,
											error: { code: "CONFLICT", message: error.message },
										};
									}
									existing = current;
									continue;
								}
							}
						}
						processedData = attemptData;
						stagedWrite = {
							rev: encodeRev(existing),
							...overlayDraft(existing, draftBase?.data),
						};
						break;
					}

					const entryGroup = existing.translationGroup;
					await repo.keepStartingRevision(revisionRepo, collection, existing, () =>
						liveReferenceData(this.db, collection, entryGroup),
					);
					const credit = revisionCredit({
						autosave: bodyWithoutRev.skipRevision === true,
						actorId: actor?.id,
						editedBy,
						replaced: existing.draftRevisionId === existing.liveRevisionId ? null : draftBase,
					});
					const revision = await revisionRepo.create({
						collection,
						entryId: resolvedId,
						data: mergedData,
						authorId: actor?.id,
						kind: credit.kind,
						editedBy: credit.editedBy,
					});

					let staged: Pick<ContentItemInternal, "version" | "updatedAt"> | null;
					try {
						staged = await repo.stageDraftRevision(collection, resolvedId, revision.id, existing);
					} catch (error) {
						try {
							await revisionRepo.deleteIfUnreferenced(collection, resolvedId, revision.id);
						} catch (cleanupError) {
							console.error(
								`[emdash] Failed to clean up unstaged revision ${revision.id}:`,
								cleanupError,
							);
						}
						throw error;
					}

					if (!staged) {
						try {
							await revisionRepo.deleteIfUnreferenced(collection, resolvedId, revision.id);
						} catch (cleanupError) {
							console.error(
								`[emdash] Failed to clean up unstaged revision ${revision.id}:`,
								cleanupError,
							);
						}
						if (checksLists) return listConflict();
						if (body._rev || attempt === MAX_DRAFT_STAGE_ATTEMPTS - 1) {
							const error = new ContentMutationConflictError();
							return {
								success: false as const,
								error: { code: "CONFLICT", message: error.message },
							};
						}
						existing = await repo.findById(collection, resolvedId);
						continue;
					}

					draftStorageChanged = true;
					processedData = attemptData;
					stagedRevision = revision;
					stagedWrite = {
						rev: encodeRev({ ...existing, ...staged }),
						...overlayDraft(existing, revision.data),
					};

					if (credit.replaces && existing.draftRevisionId) {
						try {
							await revisionRepo.deleteIfUnreferenced(
								collection,
								resolvedId,
								existing.draftRevisionId,
								{ autosaveOnly: true },
							);
						} catch (error) {
							console.error(
								`[emdash] Failed to clean up superseded revision ${existing.draftRevisionId}:`,
								error,
							);
						}
					} else {
						after(async () => {
							try {
								await revisionRepo.pruneQueuedEntry(collection, resolvedId, revision.id, 50);
							} catch (error) {
								console.error(
									`[revisions] Failed to prune revisions for ${collection}/${resolvedId}:`,
									error,
								);
							}
						});
					}
					break;
				}
			}
		}

		// Public HTML comes from live columns / SEO / taxonomies, not draft revisions.
		const liveMetaTouched = Object.entries(bodyWithoutRev).some(
			([key, value]) => value !== undefined && !DRAFT_ONLY_UPDATE_KEYS.has(key),
		);

		// Update the content table:
		// - If collection uses draft revisions: only update metadata (no data fields, no slug)
		// - Otherwise: update everything as before
		const result =
			usesDraftRevisions && !liveMetaTouched
				? await handleContentGet(this.db, collection, resolvedId, undefined, undefined, exactId)
				: await handleContentUpdate(
						this.db,
						collection,
						resolvedId,
						{
							...bodyWithoutRev,
							// Staging advanced the version a client token holds, so only the lists' own guard
							// carries over, as the version staging left.
							_rev: draftStorageChanged ? (checksLists ? stagedWrite?.rev : undefined) : revGuard,
							data: usesDraftRevisions ? undefined : processedData,
							slug: usesDraftRevisions ? undefined : bodyWithoutRev.slug,
							references: usesDraftRevisions ? undefined : bodyWithoutRev.references,
							authorId: bodyWithoutRev.authorId,
							bylines: bodyWithoutRev.bylines,
						},
						exactId,
					);
		if (!result.success && checksLists && result.error.code === "CONFLICT") return listConflict();
		if (result.success && bodyWithoutRev.references) {
			notifyRoom({ collection, id: resolvedId }, ["references"]);
		}

		const liveContentChanged = usesDraftRevisions
			? liveMetaTouched
			: Boolean(
					processedData ||
					bodyWithoutRev.slug !== undefined ||
					bodyWithoutRev.references ||
					liveMetaTouched,
				);

		// Hydrate draft data BEFORE firing afterSave hooks so the hook sees
		// the same effective data the response surfaces — for revision-
		// supporting collections, that's the just-saved draft, not the live
		// columns.
		const hydrated = await this.hydrateDraftData(result, { stagedRevision });
		if (hydrated.success && hydrated.data) {
			const contentIdsToRefresh = [resolvedId];
			if (!usesDraftRevisions && processedData) {
				contentIdsToRefresh.push(
					...(await this.findSyncedSiblingsForUsageRefresh(
						collection,
						resolvedId,
						hydrated.data.item.translationGroup,
						processedData,
					)),
				);
			}
			await this.refreshContentUsageAfterSuccessfulWrite(collection, contentIdsToRefresh);
		} else if (draftStorageChanged) {
			try {
				await markContentMediaUsageCollectionStale(this.db, collection, "CONTENT_USAGE_STALE");
			} catch (error) {
				console.error(`[media-usage] Failed to mark ${collection} stale:`, error);
			}
		}

		// Run afterSave hooks (fire-and-forget)
		if (!options.skipSaveHooks && hydrated.success && hydrated.data) {
			const savedLocale = hydrated.data.item.locale;
			this.runAfterSaveHooks(
				contentItemToRecord(hydrated.data.item),
				collection,
				false,
				actor,
				undefined,
				savedLocale ? { ...saveHookEditors, locale: savedLocale } : saveHookEditors,
			);
		}

		if (hydrated.success) {
			// Only the draft path knows its own write: the column handler reads the row again after
			// writing, outside a transaction on D1, so that read can include another write.
			if (stagedWrite && !liveMetaTouched) {
				return { ...hydrated, liveContentChanged, saved: stagedWrite };
			}
			return { ...hydrated, liveContentChanged };
		}
		return hydrated;
	}

	async handleContentDelete(collection: string, id: string, options: { actor?: ActorInfo } = {}) {
		return this.withRoomHold({ collection, id }, options, () =>
			this.trashEntry(collection, id, options),
		);
	}

	private async trashEntry(
		collection: string,
		id: string,
		options: {
			skipHooks?: boolean;
			skipAfterDelete?: boolean;
			exactId?: boolean;
			actor?: ActorInfo;
		} = {},
	) {
		// Run beforeDelete hooks (trusted plugins)
		if (!options.skipHooks && this.hooks.hasHooks("content:beforeDelete")) {
			const { allowed } = await this.hooks.runContentBeforeDelete(id, collection, options.actor);
			if (!allowed) {
				return {
					success: false as const,
					error: {
						code: "DELETE_BLOCKED",
						message: "Delete blocked by plugin hook",
					},
				};
			}
		}

		const policyRejectionRevision = await this.getScheduledPolicyRejectionRevision(collection, id);

		// Delete the content
		const result = await handleContentDelete(this.db, collection, id, {
			exactId: options.exactId === true,
		});
		if (result.success) {
			await this.clearScheduledPolicyRejection(collection, result.data.id, policyRejectionRevision);
			await this.refreshContentUsageAfterSuccessfulWrite(collection, [result.data.id]);
		}

		// Run afterDelete hooks (deferred past the response via after())
		if (!options.skipHooks && !options.skipAfterDelete && result.success) {
			this.runAfterDeleteHooks(id, collection, false, options.actor);
		}

		return result;
	}

	/**
	 * The content callbacks a sandbox runner hands to plugins. Each one resolves
	 * the runtime when it is called, so they can be built before the runtime.
	 */
	static sandboxContentCallbacks(
		requireRuntime: () => EmDashRuntime,
		currentRuntime: () => EmDashRuntime | null = requireRuntime,
	): { contentCreate: PluginContentCreateCallback; contentActions: ContentActionCallbacks } {
		const contentActions: ContentActionCallbacks = {
			begin: (pluginId, invocationId, invalidateContentCache, hookName) =>
				requireRuntime().beginPluginInvocation(
					pluginId,
					invocationId,
					invalidateContentCache,
					hookName,
				),
			flush: (pluginId, invocationId, final) =>
				requireRuntime().flushPluginAfterHooks(pluginId, invocationId, final),
			invalidateMedia: async (pluginId, storageKey, invocationId, invalidateContentCache) =>
				currentRuntime()?.invalidatePluginMedia(
					pluginId,
					storageKey,
					invocationId,
					invalidateContentCache,
				),
			getVersioned: (pluginId, collection, id) =>
				requireRuntime().pluginGetVersioned(pluginId, collection, id),
			publish: (pluginId, collection, id, options, invocationId, invalidateContentCache) =>
				requireRuntime().pluginPublish(
					pluginId,
					collection,
					id,
					options,
					invocationId,
					invalidateContentCache,
				),
			unpublish: (pluginId, collection, id, options, invocationId, invalidateContentCache) =>
				requireRuntime().pluginUnpublish(
					pluginId,
					collection,
					id,
					options,
					invocationId,
					invalidateContentCache,
				),
			schedule: (pluginId, collection, id, options, invocationId, invalidateContentCache) =>
				requireRuntime().pluginSchedule(
					pluginId,
					collection,
					id,
					options,
					invocationId,
					invalidateContentCache,
				),
			unschedule: (pluginId, collection, id, options, invocationId, invalidateContentCache) =>
				requireRuntime().pluginUnschedule(
					pluginId,
					collection,
					id,
					options,
					invocationId,
					invalidateContentCache,
				),
			getTrashedVersioned: (pluginId, collection, id) =>
				requireRuntime().pluginGetTrashedVersioned(pluginId, collection, id),
			update: (pluginId, collection, id, data) =>
				requireRuntime().pluginContentUpdate(pluginId, collection, id, data),
			delete: (pluginId, collection, id, invocationId) =>
				requireRuntime().pluginContentDelete(pluginId, collection, id, invocationId),
			restore: (pluginId, collection, id, options, invocationId, invalidateContentCache) =>
				requireRuntime().pluginRestore(
					pluginId,
					collection,
					id,
					options,
					invocationId,
					invalidateContentCache,
				),
		};
		const contentCreate: PluginContentCreateCallback = (pluginId, collection, input, options) =>
			requireRuntime().pluginContentCreate(pluginId, collection, input, options);
		return { contentCreate, contentActions };
	}

	/** Create an entry for a plugin through the same save path as the REST API. */
	async pluginContentCreate(
		pluginId: string,
		collection: string,
		input: ContentWriteInput,
		options?: Parameters<PluginContentCreateCallback>[3],
	): Promise<PluginContentItem> {
		refusePluginStatusWrite(input);
		const { seo, ...data } = input;
		const result = await this.handleContentCreate(
			collection,
			{
				data,
				seo,
				locale: resolveContentCreateLocale(options?.locale),
				translationOf: options?.translationOf,
			},
			{
				skipSaveHooks: options?.sandboxOrigin
					? isContentSaveHook(this.pluginInvocationHook(pluginId, options.invocationId))
					: getActiveContentSaveHookName() != null,
				excludeAfterSavePluginId: pluginId,
			},
		);
		if (!result.success) {
			throw Object.assign(new Error(result.error.message), {
				name: result.error.code,
				code: result.error.code,
			});
		}
		return result.data.item;
	}

	/**
	 * Whether a sandboxed plugin's write target exists by ID. Plugin writes
	 * address entries by ID only, never by slug. A missing collection counts
	 * as present so the write reports it the way the REST API does.
	 */
	private async pluginWriteTargetExists(collection: string, id: string): Promise<boolean> {
		try {
			return (await new ContentRepository(this.db).findById(collection, id)) !== null;
		} catch (error) {
			if (isMissingTableError(error)) return true;
			throw error;
		}
	}

	/**
	 * Save a sandboxed plugin's update to an entry the way the REST API saves
	 * one. `slug` in the plugin's data is the entry's slug. `status` is refused:
	 * publication state changes only through the publish operations. Every
	 * other key, including `seo`, is a field value. Content save hooks do not run.
	 */
	async pluginContentUpdate(
		_pluginId: string,
		collection: string,
		id: string,
		input: ContentWriteInput,
	): Promise<PluginContentItem> {
		refusePluginStatusWrite(input);
		if (!(await this.pluginWriteTargetExists(collection, id))) {
			throw Object.assign(new Error(`Content item not found: ${id}`), {
				name: "NOT_FOUND",
				code: "NOT_FOUND",
			});
		}
		const { slug, ...data } = input;
		const result = await this.handleContentUpdate(
			collection,
			id,
			{
				data,
				...(slug === undefined ? {} : { slug: typeof slug === "string" ? slug : null }),
			},
			{ skipSaveHooks: true, exactId: true },
		);
		if (!result.success) {
			throw Object.assign(new Error(result.error.message), {
				name: result.error.code,
				code: result.error.code,
			});
		}
		return result.data.item;
	}

	/**
	 * Move an entry to Trash for a sandboxed plugin the way the REST API does,
	 * running the `content:beforeDelete` hooks so they can stop it. Resolves
	 * `false` when there is no such entry. `content:afterDelete` hooks don't run:
	 * they act with other plugins' credentials, such as removing syndicated
	 * copies, which `content:write` alone must not trigger. When the host started
	 * the calling invocation for a content delete hook, no delete hooks run.
	 */
	async pluginContentDelete(
		pluginId: string,
		collection: string,
		id: string,
		invocationId?: string,
	): Promise<boolean> {
		if (!(await this.pluginWriteTargetExists(collection, id))) return false;
		const skipHooks = isContentDeleteHook(this.pluginInvocationHook(pluginId, invocationId));
		const result = await this.withRoomHold({ collection, id }, {}, () =>
			this.trashEntry(collection, id, { skipHooks, skipAfterDelete: true, exactId: true }),
		);
		if (result.success) return true;
		if (result.error.code === "NOT_FOUND") return false;
		throw Object.assign(new Error(result.error.message), {
			name: result.error.code,
			code: result.error.code,
		});
	}

	// =========================================================================
	// Trash Handlers
	// =========================================================================

	async handleContentListTrashed(
		collection: string,
		params: { cursor?: string; page?: number; limit?: number; locale?: string } = {},
	) {
		return handleContentListTrashed(this.db, collection, params);
	}

	async handleContentRestore(
		collection: string,
		id: string,
		options: {
			_rev?: string;
			actor?: ActorInfo;
			origin?: ContentActionOrigin;
			pluginInvocationId?: string;
		} = {},
	) {
		const result = await handleContentRestore(this.db, collection, id, { _rev: options._rev });
		if (result.success && result.data) {
			await this.refreshContentUsageAfterSuccessfulWrite(collection, [result.data.item.id]);
		}

		// Run afterRestore hooks (fire-and-forget)
		if (result.success) {
			this.runAfterRestoreHooks(
				contentItemToRecord(result.data.item),
				collection,
				options.origin?.source === "plugin" ? options.origin.pluginId : undefined,
				options.pluginInvocationId,
				options.actor,
			);
		}

		return result;
	}

	async handleContentPermanentDelete(collection: string, id: string, actor?: ActorInfo) {
		const policyRejectionRevision = await this.getScheduledPolicyRejectionRevision(collection, id);
		const result = await handleContentPermanentDelete(this.db, collection, id);
		if (result.success) {
			await this.clearScheduledPolicyRejection(collection, result.data.id, policyRejectionRevision);
			await this.deleteContentUsageAfterSuccessfulPermanentDelete(collection, result.data.id);
		}

		// Run afterDelete hooks so plugins (e.g. AI Search) can clean up
		if (result.success) {
			this.runAfterDeleteHooks(id, collection, true, actor);
		}

		return result;
	}

	async handleContentCountTrashed(collection: string, params: { locale?: string } = {}) {
		return handleContentCountTrashed(this.db, collection, params);
	}

	async handleContentDuplicate(collection: string, id: string, authorId?: string) {
		const result = await handleContentDuplicate(this.db, collection, id, authorId);
		if (result.success && result.data) {
			await this.refreshContentUsageAfterSuccessfulWrite(collection, [result.data.item.id]);
		}
		return result;
	}

	// =========================================================================
	// Publishing & Scheduling Handlers
	// =========================================================================

	private pluginVersionedResult(
		result:
			| { success: true; data: { item: ContentItemInternal; _rev?: string } }
			| { success: false; error: { code: string; message: string } },
	): VersionedContentItem {
		if (!result.success) {
			throw Object.assign(new Error(result.error.message), { code: result.error.code });
		}
		if (!result.data._rev) throw new Error("Content action returned no revision");
		return { item: toPluginContentItem(result.data.item), _rev: result.data._rev };
	}

	private async runPluginContentAction<T>(
		pluginId: string,
		action: string,
		collection: string,
		id: string,
		fn: (resolvedId: string) => Promise<T>,
		invocationId?: string,
		invalidateContentCache?: PluginContentCacheInvalidator,
	): Promise<T> {
		let invocationInvalidator: PluginContentCacheInvalidator | undefined;
		if (invocationId) {
			const invocationKey = this.pluginInvocationKey(pluginId, invocationId);
			if (
				!this.activePluginInvocations.has(invocationKey) &&
				!this.releasedPluginInvocations.has(invocationKey)
			) {
				throw Object.assign(new Error("Plugin content action invocation has expired"), {
					code: "CONTENT_ACTION_INVOCATION_EXPIRED",
				});
			}
			invocationInvalidator = this.pluginInvocationCacheInvalidators.get(invocationKey);
		}
		const recordWrite = await assertSiteWriteAllowed(this.db);
		const repo = new ContentRepository(this.db);
		const item =
			action === "restore"
				? await repo.findByIdOrSlugIncludingTrashed(collection, id)
				: await repo.findByIdOrSlug(collection, id);
		// Must run before the re-entrancy guard, whose error would also tell a live entry from a missing one.
		if (action === "restore" && !(item && (await repo.isTrashed(collection, item.id)))) {
			throw Object.assign(new Error(`Trashed content item not found: ${id}`), {
				code: "NOT_FOUND",
			});
		}
		const resolvedId = item?.id ?? id;
		const key = this.pluginContentActionKey(collection, resolvedId);
		if ((this.activePluginContentActions.get(key) ?? 0) > 0) {
			throw Object.assign(new Error("Plugin content action re-entered itself"), {
				code: "CONTENT_ACTION_REENTRANT",
			});
		}
		this.retainPluginContentAction(key);
		try {
			const result = await fn(resolvedId);
			await recordWrite();
			const invalidator =
				invalidateContentCache ?? invocationInvalidator ?? this.pluginContentCacheInvalidator;
			if (invalidator) {
				try {
					await invalidator([collection, resolvedId]);
				} catch (error) {
					console.error(
						`[plugin-content-action] Cache invalidation failed for ${collection}/${resolvedId}:`,
						error,
					);
				}
			}
			return result;
		} finally {
			this.releasePluginContentAction(key);
		}
	}

	private pluginContentActionKey(collection: string, id: string): string {
		return JSON.stringify([collection, id]);
	}

	private retainPluginContentAction(key: string): void {
		this.activePluginContentActions.set(key, (this.activePluginContentActions.get(key) ?? 0) + 1);
	}

	private releasePluginContentAction(key: string): void {
		const remaining = (this.activePluginContentActions.get(key) ?? 1) - 1;
		if (remaining > 0) this.activePluginContentActions.set(key, remaining);
		else this.activePluginContentActions.delete(key);
	}

	private async pluginGetVersioned(
		_pluginId: string,
		collection: string,
		id: string,
	): Promise<VersionedContentItem | null> {
		const result = await this.handleContentGet(collection, id);
		if (!result.success) {
			if (result.error.code === "NOT_FOUND") return null;
			throw Object.assign(new Error(result.error.message), { code: result.error.code });
		}
		if (!result.data._rev) throw new Error("Content read returned no revision");
		return { item: toPluginContentItem(result.data.item), _rev: result.data._rev };
	}

	private async pluginGetTrashedVersioned(
		_pluginId: string,
		collection: string,
		id: string,
	): Promise<VersionedContentItem | null> {
		const result = await this.handleContentGetIncludingTrashed(collection, id);
		if (!result.success) {
			if (result.error.code === "NOT_FOUND") return null;
			throw Object.assign(new Error(result.error.message), { code: result.error.code });
		}
		if (!(await new ContentRepository(this.db).isTrashed(collection, result.data.item.id))) {
			return null;
		}
		if (!result.data._rev) throw new Error("Trashed content read returned no revision");
		return { item: toPluginContentItem(result.data.item), _rev: result.data._rev };
	}

	private pluginPublish(
		pluginId: string,
		collection: string,
		id: string,
		options: { _rev: string },
		invocationId?: string,
		invalidateContentCache?: PluginContentCacheInvalidator,
	): Promise<VersionedContentItem> {
		return this.runPluginContentAction(
			pluginId,
			"publish",
			collection,
			id,
			async (resolvedId) =>
				this.pluginVersionedResult(
					await this.handleContentPublish(collection, resolvedId, {
						_rev: options._rev,
						origin: { source: "plugin", pluginId },
						pluginInvocationId: invocationId,
					}),
				),
			invocationId,
			invalidateContentCache,
		);
	}

	private pluginUnpublish(
		pluginId: string,
		collection: string,
		id: string,
		options: { _rev: string },
		invocationId?: string,
		invalidateContentCache?: PluginContentCacheInvalidator,
	): Promise<VersionedContentItem> {
		return this.runPluginContentAction(
			pluginId,
			"unpublish",
			collection,
			id,
			async (resolvedId) =>
				this.pluginVersionedResult(
					await this.handleContentUnpublish(collection, resolvedId, {
						_rev: options._rev,
						origin: { source: "plugin", pluginId },
						pluginInvocationId: invocationId,
					}),
				),
			invocationId,
			invalidateContentCache,
		);
	}

	private pluginSchedule(
		pluginId: string,
		collection: string,
		id: string,
		options: { scheduledAt: string; _rev: string },
		invocationId?: string,
		invalidateContentCache?: PluginContentCacheInvalidator,
	): Promise<VersionedContentItem> {
		return this.runPluginContentAction(
			pluginId,
			"schedule",
			collection,
			id,
			async (resolvedId) =>
				this.pluginVersionedResult(
					await this.handleContentSchedule(collection, resolvedId, options.scheduledAt, {
						_rev: options._rev,
						origin: { source: "plugin", pluginId },
						pluginInvocationId: invocationId,
					}),
				),
			invocationId,
			invalidateContentCache,
		);
	}

	private pluginUnschedule(
		pluginId: string,
		collection: string,
		id: string,
		options: { _rev: string },
		invocationId?: string,
		invalidateContentCache?: PluginContentCacheInvalidator,
	): Promise<VersionedContentItem> {
		return this.runPluginContentAction(
			pluginId,
			"unschedule",
			collection,
			id,
			async (resolvedId) =>
				this.pluginVersionedResult(
					await this.handleContentUnschedule(collection, resolvedId, {
						_rev: options._rev,
						origin: { source: "plugin", pluginId },
						pluginInvocationId: invocationId,
					}),
				),
			invocationId,
			invalidateContentCache,
		);
	}

	private pluginRestore(
		pluginId: string,
		collection: string,
		id: string,
		options: { _rev: string },
		invocationId?: string,
		invalidateContentCache?: PluginContentCacheInvalidator,
	): Promise<VersionedContentItem> {
		return this.runPluginContentAction(
			pluginId,
			"restore",
			collection,
			id,
			async (resolvedId) =>
				this.pluginVersionedResult(
					await this.handleContentRestore(collection, resolvedId, {
						_rev: options._rev,
						origin: { source: "plugin", pluginId },
						pluginInvocationId: invocationId,
					}),
				),
			invocationId,
			invalidateContentCache,
		);
	}

	/**
	 * Runs a user's operation on an entry while the entry's room, if one is open in this process,
	 * holds: the room saves a kept checkpoint as the actor first, and merges the entry once the
	 * operation ends. `run` gets the caller's `_rev`, or else the checkpoint's. Operations that
	 * replace the draft pass the values they write as `overwrite`: an open room refuses rich text
	 * it can't represent, and afterwards writes the stored values over its document. Callers pass
	 * the entry's ID: a slug finds no room.
	 */
	private async withRoomHold<T>(
		entry: EntryRef,
		options: {
			_rev?: string;
			actor?: { id: string };
			origin?: ContentActionOrigin;
			overwrite?: () => Promise<Record<string, unknown> | null | undefined>;
		},
		run: (rev: string | undefined) => Promise<T>,
	): Promise<T | RoomOperationFailure> {
		const rooms = this._rooms;
		const actorId = options.actor?.id;
		const source = options.origin?.source;
		if (!rooms || actorId === undefined || source === "scheduler" || source === "plugin") {
			return run(options._rev);
		}
		const id = roomId(entry);
		if (options.overwrite && (await rooms.isOpen(id))) {
			const values = await options.overwrite();
			const collection = await this.schemaRegistry.getCollectionWithFields(entry.collection);
			for (const field of collection?.fields ?? []) {
				const value = values?.[field.slug];
				if (field.type !== "portableText" || !Array.isArray(value)) continue;
				const marks = findUnsupportedPortableTextMarks(value);
				if (marks.length === 0) continue;
				return {
					success: false,
					error: {
						code: "ROOM_UNSUPPORTED_CONTENT",
						message: `The ${field.slug} field has formatting the editor can't show while the entry is open: ${marks.join(", ")}`,
					},
				};
			}
		}
		let held: Awaited<ReturnType<RuntimeRoomHost["save"]>>;
		try {
			held = await rooms.save(id, actorId, options._rev);
		} catch (error) {
			if (error instanceof RoomSaveError) return roomSaveFailure(error);
			throw error;
		}
		if (held === null) return run(options._rev);
		if (held === "conflict") {
			return {
				success: false,
				error: { code: "CONFLICT", message: "Revision precondition did not match" },
			};
		}
		try {
			return await run(options._rev ?? held.rev);
		} finally {
			try {
				await rooms.release(id, held.hold, { overwrite: options.overwrite !== undefined });
			} catch (error) {
				console.error(`[co-editing] room ${id} couldn't merge after an operation:`, error);
			}
		}
	}

	private async checkContentPolicy(
		name: ContentPolicyHookName,
		collection: string,
		id: string,
		options: ContentPolicyMutationOptions & { expectedScheduledAt?: string },
		rejectionCode: "PUBLISH_REJECTED" | "SCHEDULE_REJECTED" | "UNPUBLISH_REJECTED",
		failureCode: "CONTENT_PUBLISH_ERROR" | "CONTENT_SCHEDULE_ERROR" | "CONTENT_UNPUBLISH_ERROR",
		scheduledAt?: string,
	): Promise<ContentPolicyCheck> {
		let current = await handleContentGet(this.db, collection, id);
		if (!current.success) {
			return {
				allowed: false,
				revision: options._rev ?? "",
				error: current.error,
			};
		}

		const revision = current.data._rev;
		if (!revision) {
			return {
				allowed: false,
				revision: options._rev ?? "",
				error: { code: failureCode, message: "Failed to read content revision" },
			};
		}
		if (options._rev !== undefined && options._rev !== revision) {
			return {
				allowed: false,
				revision,
				error: { code: "CONFLICT", message: "Revision precondition did not match" },
			};
		}
		// A scheduled publish that another publish or edit already handled must not
		// run policy hooks: a cancellation would record a rejection for that entry.
		if (
			options.expectedScheduledAt !== undefined &&
			current.data.item.scheduledAt !== options.expectedScheduledAt
		) {
			return {
				allowed: false,
				revision,
				error: { code: "NOT_DUE", message: "Content is no longer scheduled to publish" },
			};
		}

		if (!this.hooks.hasHooks(name)) return { allowed: true, revision };
		if (name !== "content:beforeUnpublish") {
			try {
				current = await this.hydrateDraftData(current, {
					includeStagedSlug: true,
					strict: true,
				});
			} catch (error) {
				console.error(`[content-policy] ${name} draft hydration failed:`, error);
				return {
					allowed: false,
					revision,
					error: { code: failureCode, message: `Failed to read content for ${name} policy` },
				};
			}
		}

		const origin = options.origin ?? { source: "system" };
		const actor =
			options.actor &&
			(origin.source === "api" || origin.source === "mcp" || origin.source === "visual-editor")
				? { ...options.actor, source: origin.source }
				: undefined;
		try {
			const decision = await this.hooks.runContentPolicy(name, {
				content: contentItemToRecord(current.data.item),
				collection,
				origin,
				actor,
				...(scheduledAt === undefined ? {} : { scheduledAt }),
			});
			if (decision.cancellation) {
				return {
					allowed: false,
					revision,
					error: { code: rejectionCode, message: decision.cancellation.reason },
					cancellation: decision.cancellation,
				};
			}
			return { allowed: true, revision };
		} catch (error) {
			console.error(`[content-policy] ${name} failed:`, error);
			return {
				allowed: false,
				revision,
				error: { code: failureCode, message: `Failed to run ${name} policy` },
			};
		}
	}

	private async getScheduledPolicyRejectionRevision(
		collection: string,
		id: string,
	): Promise<string | undefined> {
		try {
			return (
				await new OptionsRepository(this.db).getVersioned(
					scheduledPolicyRejectionKey(collection, id),
				)
			)?.revision;
		} catch (error) {
			console.error(
				`[content-policy] Failed to read scheduled rejection for ${collection}/${id}:`,
				error,
			);
			return undefined;
		}
	}

	private async clearScheduledPolicyRejection(
		collection: string,
		id: string,
		expectedRevision: string | undefined,
	): Promise<void> {
		if (expectedRevision === undefined) return;
		try {
			await new OptionsRepository(this.db).compareAndDelete(
				scheduledPolicyRejectionKey(collection, id),
				expectedRevision,
			);
		} catch (error) {
			console.error(
				`[content-policy] Failed to clear scheduled rejection for ${collection}/${id}:`,
				error,
			);
		}
	}

	private createScheduledPolicyRejection(
		collection: string,
		id: string,
		cancellation: { pluginId: string; reason: string },
	): ScheduledPolicyRejection {
		return {
			collection,
			id,
			pluginId: cancellation.pluginId,
			reason: cancellation.reason,
			rejectedAt: (this.runtimeDeps.now?.() ?? new Date()).toISOString(),
		};
	}

	private async unscheduleRefusedPublish(
		collection: string,
		id: string,
		revision: string | undefined,
		error: { code?: string; message?: string } | undefined,
	): Promise<void> {
		if (!error?.code || !SCHEDULED_REFUSAL_CODES.has(error.code)) return;
		const reason = toScheduledRejectionReason(error.message);
		if (!reason || revision === undefined) return;
		const unscheduled = await handleScheduledPolicyRejection(this.db, collection, id, {
			_rev: revision,
			rejection: {
				collection,
				id,
				code: error.code,
				reason,
				rejectedAt: (this.runtimeDeps.now?.() ?? new Date()).toISOString(),
			},
		});
		if (!unscheduled.success) {
			console.error(
				`[scheduled-publish] Failed to unschedule refused ${collection}/${id}:`,
				unscheduled.error,
			);
			return;
		}
		await this.refreshContentUsageAfterSuccessfulWrite(collection, [unscheduled.data.item.id]);
		this.runAfterUnscheduleHooks(contentItemToRecord(unscheduled.data.item), collection);
	}

	async handleContentPublish(collection: string, id: string, options: PublishOptions = {}) {
		return this.withRoomHold({ collection, id }, options, (_rev) =>
			this.publishEntry(collection, id, { ...options, _rev }),
		);
	}

	private async publishEntry(collection: string, id: string, options: PublishOptions) {
		const policy = await this.checkContentPolicy(
			"content:beforePublish",
			collection,
			id,
			options,
			"PUBLISH_REJECTED",
			"CONTENT_PUBLISH_ERROR",
		);
		if (!policy.allowed) {
			if (policy.cancellation && options.origin?.source === "scheduler") {
				const unscheduled = await handleScheduledPolicyRejection(this.db, collection, id, {
					_rev: policy.revision,
					rejection: this.createScheduledPolicyRejection(collection, id, policy.cancellation),
				});
				if (!unscheduled.success) return unscheduled;
				await this.refreshContentUsageAfterSuccessfulWrite(collection, [unscheduled.data.item.id]);
				this.runAfterUnscheduleHooks(
					contentItemToRecord(unscheduled.data.item),
					collection,
					undefined,
					undefined,
					options.actor,
				);
			}
			return { success: false as const, error: policy.error };
		}
		const policyRejectionRevision = await this.getScheduledPolicyRejectionRevision(collection, id);
		const {
			actor: _actor,
			origin: _origin,
			pluginInvocationId: _pluginInvocationId,
			...handlerOptions
		} = options;
		const result = await handleContentPublish(this.db, collection, id, {
			...handlerOptions,
			_rev: policy.revision,
		});
		if (!result.success && options.origin?.source === "scheduler") {
			await this.unscheduleRefusedPublish(collection, id, policy.revision, result.error);
		}
		if (result.success && result.data) {
			await this.clearScheduledPolicyRejection(
				collection,
				result.data.item.id,
				policyRejectionRevision,
			);
			const { item } = result.data;
			await this.refreshContentUsageAfterSuccessfulWrite(collection, [
				item.id,
				...(await this.findSyncedSiblingsForUsageRefresh(
					collection,
					item.id,
					item.translationGroup,
					item.data,
					{ absentAsCleared: true },
				)),
			]);
		}

		// Run afterPublish hooks (fire-and-forget)
		if (result.success && result.data) {
			this.runAfterPublishHooks(
				contentItemToRecord(result.data.item),
				collection,
				options.origin?.source === "plugin" ? options.origin.pluginId : undefined,
				options.pluginInvocationId,
				options.actor,
			);
		}

		return result;
	}

	async handleContentUnpublish(
		collection: string,
		id: string,
		options: ContentPolicyMutationOptions = {},
	) {
		return this.withRoomHold({ collection, id }, options, (_rev) =>
			this.unpublishEntry(collection, id, { ...options, _rev }),
		);
	}

	private async unpublishEntry(
		collection: string,
		id: string,
		options: ContentPolicyMutationOptions,
	) {
		const policy = await this.checkContentPolicy(
			"content:beforeUnpublish",
			collection,
			id,
			options,
			"UNPUBLISH_REJECTED",
			"CONTENT_UNPUBLISH_ERROR",
		);
		if (!policy.allowed) return { success: false as const, error: policy.error };
		const result = await handleContentUnpublish(this.db, collection, id, {
			_rev: policy.revision,
		});
		if (result.success && result.data) {
			await this.refreshContentUsageAfterSuccessfulWrite(collection, [result.data.item.id]);
		}

		// Run afterUnpublish hooks (deferred past the response via after())
		if (result.success && result.data) {
			this.runAfterUnpublishHooks(
				contentItemToRecord(result.data.item),
				collection,
				options.origin?.source === "plugin" ? options.origin.pluginId : undefined,
				options.pluginInvocationId,
				options.actor,
			);
		}

		return result;
	}

	async handleContentSchedule(
		collection: string,
		id: string,
		scheduledAt: string,
		options: ContentPolicyMutationOptions = {},
	) {
		return this.withRoomHold({ collection, id }, options, (_rev) =>
			this.scheduleEntry(collection, id, scheduledAt, { ...options, _rev }),
		);
	}

	private async scheduleEntry(
		collection: string,
		id: string,
		scheduledAt: string,
		options: ContentPolicyMutationOptions,
	) {
		const policy = await this.checkContentPolicy(
			"content:beforeSchedule",
			collection,
			id,
			options,
			"SCHEDULE_REJECTED",
			"CONTENT_SCHEDULE_ERROR",
			scheduledAt,
		);
		if (!policy.allowed) return { success: false as const, error: policy.error };
		const policyRejectionRevision = await this.getScheduledPolicyRejectionRevision(collection, id);
		const result = await handleContentSchedule(
			this.db,
			collection,
			id,
			scheduledAt,
			this.runtimeDeps.now?.() ?? new Date(),
			policy.revision,
		);
		if (result.success && result.data) {
			await this.clearScheduledPolicyRejection(
				collection,
				result.data.item.id,
				policyRejectionRevision,
			);
			await this.refreshContentUsageAfterSuccessfulWrite(collection, [result.data.item.id]);
		}

		// Run afterSchedule hooks (fire-and-forget)
		if (result.success && result.data) {
			this.runAfterScheduleHooks(
				contentItemToRecord(result.data.item),
				collection,
				options.origin?.source === "plugin" ? options.origin.pluginId : undefined,
				options.pluginInvocationId,
				options.actor,
			);
		}

		return result;
	}

	async handleContentUnschedule(
		collection: string,
		id: string,
		options: ContentPolicyMutationOptions = {},
	) {
		return this.withRoomHold({ collection, id }, options, (_rev) =>
			this.unscheduleEntry(collection, id, { ...options, _rev }),
		);
	}

	private async unscheduleEntry(
		collection: string,
		id: string,
		options: ContentPolicyMutationOptions,
	) {
		const result = await handleContentUnschedule(this.db, collection, id, { _rev: options._rev });
		if (result.success && result.data) {
			await this.refreshContentUsageAfterSuccessfulWrite(collection, [result.data.item.id]);
		}

		// Run afterUnschedule hooks (fire-and-forget)
		if (result.success && result.data) {
			this.runAfterUnscheduleHooks(
				contentItemToRecord(result.data.item),
				collection,
				options.origin?.source === "plugin" ? options.origin.pluginId : undefined,
				options.pluginInvocationId,
				options.actor,
			);
		}

		return result;
	}

	async handleContentCountScheduled(collection: string) {
		return handleContentCountScheduled(this.db, collection);
	}

	async handleContentDiscardDraft(
		collection: string,
		id: string,
		options: { _rev?: string; actor?: ActorInfo } = {},
	) {
		return this.withRoomHold(
			{ collection, id },
			{
				...options,
				overwrite: async () =>
					(await new ContentRepository(this.db).findById(collection, id))?.data,
			},
			(_rev) => this.discardEntryDraft(collection, id, { _rev }),
		);
	}

	private async discardEntryDraft(collection: string, id: string, options: { _rev?: string }) {
		const result = await handleContentDiscardDraft(this.db, collection, id, options);
		if (result.success && result.data) {
			await this.refreshContentUsageAfterSuccessfulWrite(collection, [result.data.item.id]);
		}
		return result;
	}

	async handleContentCompare(collection: string, id: string) {
		return handleContentCompare(this.db, collection, id);
	}

	async handleContentTranslations(collection: string, id: string) {
		return handleContentTranslations(this.db, collection, id);
	}

	// =========================================================================
	// Media Handlers
	// =========================================================================

	async handleMediaList(params: {
		cursor?: string;
		page?: number;
		limit?: number;
		mimeType?: string | readonly string[];
		q?: string;
		folderId?: string | null;
	}) {
		return handleMediaList(this.db, params);
	}

	async handleMediaGet(id: string) {
		return handleMediaGet(this.db, id);
	}

	async handleMediaUpload(input: MediaUploadInput, actor?: ActorInfo) {
		if (!this.storage) {
			return {
				success: false as const,
				error: { code: "NO_STORAGE", message: "Storage not configured" },
			};
		}
		const result = await uploadMedia(
			this.db,
			this.storage,
			{ ...input, placeholders: input.placeholders ?? this.config.imagePlaceholders ?? true },
			{
				beforeUpload: async (file) => {
					if (!this.hooks.hasHooks("media:beforeUpload")) return file;
					return (await this.hooks.runMediaBeforeUpload(file)).file;
				},
			},
		);
		if (result.success && !result.data.deduplicated && this.hooks.hasHooks("media:afterUpload")) {
			const item = result.data.item;
			await this.hooks.runMediaAfterUpload(
				{
					id: item.id,
					filename: item.filename,
					mimeType: item.mimeType,
					size: item.size,
					url: item.url,
					createdAt: item.createdAt,
				},
				actor,
			);
		}
		return result;
	}

	async handleMediaRegisterUpload(
		input: { storageKey: string; authorId?: string },
		actor?: ActorInfo,
	) {
		if (!this.storage) {
			return {
				success: false as const,
				error: { code: "NO_STORAGE", message: "Storage not configured" },
			};
		}
		const result = await handleMediaRegisterUpload(this.db, this.storage, input);

		if (result.success && this.hooks.hasHooks("media:afterUpload")) {
			const item = result.data.item;
			const mediaItem: MediaItem = {
				id: item.id,
				filename: item.filename,
				mimeType: item.mimeType,
				size: item.size,
				url: `/media/${item.id}/${item.filename}`,
				createdAt: item.createdAt,
			};
			this.runMediaAfterUploadHook(mediaItem, actor);
		}

		return result;
	}

	async handleMediaCreate(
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
	) {
		// Run beforeUpload hooks
		let processedInput = input;
		if (this.hooks.hasHooks("media:beforeUpload")) {
			let hookResult: Awaited<ReturnType<HookPipeline["runMediaBeforeUpload"]>>;
			try {
				hookResult = await this.hooks.runMediaBeforeUpload({
					name: input.filename,
					type: input.mimeType,
					size: input.size || 0,
				});
			} catch (error) {
				if (!(error instanceof HookResultError)) throw error;
				return {
					success: false as const,
					error: { code: "VALIDATION_ERROR", message: "Invalid media:beforeUpload result" },
				};
			}
			processedInput = {
				...input,
				filename: hookResult.file.name,
				mimeType: hookResult.file.type,
				size: hookResult.file.size,
			};
		}

		// Create the media record
		const result = await handleMediaCreate(this.db, processedInput);

		if (result.success && this.hooks.hasHooks("media:afterUpload")) {
			const item = result.data.item;
			const mediaItem: MediaItem = {
				id: item.id,
				filename: item.filename,
				mimeType: item.mimeType,
				size: item.size,
				url: `/media/${item.id}/${item.filename}`,
				createdAt: item.createdAt,
			};
			this.runMediaAfterUploadHook(mediaItem, actor);
		}

		return result;
	}

	async handleMediaUpdate(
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
	) {
		const result = await handleMediaUpdate(this.db, id, input);
		// Resolved media references in site settings (`logo`, `favicon`,
		// `seo.defaultOgImage`) bake in the media row's `contentType`,
		// `width`, and `height`. A metadata edit invalidates that snapshot
		// for every entry point: REST routes, MCP tools, plugin code, and
		// any future caller of `handleMediaUpdate`. Cross-isolate staleness
		// remains bounded by isolate lifetime.
		if (result.success) {
			invalidateSiteSettingsCache();
		}
		return result;
	}

	async handlePluginMediaMetadataUpdate(id: string, patch: MediaMetadataPatch) {
		return updatePluginMediaMetadata(this.db, id, patch);
	}

	async handleMediaReplaceMetadata(
		id: string,
		expectedStorageKey: string,
		input: { size: number; width: number; height: number; contentHash: string },
		actor?: ActorInfo,
	) {
		const result = await handleMediaReplaceMetadata(this.db, id, expectedStorageKey, input);
		if (result.success) {
			invalidateSiteSettingsCache();
			if (this.hooks.hasHooks("media:afterUpload")) {
				const item = result.data.item;
				const mediaItem: MediaItem = {
					id: item.id,
					filename: item.filename,
					mimeType: item.mimeType,
					size: item.size,
					url: `/media/${item.id}/${item.filename}`,
					createdAt: item.createdAt,
				};
				this.runMediaAfterUploadHook(mediaItem, actor);
			}
		}
		return result;
	}

	async handleMediaDelete(id: string) {
		const result = await handleMediaDelete(this.db, id, this.storage);
		// Same reasoning as `handleMediaUpdate`: if the deleted media row
		// was referenced by a setting, the cached resolved URL now points
		// at a 404. Invalidation is unconditional on success — cheaper than
		// querying which settings reference the id.
		if (result.success) {
			invalidateSiteSettingsCache();
		}
		return result;
	}

	private commentHooks(): CommentHookRunner {
		return {
			runBeforeCreate: (event) => this.hooks.runCommentBeforeCreate(event),
			runModerate: async (event) => {
				const result = await this.hooks.invokeExclusiveHook("comment:moderate", event);
				if (!result) return { status: "pending", reason: "No moderator configured" };
				if (result.error) {
					if (result.error instanceof HookResultError) {
						return { status: "pending", reason: "Invalid moderation result" };
					}
					console.error(`[comments] Moderation error (${result.pluginId}):`, result.error.message);
					return { status: "pending", reason: "Moderation error" };
				}
				if (!isModerationDecision(result.result)) {
					return { status: "pending", reason: "Invalid moderation result" };
				}
				return result.result;
			},
			fireAfterCreate: (event) => {
				// Deferred through after() so the host's waitUntil keeps the hooks
				// alive past the response (see comments/public-submission.ts).
				after(() =>
					this.hooks
						.runCommentAfterCreate(event)
						.catch((error) =>
							console.error(
								"[comments] afterCreate error:",
								error instanceof Error ? error.message : error,
							),
						),
				);
			},
			fireAfterModerate: (event) => {
				return this.hooks
					.runCommentAfterModerate(event)
					.catch((error) =>
						console.error(
							"[comments] afterModerate error:",
							error instanceof Error ? error.message : error,
						),
					);
			},
		};
	}

	async handleCommentCreate(
		input: CommentCreateInput,
		settings: CollectionCommentSettings,
		contentInfo?: Parameters<typeof createComment>[4],
	): Promise<CommentCreateResult | null> {
		return createComment(this.db, input, settings, this.commentHooks(), contentInfo);
	}

	async handlePublicCommentSubmission(
		collection: string,
		contentId: string,
		request: Request,
		user?: UserInfo,
	): Promise<Response> {
		return submitPublicComment(this, collection, contentId, request, user);
	}

	private async sendCommentApproval(
		comment: Awaited<ReturnType<CommentRepository["findById"]>>,
		request?: Request,
	) {
		if (!comment || !this.email) return;
		try {
			const adminBaseUrl = await getSiteBaseUrl(
				this.db,
				request ?? new Request("https://plugin.invalid/"),
				this.config,
			);
			const content = await lookupContentAuthor(this.db, comment.collection, comment.contentId);
			if (content?.author) {
				await sendCommentNotification({
					email: this.email,
					comment,
					contentAuthor: content.author,
					adminBaseUrl,
				});
			}
		} catch (error) {
			console.error(
				"[comments] notification error:",
				error instanceof Error ? error.message : error,
			);
		}
	}

	private async moderateCommentWithOrigin(
		id: string,
		status: CommentStatus,
		expectedStatus: CommentStatus,
		origin:
			| { source: "admin"; userId: string; name: string | null }
			| { source: "plugin"; pluginId: string },
		request?: Request,
	) {
		if (this.commentModerationInProgress.has(id)) {
			const current = await new CommentRepository(this.db).findById(id);
			if (current && current.status !== expectedStatus) {
				throw new CommentStatusConflictError(current.status);
			}
			throw Object.assign(new Error("Comment moderation is already in progress"), {
				code: "COMMENT_MODERATION_IN_PROGRESS",
			});
		}
		this.commentModerationInProgress.add(id);
		try {
			return await moderateComment(
				this.db,
				id,
				status,
				expectedStatus,
				origin,
				this.commentHooks(),
				(comment) => this.sendCommentApproval(comment, request),
			);
		} finally {
			this.commentModerationInProgress.delete(id);
		}
	}

	async handleCommentModerate(
		id: string,
		status: CommentStatus,
		moderator: { id: string; name: string | null },
		expectedStatus?: CommentStatus,
		request?: Request,
	) {
		let expected = expectedStatus;
		if (!expected) {
			const current = await new CommentRepository(this.db).findById(id);
			if (!current || current.status === "trash") return null;
			expected = current.status;
		}
		return this.moderateCommentWithOrigin(
			id,
			status,
			expected,
			{ source: "admin", userId: moderator.id, name: moderator.name },
			request,
		);
	}

	async handlePluginCommentModerate(
		pluginId: string,
		id: string,
		status: PluginCommentStatus,
		expectedStatus: PluginCommentStatus,
	): Promise<PluginComment> {
		assertPluginCommentStatus(status, "status");
		assertPluginCommentStatus(expectedStatus, "expectedStatus");
		const updated = await this.moderateCommentWithOrigin(id, status, expectedStatus, {
			source: "plugin",
			pluginId,
		});
		if (!updated) throw new Error(`Comment not found: ${id}`);
		const result = await createCommentAccess(this.db).get(id);
		if (!result) throw new Error(`Comment not found: ${id}`);
		return result;
	}

	// =========================================================================
	// Revision Handlers
	// =========================================================================

	async handleRevisionList(
		collection: string,
		entryId: string,
		params: { limit?: number; locale?: string } = {},
	) {
		return handleRevisionList(this.db, collection, entryId, params);
	}

	async handleRevisionEditors(collection: string, entryId: string, since: string | null) {
		return handleRevisionEditors(this.db, collection, entryId, since);
	}

	async handleRevisionGet(revisionId: string) {
		return handleRevisionGet(this.db, revisionId);
	}

	/** Without `role`, reads the caller's current role, which only a recovery revision needs. */
	async handleRevisionRestore(revisionId: string, callerUserId: string, role?: RoleLevel) {
		// Discover the parent entry up front so we can branch on whether
		// the collection uses draft revisions.
		const revision = await new RevisionRepository(this.db).findDraftBase(revisionId);
		if (!revision) {
			return {
				success: false as const,
				error: {
					code: "NOT_FOUND",
					message: `Revision not found: ${revisionId}`,
				},
			};
		}
		return this.withRoomHold(
			{ collection: revision.collection, id: revision.entryId },
			{ actor: { id: callerUserId }, overwrite: async () => revision.data },
			() => this.restoreRevision(revisionId, revision, callerUserId, role),
		);
	}

	private async restoreRevision(
		revisionId: string,
		revision: Revision & RevisionCredit,
		callerUserId: string,
		role: RoleLevel | undefined,
	) {
		const revisionRepo = new RevisionRepository(this.db);
		if (revision.kind === "recovery") {
			return this.restoreRecoveryRevision(revision, callerUserId, role);
		}

		const collectionInfo = await this.schemaRegistry.getCollectionWithFields(revision.collection);
		const usesDraftRevisions = collectionInfo?.supports?.includes("revisions") ?? false;

		// Non-revision collections: keep the legacy behavior of writing the
		// revision's data straight onto the live row. This preserves
		// behavior for collections that opt out of the draft model.
		if (!usesDraftRevisions) {
			const result = await handleRevisionRestore(this.db, revisionId, callerUserId);
			if (result.success) {
				await this.refreshContentUsageAfterSuccessfulWrite(revision.collection, [revision.entryId]);
			}
			return this.hydrateDraftData(result);
		}

		// Revision-capable collections: restore is "make this revision the
		// current draft". The live row's data columns are left untouched
		// (only `draft_revision_id` changes — no `updated_at` stamp, since
		// restoring to draft is the same kind of draft-only staging as
		// Save/Autosave and must not register a phantom modification for
		// sitemap <lastmod> / JSON-LD dateModified, #2143). The caller
		// must then `content_publish` to promote the restored draft to
		// live, matching the documented tool contract.
		try {
			const contentRepo = new ContentRepository(this.db);
			const restoredData = { ...revision.data };
			delete restoredData[STAGED_REFERENCES_BASELINE_KEY];
			const newDraftId = await contentRepo.restoreDraftRevision(
				revision.collection,
				revision.entryId,
				restoredData,
				callerUserId,
			);
			if (!newDraftId) {
				return {
					success: false as const,
					error: {
						code: "NOT_FOUND",
						message: `Content item not found: ${revision.entryId}`,
					},
				};
			}

			after(async () => {
				try {
					await revisionRepo.pruneQueuedEntry(
						revision.collection,
						revision.entryId,
						newDraftId,
						50,
					);
				} catch (error) {
					console.error(
						`[revisions] Failed to prune revisions for ${revision.collection}/${revision.entryId}:`,
						error,
					);
				}
			});

			// Return the freshly-fetched item with the new draft hydrated
			// onto `data`. Without this the response would echo the live
			// columns and the next `content_get` would surface different
			// values (the bug that motivated this rewrite).
			const refetched = await handleContentGet(this.db, revision.collection, revision.entryId);
			const hydrated = await this.hydrateDraftData(refetched);
			if (hydrated.success) {
				await this.refreshContentUsageAfterSuccessfulWrite(revision.collection, [revision.entryId]);
			}
			return hydrated;
		} catch (error) {
			if (error instanceof ContentMutationConflictError) {
				return {
					success: false as const,
					error: { code: "CONFLICT", message: error.message },
				};
			}
			console.error("[emdash] revision restore failed:", error);
			return {
				success: false as const,
				error: {
					code: "REVISION_RESTORE_ERROR",
					message: "Failed to restore revision",
				},
			};
		}
	}

	/**
	 * Recovery revisions are stored without validation or hooks, so restoring one saves its
	 * fields and slug as the restoring user, as a kept save.
	 */
	private async restoreRecoveryRevision(
		revision: { collection: string; entryId: string; data: Record<string, unknown> },
		callerUserId: string,
		role: RoleLevel | undefined,
	) {
		const user =
			role === undefined ? await this.findEnabledUser(callerUserId) : { id: callerUserId, role };
		if (!user) {
			return {
				success: false as const,
				error: { code: "FORBIDDEN", message: "Insufficient permissions" },
			};
		}
		const slug = revision.data._slug;
		return saveContent(this, {
			collection: revision.collection,
			id: revision.entryId,
			user,
			body: {
				data: Object.fromEntries(
					Object.entries(revision.data).filter(([key]) => !key.startsWith("_")),
				),
				// A room leaves the slug null when it couldn't read it; that must not clear the entry's.
				...(typeof slug === "string" ? { slug } : {}),
			},
		});
	}

	private async findEnabledUser(id: string): Promise<{ id: string; role: RoleLevel } | null> {
		const row = await this.db
			.selectFrom("users")
			.select(["role", "disabled"])
			.where("id", "=", id)
			.executeTakeFirst();
		const role = row && !row.disabled ? toRoleLevel(row.role) : null;
		return role === null ? null : { id, role };
	}

	private async findSyncedSiblingsForUsageRefresh(
		collection: string,
		contentId: string,
		translationGroup: string | null | undefined,
		data: Record<string, unknown>,
		options: { absentAsCleared?: boolean } = {},
	): Promise<string[]> {
		try {
			return await findNonTranslatableSiblingContentIds(
				this.db,
				collection,
				contentId,
				translationGroup,
				data,
				options,
			);
		} catch (error) {
			console.error(
				`[media-usage] Failed to discover synced i18n siblings for ${collection}/${contentId}:`,
				error,
			);
			try {
				await markContentMediaUsageCollectionStale(
					this.db,
					collection,
					"CONTENT_USAGE_REFRESH_ERROR",
				);
			} catch (staleError) {
				console.error(`[media-usage] Failed to mark ${collection} stale:`, staleError);
			}
			return [];
		}
	}

	private async refreshContentUsageAfterSuccessfulWrite(
		collection: string,
		contentIds: readonly string[],
	): Promise<void> {
		for (const contentId of new Set(contentIds)) {
			try {
				const work = await processMediaUsageWorkAfterWrite(this.db, collection, contentId);
				if (work.outcome !== "inactive") continue;
				await refreshContentMediaUsageAfterWrite(this.db, collection, contentId);
			} catch (error) {
				console.error(
					`[media-usage] Failed after content write ${collection}/${contentId}:`,
					error,
				);
				continue;
			}
		}
	}

	private async deleteContentUsageAfterSuccessfulPermanentDelete(
		collection: string,
		contentId: string,
	): Promise<void> {
		try {
			const work = await processMediaUsageWorkAfterWrite(this.db, collection, contentId);
			if (work.outcome !== "inactive") return;
			const result = await deleteContentMediaUsage(this.db, collection, contentId);
			if (!result.success) {
				console.error(
					`[media-usage] Usage delete for ${collection}/${contentId} finished with ${result.errorCode}`,
				);
			}
		} catch (error) {
			console.error(
				`[media-usage] Failed after permanent content delete ${collection}/${contentId}:`,
				error,
			);
		}
	}

	// =========================================================================
	// Plugin Routes
	// =========================================================================

	private getSandboxedAdminDefinition(pluginId: string): {
		pages: string[];
		widgets: string[];
		policy: BlockValidationPolicy;
	} | null {
		const entry = this.sandboxedPluginEntries.find((candidate) => candidate.id === pluginId);
		if (entry) {
			const pages = (entry.adminPages ?? []).map((page) => normalizePluginPagePath(page.path));
			const imageHosts = allowedBrowserImageHosts(entry.capabilities, entry.allowedHosts);
			return {
				pages,
				widgets: (entry.adminWidgets ?? []).map((widget) => widget.id),
				policy: { pluginPagePaths: pages, allowedImageHosts: imageHosts },
			};
		}

		const manifest = marketplaceManifestCache.get(pluginId);
		if (!manifest) return null;
		const pages = (manifest.admin?.pages ?? []).map((page) => normalizePluginPagePath(page.path));
		const imageHosts = allowedBrowserImageHosts(
			manifest.capabilities ?? [],
			manifest.allowedHosts ?? [],
		);
		return {
			pages,
			widgets: (manifest.admin?.widgets ?? []).map((widget) => widget.id),
			policy: { pluginPagePaths: pages, allowedImageHosts: imageHosts },
		};
	}

	private resolvePluginUiContext(
		definition: { pages: string[]; widgets: string[] },
		body: unknown,
		request: Request,
	): { context?: PluginUiContext; error?: { code: string; message: string } } {
		if (typeof body !== "object" || body === null || !("page" in body)) return {};
		const page = body.page;
		if (typeof page !== "string") {
			return {
				error: { code: "INVALID_PLUGIN_UI_CONTEXT", message: "Plugin UI page must be a string" },
			};
		}

		let surface: PluginUiContext["surface"];
		if (page.startsWith("widget:")) {
			if (!definition.widgets.includes(page.slice("widget:".length))) {
				return {
					error: {
						code: "INVALID_PLUGIN_UI_CONTEXT",
						message: "Plugin dashboard widget is not declared",
					},
				};
			}
			surface = "dashboard-widget";
		} else {
			if (!definition.pages.includes(normalizePluginPagePath(page))) {
				return {
					error: {
						code: "INVALID_PLUGIN_UI_CONTEXT",
						message: "Plugin admin page is not declared",
					},
				};
			}
			surface = "admin-page";
		}

		const locale = resolveLocale(request);
		return { context: { surface, locale, direction: getLocaleDir(locale) } };
	}

	/**
	 * UI context for a configured plugin's Block Kit page or widget. An
	 * undeclared surface yields no context and no error: configured plugins
	 * are not held to their declarations, so rejecting here would break
	 * configured plugins that serve undeclared pages.
	 */
	private resolveTrustedUiContext(
		plugin: ResolvedPlugin,
		routeKey: string,
		body: unknown,
		request: Request,
	): PluginUiContext | undefined {
		if (routeKey !== "admin") return undefined;
		const surfaces = {
			pages: (plugin.admin.pages ?? []).map((page) => normalizePluginPagePath(page.path)),
			widgets: (plugin.admin.widgets ?? []).map((widget) => widget.id),
		};
		return this.resolvePluginUiContext(surfaces, body, request).context;
	}

	private validateSandboxedAdminResponse(
		pluginId: string,
		definition: { policy: BlockValidationPolicy },
		result: {
			success: boolean;
			data?: unknown;
			error?: { code: string; message: string };
			status?: number;
		},
	) {
		if (!result.success) return result;
		const validation = validateBlockResponse(result.data, definition.policy);
		if (validation.valid) return result;

		console.error(
			`EmDash: Sandboxed plugin ${pluginId} returned invalid Block Kit content:`,
			validation.errors,
		);
		return {
			success: false,
			status: 502,
			error: {
				code: "INVALID_BLOCK_RESPONSE",
				message: "Plugin returned invalid Block Kit content",
			},
		};
	}

	getPluginEditorExtension(
		pluginId: string,
		kind: "panel" | "action",
		extensionId: string,
		collection: string,
	): ResolvedPluginEditorExtension | null {
		if (!this.isPluginEnabled(pluginId)) return null;

		let panels: PluginEditorPanel[] | undefined;
		let actions: PluginEditorAction[] | undefined;
		let pages: string[] = [];
		let capabilities: readonly PluginCapability[] = [];
		let allowedHosts: readonly string[] = [];

		const configured = this.configuredPlugins.find((plugin) => plugin.id === pluginId);
		if (configured) {
			if (configured.admin.entry) return null;
			panels = configured.admin.editorPanels;
			actions = configured.admin.editorActions;
			pages = (configured.admin.pages ?? []).map((page) => page.path);
			capabilities = configured.capabilities;
			allowedHosts = configured.allowedHosts;
		} else {
			const entry = this.sandboxedPluginEntries.find((candidate) => candidate.id === pluginId);
			if (entry) {
				panels = entry.editorPanels;
				actions = entry.editorActions;
				pages = (entry.adminPages ?? []).map((page) => page.path);
				capabilities = entry.capabilities;
				allowedHosts = entry.allowedHosts;
			} else {
				const manifest = marketplaceManifestCache.get(pluginId);
				if (!manifest) return null;
				panels = manifest.admin?.editorPanels;
				actions = manifest.admin?.editorActions;
				pages = (manifest.admin?.pages ?? []).map((page) => page.path);
				capabilities = manifest.capabilities ?? [];
				allowedHosts = manifest.allowedHosts ?? [];
			}
		}

		const normalizedCapabilities = normalizePluginCapabilities(capabilities);
		const policy = {
			pluginPagePaths: pages,
			allowedImageHosts: allowedBrowserImageHosts(capabilities, allowedHosts),
		};
		if (kind === "panel") {
			const matches = panels?.filter((panel) => panel.id === extensionId) ?? [];
			const extension = matches[0];
			if (
				matches.length !== 1 ||
				!extension ||
				(extension.collections && !extension.collections.includes(collection))
			) {
				return null;
			}
			return { kind, extension, policy, capabilities: normalizedCapabilities };
		}
		const matches = actions?.filter((action) => action.id === extensionId) ?? [];
		const extension = matches[0];
		if (
			matches.length !== 1 ||
			!extension ||
			(extension.collections && !extension.collections.includes(collection)) ||
			(extension.style === "danger" && !extension.confirm)
		) {
			return null;
		}
		return { kind, extension, policy, capabilities: normalizedCapabilities };
	}

	async getPluginEditorDraftSchema(collection: string) {
		return this.schemaRegistry.getCollectionWithFields(collection);
	}

	private validatePluginEditorExtensionResponse(
		pluginId: string,
		dispatch: PluginEditorExtensionDispatch,
		result: {
			success: boolean;
			data?: unknown;
			error?: { code: string; message: string };
			status?: number;
		},
	) {
		if (!result.success) return result;
		const validation =
			dispatch.kind === "panel"
				? validateBlockResponse(result.data, dispatch.policy)
				: validateContentEditorActionResponse(result.data, dispatch.policy);
		if (validation.valid) return result;

		console.error(
			`EmDash: Plugin ${pluginId} returned an invalid content editor ${dispatch.kind} response:`,
			validation.errors,
		);
		return {
			success: false,
			status: 502,
			error: {
				code:
					dispatch.kind === "panel" ? "INVALID_BLOCK_RESPONSE" : "INVALID_EDITOR_ACTION_RESPONSE",
				message: "Plugin returned an invalid editor extension response",
			},
		};
	}

	/**
	 * Get route metadata for a plugin route without invoking the handler.
	 * Used by the catch-all route to decide auth before dispatch.
	 * Returns null if the plugin or route doesn't exist.
	 */
	getPluginRouteMeta(pluginId: string, path: string): RouteMeta | null {
		if (!this.isPluginEnabled(pluginId)) return null;

		const routeKey = path.replace(LEADING_SLASH_PATTERN, "");

		// Check trusted plugins first
		const trustedPlugin = this.configuredPlugins.find((p) => p.id === pluginId);
		if (trustedPlugin) {
			const route = trustedPlugin.routes[routeKey];
			if (!route) return null;
			return buildRouteMeta(route);
		}

		// Check sandboxed plugin route metadata cache
		const meta = sandboxedRouteMetaCache.get(pluginId);
		if (meta) {
			const routeMeta = meta.get(routeKey);
			if (routeMeta) return routeMeta;
		}

		// The "admin" route is implicitly available for any sandboxed plugin
		// that declares admin pages or widgets. This handles plugins installed
		// from bundles that predate the explicit admin route requirement.
		if (routeKey === "admin") {
			const manifestMeta = marketplaceManifestCache.get(pluginId);
			if (manifestMeta?.admin?.pages?.length || manifestMeta?.admin?.widgets?.length) {
				return { public: false };
			}
			// Also check build-time sandboxed entries
			const entry = this.sandboxedPluginEntries.find((e) => e.id === pluginId);
			if (entry?.adminPages?.length || entry?.adminWidgets?.length) {
				return { public: false };
			}
		}

		// Fallback: if the plugin exists in the sandbox cache, allow the route.
		// The sandbox runner will return an error if the route doesn't actually exist.
		if (this.findSandboxedPlugin(pluginId)) {
			return { public: false };
		}

		return null;
	}

	/**
	 * Resolve the settings schema for a runtime-installed (marketplace or
	 * registry) plugin from its cached manifest. Returns `{}` for a known
	 * plugin without a schema and `null` for unknown plugins, matching the
	 * contract of `getPluginSettingsSchema` for build-time plugins.
	 */
	getRuntimePluginSettingsSchema(pluginId: string): Record<string, SettingField> | null {
		const meta = marketplaceManifestCache.get(pluginId);
		if (!meta) return null;
		return meta.admin?.settingsSchema ?? {};
	}

	async handlePluginApiRoute(
		pluginId: string,
		method: string,
		path: string,
		request: Request,
		user?: RouteCallerInput | null,
		invalidateContentCache?: PluginContentCacheInvalidator,
		editorDispatch?: PluginEditorExtensionDispatch,
	) {
		if (!this.isPluginEnabled(pluginId)) {
			return {
				success: false,
				error: { code: "NOT_FOUND", message: `Plugin not enabled: ${pluginId}` },
			};
		}
		const normalizedMethod = method.toUpperCase();
		const routeMeta = this.getPluginRouteMeta(pluginId, path);
		if (routeMeta?.methods && !routeMeta.methods.some((allowed) => allowed === normalizedMethod)) {
			return {
				success: false,
				status: 405,
				error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" },
			};
		}

		// State-changing plugin routes may rely on declared unique indexes and
		// other constraints. Block them until those indexes are materialized.
		// Read-only routes skip this check so ordinary logged-out GET requests
		// don't pay for index DDL.
		if (normalizedMethod !== "GET" && normalizedMethod !== "HEAD") {
			const indexesReady = await this.ensureStorageIndexesSynced(pluginId);
			if (!indexesReady) {
				return {
					success: false,
					status: 503,
					error: {
						code: "STORAGE_INDEXES_NOT_READY",
						message: "Plugin storage indexes are not ready",
					},
				};
			}
		}

		// Authenticated caller for `ctx.user`. Undefined for public routes
		// (the catch-all only forwards the caller after private-route auth)
		// and for machine tokens with no bound user.
		const caller = user ? toRouteCallerInfo(user) : undefined;
		let body: unknown;
		try {
			body = await parseRouteInput(request, routeMeta?.request);
		} catch (error) {
			if (error instanceof PluginRouteRequestError) {
				return {
					success: false,
					status: error.status,
					error: { code: "INVALID_PLUGIN_REQUEST", message: error.message },
				};
			}
			throw error;
		}
		const routeKey = path.replace(LEADING_SLASH_PATTERN, "");
		const adminDefinition =
			!editorDispatch && routeKey === "admin" ? this.getSandboxedAdminDefinition(pluginId) : null;
		const uiResult = adminDefinition
			? this.resolvePluginUiContext(adminDefinition, body, request)
			: {};
		if (uiResult.error) return { success: false, status: 400, error: uiResult.error };

		// Check trusted (configured) plugins first — this must match the
		// resolution order in getPluginRouteMeta to avoid auth/execution mismatches.
		const trustedPlugin = this.configuredPlugins.find((p) => p.id === pluginId);
		if (trustedPlugin && this.enabledPlugins.has(trustedPlugin.id)) {
			const routeRegistry = new PluginRouteRegistry({
				...this.pipelineFactoryOptions,
				contentActions: this.contentActionsWithInvalidator(invalidateContentCache),
				emailPipeline: this.email ?? undefined,
				cronReschedule: () => this.cronScheduler?.reschedule(),
				trustedProxyHeaders: getTrustedProxyHeaders(this.config),
			});
			routeRegistry.register(trustedPlugin);

			const result = await routeRegistry.invoke(pluginId, routeKey, {
				request,
				body,
				user: caller,
				ui:
					editorDispatch?.ui ??
					uiResult.context ??
					this.resolveTrustedUiContext(trustedPlugin, routeKey, body, request),
			});
			return editorDispatch
				? this.validatePluginEditorExtensionResponse(pluginId, editorDispatch, result)
				: adminDefinition
					? this.validateSandboxedAdminResponse(pluginId, adminDefinition, result)
					: result;
		}

		// Check sandboxed (marketplace) plugins second
		const sandboxedPlugin = this.findSandboxedPlugin(pluginId);
		if (sandboxedPlugin) {
			const result = await this.handleSandboxedRoute(
				sandboxedPlugin,
				path,
				request,
				body,
				routeMeta ?? { public: false },
				caller,
				editorDispatch?.ui ?? uiResult.context,
				invalidateContentCache,
			);
			return editorDispatch
				? this.validatePluginEditorExtensionResponse(pluginId, editorDispatch, result)
				: adminDefinition
					? this.validateSandboxedAdminResponse(pluginId, adminDefinition, result)
					: result;
		}

		return {
			success: false,
			error: { code: "NOT_FOUND", message: `Plugin not found: ${pluginId}` },
		};
	}

	private contentActionsWithInvalidator(
		invalidateContentCache?: PluginContentCacheInvalidator,
	): ContentActionCallbacks | undefined {
		const actions = this.pipelineFactoryOptions.contentActions;
		if (!actions || !invalidateContentCache) return actions;
		return {
			...actions,
			begin: (pluginId, invocationId, invocationInvalidator, hookName) =>
				actions.begin?.(
					pluginId,
					invocationId,
					invocationInvalidator ?? invalidateContentCache,
					hookName,
				),
			invalidateMedia: (pluginId, storageKey, invocationId) =>
				actions.invalidateMedia?.(pluginId, storageKey, invocationId, invalidateContentCache) ??
				Promise.resolve(),
			publish: (pluginId, collection, id, options, invocationId) =>
				actions.publish(pluginId, collection, id, options, invocationId, invalidateContentCache),
			unpublish: (pluginId, collection, id, options, invocationId) =>
				actions.unpublish(pluginId, collection, id, options, invocationId, invalidateContentCache),
			schedule: (pluginId, collection, id, options, invocationId) =>
				actions.schedule(pluginId, collection, id, options, invocationId, invalidateContentCache),
			unschedule: (pluginId, collection, id, options, invocationId) =>
				actions.unschedule(pluginId, collection, id, options, invocationId, invalidateContentCache),
			restore: (pluginId, collection, id, options, invocationId) =>
				actions.restore(pluginId, collection, id, options, invocationId, invalidateContentCache),
		};
	}

	async getPluginMcpTools(pluginId?: string) {
		const tools: Array<{
			pluginId: string;
			name: string;
			mcpName: string;
			description: string;
			route: string;
			permission: string;
			destructive: boolean;
			inputSchema: z.ZodType;
			outputSchema?: z.ZodType;
		}> = [];
		const seen = new Set<string>();

		for (const plugin of this.configuredPlugins) {
			if (pluginId && plugin.id !== pluginId) continue;
			for (const [name, tool] of Object.entries(plugin.mcp?.tools ?? {})) {
				const route = plugin.routes[tool.route];
				if (
					!route ||
					route.public ||
					route.response === "raw" ||
					!isJsonPostRouteContract(route) ||
					!route.permission ||
					!Object.hasOwn(Permissions, route.permission)
				)
					continue;
				const key = `${plugin.id}__${name}`;
				if (seen.has(key)) continue;
				seen.add(key);
				tools.push({
					pluginId: plugin.id,
					name,
					mcpName: pluginToolName(plugin.id, name),
					description: tool.description,
					route: tool.route,
					permission: route.permission,
					destructive: tool.destructive ?? false,
					inputSchema: tool.input,
					outputSchema: tool.output,
				});
			}
		}

		const addManifestTools = (id: string, mcp: PluginMcpManifestConfig | undefined) => {
			if (pluginId && id !== pluginId) return;
			for (const tool of mcp?.tools ?? []) {
				const key = `${id}__${tool.name}`;
				const routeMeta = this.getPluginRouteMeta(id, tool.route);
				if (
					seen.has(key) ||
					!routeMeta ||
					routeMeta.public ||
					routeMeta.response === "raw" ||
					!isJsonPostRouteContract(routeMeta) ||
					routeMeta.permission !== tool.permission ||
					!Object.hasOwn(Permissions, tool.permission)
				) {
					continue;
				}
				seen.add(key);
				tools.push({
					pluginId: id,
					name: tool.name,
					mcpName: pluginToolName(id, tool.name),
					description: tool.description,
					route: tool.route,
					permission: tool.permission,
					destructive: tool.destructive,
					inputSchema:
						safeJsonSchemaToZod({ ...tool.inputSchema }, `${id}/${tool.name}`, "input") ??
						z.record(z.string(), z.unknown()),
					outputSchema: tool.outputSchema
						? safeJsonSchemaToZod({ ...tool.outputSchema }, `${id}/${tool.name}`, "output")
						: undefined,
				});
			}
		};

		for (const entry of this.sandboxedPluginEntries) addManifestTools(entry.id, entry.mcp);
		for (const [id, manifest] of marketplaceManifestCache) addManifestTools(id, manifest.mcp);

		return tools;
	}

	async getEnabledPluginMcpTools() {
		const [tools, states] = await Promise.all([
			this.getPluginMcpTools(),
			new PluginStateRepository(this.db).getAll(),
		]);
		const stateByPlugin = new Map(states.map((state) => [state.pluginId, state]));
		return tools.filter((tool) => {
			const state = stateByPlugin.get(tool.pluginId);
			if (
				!state?.mcpToolsEnabled ||
				state.status !== "active" ||
				!this.isPluginEnabled(tool.pluginId)
			) {
				return false;
			}
			const consented = state.mcpToolsConsent;
			return consented === this.serializePluginMcpConsent(tools, tool.pluginId);
		});
	}

	serializePluginMcpConsent(
		tools: Awaited<ReturnType<EmDashRuntime["getPluginMcpTools"]>>,
		pluginId: string,
	): string {
		return JSON.stringify(
			tools
				.filter((tool) => tool.pluginId === pluginId)
				.map((tool) => ({
					name: tool.name,
					description: tool.description,
					route: tool.route,
					permission: tool.permission,
					destructive: tool.destructive,
					inputSchema: z.toJSONSchema(tool.inputSchema, { target: "draft-7" }),
					...(tool.outputSchema
						? { outputSchema: z.toJSONSchema(tool.outputSchema, { target: "draft-7" }) }
						: {}),
				}))
				.toSorted((a, b) => a.name.localeCompare(b.name)),
		);
	}

	async handlePluginMcpTool(
		pluginId: string,
		toolName: string,
		route: string,
		input: unknown,
		actorId: string,
		request: Request,
		caller?: RouteCallerInput | null,
		invalidateContentCache?: PluginContentCacheInvalidator,
	) {
		const requestMeta = extractRequestMeta(request, getTrustedProxyHeaders(this.config));
		const audit = new AuditRepository(this.db);
		const headers = new Headers(request.headers);
		headers.delete("content-length");
		headers.delete("content-encoding");
		const internalRequest = new Request(request, {
			method: "POST",
			headers,
			body: JSON.stringify(input),
		});
		const result = await this.handlePluginApiRoute(
			pluginId,
			"POST",
			route,
			internalRequest,
			caller,
			invalidateContentCache,
		);
		await audit.log({
			actorId,
			actorIp: requestMeta.ip ?? undefined,
			action: "plugin_tool_invoke",
			resourceType: "plugin_mcp_tool",
			resourceId: `${pluginId}__${toolName}`,
			details: { pluginId, tool: toolName, route },
			status: result.success ? "success" : "failure",
		});
		return result;
	}

	async handlePluginMcpDenied(
		pluginId: string,
		toolName: string,
		route: string,
		actorId: string,
		request: Request,
		reason: string,
	): Promise<void> {
		const requestMeta = extractRequestMeta(request, getTrustedProxyHeaders(this.config));
		await new AuditRepository(this.db).log({
			actorId,
			actorIp: requestMeta.ip ?? undefined,
			action: "plugin_tool_invoke",
			resourceType: "plugin_mcp_tool",
			resourceId: `${pluginId}__${toolName}`,
			details: { pluginId, tool: toolName, route, reason },
			status: "denied",
		});
	}

	// =========================================================================
	// Sandboxed Plugin Helpers
	// =========================================================================

	private findSandboxedPlugin(pluginId: string): SandboxedPluginInstance | undefined {
		for (const [key, plugin] of this.sandboxedPlugins) {
			if (key.startsWith(pluginId + ":")) {
				return plugin;
			}
		}
		return undefined;
	}

	/**
	 * Drop incoming keys that have no matching collection field when the entry
	 * already stores them in its live data or current draft revision.
	 *
	 * Draft revisions keep the full `data` JSON, so deleting a field can strand
	 * the old value; this lets a read-then-write save succeed without allowing
	 * genuinely unknown keys.
	 */
	private async dropUnknownKeysAlreadyStored(
		data: Record<string, unknown>,
		existing: { data: Record<string, unknown>; draftRevisionId?: string | null } | null,
		knownFieldSlugs: ReadonlySet<string>,
		loadDraft: (revisionId: string) => Promise<{ data: Record<string, unknown> } | null>,
	): Promise<Record<string, unknown>> {
		if (!existing) return data;

		let stored: Record<string, unknown> = existing.data ?? {};
		if (existing.draftRevisionId) {
			const draft = await loadDraft(existing.draftRevisionId).catch(() => null);
			// A retired key may survive in the published row while the draft
			// revision has already shed it, so the baseline has to cover both.
			if (draft?.data) stored = { ...stored, ...draft.data };
		}

		const stale = staleStoredKeys(data, stored, knownFieldSlugs);
		if (stale.length === 0) return data;

		const result = { ...data };
		for (const key of stale) delete result[key];
		return result;
	}

	/**
	 * Normalize field values in content data before validation.
	 * Turns a blank string in an array-valued field into `null`, fills
	 * missing image/file dimensions, storageKey, mimeType, and filename from
	 * providers, and links rich text media named by file URL to its media item.
	 */
	private async normalizeFieldValues(
		collection: string,
		data: Record<string, unknown>,
		preloaded?: CollectionWithFields | null,
		preloadedBlockTypes?: Awaited<ReturnType<typeof resolveBlockTypes>>,
		includeBlocks = true,
	): Promise<Record<string, unknown>> {
		let collectionInfo = preloaded;
		if (collectionInfo === undefined) {
			try {
				collectionInfo = await this.schemaRegistry.getCollectionWithFields(collection);
			} catch {
				return data;
			}
		}
		if (!collectionInfo?.fields) return data;

		const result = { ...data };
		for (const field of collectionInfo.fields) {
			const value = result[field.slug];
			if (ARRAY_FIELD_TYPES.has(field.type) && typeof value === "string" && !value.trim()) {
				result[field.slug] = null;
			}
		}

		const imageFields = collectionInfo.fields.filter(
			(f) => f.type === "image" || f.type === "file",
		);
		// Repeater fields can contain image sub-fields, whose values need the same normalization
		// (a bare media id posted inside a repeater item would otherwise be stored verbatim and
		// render as "Image not found" in the admin).
		const repeaterFields = collectionInfo.fields.filter(
			(f) => f.type === "repeater" && Array.isArray(f.validation?.subFields),
		);
		const blockFields = includeBlocks
			? collectionInfo.fields.filter((field) => field.type === "blocks")
			: [];
		// Collected across top-level and block fields so linking costs one lookup.
		const portableTextValues: { owner: Record<string, unknown>; slug: string }[] =
			collectionInfo.fields
				.filter((field) => field.type === "portableText" && Array.isArray(result[field.slug]))
				.map((field) => ({ owner: result, slug: field.slug }));
		const linkPortableTextValues = async () => {
			if (portableTextValues.length === 0) return;
			try {
				const linked = await linkPortableTextFileUrls(
					portableTextValues.map(({ owner, slug }) => owner[slug]),
					(storageKeys) => new MediaRepository(this.db).findIdsByStorageKeys(storageKeys),
				);
				for (const [index, { owner, slug }] of portableTextValues.entries()) {
					owner[slug] = linked[index];
				}
			} catch {
				// Don't fail the save if linking file URLs to media items fails
			}
		};
		if (imageFields.length === 0 && repeaterFields.length === 0 && blockFields.length === 0) {
			await linkPortableTextValues();
			return result;
		}

		const getProvider = (id: string) => this.getMediaProvider(id);

		for (const field of imageFields) {
			const value = result[field.slug];
			if (value == null) continue;

			try {
				// Only image fields carry a dark variant.
				const normalized =
					field.type === "image"
						? await normalizeImageValue(value, getProvider)
						: await normalizeMediaValue(value, getProvider);
				if (normalized) {
					result[field.slug] = normalized;
				} else if (isBlankString(value)) {
					result[field.slug] = null;
				}
			} catch {
				// Don't fail the save if normalization fails for a single field
			}
		}

		for (const field of repeaterFields) {
			const value = result[field.slug];
			if (!Array.isArray(value)) continue;

			const mediaSubFieldSlugs = (field.validation?.subFields ?? [])
				.filter((sub) => sub.type === "image")
				.map((sub) => sub.slug);
			if (mediaSubFieldSlugs.length === 0) continue;

			const items: unknown[] = value;
			result[field.slug] = await Promise.all(
				items.map(async (item) => {
					if (!isRecord(item)) return item;
					const normalizedItem: Record<string, unknown> = { ...item };
					for (const slug of mediaSubFieldSlugs) {
						const subValue = normalizedItem[slug];
						if (subValue == null) continue;
						try {
							const normalized = await normalizeImageValue(subValue, getProvider);
							if (normalized) {
								normalizedItem[slug] = normalized;
							} else if (isBlankString(subValue)) {
								normalizedItem[slug] = null;
							}
						} catch {
							// Don't fail the save if normalization fails for a single sub-field
						}
					}
					return normalizedItem;
				}),
			);
		}

		if (blockFields.length > 0) {
			const blockTypes = preloadedBlockTypes ?? (await resolveBlockTypes(this.db));
			for (const field of blockFields) {
				const value = result[field.slug];
				if (!Array.isArray(value)) continue;
				result[field.slug] = await Promise.all(
					value.map(async (block) => {
						if (!isRecord(block) || typeof block._type !== "string") return block;
						const type = blockTypes.get(block._type);
						const version = type?.versions.find(
							(candidate) => candidate.version === block._version,
						);
						if (!version || version.unsupportedTypes?.length) return block;
						const normalizedBlock: Record<string, unknown> = { ...block };
						for (const nestedField of version.fields) {
							const nestedValue = normalizedBlock[nestedField.slug];
							if (nestedValue == null) continue;
							try {
								if (nestedField.type === "image" || nestedField.type === "file") {
									const normalized =
										nestedField.type === "image"
											? await normalizeImageValue(nestedValue, getProvider)
											: await normalizeMediaValue(nestedValue, getProvider);
									if (normalized) {
										normalizedBlock[nestedField.slug] = normalized;
									} else if (isBlankString(nestedValue)) {
										normalizedBlock[nestedField.slug] = null;
									}
								} else if (nestedField.type === "portableText" && Array.isArray(nestedValue)) {
									portableTextValues.push({ owner: normalizedBlock, slug: nestedField.slug });
								} else if (nestedField.type === "repeater" && Array.isArray(nestedValue)) {
									const imageSlugs = (nestedField.validation?.subFields ?? [])
										.filter((subField) => subField.type === "image")
										.map((subField) => subField.slug);
									normalizedBlock[nestedField.slug] = await Promise.all(
										nestedValue.map(async (item) => {
											if (!isRecord(item)) return item;
											const normalizedItem = { ...item };
											for (const slug of imageSlugs) {
												try {
													const normalized = await normalizeImageValue(
														normalizedItem[slug],
														getProvider,
													);
													if (normalized) {
														normalizedItem[slug] = normalized;
													} else if (isBlankString(normalizedItem[slug])) {
														normalizedItem[slug] = null;
													}
												} catch {
													continue;
												}
											}
											return normalizedItem;
										}),
									);
								}
							} catch {
								continue;
							}
						}
						return normalizedBlock;
					}),
				);
			}
		}

		await linkPortableTextValues();
		return result;
	}

	private runAfterSaveHooks(
		content: Record<string, unknown>,
		collection: string,
		isNew: boolean,
		actor?: ActorInfo,
		excludePluginId?: string,
		details?: ContentSaveHookDetails,
	): void {
		after(async () => {
			// Trusted plugins
			if (this.hooks.hasHooks("content:afterSave")) {
				try {
					await this.hooks.runContentAfterSave(
						content,
						collection,
						isNew,
						actor,
						excludePluginId,
						details,
					);
				} catch (err) {
					console.error("EmDash afterSave hook error:", err);
				}
			}
		});
	}

	private runAfterDeleteHooks(
		id: string,
		collection: string,
		permanent: boolean,
		actor?: ActorInfo,
	): void {
		after(async () => {
			// Trusted plugins
			if (this.hooks.hasHooks("content:afterDelete")) {
				try {
					await this.hooks.runContentAfterDelete(id, collection, permanent, actor);
				} catch (err) {
					console.error("EmDash afterDelete hook error:", err);
				}
			}
		});
	}

	private runMediaAfterUploadHook(mediaItem: MediaItem, actor?: ActorInfo): void {
		after(async () => {
			try {
				await this.hooks.runMediaAfterUpload(mediaItem, actor);
			} catch (err) {
				console.error("EmDash afterUpload hook error:", err);
			}
		});
	}

	private runDeferredContentHook(
		name:
			| "content:afterPublish"
			| "content:afterUnpublish"
			| "content:afterRestore"
			| "content:afterSchedule"
			| "content:afterUnschedule",
		content: Record<string, unknown>,
		collection: string,
		afterPluginId?: string,
		pluginInvocationId?: string,
		actor?: ActorInfo,
	): void {
		const label = name.slice("content:".length);

		const invoke = async () => {
			// Trusted plugins
			if (this.hooks.hasHooks(name)) {
				try {
					switch (name) {
						case "content:afterPublish":
							await this.hooks.runContentAfterPublish(content, collection, actor);
							break;
						case "content:afterUnpublish":
							await this.hooks.runContentAfterUnpublish(content, collection, actor);
							break;
						case "content:afterRestore":
							await this.hooks.runContentAfterRestore(content, collection, actor);
							break;
						case "content:afterSchedule":
							await this.hooks.runContentAfterSchedule(content, collection, actor);
							break;
						case "content:afterUnschedule":
							await this.hooks.runContentAfterUnschedule(content, collection, actor);
							break;
					}
				} catch (err) {
					console.error(`EmDash ${label} hook error:`, err);
				}
			}
		};
		const contentId = typeof content.id === "string" ? content.id : undefined;
		const guardKey =
			afterPluginId && contentId ? this.pluginContentActionKey(collection, contentId) : undefined;
		const invokeWithGuard = async () => {
			if (guardKey) this.retainPluginContentAction(guardKey);
			try {
				await invoke();
			} finally {
				if (guardKey) this.releasePluginContentAction(guardKey);
			}
		};
		if (afterPluginId && pluginInvocationId && this.findSandboxedPlugin(afterPluginId)) {
			const key = this.pluginInvocationKey(afterPluginId, pluginInvocationId);
			if (!this.activePluginInvocations.has(key) || this.releasedPluginInvocations.has(key)) {
				after(invokeWithGuard);
				return;
			}
			const pending = this.pendingPluginAfterHooks.get(key) ?? [];
			pending.push(invokeWithGuard);
			this.pendingPluginAfterHooks.set(key, pending);
			return;
		}
		after(invokeWithGuard);
	}

	private pluginInvocationKey(pluginId: string, invocationId: string): string {
		return JSON.stringify([pluginId, invocationId]);
	}

	private async invalidatePluginMedia(
		pluginId: string,
		storageKey: string,
		invocationId?: string,
		invalidateContentCache?: PluginContentCacheInvalidator,
	): Promise<void> {
		const key = invocationId ? this.pluginInvocationKey(pluginId, invocationId) : undefined;
		const invalidator =
			invalidateContentCache ??
			(key ? this.pluginInvocationCacheInvalidators.get(key) : undefined) ??
			this.pluginContentCacheInvalidator;
		if (!invalidator) return;
		const purge = async () => {
			try {
				await invalidator([mediaCacheTag(storageKey)]);
			} catch (error) {
				console.error(`[plugin-media] Cache invalidation failed for ${storageKey}:`, error);
			}
		};
		// Workers Cache purges only the calling entrypoint's entries, and a sandbox
		// bridge call runs in its own entrypoint, so purge when the host flushes the invocation.
		if (key && this.activePluginInvocations.has(key)) {
			const pending = this.pendingPluginAfterHooks.get(key) ?? [];
			pending.push(purge);
			this.pendingPluginAfterHooks.set(key, pending);
			return;
		}
		await purge();
	}

	private beginPluginInvocation(
		pluginId: string,
		invocationId: string,
		invalidateContentCache?: PluginContentCacheInvalidator,
		hookName?: string,
	): void {
		const key = this.pluginInvocationKey(pluginId, invocationId);
		this.pendingPluginAfterHooks.delete(key);
		this.releasedPluginInvocations.delete(key);
		if (invalidateContentCache)
			this.pluginInvocationCacheInvalidators.set(key, invalidateContentCache);
		else this.pluginInvocationCacheInvalidators.delete(key);
		if (hookName) this.pluginInvocationHooks.set(key, hookName);
		else this.pluginInvocationHooks.delete(key);
		this.activePluginInvocations.add(key);
	}

	/**
	 * The hook the host started a running sandbox invocation for. Undefined for
	 * a route invocation, or an invocation ID the host did not start.
	 */
	private pluginInvocationHook(
		pluginId: string,
		invocationId: string | undefined,
	): string | undefined {
		if (!invocationId) return undefined;
		const key = this.pluginInvocationKey(pluginId, invocationId);
		return this.activePluginInvocations.has(key) ? this.pluginInvocationHooks.get(key) : undefined;
	}

	private flushPluginAfterHooks(
		pluginId: string,
		invocationId?: string,
		final = true,
	): Promise<void> {
		if (!invocationId) return Promise.resolve();
		const key = this.pluginInvocationKey(pluginId, invocationId);
		this.releasedPluginInvocations.add(key);
		const pending = this.pendingPluginAfterHooks.get(key) ?? [];
		this.pendingPluginAfterHooks.delete(key);
		for (const invoke of pending) after(invoke);
		if (final) {
			this.releasedPluginInvocations.delete(key);
			this.activePluginInvocations.delete(key);
			this.pluginInvocationCacheInvalidators.delete(key);
			this.pluginInvocationHooks.delete(key);
		} else {
			const timer = setTimeout(() => {
				const late = this.pendingPluginAfterHooks.get(key) ?? [];
				this.pendingPluginAfterHooks.delete(key);
				for (const invoke of late) after(invoke);
				this.releasedPluginInvocations.delete(key);
				this.activePluginInvocations.delete(key);
				this.pluginInvocationCacheInvalidators.delete(key);
				this.pluginInvocationHooks.delete(key);
			}, PLUGIN_INVOCATION_RELEASE_GRACE_MS);
			if (typeof timer === "object") timer.unref();
		}
		return Promise.resolve();
	}

	private runAfterPublishHooks(
		content: Record<string, unknown>,
		collection: string,
		afterPluginId?: string,
		pluginInvocationId?: string,
		actor?: ActorInfo,
	): void {
		this.runDeferredContentHook(
			"content:afterPublish",
			content,
			collection,
			afterPluginId,
			pluginInvocationId,
			actor,
		);
	}

	private runAfterUnpublishHooks(
		content: Record<string, unknown>,
		collection: string,
		afterPluginId?: string,
		pluginInvocationId?: string,
		actor?: ActorInfo,
	): void {
		this.runDeferredContentHook(
			"content:afterUnpublish",
			content,
			collection,
			afterPluginId,
			pluginInvocationId,
			actor,
		);
	}

	private runAfterRestoreHooks(
		content: Record<string, unknown>,
		collection: string,
		afterPluginId?: string,
		pluginInvocationId?: string,
		actor?: ActorInfo,
	): void {
		this.runDeferredContentHook(
			"content:afterRestore",
			content,
			collection,
			afterPluginId,
			pluginInvocationId,
			actor,
		);
	}

	private runAfterScheduleHooks(
		content: Record<string, unknown>,
		collection: string,
		afterPluginId?: string,
		pluginInvocationId?: string,
		actor?: ActorInfo,
	): void {
		this.runDeferredContentHook(
			"content:afterSchedule",
			content,
			collection,
			afterPluginId,
			pluginInvocationId,
			actor,
		);
	}

	private runAfterUnscheduleHooks(
		content: Record<string, unknown>,
		collection: string,
		afterPluginId?: string,
		pluginInvocationId?: string,
		actor?: ActorInfo,
	): void {
		this.runDeferredContentHook(
			"content:afterUnschedule",
			content,
			collection,
			afterPluginId,
			pluginInvocationId,
			actor,
		);
	}

	private async handleSandboxedRoute(
		plugin: SandboxedPluginInstance,
		path: string,
		request: Request,
		body: unknown,
		routeMeta: RouteMeta,
		user?: UserInfo,
		ui?: PluginUiContext,
		invalidateContentCache?: PluginContentCacheInvalidator,
	): Promise<{
		success: boolean;
		data?: unknown;
		error?: { code: string; message: string };
		status?: number;
	}> {
		const routeName = path.replace(LEADING_SLASH_PATTERN, "");

		try {
			const declaredHeaders = routeMeta.request ? (routeMeta.request.headers ?? []) : undefined;
			const headers = sanitizeHeadersForSandbox(request.headers, declaredHeaders);
			const meta = extractRequestMeta(request, this.config);
			const result = await plugin.invokeRoute(
				routeName,
				body,
				{
					url: request.url,
					method: request.method,
					headers,
					meta,
					user,
					ui,
				},
				{ invalidateContentCache },
			);
			return { success: true, data: result };
		} catch (error) {
			if (error instanceof PluginRouteRequestError) {
				return {
					success: false,
					status: error.status,
					error: { code: "INVALID_PLUGIN_REQUEST", message: error.message },
				};
			}
			console.error(`EmDash: Sandboxed plugin route error:`, error);
			const sandboxRouteError = getSandboxRouteErrorDetails(error);
			if (sandboxRouteError) {
				return {
					success: false,
					status: sandboxRouteError.status,
					error: {
						code: sandboxRouteError.code,
						message: sandboxRouteError.message,
					},
				};
			}
			return {
				success: false,
				error: {
					code: "ROUTE_ERROR",
					message: error instanceof Error ? error.message : String(error),
				},
			};
		}
	}

	// =========================================================================
	// Public Page Contributions
	// =========================================================================

	/**
	 * Cache for page contributions. Uses a WeakMap keyed on the PublicPageContext
	 * object so results are collected once per page context per request, even when
	 * multiple render components (EmDashHead, EmDashBodyStart, EmDashBodyEnd)
	 * request contributions from the same page.
	 */
	private pageContributionCache = new WeakMap<PublicPageContext, Promise<PageContributions>>();

	/**
	 * Collect all page contributions (metadata + fragments) in a single pass.
	 * Results are cached by page context object identity.
	 */
	async collectPageContributions(page: PublicPageContext): Promise<PageContributions> {
		const cached = this.pageContributionCache.get(page);
		if (cached) return cached;

		const promise = this.doCollectPageContributions(page);
		this.pageContributionCache.set(page, promise);
		return promise;
	}

	private async doCollectPageContributions(page: PublicPageContext): Promise<PageContributions> {
		const metadata: PageMetadataContribution[] = [];
		const fragments: PageFragmentContribution[] = [];

		// Trusted plugins via HookPipeline — both metadata and fragments
		if (this.hooks.hasHooks("page:metadata")) {
			const results = await this.hooks.runPageMetadata({ page });
			for (const r of results) {
				metadata.push(...r.contributions);
			}
		}

		if (this.hooks.hasHooks("page:fragments")) {
			const results = await this.hooks.runPageFragments({ page });
			for (const r of results) {
				fragments.push(...r.contributions);
			}
		}

		return { metadata, fragments };
	}

	/**
	 * Collect page metadata contributions from trusted and sandboxed plugins.
	 * Delegates to the single-pass collector and returns the metadata portion.
	 */
	async collectPageMetadata(page: PublicPageContext): Promise<PageMetadataContribution[]> {
		const { metadata } = await this.collectPageContributions(page);
		return metadata;
	}

	/**
	 * Collect page fragment contributions from trusted plugins only.
	 * Delegates to the single-pass collector and returns the fragments portion.
	 */
	async collectPageFragments(page: PublicPageContext): Promise<PageFragmentContribution[]> {
		const { fragments } = await this.collectPageContributions(page);
		return fragments;
	}

	private isPluginEnabled(pluginId: string): boolean {
		const status = this.pluginStates.get(pluginId);
		return status === undefined || status === "active";
	}
}

function isBlankString(value: unknown): boolean {
	return typeof value === "string" && value.trim() === "";
}

/**
 * Normalize an image field value together with its `darkVariant`. The media
 * normalizer only keeps the media item's own keys, so the variant is normalized
 * separately and reattached.
 */
async function normalizeImageValue(
	value: unknown,
	getProvider: (id: string) => MediaProvider | undefined,
): Promise<ImageValue | null> {
	const primary = await normalizePrimaryImageValue(value, getProvider);
	if (!primary || !isRecord(value) || value.darkVariant == null) return primary;
	const darkVariant = await normalizeMediaValue(value.darkVariant, getProvider);
	return darkVariant ? { ...primary, darkVariant } : primary;
}

/**
 * Normalize the primary image of an image field value.
 *
 * A legacy string URL that the admin upgraded to `{ id: "", src: url }` so it
 * can carry a dark variant still has to normalize as a string: as an object it
 * counts as local media, which strips `src` and leaves nothing behind. The
 * upgrade outlives the variant — an editor can add one and remove it again —
 * so the shape decides, not the presence of `darkVariant`.
 */
async function normalizePrimaryImageValue(
	value: unknown,
	getProvider: (id: string) => MediaProvider | undefined,
): Promise<ImageValue | null> {
	if (isRecord(value) && !value.id && typeof value.src === "string" && !value.provider) {
		const normalized = await normalizeMediaValue(value.src, getProvider);
		if (!normalized) return null;
		const focalPoint =
			normalizeFocalPoint(value.focalX, value.focalY) ??
			normalizeFocalPoint(normalized.focalX, normalized.focalY);
		return normalizeMediaValue(
			{
				...value,
				...focalPoint,
				provider: normalized.provider,
				id: normalized.id,
				src: normalized.src,
			},
			getProvider,
		);
	}
	return normalizeMediaValue(value, getProvider);
}

/** A failed room save fails the operation, with the status its reason gives. */
function roomSaveFailure(error: RoomSaveError): RoomOperationFailure {
	return {
		success: false,
		error: { code: error.code, message: error.message },
		status: roomSaveStatus(error),
	};
}

function roomSaveStatus({ reason, code }: RoomSaveError): number {
	if (reason === "CONFLICT") return 409;
	if (reason === "FORBIDDEN") return 403;
	if (reason === "NOT_FOUND") return 404;
	if (code === "UNLOADED" || code === "SITE_UNAVAILABLE") return 503;
	return mapErrorStatus(code);
}
