import { sql, type Kysely } from "kysely";
import { isValid } from "ulidx";

import { localMediaFileUrl } from "../../media/url.js";
import { invalidateCollectionCache } from "../../object-cache/index.js";
import { notifyRoom } from "../../rooms/notifications.js";
import { chunks, SQL_BATCH_SIZE } from "../../utils/chunks.js";
import type { Database } from "../types.js";
import type { ContentSeo, ContentSeoInput } from "./types.js";

/** Default SEO values for content without an explicit SEO row */
const SEO_DEFAULTS: ContentSeo = {
	title: null,
	description: null,
	image: null,
	canonical: null,
	noIndex: false,
};

/**
 * Returns true if the input has at least one explicitly-set SEO field.
 * Used to skip no-op upserts when callers pass `{ seo: {} }`.
 */
function hasAnyField(input: ContentSeoInput): boolean {
	return (
		input.title !== undefined ||
		input.description !== undefined ||
		input.image !== undefined ||
		input.canonical !== undefined ||
		input.noIndex !== undefined
	);
}

/**
 * Repository for SEO metadata stored in `_emdash_seo`.
 *
 * SEO data lives in a separate table keyed by (collection, content_id).
 * Only collections with `has_seo = 1` should use this — callers are
 * responsible for checking the flag before reading/writing.
 */
export class SeoRepository {
	constructor(private db: Kysely<Database>) {}

	/**
	 * Check whether a collection has SEO enabled (`has_seo = 1`).
	 * Returns `false` if the collection does not exist.
	 */
	async isEnabled(collection: string): Promise<boolean> {
		const row = await this.db
			.selectFrom("_emdash_collections")
			.select("has_seo")
			.where("slug", "=", collection)
			.executeTakeFirst();
		return row?.has_seo === 1;
	}

	/**
	 * Get SEO data for a content item. Returns null defaults if no row exists.
	 */
	async get(collection: string, contentId: string): Promise<ContentSeo> {
		const row = await this.db
			.selectFrom("_emdash_seo")
			.selectAll()
			.where("collection", "=", collection)
			.where("content_id", "=", contentId)
			.executeTakeFirst();

		if (!row) {
			return { ...SEO_DEFAULTS };
		}

		return {
			title: row.seo_title ?? null,
			description: row.seo_description ?? null,
			image: row.seo_image ?? null,
			canonical: row.seo_canonical ?? null,
			noIndex: row.seo_no_index === 1,
		};
	}

	/**
	 * Get SEO data for multiple content items.
	 * Returns a Map keyed by content_id. Items without SEO rows get defaults.
	 *
	 * Chunks the `content_id IN (…)` clause so the total bound-parameter count
	 * per statement (ids + the `collection = ?` filter) stays within Cloudflare
	 * D1's 100-variable limit regardless of how many content items are passed.
	 */
	async getMany(collection: string, contentIds: string[]): Promise<Map<string, ContentSeo>> {
		const result = new Map<string, ContentSeo>();

		if (contentIds.length === 0) return result;

		// Pre-fill with defaults so every input id has an entry even if no row exists.
		for (const id of contentIds) {
			result.set(id, { ...SEO_DEFAULTS });
		}

		const uniqueContentIds = [...new Set(contentIds)];
		for (const chunk of chunks(uniqueContentIds, SQL_BATCH_SIZE)) {
			const rows = await this.db
				.selectFrom("_emdash_seo")
				.selectAll()
				.where("collection", "=", collection)
				.where("content_id", "in", chunk)
				.execute();

			for (const row of rows) {
				result.set(row.content_id, {
					title: row.seo_title ?? null,
					description: row.seo_description ?? null,
					image: row.seo_image ?? null,
					canonical: row.seo_canonical ?? null,
					noIndex: row.seo_no_index === 1,
				});
			}
		}

		return result;
	}

