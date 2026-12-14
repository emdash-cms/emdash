import { hasScope } from "@emdash-cms/auth";
import { sql, type Kysely } from "kysely";

import type {
	CacheInvalidateBody,
	CacheInvalidateResponse,
	CacheInvalidateEntryInput,
} from "../api/schemas/settings.js";
import type { ApiResult } from "../api/types.js";
import { AuditRepository } from "../database/repositories/audit.js";
import type { Database } from "../database/types.js";
import { validateIdentifier } from "../database/validate.js";
import { getI18nConfig, getLocaleCandidates, resolveConfiguredLocale } from "../i18n/config.js";
import {
	invalidateBylineObjectCache,
	invalidateCollectionCache,
	invalidateTaxonomyObjectCache,
	isObjectCacheConfigured,
} from "../object-cache/index.js";
import { chunks, SQL_BATCH_SIZE } from "../utils/chunks.js";
import { isMissingTableError } from "../utils/db-errors.js";
import { invalidateAllContentObjectCaches } from "./all-content-object-caches.js";
import { menuTag, siteSettingsTag, taxonomyTag, widgetAreaTag } from "./chrome-tags.js";
import { redirectSourceCachePaths } from "./redirect-paths.js";
import {
	invalidateRouteCacheTagBatches,
	MAX_CACHE_PURGE_TAGS_PER_REQUEST,
	type RouteCache,
} from "./route-cache.js";

const MAX_MANUAL_CACHE_PURGE_REQUESTS = 10;
const ULID_PATTERN = /^[0-9A-Z]{26}$/;

export interface ManualCacheInvalidateOptions {
	db: Kysely<Database>;
	cache: RouteCache | undefined;
	input: CacheInvalidateBody;
	actorId?: string;
	actorIp?: string;
	tokenScopes?: string[];
}

interface ResolvedEntryRow {
	id: string;
	slug: string | null;
	locale: string | null;
	deleted_at: string | null;
}

async function listCollectionSlugs(
	db: Kysely<Database>,
	filterSlugs?: string[],
): Promise<string[]> {
	try {
		if (filterSlugs && filterSlugs.length > 0) {
			const found: string[] = [];
			for (const batch of chunks(filterSlugs, SQL_BATCH_SIZE)) {
				// oxlint-disable-next-line no-await-in-loop -- bounded batches keep parameter counts under D1 limits
				const rows = await db
					.selectFrom("_emdash_collections")
					.select("slug")
					.where("slug", "in", batch)
					.execute();
				for (const row of rows) found.push(row.slug);
			}
			return found;
		}
		const rows = await db
			.selectFrom("_emdash_collections")
			.select("slug")
			.orderBy("slug", "asc")
			.execute();
		return rows.map((row) => row.slug);
	} catch (error) {
		if (isMissingTableError(error)) return [];
		throw error;
	}
}

async function listDistinctNames(
	db: Kysely<Database>,
	table: "_emdash_menus" | "_emdash_taxonomy_defs" | "_emdash_widget_areas",
): Promise<string[]> {
	try {
		const rows = await db
			.selectFrom(table)
			.select("name")
			.distinct()
			.orderBy("name", "asc")
			.execute();
		return rows.map((row) => row.name);
	} catch (error) {
		if (isMissingTableError(error)) return [];
		throw error;
	}
}

function uniqueStrings(values: Iterable<string>): string[] {
	return [...new Set(values)];
}

function localeCandidateRank(storedLocale: string | null, candidates: readonly string[]): number {
	const value = storedLocale ?? "en";
	return candidates.indexOf(value);
}

