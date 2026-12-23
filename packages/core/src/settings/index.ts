/**
 * Site Settings API
 *
 * Functions for getting and setting global site configuration.
 * Settings are stored in the options table with 'site:' prefix.
 */

import type { Kysely } from "kysely";

import { after } from "../after.js";
import { siteSettingsTag } from "../cache/chrome-tags.js";
import { resolvePluginEncryptionKeys } from "../config/secrets.js";
import { MediaRepository } from "../database/repositories/media.js";
import { OptionsRepository } from "../database/repositories/options.js";
import { withTransaction } from "../database/transaction.js";
import type { Database } from "../database/types.js";
import { getDb } from "../loader.js";
import { buildRenderMediaUrl } from "../media/url.js";
import { cachedQuery, invalidateObjectCache } from "../object-cache/index.js";
import { isRecord } from "../plugin-utils.js";
import {
	PluginSettingEncryptionError,
	decryptPluginSetting,
	isEncryptedPluginSetting,
} from "../plugins/settings.js";
import { PLUGIN_STATE_GENERATION_OPTION } from "../plugins/state.js";
import type { CacheHint } from "../query.js";
import { peekRequestCache, requestCached } from "../request-cache.js";
import { getRequestContext } from "../request-context.js";
import { bumpRunningExportWriteEpochs } from "../transfer/fence.js";
import { isMissingTableError } from "../utils/db-errors.js";

/** Object-cache namespace for site settings. */
const SETTINGS_CACHE_NAMESPACE = "settings";
import type { Storage } from "../storage/types.js";
import {
	createSingleFlightCache,
	type SingleFlightCache,
	invalidateSingleFlightCache,
	singleFlightCached,
} from "../utils/single-flight-cache.js";
import type {
	MediaReference,
	SeoSettings,
	SiteSettings,
	SiteSettingsUpdate,
	SiteSettingKey,
} from "./types.js";
import { normalizeSiteSettingsVersion } from "./version.js";

/** Prefix for site settings in the options table */
const SETTINGS_PREFIX = "site:";

/** Settings stored as one object whose fields are updated individually. */
const NESTED_SETTING_KEYS = new Set(["seo", "social"]);

function isPluginSettingEnvelopeRecord(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		"$emdash" in value &&
		value.$emdash === "plugin-setting"
	);
}

async function decodePersistedPluginSetting(
	pluginId: string,
	key: string,
	value: unknown,
	encryptionKeys?: Awaited<ReturnType<typeof resolvePluginEncryptionKeys>>,
): Promise<unknown> {
	if (isEncryptedPluginSetting(value)) {
		return decryptPluginSetting(pluginId, key, value, encryptionKeys);
	}
	if (isPluginSettingEnvelopeRecord(value)) {
		throw new PluginSettingEncryptionError(
			"PLUGIN_SETTING_DECRYPTION_FAILED",
			"Plugin secret setting has an invalid encrypted envelope",
		);
	}
	return value;
}

/**
 * Worker-isolate cache for the resolved `site:*` settings.
 *
 * Site settings (title, logo, SEO defaults) change rarely but are read on
 * every public request. Revalidate warm snapshots after 30 seconds in the
 * background, retaining the last good value if the reload fails.
 *
 * Backed by single-flight-cache.ts: concurrent cold reads coalesce onto one
 * query via a reclaimable single-flight lock and the resolved *value* is
 * cached — never a shared in-flight promise, so a cancelled request can't
 * poison the isolate (see that file's header). Stored on globalThis with a
 * Symbol.for key so Vite SSR chunk duplication doesn't produce two
 * independent caches (same pattern as request-context.ts).
 */
interface CachedSiteSettings {
	data: Partial<SiteSettings>;
	version: string;
	pluginGeneration?: string;
}

interface SiteSettingsCache {
	snapshot: CachedSiteSettings | null;
	expiresAt: number;
	generation: number;
	revalidatingUntil: number;
	refresh: SingleFlightCache<CachedSiteSettings>;
}

