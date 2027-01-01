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
import type { CacheHint } from "../query.js";
import { peekRequestCache, requestCached } from "../request-cache.js";
import { getRequestContext } from "../request-context.js";
import { bumpRunningExportWriteEpochs } from "../transfer/fence.js";
import { isMissingTableError } from "../utils/db-errors.js";

/** Object-cache namespace for site settings. */
const SETTINGS_CACHE_NAMESPACE = "settings";
import {
	filterValidProfileLinks,
	legacySocialToProfileLinks,
	mergeLegacySocialPatchIntoIdentityLinks,
	normalizeProfileLinks,
	profileLinksToLegacySocial,
	type SiteIdentity,
	type SiteIdentityInput,
	validateLegacySocialPatch,
} from "../identity/index.js";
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
	SiteSettingKey,
	SiteSettings,
	SiteSettingsUpdate,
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
async function resolveMediaReferences(
	refs: ReadonlyArray<MediaReference | undefined>,
	db: Kysely<Database>,
): Promise<Map<string, MediaReference>> {
	const ids = [...new Set(refs.flatMap((ref) => (ref?.mediaId ? [ref.mediaId] : [])))];
	const resolved = new Map<string, MediaReference>();
	if (ids.length === 0) return resolved;

	try {
		const rows = await db.selectFrom("media").selectAll().where("id", "in", ids).execute();
		for (const media of rows) {
			resolved.set(media.id, {
				mediaId: media.id,
				url: `/_emdash/api/media/file/${media.storage_key}`,
				contentType: media.mime_type,
				...(media.width !== null ? { width: media.width } : {}),
				...(media.height !== null ? { height: media.height } : {}),
			});
		}
	} catch {
		// If media table is unavailable or query fails, callers fall back to raw references.
	}
	return resolved;
}

function applyResolvedMediaReference(
	mediaRef: MediaReference | undefined,
	resolvedMap: ReadonlyMap<string, MediaReference>,
): MediaReference | undefined {
	if (!mediaRef?.mediaId) return mediaRef;
	const hit = resolvedMap.get(mediaRef.mediaId);
	return hit ? { ...mediaRef, ...hit } : mediaRef;
}