function pickMatchingEntry(
	rowsById: Map<string, ResolvedEntryRow>,
	rowsBySlug: Map<string, ResolvedEntryRow[]>,
	entry: CacheInvalidateEntryInput,
	defaultCandidates: readonly string[],
): string | null {
	const explicitCandidates = entry.locale
		? getLocaleCandidates(resolveConfiguredLocale(entry.locale))
		: null;
	const slugCandidates = explicitCandidates ?? defaultCandidates;

	const matchById = (): string | null => {
		const row = rowsById.get(entry.id);
		if (!row) return null;
		if (explicitCandidates && localeCandidateRank(row.locale, explicitCandidates) === -1) {
			return null;
		}
		return row.id;
	};

	const matchBySlug = (): string | null => {
		const matches = rowsBySlug.get(entry.id);
		if (!matches || matches.length === 0) return null;
		let best: { id: string; isDeleted: boolean; rank: number } | null = null;
		for (const row of matches) {
			const rank = localeCandidateRank(row.locale, slugCandidates);
			if (rank === -1) continue;
			const isDeleted = row.deleted_at !== null;
			if (
				!best ||
				(best.isDeleted && !isDeleted) ||
				(best.isDeleted === isDeleted &&
					(rank < best.rank || (rank === best.rank && row.id < best.id)))
			) {
				best = { id: row.id, isDeleted, rank };
			}
		}
		return best?.id ?? null;
	};

	if (ULID_PATTERN.test(entry.id)) {
		return matchById() ?? matchBySlug();
	}
	return matchBySlug() ?? matchById();
}

async function resolveEntriesForCollection(
	db: Kysely<Database>,
	collection: string,
	unscopedIds: string[],
	scopedIds: string[],
	slugIdentifiers: string[],
	localeCandidates: string[],
): Promise<{
	rowsById: Map<string, ResolvedEntryRow>;
	rowsBySlug: Map<string, ResolvedEntryRow[]>;
}> {
	validateIdentifier(collection, "collection");
	const tableName = `ec_${collection}`;
	const rowsById = new Map<string, ResolvedEntryRow>();
	const rowsBySlug = new Map<string, ResolvedEntryRow[]>();
	const seenSlugRowIds = new Set<string>();
	const uniqueLocales = uniqueStrings(localeCandidates);
	const maxLocaleChunkSize = Math.max(1, Math.floor(SQL_BATCH_SIZE / 2));

	try {
		for (const idBatch of chunks(unscopedIds, SQL_BATCH_SIZE)) {
			// oxlint-disable-next-line no-await-in-loop -- bounded batches keep parameter counts under D1 limits
			const idResult = await sql<ResolvedEntryRow>`
				SELECT id, slug, locale, deleted_at
				FROM ${sql.ref(tableName)}
				WHERE id IN (${sql.join(idBatch)})
			`.execute(db);
			for (const row of idResult.rows) {
				rowsById.set(row.id, row);
			}
		}

		for (const localeBatch of chunks(uniqueLocales, maxLocaleChunkSize)) {
			const batchSize = Math.max(1, SQL_BATCH_SIZE - localeBatch.length);
			for (const idBatch of chunks(scopedIds, batchSize)) {
				// oxlint-disable-next-line no-await-in-loop -- bounded batches keep parameter counts under D1 limits
				const idResult = await sql<ResolvedEntryRow>`
					SELECT id, slug, locale, deleted_at
					FROM ${sql.ref(tableName)}
					WHERE id IN (${sql.join(idBatch)})
						AND COALESCE(locale, 'en') IN (${sql.join(localeBatch)})
				`.execute(db);
				for (const row of idResult.rows) {
					rowsById.set(row.id, row);
				}
			}

			for (const slugBatch of chunks(slugIdentifiers, batchSize)) {
				// oxlint-disable-next-line no-await-in-loop -- bounded batches keep parameter counts under D1 limits
				const slugResult = await sql<ResolvedEntryRow>`
					SELECT id, slug, locale, deleted_at
					FROM ${sql.ref(tableName)}
					WHERE slug IN (${sql.join(slugBatch)})
						AND COALESCE(locale, 'en') IN (${sql.join(localeBatch)})
				`.execute(db);
				for (const row of slugResult.rows) {
					rowsById.set(row.id, row);
					if (row.slug !== null && !seenSlugRowIds.has(row.id)) {
						seenSlugRowIds.add(row.id);
						const list = rowsBySlug.get(row.slug);
						if (list) {
							list.push(row);
						} else {
							rowsBySlug.set(row.slug, [row]);
						}
					}
				}
			}
		}
	} catch (error) {
		if (isMissingTableError(error)) {
			return { rowsById, rowsBySlug };
		}
		throw error;
	}

	return { rowsById, rowsBySlug };
}

/**
 * Resolve requested manual cache-invalidation targets, enforce the purge-request
 * ceiling when route caching is enabled, invalidate the configured object and
 * route caches, and attempt to write an audit entry.
 */