const SITE_SETTINGS_CACHE_TTL_MS = 30_000;
const SITE_SETTINGS_CACHE_KEY = Symbol.for("emdash:site-settings:swr");
const g = globalThis as Record<symbol, unknown>;
const settingsCache: SiteSettingsCache =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[SITE_SETTINGS_CACHE_KEY] as SiteSettingsCache | undefined) ??
	(() => {
		const c: SiteSettingsCache = {
			snapshot: null,
			expiresAt: 0,
			generation: 0,
			revalidatingUntil: 0,
			refresh: createSingleFlightCache<CachedSiteSettings>(),
		};
		g[SITE_SETTINGS_CACHE_KEY] = c;
		return c;
	})();

/** Capture the resolved snapshot before route-cache headers are finalized. @internal */
export function peekSiteSettingsSnapshot(): CachedSiteSettings | null {
	return settingsCache.snapshot;
}

/** Discard a snapshot found stale by the route-cache freshness check. @internal */
export function invalidateSiteSettingsSnapshot(): void {
	settingsCache.generation++;
	settingsCache.snapshot = null;
	settingsCache.expiresAt = 0;
	settingsCache.revalidatingUntil = 0;
	invalidateSingleFlightCache(settingsCache.refresh);
}

/**
 * Bump the isolate-wide site-settings cache version, forcing the next
 * `getSiteSettings()` to re-query the database.
 *
 * Called from every `site:*` write path. Other isolates still serve their
 * own cached copy while a background refresh picks up remote writes.
 */
export function invalidateSiteSettingsCache(): void {
	invalidateSiteSettingsSnapshot();
	// Cross-isolate invalidation for the optional distributed object cache.
	invalidateObjectCache(SETTINGS_CACHE_NAMESPACE);
}

/**
 * Type guard for MediaReference values
 */
function isMediaReference(value: unknown): value is MediaReference {
	return typeof value === "object" && value !== null && "mediaId" in value;
}

/**
 * Resolve a media reference to include the full URL plus content metadata.
 *
 * Pulls `mimeType` and intrinsic dimensions from the media row so callers
 * can emit correct head tags (e.g. `<link rel="icon" type="image/svg+xml">`,
 * which Chromium requires when the URL has no `.svg` extension) without
 * a second round-trip to the media table.
 */
async function resolveMediaReference(
	mediaRef: MediaReference | undefined,
	db: Kysely<Database>,
	_storage: Storage | null,
): Promise<MediaReference | undefined> {
	if (!mediaRef?.mediaId) {
		return mediaRef;
	}

	try {
		const mediaRepo = new MediaRepository(db);
		const media = await mediaRepo.findById(mediaRef.mediaId);

		if (media) {
			// Construct URL using the same pattern as API handlers
			return {
				...mediaRef,
				url: `/_emdash/api/media/file/${media.storageKey}`,
				contentType: media.mimeType,
				...(media.width !== null ? { width: media.width } : {}),
				...(media.height !== null ? { height: media.height } : {}),
			};
		}
	} catch {
		// If media not found or error, return the reference as-is
	}

	return mediaRef;
}

function withPublicMediaUrl(
	ref: MediaReference,
	resolve: (storageKey: string) => string,
): MediaReference {
	if (!ref.url) return ref;
	return { ...ref, url: buildRenderMediaUrl(resolve, { url: ref.url }) };
}

/**
 * Rewrite resolved media URLs through the request's storage adapter so a
 * configured `publicUrl` applies. The cached snapshot keeps the internal
 * route, so the result is a copy.
 */
