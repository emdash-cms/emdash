/**
 * WordPress URL rewrite endpoint
 *
 * POST /_emdash/api/import/wordpress/rewrite-urls
 *
 * Rewrites old WordPress media URLs in Portable Text content
 * to point to newly imported EmDash media URLs.
 *
 * Handles URL variants (e.g., image.jpg vs image.jpg?w=200) by matching
 * on the base URL path without query parameters.
 */

import type { APIRoute } from "astro";
import { sql } from "kysely";

import { requirePerm } from "#api/authorize.js";
import { apiError, apiSuccess, handleError } from "#api/error.js";
import { isParseError, parseBody } from "#api/parse.js";
import { wpRewriteUrlsBody } from "#api/schemas.js";
import { validateIdentifier } from "#db/validate.js";
import { readCreatedEntries, signCreatedEntries } from "#import/wordpress-rewrite-scope.js";
import { getMediaCaption } from "#media/caption.js";
import { INTERNAL_MEDIA_PREFIX } from "#media/normalize.js";
import type { MediaValue } from "#media/types.js";
import { markContentMediaUsageCollectionStaleSafely } from "#media/usage/content-refresh.js";
import type { EmDashHandlers } from "#types";
import { chunks, SQL_BATCH_SIZE } from "#utils/chunks.js";

import {
	buildBaseUrlMap,
	withWordPressImageAliases,
	extractMediaUrl,
	findMatchingUrl,
	rewritePortableTextUrls,
	rewriteStringUrls,
} from "./rewrite-url-helpers.js";
import type { PortableTextBlock } from "./rewrite-url-helpers.js";

export interface RewriteUrlsResult {
	/** Total items updated */
	updated: number;
	/** Updates by collection */
	byCollection: Record<string, number>;
	/** URLs that were rewritten */
	urlsRewritten: number;
	/** Any errors encountered */
	errors: Array<{ collection: string; id: string; error: string }>;
	rewriteTokens?: string[];
}

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
	const { emdash, user } = locals;

	if (!emdash?.db) {
		return apiError("NO_DB", "Database not initialized", 500);
	}

	const denied = requirePerm(user, "import:execute");
	if (denied) return denied;

	try {
		const body = await parseBody(request, wpRewriteUrlsBody);
		if (isParseError(body)) return body;

		const urlEntries = Object.entries(body.urlMap);
		if (urlEntries.length === 0 && !body.metadataOnly && body.rewriteTokens === undefined) {
			return apiSuccess({
				updated: 0,
				byCollection: {},
				urlsRewritten: 0,
				errors: [],
			});
		}

		const read =
			body.rewriteTokens === undefined
				? undefined
				: await readCreatedEntries(emdash.db, user!.id, body.rewriteTokens, body.rewriteBatchId);
		const importedEntries = read?.entries;
		const result = await rewriteUrls(emdash.db, body.urlMap, {
			collections: body.collections,
			importedEntries,
			metadataOnly: body.metadataOnly,
			pendingThumbnails: read?.pendingThumbnails,
			attachmentSources: body.attachmentSources,
		});
		if (read?.rejected) {
			result.errors.push({
				collection: "*",
				id: "*",
				error:
					"Some import metadata grants were invalid or expired, including grants from a different or unspecified import batch. They were ignored; URL-only rewriting remains available.",
			});
		}
		if (body.rewriteTokens !== undefined) {
			result.rewriteTokens = body.rewriteBatchId
				? await signCreatedEntries(
						emdash.db,
						user!.id,
						importedEntries ?? new Map(),
						body.rewriteBatchId,
						read?.pendingThumbnails,
					)
				: [];
		}

		return apiSuccess(result);
	} catch (error) {
		return handleError(error, "Failed to rewrite URLs", "REWRITE_ERROR");
	}
};

