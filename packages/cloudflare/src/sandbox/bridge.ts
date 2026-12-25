/**
 * PluginBridge WorkerEntrypoint
 *
 * Provides the context API to sandboxed plugins over Workers RPC. The
 * sandbox gets a SERVICE BINDING to this entrypoint, not direct DB access.
 * Each method passes its arguments to core's shared plugin operation
 * dispatcher, which checks the operation's capability and scopes the
 * operation to the plugin.
 */

import { WorkerEntrypoint } from "cloudflare:workers";
import type {
	ContentActionCallbacks,
	DatabaseDescriptor,
	I18nConfig,
	SandboxCommentModerateCallback,
	SandboxContentCreateCallback,
	SandboxEmailSendCallback,
	Storage,
	TaxonomyAccessWithWrite,
} from "emdash";
import type { SettingField } from "emdash/internal/plugins/host";
import type { PluginOperationName } from "emdash/internal/plugins/operations";
import {
	createPluginSecretRedactor,
	type PluginSecretRedactor,
} from "emdash/plugins/secret-redactor";

import type { CloudflareHostEnv } from "./bridge-host.js";

let bridgeHostPromise: Promise<typeof import("./bridge-host.js")> | undefined;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A plugin's options argument, where a value that is not an object means no options. */
function optionsObject(value: unknown): Record<string, unknown> {
	return isPlainRecord(value) ? value : {};
}

function loadBridgeHost(): Promise<typeof import("./bridge-host.js")> {
	bridgeHostPromise ??= import("./bridge-host.js");
	return bridgeHostPromise;
}

// The bridge can run in a different isolate than the one that set this callback.
// emailSend starts EmDash locally when the callback is missing.
let emailSendCallback: SandboxEmailSendCallback | null = null;
const CONTENT_CREATE_CALLBACKS_KEY = Symbol.for("emdash:sandbox-content-create-callbacks");
const TAXONOMY_WRITE_CALLBACKS_KEY = Symbol.for("emdash:sandbox-taxonomy-write-callbacks");
const CONTENT_ACTION_CALLBACKS_KEY = Symbol.for("emdash:sandbox-content-action-callbacks");
let cronRescheduleCallback: (() => void) | null = null;
let cronNowCallback: (() => Date) | null = null;
let commentModerateCallback: SandboxCommentModerateCallback | null = null;
const httpFetchCallbacks = new Map<string, typeof globalThis.fetch>();
const mediaStorageCallbacks = new Map<string, Pick<Storage, "download">>();

function contentCreateCallbacks(): Map<string, SandboxContentCreateCallback> {
	const store = globalThis as Record<symbol, unknown>;
	const existing = store[CONTENT_CREATE_CALLBACKS_KEY];
	if (existing instanceof Map) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- this private Symbol stores only callback maps created below
		return existing as Map<string, SandboxContentCreateCallback>;
	}
	const callbacks = new Map<string, SandboxContentCreateCallback>();
	store[CONTENT_CREATE_CALLBACKS_KEY] = callbacks;
	return callbacks;
}

function taxonomyWriteCallbacks(): Map<string, TaxonomyAccessWithWrite> {
	const store = globalThis as Record<symbol, unknown>;
	const existing = store[TAXONOMY_WRITE_CALLBACKS_KEY];
	if (existing instanceof Map) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- this private Symbol stores only callback maps created below
		return existing as Map<string, TaxonomyAccessWithWrite>;
	}
	const callbacks = new Map<string, TaxonomyAccessWithWrite>();
	store[TAXONOMY_WRITE_CALLBACKS_KEY] = callbacks;
	return callbacks;
}

function contentActionCallbacks(): Map<string, ContentActionCallbacks> {
	const store = globalThis as Record<symbol, unknown>;
	const existing = store[CONTENT_ACTION_CALLBACKS_KEY];
	if (existing instanceof Map) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- this private Symbol stores only callback maps created below
		return existing as Map<string, ContentActionCallbacks>;
	}
	const callbacks = new Map<string, ContentActionCallbacks>();
	store[CONTENT_ACTION_CALLBACKS_KEY] = callbacks;
	return callbacks;
}

/**
 * Set the email send callback for all bridge instances.
 * Called by the runner when the EmailPipeline is available.
 */