function withPublicMediaUrls(settings: Partial<SiteSettings>): Partial<SiteSettings> {
	const resolve = getRequestContext()?.publicMediaUrl;
	if (!resolve) return settings;
	const resolved = { ...settings };
	if (settings.logo) resolved.logo = withPublicMediaUrl(settings.logo, resolve);
	if (settings.favicon) resolved.favicon = withPublicMediaUrl(settings.favicon, resolve);
	if (settings.seo?.defaultOgImage) {
		resolved.seo = {
			...settings.seo,
			defaultOgImage: withPublicMediaUrl(settings.seo.defaultOgImage, resolve),
		};
	}
	return resolved;
}

/**
 * Get a single site setting by key
 *
 * Returns `undefined` if the setting has not been configured.
 * For media settings (logo, favicon), the URL is resolved automatically.
 *
 * @param key - The setting key (e.g., "title", "logo", "social")
 * @returns The setting value, or undefined if not set
 *
 * @example
 * ```ts
 * import { getSiteSetting } from "emdash";
 *
 * const title = await getSiteSetting("title");
 * const logo = await getSiteSetting("logo");
 * console.log(logo?.url); // Resolved URL
 * ```
 */
export async function getSiteSetting<K extends SiteSettingKey>(
	key: K,
): Promise<SiteSettings[K] | undefined> {
	// If `getSiteSettings()` has already been called in this request,
	// read from that (request-cached) batch rather than firing a second
	// options-table query. Common layout: a Base template pulls the
	// whole settings object up-front, then `EmDashHead` or a plugin
	// asks for one key — no reason the singular call should round-trip
	// again.
	const primed = peekRequestCache<Partial<SiteSettings>>("siteSettings");
	if (primed) {
		const settings = await primed;
		return settings[key];
	}

	// Otherwise cache per-key. Templates that pull several settings
	// independently still share the in-flight query for each one.
	return requestCached(`siteSetting:${key}`, async () => {
		const db = await getDb();
		const value = await getSiteSettingWithDb(key, db);
		if (value === undefined) return undefined;
		const settings: Partial<SiteSettings> = {};
		settings[key] = value;
		return withPublicMediaUrls(settings)[key];
	});
}

/**
 * Get a single site setting by key (with explicit db)
 *
 * @internal Use `getSiteSetting()` in templates. This variant is for admin routes
 * that already have a database handle.
 */
export async function getSiteSettingWithDb<K extends SiteSettingKey>(
	key: K,
	db: Kysely<Database>,
	storage: Storage | null = null,
): Promise<SiteSettings[K] | undefined> {
	const options = new OptionsRepository(db);
	const value = await options.get<SiteSettings[K]>(`${SETTINGS_PREFIX}${key}`);

	if (!value) {
		return undefined;
	}

	// Resolve media references if needed.
	// TS cannot narrow generic K from key equality checks — this is a known limitation.
	// We use the non-generic getSiteSettingsWithDb for media resolution instead.
	if ((key === "logo" || key === "favicon") && isMediaReference(value)) {
		const resolved = await resolveMediaReference(value, db, storage);
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- TS can't narrow generic K from key equality; resolved type is correct
		return resolved as SiteSettings[K] | undefined;
	}

	if (key === "seo" && value && typeof value === "object") {
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- TS can't narrow generic K from key equality
		const seo = value as SeoSettings;
		if (seo.defaultOgImage) {
			const resolved = {
				...seo,
				defaultOgImage: await resolveMediaReference(seo.defaultOgImage, db, storage),
			};
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- TS can't narrow generic K from key equality
			return resolved as SiteSettings[K] | undefined;
		}
	}

	return value;
}

function refreshSiteSettings(): Promise<CachedSiteSettings> {
	return singleFlightCached(
		settingsCache.refresh,
		() =>
			cachedQuery({
				namespace: SETTINGS_CACHE_NAMESPACE,
				key: "snapshot-v1",
				load: async () => loadSiteSettingsSnapshot(await getDb()),
			}),
		{ anchor: (promise) => after(() => promise), ownerTimeoutMs: 30_000 },
	);
}

const PLUGIN_GENERATION_PATTERN = /^(?:0|[1-9][0-9]*)$/;