export async function rewriteUrls(
	db: NonNullable<EmDashHandlers["db"]>,
	urlMap: Record<string, string>,
	{
		collections,
		importedEntries,
		pendingThumbnails,
		attachmentSources,
		metadataOnly = false,
	}: {
		collections?: string[];
		importedEntries?: Map<string, number>;
		pendingThumbnails?: Map<string, string>;
		attachmentSources?: Record<string, string>;
		metadataOnly?: boolean;
	} = {},
	markUsageCollectionStale: typeof markContentMediaUsageCollectionStaleSafely = markContentMediaUsageCollectionStaleSafely,
): Promise<RewriteUrlsResult> {
	const { SchemaRegistry } = await import("#schema/registry.js");
	const registry = new SchemaRegistry(db);

	const result: RewriteUrlsResult = {
		updated: 0,
		byCollection: {},
		urlsRewritten: 0,
		errors: [],
	};
	const staleMarkedCollections = new Set<string>();
	const staleMarkFailedCollections = new Set<string>();
	const markCollectionStale = async (collectionSlug: string): Promise<void> => {
		if (staleMarkedCollections.has(collectionSlug)) return;
		const marked = await markUsageCollectionStale(db, collectionSlug, "CONTENT_USAGE_STALE");
		if (marked) {
			staleMarkedCollections.add(collectionSlug);
			staleMarkFailedCollections.delete(collectionSlug);
		} else {
			staleMarkFailedCollections.add(collectionSlug);
		}
	};

	const legacyMap = buildBaseUrlMap(urlMap);
	let grantedMap: Map<string, string> | undefined;
	// Older clients send no import tokens. Keep their URL-only rewrite without inferring ownership from a matching source.
	const importedMedia = importedEntries?.size
		? await loadImportedMedia(db, urlMap)
		: new Map<string, MediaValue>();

	// Get all collections or filter to specified ones
	const allCollections = await registry.listCollections();
	const grantedCollections = new Set(
		Array.from(importedEntries?.keys() ?? [], (key) => key.split(":")[0]),
	);
	const targetCollections = allCollections.filter(
		(collection) =>
			(!collections?.length || collections.includes(collection.slug)) &&
			(!metadataOnly || grantedCollections.has(collection.slug)),
	);

	try {
		for (const collection of targetCollections) {
			// Get fields that might contain URLs
			const fields = await registry.listFields(collection.id);
			const portableTextFields = fields.filter((f) => f.type === "portableText");
			const stringFields = fields.filter((f) => ["text", "string"].includes(f.type));
			// Image and file fields store URLs directly as TEXT
			const mediaFields = fields.filter((f) => ["image", "file"].includes(f.type));

			if (portableTextFields.length === 0 && stringFields.length === 0 && mediaFields.length === 0)
				continue;

			// Get table name
			validateIdentifier(collection.slug, "collection slug");
			const tableName = `ec_${collection.slug}`;

			try {
				const columns = [...portableTextFields, ...stringFields, ...mediaFields].map(
					(field) => field.slug,
				);
				const grantedIds = metadataOnly
					? [...(importedEntries?.keys() ?? [])]
							.filter((key) => key.startsWith(`${collection.slug}:`))
							.map((key) => key.slice(collection.slug.length + 1))
					: undefined;
				for await (const row of rewriteCandidates(db, tableName, columns, grantedIds)) {
					const scopeKey = `${collection.slug}:${row.id}`;
					const createdVersion = importedEntries?.get(scopeKey);
					const mayHydrate = createdVersion !== undefined && createdVersion === row.version;
					if (createdVersion !== undefined && !mayHydrate) {
						result.errors.push({
							collection: collection.slug,
							id: row.id,
							error: "Entry changed after import; media metadata was not applied.",
						});
						importedEntries?.delete(scopeKey);
						if (metadataOnly) continue;
					}
					// A filename inferred from an attachment cannot identify an unrelated entry’s image.
					const baseMap = mayHydrate
						? (grantedMap ??= withWordPressImageAliases(legacyMap))
						: legacyMap;
					const media = mayHydrate ? importedMedia : undefined;
					let rowUpdated = false;
					const updates: Record<string, unknown> = {};
					let rowUrlsRewritten = 0;

					// The attachment may arrive in a later WXR file, without a URL in this row to match.
					const thumbnailId = pendingThumbnails?.get(scopeKey);
					const sourceUrl = thumbnailId && attachmentSources?.[thumbnailId];
					const thumbnail = sourceUrl && media?.get(urlMap[sourceUrl]);
					if (
						thumbnail &&
						thumbnail.mimeType?.startsWith("image/") &&
						row.featured_image === null &&
						mediaFields.some((field) => field.slug === "featured_image" && field.type === "image")
					) {
						updates.featured_image = JSON.stringify(thumbnail);
						rowUpdated = true;
					}

					// Handle Portable Text fields - parse JSON and rewrite URLs in blocks
					for (const field of portableTextFields) {
						const value = row[field.slug];
						if (!value) continue;

						try {
							// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON values are validated by Array.isArray below
							const blocks = (
								typeof value === "string" ? JSON.parse(value) : value
							) as PortableTextBlock[];
							if (!Array.isArray(blocks)) continue;

							const rewriteResult = rewritePortableTextUrls(blocks, urlMap, baseMap, media);

							if (rewriteResult.changed) {
								updates[field.slug] = JSON.stringify(blocks);
								rowUpdated = true;
								rowUrlsRewritten += rewriteResult.urlsRewritten;
							}
						} catch {
							// Not valid JSON, try string replacement as fallback
							if (typeof value !== "string") continue;
							const stringResult = rewriteStringUrls(value, urlMap, baseMap);
							if (stringResult.changed) {
								updates[field.slug] = stringResult.newValue;
								rowUpdated = true;
								rowUrlsRewritten += stringResult.urlsRewritten;
							}
						}
					}

					// Handle string/text fields - simple string replacement
					for (const field of stringFields) {
						const value = row[field.slug];
						if (!value || typeof value !== "string") continue;

						const stringResult = rewriteStringUrls(value, urlMap, baseMap);
						if (stringResult.changed) {
							updates[field.slug] = stringResult.newValue;
							rowUpdated = true;
							rowUrlsRewritten += stringResult.urlsRewritten;
						}
					}

					// Handle image/file fields - normalize to MediaValue objects
					for (const field of mediaFields) {
						const value = row[field.slug];
						if (!value || hasThirdPartyProvider(value)) continue;
						const raw = typeof value === "string" ? value : JSON.stringify(value);

						// Values are stored as JSON MediaValue objects (e.g. featured_image from
						// import normalizes to {"provider":"external","src":"<wp url>"}). Match on the
						// inner `src`, falling back to the raw value for legacy bare-URL rows.
						const source = extractMediaUrl(raw);
						const newUrl = findMatchingUrl(source, urlMap, baseMap);
						if (!newUrl) continue;
						const localMedia = media?.get(newUrl);
						if (localMedia) {
							updates[field.slug] = JSON.stringify(withEntryMetadata(localMedia, value));
						} else if (source !== raw) {
							const entry = typeof value === "string" ? JSON.parse(value) : value;
							delete entry.previewUrl;
							updates[field.slug] = JSON.stringify({ ...entry, src: newUrl });
						} else {
							updates[field.slug] = JSON.stringify({ provider: "external", id: "", src: newUrl });
						}
						rowUpdated = true;
						rowUrlsRewritten++;
					}

					if (rowUpdated) {
						try {
							const assignments = Object.entries(updates).map(
								([key, value]) => sql`${sql.ref(key)} = ${value}`,
							);
							const written = await sql`
								UPDATE ${sql.ref(tableName)}
								SET ${sql.join(assignments)}, version = version + 1
								WHERE id = ${row.id} AND version = ${row.version} AND deleted_at IS NULL
							`.execute(db);
							if ((written.numAffectedRows ?? 0n) === 0n) {
								result.errors.push({
									collection: collection.slug,
									id: row.id,
									error:
										"Entry changed while rewriting or was deleted; retry after editing has finished.",
								});
								importedEntries?.delete(scopeKey);
								continue;
							}
							if (mayHydrate) importedEntries?.set(scopeKey, row.version + 1);
							if (updates.featured_image) pendingThumbnails?.delete(scopeKey);

							result.updated++;
							result.urlsRewritten += rowUrlsRewritten;
							result.byCollection[collection.slug] =
								(result.byCollection[collection.slug] || 0) + 1;
							await markCollectionStale(collection.slug);
						} catch (updateError) {
							result.errors.push({
								collection: collection.slug,
								id: row.id,
								error: updateError instanceof Error ? updateError.message : "Update failed",
							});
						}
					}
				}
			} catch (queryError) {
				result.errors.push({
					collection: collection.slug,
					id: "*",
					error: queryError instanceof Error ? queryError.message : "Query failed for collection",
				});
			}
		}
	} finally {
		for (const collectionSlug of staleMarkFailedCollections) {
			if (staleMarkedCollections.has(collectionSlug)) continue;
			const marked = await markUsageCollectionStale(db, collectionSlug, "CONTENT_USAGE_STALE");
			if (marked) staleMarkedCollections.add(collectionSlug);
		}
	}

	return result;
}