export function setEmailSendCallback(callback: SandboxEmailSendCallback | null): void {
	emailSendCallback = callback;
}

export function setContentCreateCallback(
	runtimeId: string,
	callback: SandboxContentCreateCallback | null,
): void {
	if (callback) contentCreateCallbacks().set(runtimeId, callback);
	else contentCreateCallbacks().delete(runtimeId);
}

export function setContentActionsCallback(
	runtimeId: string,
	callback: ContentActionCallbacks | null,
): void {
	if (callback) contentActionCallbacks().set(runtimeId, callback);
	else contentActionCallbacks().delete(runtimeId);
}

export function beginContentActionCallbacks(
	runtimeId: string,
	pluginId: string,
	invocationId: string,
	invalidateContentCache?: (tags: string[]) => Promise<void>,
	hookName?: string,
): void {
	contentActionCallbacks()
		.get(runtimeId)
		?.begin?.(pluginId, invocationId, invalidateContentCache, hookName);
}

export function flushContentActionCallbacks(
	runtimeId: string,
	pluginId: string,
	invocationId: string,
	final: boolean,
): Promise<void> {
	return (
		contentActionCallbacks().get(runtimeId)?.flush(pluginId, invocationId, final) ??
		Promise.resolve()
	);
}

export function setCronRescheduleCallback(callback: (() => void) | null): void {
	cronRescheduleCallback = callback;
}

export function setCronNowCallback(callback: (() => Date) | null): void {
	cronNowCallback = callback;
}

export function setCommentModerateCallback(callback: SandboxCommentModerateCallback | null): void {
	commentModerateCallback = callback;
}

export function setMediaStorageCallback(
	key: string,
	storage: Pick<Storage, "download"> | null,
): void {
	if (storage) mediaStorageCallbacks.set(key, storage);
	else mediaStorageCallbacks.delete(key);
}

export function setTaxonomyWriteCallback(
	runtimeId: string,
	callback: TaxonomyAccessWithWrite | null,
): void {
	if (callback) taxonomyWriteCallbacks().set(runtimeId, callback);
	else taxonomyWriteCallbacks().delete(runtimeId);
}

export function setHttpFetchCallback(key: string, callback: typeof globalThis.fetch | null): void {
	if (callback) httpFetchCallbacks.set(key, callback);
	else httpFetchCallbacks.delete(key);
}

/**
 * Environment bindings required by PluginBridge
 */
export type PluginBridgeEnv = CloudflareHostEnv;

/**
 * Props passed to the bridge via ctx.props when creating the loopback binding
 */
export interface PluginBridgeProps {
	pluginId: string;
	pluginVersion: string;
	database?: DatabaseDescriptor;
	capabilities: string[];
	allowedHosts: string[];
	storageCollections: string[];
	contentCreateRuntimeId?: string;
	contentActionsRuntimeId?: string;
	taxonomyWriteRuntimeId?: string;
	i18nConfig?: I18nConfig | null;
	siteInfo?: {
		name: string;
		url: string;
		locale: string;
		trailingSlash?: "always" | "never" | "ignore";
	};
	httpFetchKey?: string;
	mediaStorageKey?: string;
	/** Per-collection storage config (matches manifest.storage entries) */
	storageConfig?: Record<
		string,
		{ indexes?: Array<string | string[]>; uniqueIndexes?: Array<string | string[]> }
	>;
	settingsSchema?: Record<string, SettingField>;
}

/**
 * PluginBridge WorkerEntrypoint
 *
 * Usage:
 * 1. Export this class from your worker entrypoint
 * 2. Sandboxed plugins get a binding to it via ctx.exports.PluginBridge({...})
 * 3. Plugins call bridge methods, which run the matching plugin operation
 *
 * Workers RPC lets the plugin call every method on this class's prototype.
 * Internal helpers and state must be ECMAScript-private (`#name`): TypeScript's
 * `private` is erased at build time and stays callable through the binding.
 */
export class PluginBridge extends WorkerEntrypoint<PluginBridgeEnv, PluginBridgeProps> {
	readonly #secretRedactor: PluginSecretRedactor = createPluginSecretRedactor();