function notifyPluginStateGeneration(snapshot: CachedSiteSettings): void {
	const raw = snapshot.pluginGeneration;
	const callback = getRequestContext()?.onPluginStateGeneration;
	if (!raw || !callback) return;
	if (!PLUGIN_GENERATION_PATTERN.test(raw)) {
		console.error("[emdash:settings] invalid plugin state generation:", raw);
		return;
	}
	const generation = BigInt(raw);
	after(async () => {
		try {
			await callback(generation);
		} catch (error) {
			console.error("[emdash:settings] plugin state generation refresh failed:", error);
		}
	});
}

function installSiteSettings(snapshot: CachedSiteSettings): void {
	settingsCache.snapshot = snapshot;
	settingsCache.expiresAt = Date.now() + SITE_SETTINGS_CACHE_TTL_MS;
	notifyPluginStateGeneration(snapshot);
}

function revalidateSiteSettings(): void {
	const now = Date.now();
	if (settingsCache.revalidatingUntil > now) return;
	settingsCache.revalidatingUntil = now + SITE_SETTINGS_CACHE_TTL_MS;
	const generation = ++settingsCache.generation;
	invalidateSingleFlightCache(settingsCache.refresh);
	after(async () => {
		try {
			const snapshot = await refreshSiteSettings();
			if (generation === settingsCache.generation) installSiteSettings(snapshot);
		} catch (error) {
			console.error("[emdash:settings] revalidating site settings failed:", error);
		}
	});
}

async function loadCachedSiteSettings(): Promise<CachedSiteSettings> {
	for (let attempt = 0; attempt < 3; attempt++) {
		const snapshot = settingsCache.snapshot;
		if (snapshot) {
			if (Date.now() >= settingsCache.expiresAt) revalidateSiteSettings();
			return snapshot;
		}
		const generation = settingsCache.generation;
		const loaded = await refreshSiteSettings();
		if (generation === settingsCache.generation) {
			installSiteSettings(loaded);
			return loaded;
		}
		if (attempt === 2) return loaded;
	}
	throw new Error("Site settings refresh exhausted without loading settings");
}

/**
 * Get all site settings
 *
 * Returns all configured settings. Unset values are undefined.
 * Media references (logo/favicon) are resolved to include URLs.
 *
 * @example
 * ```ts
 * import { getSiteSettings } from "emdash";
 *
 * const settings = await getSiteSettings();
 * console.log(settings.title); // "My Site"
 * console.log(settings.logo?.url); // "/_emdash/api/media/file/abc123.png", or the storage publicUrl
 * ```
 */
export function getSiteSettings(): Promise<Partial<SiteSettings>> {
	return requestCached("siteSettings", async () => {
		const snapshot = await requestCached("siteSettingsSnapshot", async () => {
			const ctx = getRequestContext();
			const requestSettings = ctx?.siteSettings;
			if (ctx?.routeCacheFill || ctx?.dbIsIsolated) {
				const loaded = await loadSiteSettingsSnapshot(await getDb());
				notifyPluginStateGeneration(loaded);
				return loaded;
			}
			let loaded = requestSettings?.snapshot ?? (await loadCachedSiteSettings());
			if (requestSettings?.snapshot) notifyPluginStateGeneration(loaded);
			// A cold streamed component may join a load started before verification.
			// Reload an older result instead of streaming that snapshot into a fill.
			if (requestSettings?.version !== undefined && loaded.version !== requestSettings.version) {
				invalidateSiteSettingsSnapshot();
				const generation = settingsCache.generation;
				loaded = await loadSiteSettingsSnapshot(await getDb());
				if (generation === settingsCache.generation) installSiteSettings(loaded);
			}
			return loaded;
		});
		return withPublicMediaUrls(snapshot.data);
	}).then(async (data) => {
		const snapshot = await peekRequestCache<CachedSiteSettings>("siteSettingsSnapshot");
		if (snapshot) getRequestContext()?.siteSettings?.onRead(snapshot.version);
		return data;
	});
}