async function resolveMediaReference(
	mediaRef: MediaReference | undefined,
	db: Kysely<Database>,
	_storage: Storage | null,
): Promise<MediaReference | undefined> {
	if (!mediaRef?.mediaId) return mediaRef;
	const resolved = await resolveMediaReferences([mediaRef], db);
	return applyResolvedMediaReference(mediaRef, resolved);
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
	if (settings.identity?.logo) {
		resolved.identity = {
			...settings.identity,
			logo: withPublicMediaUrl(settings.identity.logo, resolve),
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

	if (key === "social") {
		const socialKey = `${SETTINGS_PREFIX}social`;
		const identityKey = `${SETTINGS_PREFIX}identity`;
		const values = await options.getMany([socialKey, identityKey]);
		const value = values.get(socialKey);
		if (value && isRecord(value)) {
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- stored legacy values use the site social setting shape
			return value as unknown as SiteSettings[K];
		}
		const identity = values.get(identityKey);
		if (identity && isRecord(identity) && Array.isArray(identity.links)) {
			const links = filterValidProfileLinks(identity.links, "site:identity", { log: false });
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- synthesized fallback matches social map
			return profileLinksToLegacySocial(links) as unknown as SiteSettings[K];
		}
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- stored legacy values use the site social setting shape
		return (value ?? undefined) as SiteSettings[K] | undefined;
	}

	const value = await options.get<SiteSettings[K]>(`${SETTINGS_PREFIX}${key}`);
	if (value === null || value === undefined) {
		return undefined;
	}

	if (key === "identity") {
		const identity: Record<string, unknown> | undefined = isRecord(value) ? value : undefined;
		if (!identity || !isMediaReference(identity.logo)) return value ?? undefined;
		const resolved = {
			...identity,
			logo: await resolveMediaReference(identity.logo, db, storage),
		};
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- TS can't narrow generic K from key equality
		return resolved as SiteSettings[K] | undefined;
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

function installSiteSettings(snapshot: CachedSiteSettings): void {
	settingsCache.snapshot = snapshot;
	settingsCache.expiresAt = Date.now() + SITE_SETTINGS_CACHE_TTL_MS;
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
			if (ctx?.routeCacheFill || ctx?.dbIsIsolated) return loadSiteSettingsSnapshot(await getDb());
			let loaded = requestSettings?.snapshot ?? (await loadCachedSiteSettings());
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
	_storage: Storage | null = null,
): Promise<Partial<SiteSettings>> {
	return (await loadSiteSettingsSnapshot(db, _storage)).data;
}

async function loadSiteSettingsSnapshot(
	db: Kysely<Database>,
	_storage: Storage | null = null,
): Promise<CachedSiteSettings> {
	const options = new OptionsRepository(db);
	const allOptions = await options.getVersionedByPrefix(SETTINGS_PREFIX);
	const version = normalizeSiteSettingsVersion(
		JSON.stringify(
			[...allOptions]
				.filter(([key]) => key.startsWith(SETTINGS_PREFIX))
				.map(([key, value]) => [key, value.revision]),
		),
	);
	const settings: Record<string, unknown> = {};

	for (const [key, value] of allOptions) {
		const settingKey = key.replace(SETTINGS_PREFIX, "");
		settings[settingKey] = value.value;
	}

	if (Object.keys(settings).length === 0) {
		return { data: {}, version };
	}

	const typedSettings = settings as Partial<SiteSettings>;
	const rawIdentity = isRecord(typedSettings.identity) ? typedSettings.identity : undefined;

	// Batch-resolve all media references in a single query.
	const resolvedMedia = await resolveMediaReferences(
		[
			typedSettings.logo,
			typedSettings.favicon,
			typedSettings.seo?.defaultOgImage,
			isMediaReference(rawIdentity?.logo) ? rawIdentity.logo : undefined,
		],
		db,
	);

	if (typedSettings.logo) {
		typedSettings.logo = applyResolvedMediaReference(typedSettings.logo, resolvedMedia);
	}
	if (typedSettings.favicon) {
		typedSettings.favicon = applyResolvedMediaReference(typedSettings.favicon, resolvedMedia);
	}
	if (typedSettings.seo?.defaultOgImage) {
		typedSettings.seo = {
			...typedSettings.seo,
			defaultOgImage: applyResolvedMediaReference(typedSettings.seo.defaultOgImage, resolvedMedia),
		};
	}

	// Keep the stored identity intact (including values that fail validation,
	// so the admin can surface them) and only resolve its logo reference.
	if (rawIdentity) {
		if (isMediaReference(rawIdentity.logo)) {
			rawIdentity.logo = applyResolvedMediaReference(rawIdentity.logo, resolvedMedia);
		}
		const validLinks = filterValidProfileLinks(rawIdentity.links, "site:identity");
		typedSettings.social = profileLinksToLegacySocial(validLinks);
	} else if (isRecord(typedSettings.social)) {
		typedSettings.identity = resolveSiteIdentity(typedSettings);
	} else {
		delete typedSettings.identity;
	}

	return { data: typedSettings, version };
}

function resolveSiteIdentity(settings: Partial<SiteSettings>): SiteIdentity {
	if (settings.identity) {
		return {
			...settings.identity,
			links: filterValidProfileLinks(settings.identity.links, "site:identity", { log: false }),
		};
	}
	const links = filterValidProfileLinks(
		legacySocialToProfileLinks(settings.social),
		"site:social",
		{ log: false },
	);
	return {
		type: "Organization",
		...(settings.title !== undefined ? { name: settings.title } : {}),
		...(settings.logo ? { logo: settings.logo } : {}),
		...(settings.url ? { url: settings.url } : {}),
		links,
	};
}

/**
 * Resolves the site publisher identity (Organization or Person) with profile links
 * and media references resolved. Returns synthesized identity when site:identity is absent.
 */
export async function getSiteIdentity(): Promise<SiteIdentity> {
	return resolveSiteIdentity(await getSiteSettings());
}

/**
 * Resolves site identity with an explicit DB handle.
 * @internal Used by admin routes and migration tasks.
 */
export async function getSiteIdentityWithDb(
	db: Kysely<Database>,
	storage: Storage | null = null,
): Promise<SiteIdentity> {
	return resolveSiteIdentity(await getSiteSettingsWithDb(db, storage));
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
	let identityPatch: SiteIdentityInput | undefined;

	for (const [key, value] of Object.entries(settings)) {
		if (value === undefined) continue;
		if (value === null) {
			deletions.push(`${SETTINGS_PREFIX}${key}`);
			if (key === "identity") {
				deletions.push(`${SETTINGS_PREFIX}social`);
			}
		} else if (key === "identity" && isRecord(value)) {
			identityPatch = value as SiteIdentityInput;
		} else if (NESTED_SETTING_KEYS.has(key) && isRecord(value)) {
			nestedPatches.push([key, value]);
		} else {
			updates[`${SETTINGS_PREFIX}${key}`] = value;
		}
	}

	if (
		Object.keys(updates).length === 0 &&
		deletions.length === 0 &&
		nestedPatches.length === 0 &&
		identityPatch === undefined
	) {
		return;
	}

	try {
		await withTransaction(db, async (trx) => {
			const transactionOptions = new OptionsRepository(trx);
			await transactionOptions.writeMany(updates, deletions);

			if (identityPatch) {
				const identityKey = `${SETTINGS_PREFIX}identity`;
				const socialKey = `${SETTINGS_PREFIX}social`;
				const titleKey = `${SETTINGS_PREFIX}title`;
				const logoKey = `${SETTINGS_PREFIX}logo`;
				const urlKey = `${SETTINGS_PREFIX}url`;
				const currentOptions = await transactionOptions.getMany<unknown>([
					identityKey,
					socialKey,
					titleKey,
					logoKey,
					urlKey,
				]);
				const storedIdentity = currentOptions.get(identityKey);
				const storedSocial = currentOptions.get(socialKey);
				const storedLogo = currentOptions.get(logoKey);
				const storedTitle = currentOptions.get(titleKey);
				const storedUrl = currentOptions.get(urlKey);
				const fallbackIdentity: SiteIdentityInput = isRecord(storedIdentity)
					? (storedIdentity as SiteIdentityInput)
					: {
							type: "Organization",
							...(typeof storedTitle === "string" ? { name: storedTitle } : {}),
							...(isMediaReference(storedLogo) ? { logo: storedLogo } : {}),
							...(typeof storedUrl === "string" ? { url: storedUrl } : {}),
							links: legacySocialToProfileLinks(isRecord(storedSocial) ? storedSocial : undefined),
						};
				const idInput = { ...fallbackIdentity };
				for (const [key, value] of Object.entries(identityPatch)) {
					if (value !== undefined) Object.assign(idInput, { [key]: value });
				}
				const normalizedLinks = normalizeProfileLinks(idInput.links);
				const cleanIdentity: SiteIdentity = {
					type: idInput.type === "Person" ? "Person" : "Organization",
					...(idInput.name ? { name: idInput.name.trim() } : {}),
					...(idInput.alternateName ? { alternateName: idInput.alternateName.trim() } : {}),
					...(idInput.description ? { description: idInput.description.trim() } : {}),
					...(idInput.logo ? { logo: idInput.logo } : {}),
					...(idInput.url ? { url: idInput.url.trim() } : {}),
					...(idInput.email ? { email: idInput.email.trim() } : {}),
					...(idInput.telephone ? { telephone: idInput.telephone.trim() } : {}),
					...(idInput.address ? { address: idInput.address } : {}),
					...(idInput.areaServed ? { areaServed: idInput.areaServed } : {}),
					...(idInput.foundingDate ? { foundingDate: idInput.foundingDate.trim() } : {}),
					...(idInput.identifiers ? { identifiers: idInput.identifiers } : {}),
					...(idInput.policies ? { policies: idInput.policies } : {}),
					...(idInput.jobTitle ? { jobTitle: idInput.jobTitle.trim() } : {}),
					...(idInput.bylineId ? { bylineId: idInput.bylineId.trim() } : {}),
					links: normalizedLinks,
				};
				await transactionOptions.writeMany({
					[identityKey]: cleanIdentity,
					[socialKey]: profileLinksToLegacySocial(normalizedLinks),
				});
			}

			for (const [key, patch] of nestedPatches) {
				const optionName = `${SETTINGS_PREFIX}${key}`;
				if (key === "social") {
					if (settings.identity !== undefined) {
						continue;
					}
					const currentIdentity = await transactionOptions.get<SiteIdentity>(
						`${SETTINGS_PREFIX}identity`,
					);
					if (currentIdentity && typeof currentIdentity === "object") {
						const currentLinks = Array.isArray(currentIdentity.links) ? currentIdentity.links : [];
						const mergedLinks = mergeLegacySocialPatchIntoIdentityLinks(currentLinks, patch);
						const syncedSocial = profileLinksToLegacySocial(mergedLinks);
						const identityUpdates = {
							[`${SETTINGS_PREFIX}identity`]: {
								...currentIdentity,
								links: mergedLinks,
							},
							...(Object.keys(syncedSocial).length > 0 ? { [optionName]: syncedSocial } : {}),
						};
						const optionsToDelete: string[] = [];
						if (Object.keys(syncedSocial).length === 0) optionsToDelete.push(optionName);
						await transactionOptions.writeMany(identityUpdates, optionsToDelete);
						continue;
					}

					validateLegacySocialPatch(patch);
					const next = {
						...(await transactionOptions.get<Record<string, unknown>>(optionName)),
					};
					for (const [field, fieldValue] of Object.entries(patch)) {
						if (fieldValue === null || fieldValue === undefined) {
							delete next[field];
						} else if (typeof fieldValue === "string") {
							const trimmed = fieldValue.trim();
							if (trimmed) next[field] = trimmed;
							else delete next[field];
						} else {
							next[field] = fieldValue;
						}
					}
					if (Object.keys(next).length === 0) {
						await transactionOptions.delete(optionName);
					} else {
						await transactionOptions.set(optionName, next);
					}
					continue;
				}

				const next = { ...(await transactionOptions.get<Record<string, unknown>>(optionName)) };
				for (const [field, fieldValue] of Object.entries(patch)) {
					if (fieldValue === null) delete next[field];
					else if (fieldValue !== undefined) next[field] = fieldValue;
				}
				if (Object.keys(next).length === 0) {
					await transactionOptions.delete(optionName);
				} else {
					await transactionOptions.set(optionName, next);
				}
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