	async #run(name: PluginOperationName, args: Record<string, unknown>): Promise<unknown> {
		const { createCloudflareOperationContext, runCloudflareOperation } = await loadBridgeHost();
		const props = this.ctx.props;
		const { withBridgeDb } = await import("./bridge-db.js");
		return withBridgeDb(
			props.database,
			async (db) => {
				const context = createCloudflareOperationContext(
					this.env,
					{
						pluginId: props.pluginId,
						capabilities: props.capabilities,
						allowedHosts: props.allowedHosts,
						storageCollections: props.storageCollections,
						storageConfig: props.storageConfig,
						settingsSchema: props.settingsSchema,
						secretRedactor: this.#secretRedactor,
						i18nConfig: props.i18nConfig,
						siteInfo: props.siteInfo,
					},
					{
						contentCreate: () =>
							props.contentCreateRuntimeId
								? (contentCreateCallbacks().get(props.contentCreateRuntimeId) ?? null)
								: null,
						contentActions: () =>
							props.contentActionsRuntimeId
								? (contentActionCallbacks().get(props.contentActionsRuntimeId) ?? null)
								: null,
						taxonomyWrite: () =>
							props.taxonomyWriteRuntimeId
								? (taxonomyWriteCallbacks().get(props.taxonomyWriteRuntimeId) ?? null)
								: null,
						commentModerate: () => commentModerateCallback,
						emailSend: () => emailSendCallback,
						httpFetch: () => {
							if (!props.httpFetchKey) return undefined;
							const fetchImpl = httpFetchCallbacks.get(props.httpFetchKey);
							if (!fetchImpl) throw new Error("Plugin HTTP transport is unavailable");
							return fetchImpl;
						},
						mediaStorage: () =>
							props.mediaStorageKey
								? (mediaStorageCallbacks.get(props.mediaStorageKey) ?? null)
								: null,
						cronReschedule: () => cronRescheduleCallback?.(),
						now: cronNowCallback ?? undefined,
					},
					db,
					props.database,
				);
				return runCloudflareOperation(name, args, context);
			},
			this.env.DB,
		);
	}

	// =========================================================================
	// KV
	// =========================================================================

	kvGet(key: string) {
		return this.#run("kv/get", { key });
	}

	kvSet(key: string, value: unknown) {
		return this.#run("kv/set", { key, value });
	}

	kvGetVersioned(key: string) {
		return this.#run("kv/getVersioned", { key });
	}

	kvCompareAndSet(key: string, expectedRevision: string | null, value: unknown) {
		return this.#run("kv/compareAndSet", { key, expectedRevision, value });
	}

	kvCompareAndDelete(key: string, expectedRevision: string) {
		return this.#run("kv/compareAndDelete", { key, expectedRevision });
	}

	kvDelete(key: string) {
		return this.#run("kv/delete", { key });
	}

	kvList(prefix?: string) {
		return this.#run("kv/list", { prefix });
	}

	settingsGet(key: string) {
		return this.#run("settings/get", { key });
	}

	settingsSet(key: string, value: unknown) {
		return this.#run("settings/set", { key, value });
	}

	settingsGetVersioned(key: string) {
		return this.#run("settings/getVersioned", { key });
	}

	settingsCompareAndSet(key: string, expectedRevision: string | null, value: unknown) {
		return this.#run("settings/compareAndSet", { key, expectedRevision, value });
	}

	settingsCompareAndDelete(key: string, expectedRevision: string) {
		return this.#run("settings/compareAndDelete", { key, expectedRevision });
	}

	settingsDelete(key: string) {
		return this.#run("settings/delete", { key });
	}

	settingsList(prefix?: string) {
		return this.#run("settings/list", { prefix });
	}

	// =========================================================================
	// Storage
	// =========================================================================

	storageGet(collection: string, id: string) {
		return this.#run("storage/get", { collection, id });
	}

	storagePut(collection: string, id: string, data: unknown) {
		return this.#run("storage/put", { collection, id, data });
	}

	storageGetVersioned(collection: string, id: string) {
		return this.#run("storage/getVersioned", { collection, id });
	}

	storageCompareAndSet(
		collection: string,
		id: string,
		expectedRevision: string | null,
		data: unknown,
	) {
		return this.#run("storage/compareAndSet", { collection, id, expectedRevision, data });
	}

	storageCompareAndDelete(collection: string, id: string, expectedRevision: string) {
		return this.#run("storage/compareAndDelete", { collection, id, expectedRevision });
	}

	storageUpdateIf(collection: string, id: string, args: unknown) {
		return this.#run("storage/updateIf", { collection, id, args });
	}

	storageDelete(collection: string, id: string) {
		return this.#run("storage/delete", { collection, id });
	}

	storageQuery(collection: string, opts: Record<string, unknown> = {}) {
		return this.#run("storage/query", { ...opts, collection });
	}

	storageCount(collection: string, where?: Record<string, unknown>) {
		return this.#run("storage/count", { collection, where });
	}

	storageGetMany(collection: string, ids: string[]) {
		return this.#run("storage/getMany", { collection, ids });
	}

	storagePutMany(collection: string, items: Array<{ id: string; data: unknown }>) {
		return this.#run("storage/putMany", { collection, items });
	}

	storageDeleteMany(collection: string, ids: string[]) {
		return this.#run("storage/deleteMany", { collection, ids });
	}

	// =========================================================================
	// Content
	// =========================================================================

	contentGet(collection: string, id: string) {
		return this.#run("content/get", { collection, id });
	}

	contentList(collection: string, opts: Record<string, unknown> = {}) {
		return this.#run("content/list", { ...opts, collection });
	}

	contentTranslations(collection: string, id: string) {
		return this.#run("content/translations", { collection, id });
	}

	contentPublicUrl(collection: string, id: string) {
		return this.#run("content/publicUrl", { collection, id });
	}

	contentListRevisions(collection: string, id: string, options?: { limit?: number }) {
		return this.#run("content/listRevisions", { collection, id, options });
	}

	contentGetRevision(collection: string, id: string, revisionId: string) {
		return this.#run("content/getRevision", { collection, id, revisionId });
	}

	contentCreate(
		collection: string,
		data: Record<string, unknown>,
		options?: Record<string, unknown>,
		invocationId?: string,
	) {
		return this.#run("content/create", { collection, data, options, invocationId });
	}

	contentUpdate(collection: string, id: string, data: Record<string, unknown>) {
		return this.#run("content/update", { collection, id, data });
	}

	contentDelete(collection: string, id: string, invocationId?: string) {
		return this.#run("content/delete", { collection, id, invocationId });
	}

	contentGetVersioned(collection: string, id: string) {
		return this.#run("content/getVersioned", { collection, id });
	}

	contentPublish(collection: string, id: string, revision: string, invocationId?: string) {
		return this.#run("content/publish", { collection, id, revision, invocationId });
	}

	contentUnpublish(collection: string, id: string, revision: string, invocationId?: string) {
		return this.#run("content/unpublish", { collection, id, revision, invocationId });
	}

	contentSchedule(
		collection: string,
		id: string,
		scheduledAt: string,
		revision: string,
		invocationId?: string,
	) {
		return this.#run("content/schedule", { collection, id, scheduledAt, revision, invocationId });
	}

	contentUnschedule(collection: string, id: string, revision: string, invocationId?: string) {
		return this.#run("content/unschedule", { collection, id, revision, invocationId });
	}

	contentGetTrashedVersioned(collection: string, id: string) {
		return this.#run("content/getTrashedVersioned", { collection, id });
	}

	contentRestore(collection: string, id: string, revision: string, invocationId?: string) {
		return this.#run("content/restore", { collection, id, revision, invocationId });
	}

	schemaListCollections() {
		return this.#run("schema/listCollections", {});
	}

	schemaGetCollection(slug: string) {
		return this.#run("schema/getCollection", { slug });
	}

	// =========================================================================
	// Comments
	// =========================================================================

	commentGet(id: string) {
		return this.#run("comments/get", { id });
	}

	commentList(opts: unknown = {}) {
		return this.#run("comments/list", optionsObject(opts));
	}

	commentCount(opts: unknown = {}) {
		return this.#run("comments/count", optionsObject(opts));
	}

	commentSetStatus(id: string, status: string, expectedStatus: string) {
		return this.#run("comments/setStatus", { id, status, expectedStatus });
	}

	// =========================================================================
	// Taxonomies and bylines
	// =========================================================================

	taxonomyList(opts: { locale?: string } = {}) {
		return this.#run("taxonomy/list", { locale: opts.locale });
	}

	taxonomyTerms(taxonomy: string, opts: { locale?: string } = {}) {
		return this.#run("taxonomy/terms", { taxonomy, locale: opts.locale });
	}

	taxonomyEntryTerms(
		collection: string,
		entryId: string,
		opts: { taxonomy?: string; locale?: string } = {},
	) {
		return this.#run("taxonomy/entryTerms", {
			collection,
			entryId,
			taxonomy: opts.taxonomy,
			locale: opts.locale,
		});
	}

	taxonomyCreateTerm(taxonomy: string, input: unknown) {
		return this.#run("taxonomy/createTerm", { taxonomy, input });
	}

	taxonomyAddEntryTerms(collection: string, entryId: string, taxonomy: string, termIds: string[]) {
		return this.#run("taxonomy/addEntryTerms", { collection, entryId, taxonomy, termIds });
	}

	taxonomyRemoveEntryTerms(
		collection: string,
		entryId: string,
		taxonomy: string,
		termIds: string[],
	) {
		return this.#run("taxonomy/removeEntryTerms", { collection, entryId, taxonomy, termIds });
	}

	bylineGet(id: string) {
		return this.#run("bylines/get", { id });
	}

	bylineList(opts: { locale?: string; limit?: number; cursor?: string } = {}) {
		return this.#run("bylines/list", {
			locale: opts.locale,
			limit: opts.limit,
			cursor: opts.cursor,
		});
	}

	bylineEntriesBylines(collection: string, entryIds: string[]) {
		return this.#run("bylines/entriesBylines", { collection, entryIds });
	}

	// =========================================================================
	// Redirects
	// =========================================================================

	redirectList(options: Record<string, unknown> = {}) {
		return this.#run("redirect/list", options);
	}

	redirectGet(id: string) {
		return this.#run("redirect/get", { id });
	}

	redirectCreate(input: unknown) {
		return this.#run("redirect/create", { input });
	}

	redirectUpdate(id: string, input: unknown) {
		return this.#run("redirect/update", { id, input });
	}

	redirectDelete(id: string, revision: string) {
		return this.#run("redirect/delete", { id, revision });
	}

	// =========================================================================
	// Media
	// =========================================================================

	mediaGet(id: string) {
		return this.#run("media/get", { id });
	}

	mediaList(opts: { limit?: number; cursor?: string; mimeType?: string } = {}) {
		return this.#run("media/list", {
			limit: opts.limit,
			cursor: opts.cursor,
			mimeType: opts.mimeType,
		});
	}

	mediaReadBytes(id: string, maxBytes?: number) {
		return this.#run("media/readBytes", { id, maxBytes });
	}

	mediaUpdateMetadata(id: string, patch: unknown) {
		return this.#run("media/updateMetadata", { id, patch });
	}

	mediaUpload(filename: string, contentType: string, bytes: ArrayBuffer) {
		return this.#run("media/upload", { filename, contentType, bytes });
	}

	mediaDelete(id: string, invocationId?: string) {
		return this.#run("media/delete", { id, invocationId });
	}

	// =========================================================================
	// Network, users, email, cron and logging
	// =========================================================================

	httpFetch(url: string, init?: unknown) {
		return this.#run("http/fetch", { url, init });
	}

	userGet(id: string) {
		return this.#run("users/get", { id });
	}

	userGetByEmail(email: string) {
		return this.#run("users/getByEmail", { email });
	}

	userList(opts: { role?: number; limit?: number; cursor?: string } = {}) {
		return this.#run("users/list", { role: opts.role, limit: opts.limit, cursor: opts.cursor });
	}

	emailSend(message: unknown) {
		return this.#run("email/send", { message });
	}

	cronSchedule(name: string, opts: { schedule?: unknown; data?: unknown } = {}) {
		return this.#run("cron/schedule", { name, schedule: opts.schedule, data: opts.data });
	}

	cronCancel(name: string) {
		return this.#run("cron/cancel", { name });
	}

	cronList() {
		return this.#run("cron/list", {});
	}

	log(level: string, msg: string, data?: unknown) {
		return this.#run("log", { level, msg, data });
	}
}