/**
 * Get all site settings with a Workers edge-cache hint.
 *
 * Use the returned `cacheHint` with `Astro.cache.set()` so pages that render
 * settings can be purged automatically when site settings change.
 */
export async function getSiteSettingsWithCacheHint(): Promise<{
	data: Partial<SiteSettings>;
	cacheHint: CacheHint;
}> {
	const data = await getSiteSettings();
	return { data, cacheHint: { tags: [siteSettingsTag()] } };
}

/**
 * Get all site settings (with explicit db)
 *
 * @internal Use `getSiteSettings()` in templates. This variant is for admin routes
 * that already have a database handle.
 */
export async function getSiteSettingsWithDb(
	db: Kysely<Database>,
	storage: Storage | null = null,
): Promise<Partial<SiteSettings>> {
	return (await loadSiteSettingsSnapshot(db, storage)).data;
}

async function loadSiteSettingsSnapshot(
	db: Kysely<Database>,
	storage: Storage | null = null,
): Promise<CachedSiteSettings> {
	const rows = await db
		.selectFrom("options")
		.select(["name", "value", "revision"])
		.where((eb) =>
			eb.or([
				eb("name", "like", `${SETTINGS_PREFIX}%`),
				eb("name", "=", PLUGIN_STATE_GENERATION_OPTION),
			]),
		)
		.orderBy("name", "asc")
		.execute();
	const siteOptions = rows.filter((row) => row.name.startsWith(SETTINGS_PREFIX));
	const generationRow = rows.find((row) => row.name === PLUGIN_STATE_GENERATION_OPTION);
	const version = normalizeSiteSettingsVersion(
		JSON.stringify(siteOptions.map((row) => [row.name, row.revision])),
	);
	const settings: Record<string, unknown> = {};

	for (const row of siteOptions) {
		const settingKey = row.name.slice(SETTINGS_PREFIX.length);
		settings[settingKey] = JSON.parse(row.value);
	}

	const typedSettings = settings as Partial<SiteSettings>;

	// Resolve media references
	if (typedSettings.logo) {
		typedSettings.logo = await resolveMediaReference(typedSettings.logo, db, storage);
	}
	if (typedSettings.favicon) {
		typedSettings.favicon = await resolveMediaReference(typedSettings.favicon, db, storage);
	}
	if (typedSettings.seo?.defaultOgImage) {
		typedSettings.seo = {
			...typedSettings.seo,
			defaultOgImage: await resolveMediaReference(typedSettings.seo.defaultOgImage, db, storage),
		};
	}

	return {
		data: typedSettings,
		version,
		...(generationRow ? { pluginGeneration: generationRow.value } : {}),
	};
}

/**
 * Set site settings (internal function used by admin API)
 *
 * Merges provided settings with existing ones. Only provided fields are updated,
 * including fields inside `seo` and `social`; `seo.defaultOgImage: null` removes the default image.
 * Media references should include just the mediaId; URLs are resolved on read.
 *
 * @param settings - Partial settings object with values to update
 * @param db - Kysely database instance
 * @returns Promise that resolves when settings are saved
 *
 * @internal
 *
 * @example
 * ```ts
 * // Update multiple settings at once
 * await setSiteSettings({
 *   title: "My Site",
 *   tagline: "Welcome",
 *   logo: { mediaId: "med_123", alt: "Logo" }
 * }, db);
 * ```
 */