// Split exports can reference a later attachment from any earlier entry.
// Page through just the fields that may contain URLs, including ungranted rows.
async function* rewriteCandidates(
	db: EmDashHandlers["db"],
	table: string,
	columns: string[],
	ids?: string[],
) {
	const projection = sql.join(columns.map((column) => sql.ref(column)));
	const batches = ids ? chunks(ids, SQL_BATCH_SIZE) : [undefined];
	for (const batch of batches) {
		if (batch && batch.length === 0) continue;
		let cursor: string | undefined;
		while (true) {
			const page = await sql<{ id: string; version: number; [key: string]: unknown }>`
				SELECT id, version, ${projection} FROM ${sql.ref(table)}
				WHERE deleted_at IS NULL
				${batch ? sql`AND id IN (${sql.join(batch)})` : sql``}
				${cursor === undefined ? sql`` : sql`AND id > ${cursor}`}
				ORDER BY id LIMIT ${SQL_BATCH_SIZE}
			`.execute(db);
			yield* page.rows;
			if (page.rows.length < SQL_BATCH_SIZE) break;
			cursor = page.rows.at(-1)!.id;
		}
	}
}

function hasThirdPartyProvider(value: unknown): boolean {
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return false;
		}
	}
	if (!value || typeof value !== "object" || !("provider" in value)) return false;
	const provider = value.provider;
	return (
		typeof provider === "string" &&
		provider !== "" &&
		!["local", "external", "external-url"].includes(provider)
	);
}