export async function handleManualCacheInvalidate(
	options: ManualCacheInvalidateOptions,
): Promise<ApiResult<CacheInvalidateResponse>> {
	const { db, cache, input, actorId, actorIp, tokenScopes } = options;

	const tagsList: string[] = [];
	const responseTagsList: string[] = [];
	const pathsList: string[] = [];
	const entryCollections = new Set<string>();
	let allCollectionSlugs: string[] = [];

	if (input.all === true) {
		const [collections, menus, taxonomies, widgetAreas] = await Promise.all([
			listCollectionSlugs(db),
			listDistinctNames(db, "_emdash_menus"),
			listDistinctNames(db, "_emdash_taxonomy_defs"),
			listDistinctNames(db, "_emdash_widget_areas"),
		]);

		const canListSchemas = !tokenScopes || hasScope(tokenScopes, "schema:read");
		const canListContentResources = !tokenScopes || hasScope(tokenScopes, "content:read");

		allCollectionSlugs = collections;
		tagsList.push(...collections);
		if (canListSchemas) responseTagsList.push(...collections);

		const settingsTag = siteSettingsTag();
		tagsList.push(settingsTag);
		responseTagsList.push(settingsTag);

		for (const name of menus) {
			const tag = menuTag(name);
			tagsList.push(tag);
			if (canListContentResources) responseTagsList.push(tag);
		}
		for (const name of taxonomies) {
			const tag = taxonomyTag(name);
			tagsList.push(tag);
			if (canListContentResources) responseTagsList.push(tag);
		}
		for (const name of widgetAreas) {
			const tag = widgetAreaTag(name);
			tagsList.push(tag);
			if (canListContentResources) responseTagsList.push(tag);
		}
	} else {
		const entries = input.entries ?? [];
		if (entries.length > 0) {
			const requestedCollections = uniqueStrings(entries.map((entry) => entry.collection));
			const knownCollections = new Set(await listCollectionSlugs(db, requestedCollections));
			for (const entry of entries) {
				if (!knownCollections.has(entry.collection)) {
					return {
						success: false,
						error: {
							code: "VALIDATION_ERROR",
							message: `Unknown collection "${entry.collection}"`,
						},
					};
				}
			}

			const defaultCandidates = getLocaleCandidates(getI18nConfig()?.defaultLocale ?? "en");
			const idsByCollection = new Map<
				string,
				{
					unscopedIds: Set<string>;
					scopedIds: Set<string>;
					slugIdentifiers: Set<string>;
					locales: Set<string>;
				}
			>();
			for (const entry of entries) {
				let bucket = idsByCollection.get(entry.collection);
				if (!bucket) {
					bucket = {
						unscopedIds: new Set<string>(),
						scopedIds: new Set<string>(),
						slugIdentifiers: new Set<string>(),
						locales: new Set<string>(),
					};
					idsByCollection.set(entry.collection, bucket);
				}
				bucket.slugIdentifiers.add(entry.id);
				if (entry.locale) {
					bucket.scopedIds.add(entry.id);
				} else {
					bucket.unscopedIds.add(entry.id);
				}
				const entryLocales = entry.locale
					? getLocaleCandidates(resolveConfiguredLocale(entry.locale))
					: defaultCandidates;
				for (const loc of entryLocales) bucket.locales.add(loc);
			}

			const resolvedByCollection = new Map<
				string,
				{ rowsById: Map<string, ResolvedEntryRow>; rowsBySlug: Map<string, ResolvedEntryRow[]> }
			>();
			for (const [collection, bucket] of idsByCollection) {
				// oxlint-disable-next-line no-await-in-loop -- deterministic collection-by-collection batched lookup
				resolvedByCollection.set(
					collection,
					await resolveEntriesForCollection(
						db,
						collection,
						[...bucket.unscopedIds],
						[...bucket.scopedIds],
						[...bucket.slugIdentifiers],
						[...bucket.locales],
					),
				);
			}

			for (const entry of entries) {
				const lookup = resolvedByCollection.get(entry.collection);
				const resolvedId = lookup
					? pickMatchingEntry(lookup.rowsById, lookup.rowsBySlug, entry, defaultCandidates)
					: null;
				if (!resolvedId) {
					return {
						success: false,
						error: {
							code: "NOT_FOUND",
							message: `Entry "${entry.id}" was not found in collection "${entry.collection}"`,
						},
					};
				}
				entryCollections.add(entry.collection);
				tagsList.push(entry.collection, resolvedId);
			}
		}

		if (input.paths && input.paths.length > 0) {
			const normalizedPaths: string[] = [];
			for (const path of input.paths) {
				const url = new URL("http://localhost");
				url.pathname = path;
				if (!url.pathname.startsWith("/") || url.pathname.startsWith("//")) {
					return {
						success: false,
						error: {
							code: "VALIDATION_ERROR",
							message: "Path must normalize to a single leading '/'",
						},
					};
				}
				normalizedPaths.push(url.pathname);
			}
			for (const spec of redirectSourceCachePaths(...normalizedPaths)) {
				pathsList.push(spec.path);
			}
		}

		if (input.tags && input.tags.length > 0) {
			tagsList.push(...input.tags);
		}
		responseTagsList.push(...tagsList);
	}

	const tags = uniqueStrings(tagsList);
	const responseTags = uniqueStrings(responseTagsList);
	const paths = uniqueStrings(pathsList);

	const routeCacheEnabled = cache?.enabled === true;
	const tagBatches = chunks(tags, MAX_CACHE_PURGE_TAGS_PER_REQUEST);
	const totalPurgeRequests = tagBatches.length + paths.length;
	if (routeCacheEnabled && totalPurgeRequests > MAX_MANUAL_CACHE_PURGE_REQUESTS) {
		return {
			success: false,
			error: {
				code: "VALIDATION_ERROR",
				message: `Cache invalidation request requires ${totalPurgeRequests} purge requests, exceeding the limit of ${MAX_MANUAL_CACHE_PURGE_REQUESTS}`,
			},
		};
	}

	const objectCacheTargeted = input.all === true || entryCollections.size > 0;
	const objectCacheConfigured = await isObjectCacheConfigured();
	if (input.all === true) {
		await invalidateAllContentObjectCaches(allCollectionSlugs);
	} else if (entryCollections.size > 0) {
		for (const collection of entryCollections) {
			invalidateCollectionCache(collection);
		}
		invalidateBylineObjectCache();
		invalidateTaxonomyObjectCache();
	}

	let completedPurges = 0;
	if (routeCacheEnabled && cache) {
		try {
			await invalidateRouteCacheTagBatches(cache, tags, (completedTagBatches) => {
				completedPurges = completedTagBatches;
			});
			for (const path of paths) {
				// oxlint-disable-next-line no-await-in-loop -- sequential purges make partial completion deterministic
				await cache.invalidate({ path });
				completedPurges++;
			}
		} catch (error) {
			console.error("[cache] Manual route cache invalidation failed:", error);
			const message =
				completedPurges > 0
					? "Route cache invalidation failed after earlier purge batches had already succeeded. Batches sent before the failure remain invalidated."
					: "Route cache invalidation failed.";
			return {
				success: false,
				error: {
					code: "CACHE_INVALIDATE_FAILED",
					message,
					...(completedPurges > 0 ? { details: { partial: true, completedPurges } } : {}),
				},
			};
		}
	}

	const routeCacheStatus = routeCacheEnabled ? "invalidated" : "not_configured";
	const objectCacheStatus = !objectCacheTargeted
		? "not_requested"
		: objectCacheConfigured
			? "invalidated"
			: "not_configured";

	try {
		await new AuditRepository(db).log({
			actorId,
			actorIp,
			action: "cache_invalidate",
			resourceType: "cache",
			details: {
				all: input.all === true,
				entries: input.entries?.length ?? 0,
				paths: input.paths?.length ?? 0,
				tags: input.tags?.length ?? 0,
				resolvedTags: tags.length,
				resolvedPaths: paths.length,
				routePurgeRequests: routeCacheEnabled ? completedPurges : 0,
				routeCache: routeCacheStatus,
				objectCache: objectCacheStatus,
			},
			status: "success",
		});
	} catch (error) {
		console.error("[cache] Failed to write cache invalidation audit log:", error);
	}

	return {
		success: true,
		data: {
			routeCache: routeCacheStatus,
			objectCache: objectCacheStatus,
			tags: responseTags,
			paths,
		},
	};
}