export async function setSiteSettings(
	settings: SiteSettingsUpdate,
	db: Kysely<Database>,
): Promise<void> {
	const updates: Record<string, unknown> = {};
	const deletions: string[] = [];
	const nestedPatches: [key: string, patch: Record<string, unknown>][] = [];

	for (const [key, value] of Object.entries(settings)) {
		if (value === undefined) continue;
		if (value === null) deletions.push(`${SETTINGS_PREFIX}${key}`);
		else if (NESTED_SETTING_KEYS.has(key) && isRecord(value)) nestedPatches.push([key, value]);
		else updates[`${SETTINGS_PREFIX}${key}`] = value;
	}

	if (Object.keys(updates).length === 0 && deletions.length === 0 && nestedPatches.length === 0) {
		return;
	}

	try {
		await withTransaction(db, async (trx) => {
			const transactionOptions = new OptionsRepository(trx);
			await transactionOptions.setMany(updates);
			await transactionOptions.deleteMany(deletions);

			for (const [key, patch] of nestedPatches) {
				const optionName = `${SETTINGS_PREFIX}${key}`;
				const next = { ...(await transactionOptions.get<Record<string, unknown>>(optionName)) };
				for (const [field, fieldValue] of Object.entries(patch)) {
					if (fieldValue === null) delete next[field];
					else if (fieldValue !== undefined) next[field] = fieldValue;
				}
				if (Object.keys(next).length === 0) await transactionOptions.delete(optionName);
				else await transactionOptions.set(optionName, next);
			}

			// A running export detects writes to tables without updated_at via
			// the operation's write_epoch. Record that bump in the same
			// transaction so the settings update is not accepted unless the
			// export fence can see it. When the transfer system has not been
			// installed yet (pre-migration, or a minimal seed fixture), there
			// is no running export to notify, so the absence of its table is
			// not a reason to reject the settings update.
			try {
				await bumpRunningExportWriteEpochs(trx);
			} catch (error) {
				if (isMissingTableError(error)) return;
				throw error;
			}
		});
	} finally {
		invalidateSiteSettingsCache();
	}
}

/**
 * Get a single plugin setting by key.
 *
 * Plugin settings are stored in the options table under
 * `plugin:<pluginId>:settings:<key>`.
 */
export async function getPluginSetting<T = unknown>(
	pluginId: string,
	key: string,
): Promise<T | undefined> {
	const db = await getDb();
	return getPluginSettingWithDb<T>(pluginId, key, db);
}

/**
 * Get a single plugin setting by key (with explicit db).
 *
 * @internal Use `getPluginSetting()` in templates and plugin rendering code.
 */
export async function getPluginSettingWithDb<T = unknown>(
	pluginId: string,
	key: string,
	db: Kysely<Database>,
): Promise<T | undefined> {
	const options = new OptionsRepository(db);
	const value = await options.get(`plugin:${pluginId}:settings:${key}`);
	if (value === null) return undefined;
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- caller supplies the expected plugin setting type
	return (await decodePersistedPluginSetting(pluginId, key, value)) as T;
}

/**
 * Get all persisted plugin settings for a plugin.
 *
 * Defaults declared in `admin.settingsSchema` are not materialized
 * automatically; callers should apply their own fallback defaults.
 */
export async function getPluginSettings(pluginId: string): Promise<Record<string, unknown>> {
	const db = await getDb();
	return getPluginSettingsWithDb(pluginId, db);
}

/**
 * Get all persisted plugin settings for a plugin (with explicit db).
 *
 * @internal Use `getPluginSettings()` in templates and plugin rendering code.
 */
export async function getPluginSettingsWithDb(
	pluginId: string,
	db: Kysely<Database>,
): Promise<Record<string, unknown>> {
	const prefix = `plugin:${pluginId}:settings:`;
	const options = new OptionsRepository(db);
	const allOptions = await options.getByPrefix(prefix);

	const entries = [...allOptions].filter(([key]) => key.startsWith(prefix));
	const encryptionKeys = entries.some(([, value]) => isEncryptedPluginSetting(value))
		? await resolvePluginEncryptionKeys()
		: undefined;
	return Object.fromEntries(
		await Promise.all(
			entries.map(async ([storedKey, value]) => {
				const key = storedKey.slice(prefix.length);
				return [
					key,
					await decodePersistedPluginSetting(pluginId, key, value, encryptionKeys),
				] as const;
			}),
		),
	);
}