	/**
	 * Upsert SEO data for a content item using INSERT ON CONFLICT DO UPDATE
	 * for atomicity. Preserves the modification date when SEO values are unchanged.
	 */
	async upsert(collection: string, contentId: string, input: ContentSeoInput): Promise<ContentSeo> {
		// Skip no-op: empty input (e.g., `{ seo: {} }` from form libs)
		if (!hasAnyField(input)) {
			return this.get(collection, contentId);
		}

		if (input.image && isValid(input.image)) {
			const media = await this.db
				.selectFrom("media")
				.select("storage_key")
				.where("id", "=", input.image)
				.where("status", "=", "ready")
				.executeTakeFirst();
			// Signed uploads change keys on confirmation; unknown ULIDs may be legacy storage keys.
			if (media) {
				input = { ...input, image: localMediaFileUrl(media.storage_key) };
			}
		}

		const now = new Date().toISOString();
		const changed = [
			input.title !== undefined && sql`_emdash_seo.seo_title IS DISTINCT FROM excluded.seo_title`,
			input.description !== undefined &&
				sql`_emdash_seo.seo_description IS DISTINCT FROM excluded.seo_description`,
			input.image !== undefined && sql`_emdash_seo.seo_image IS DISTINCT FROM excluded.seo_image`,
			input.canonical !== undefined &&
				sql`_emdash_seo.seo_canonical IS DISTINCT FROM excluded.seo_canonical`,
			input.noIndex !== undefined &&
				sql`_emdash_seo.seo_no_index IS DISTINCT FROM excluded.seo_no_index`,
		].filter((condition) => condition !== false);
		const hasNonDefaultValue =
			input.title != null ||
			input.description != null ||
			input.image != null ||
			input.canonical != null ||
			input.noIndex === true;
		const values = sql`
			${collection}, ${contentId},
			${input.title ?? null}, ${input.description ?? null},
			${input.image ?? null}, ${input.canonical ?? null},
			CAST(${input.noIndex ? 1 : 0} AS INTEGER),
			${now}, ${now}
		`;
		const source = hasNonDefaultValue
			? sql`VALUES (${values})`
			: sql`SELECT ${values} WHERE EXISTS (
				SELECT 1 FROM _emdash_seo
				WHERE collection = ${collection} AND content_id = ${contentId}
			)`;

		// Use INSERT ON CONFLICT for atomic upsert — avoids TOCTOU race
		// where two concurrent requests both see "no row" and both try INSERT.
		//
		// Only explicitly-provided fields overwrite existing values. The update
		// guard keeps unchanged form submissions from advancing sitemap dates.
		await sql`
			INSERT INTO _emdash_seo (
				collection, content_id,
				seo_title, seo_description, seo_image, seo_canonical, seo_no_index,
				created_at, updated_at
			) ${source}
			ON CONFLICT (collection, content_id) DO UPDATE SET
				seo_title = ${input.title !== undefined ? sql`${input.title}` : sql`_emdash_seo.seo_title`},
				seo_description = ${input.description !== undefined ? sql`${input.description}` : sql`_emdash_seo.seo_description`},
				seo_image = ${input.image !== undefined ? sql`${input.image}` : sql`_emdash_seo.seo_image`},
				seo_canonical = ${input.canonical !== undefined ? sql`${input.canonical}` : sql`_emdash_seo.seo_canonical`},
				seo_no_index = ${input.noIndex !== undefined ? sql`${input.noIndex ? 1 : 0}` : sql`_emdash_seo.seo_no_index`},
				updated_at = ${now}
			WHERE ${sql.join(changed, sql` OR `)}
		`.execute(this.db);

		invalidateCollectionCache(collection);
		notifyRoom({ collection, id: contentId }, ["seo"]);
		return this.get(collection, contentId);
	}

	/**
	 * Delete SEO data for a content item.
	 */
	async delete(collection: string, contentId: string): Promise<void> {
		await this.db
			.deleteFrom("_emdash_seo")
			.where("collection", "=", collection)
			.where("content_id", "=", contentId)
			.execute();
		invalidateCollectionCache(collection);
	}

	/**
	 * Copy SEO data from one content item to another.
	 * Used by duplicate. Clears canonical (it pointed to the original).
	 */
	async copyForDuplicate(collection: string, sourceId: string, targetId: string): Promise<void> {
		const source = await this.get(collection, sourceId);

		// Only write if there's actual SEO data worth copying
		if (
			source.title !== null ||
			source.description !== null ||
			source.image !== null ||
			source.noIndex
		) {
			await this.upsert(collection, targetId, {
				title: source.title,
				description: source.description,
				image: source.image,
				canonical: null, // Don't copy canonical — it pointed to the original
				noIndex: source.noIndex,
			});
		}
	}
}