function withEntryMetadata(media: MediaValue, value: unknown): MediaValue {
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return media;
		}
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) return media;
	const alt = "alt" in value && typeof value.alt === "string" ? value.alt : undefined;
	const caption = getMediaCaption({
		caption: "caption" in value ? value.caption : undefined,
		meta: "meta" in value ? value.meta : undefined,
	});
	const updated: MediaValue = {
		...value,
		...media,
	};
	if (typeof updated.filename !== "string" || !updated.filename) delete updated.filename;
	delete updated.src;
	delete updated.previewUrl;
	if (alt === undefined) delete updated.alt;
	else updated.alt = alt;
	if (caption === undefined) delete updated.caption;
	else updated.caption = caption;
	return updated;
}

async function loadImportedMedia(
	db: NonNullable<EmDashHandlers["db"]>,
	urlMap: Record<string, string>,
): Promise<ReadonlyMap<string, MediaValue>> {
	const storageKeys = [
		...new Set(
			Object.values(urlMap)
				.filter((url) => url.startsWith(INTERNAL_MEDIA_PREFIX))
				.map((url) => url.slice(INTERNAL_MEDIA_PREFIX.length)),
		),
	];
	const byUrl = new Map<string, MediaValue>();
	for (const batch of chunks(storageKeys, SQL_BATCH_SIZE)) {
		const rows = await db
			.selectFrom("media")
			.select(["id", "mime_type", "width", "height", "blurhash", "dominant_color", "storage_key"])
			.where("storage_key", "in", batch)
			.where("status", "=", "ready")
			.execute();
		for (const row of rows) {
			const value: MediaValue = {
				provider: "local",
				id: row.id,
				mimeType: row.mime_type,
				width: row.width ?? undefined,
				height: row.height ?? undefined,
				blurhash: row.blurhash ?? undefined,
				dominantColor: row.dominant_color ?? undefined,
				meta: { storageKey: row.storage_key, preserveDescriptions: true },
			};
			byUrl.set(`${INTERNAL_MEDIA_PREFIX}${row.storage_key}`, value);
		}
	}
	return byUrl;
}
