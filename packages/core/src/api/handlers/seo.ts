/**
 * SEO Handlers
 *
 * Business logic for sitemap generation and robots.txt.
 */

import { sql, type Kysely } from "kysely";

import { isPostgres } from "../../database/dialect-helpers.js";
import type { Database } from "../../database/types.js";
import { validateIdentifier } from "../../database/validate.js";
import { localizePath } from "../../i18n/resolve.js";
import { canonicalUrlsMatch, resolveExplicitCanonicalUrl } from "../../seo/canonical.js";
import { resolveValidSeoImageUrl } from "../../seo/media-url.js";
import { resolveEntryPublicUrl } from "../../seo/public-url.js";
import type { ApiResult } from "../types.js";

/** Content data for a child sitemap or one of its translation alternates. */
export interface SitemapContentEntry {
	/** Content ID (ULID) */
	id: string;
	/** Content slug, or null when the entry has no slug */
	slug: string | null;
	/** ISO date of last modification */
	updatedAt: string;
	/**
	 * ISO publish date, or null when never published. Used to resolve
	 * date tokens (`{year}`/`{month}`/`{day}`) in the collection's
	 * `url_pattern` — the published date keeps permalinks stable across
	 * later edits (unlike `updatedAt`).
	 */
	publishedAt: string | null;
	/**
	 * Locale of this row (e.g. `"en"`, `"fr"`). Always present — rows in
	 * pre-i18n databases are backfilled to the configured `defaultLocale`.
	 */
	locale: string;
	/**
	 * `translation_group` ULID shared across all locale variants of the
	 * same content. Used by the sitemap route to emit `hreflang`
	 * alternates between siblings.
	 */
	translationGroup: string | null;
	/**
	 * Stored SEO image reference, or the absolute, validated image URL when
	 * resolving sitemap URLs. Null for omitted images.
	 */
	image: string | null;
	/**
	 * Stored SEO canonical override (`_emdash_seo.seo_canonical`), or null when
	 * unset. Entries whose canonical points at another URL are excluded from
	 * the sitemap so the site never submits a non-canonical URL.
	 */
	canonical?: string | null;
	/** Public URL when the caller requested canonical filtering. */
	url?: string;
}

/** Per-collection sitemap data with entries and URL pattern */
export interface SitemapCollectionData {
	/** Collection slug (e.g., "post", "page") */
	collection: string;
	/** URL pattern with {slug} placeholder, or null for default /{collection}/{slug} */
	urlPattern: string | null;
	/** Entries on the requested page */
	entries: SitemapContentEntry[];
	/**
	 * Indexable translations of `entries` that sit on other pages. They are
	 * not listed themselves but are needed for `hreflang` alternates.
	 */
	translations: SitemapContentEntry[];
}

export interface SitemapDataResponse {
	collections: SitemapCollectionData[];
}

/** One child sitemap in the sitemap index */
export interface SitemapIndexEntry {
	collection: string;
	/** 1-based page number */
	page: number;
	/** Most recent content or SEO update across the page's entries */
	lastmod: string;
}

/**
 * Entries per child sitemap. Collections with more indexable entries continue
 * at `/sitemap-{collection}-2.xml`, `-3.xml`, and so on.
 */
export const SITEMAP_PAGE_SIZE = 2000;

// Allow for up to six JSON bytes per input byte plus column names and metadata.
const batchBytes = 6_000_000;
function sitemapCanonical(db: Kysely<Database>) {
	// Fragments never affect eligibility and need not consume the result batch budget.
	return isPostgres(db)
		? sql`split_part(s.seo_canonical, '#', 1)`
		: sql`CASE WHEN instr(s.seo_canonical, '#') > 0 THEN substr(s.seo_canonical, 1, instr(s.seo_canonical, '#') - 1) ELSE s.seo_canonical END`;
}

function byteLength(db: Kysely<Database>) {
	return (field: string | ReturnType<typeof sitemapCanonical>) => {
		const value = typeof field === "string" ? sql.ref(field) : field;
		return isPostgres(db)
			? sql`COALESCE(octet_length(${value}), 0)`
			: sql`COALESCE(length(CAST(${value} AS BLOB)), 0)`;
	};
}

/** Matches a trailing timezone designator (`Z` or `±HH`, `±HHMM`, `±HH:MM`). */
const TZ_SUFFIX_RE = /([zZ]|[+-]\d{2}(:?\d{2})?)$/;
/** Matches a time followed by an hour-only offset (`±HH`), which `Date.parse` rejects. */
const HOUR_ONLY_OFFSET_RE = /(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?[+-]\d{2})$/;

/**
 * Normalize a stored timestamp to W3C Datetime (ISO 8601) for sitemaps.
 *
 * `updated_at` is not guaranteed to be ISO: the column default is
 * `datetime('now')` on SQLite, which stores `YYYY-MM-DD HH:MM:SS`, and
 * `CURRENT_TIMESTAMP` on Postgres, which stores microseconds and an
 * hour-only offset, such as `2024-01-01 10:00:00.123456+00` (and imported
 * content can carry other shapes). The sitemap `<lastmod>` field requires
 * W3C Datetime, and Google Search Console rejects the space-separated form
 * as "Invalid date". Normalize defensively, assuming UTC when no offset is
 * present (matches SQLite's `datetime('now')`). Valid date strings are
 * normalized to UTC ISO 8601; unparseable values are returned as-is.
 */
function toW3CDate(value: string): string {
	if (!value) return value;
	let normalized = value.trim();
	if (normalized.includes(" ") && !normalized.includes("T")) {
		normalized = normalized.replace(" ", "T");
	}
	if (!TZ_SUFFIX_RE.test(normalized)) {
		normalized += "Z";
	} else {
		normalized = normalized.replace(HOUR_ONLY_OFFSET_RE, "$1:00");
	}
	const parsed = Date.parse(normalized);
	return Number.isNaN(parsed) ? value : new Date(parsed).toISOString();
}

function latestModification(contentUpdatedAt: string, seoUpdatedAt: string | null): string {
	const content = toW3CDate(contentUpdatedAt);
	const seo = seoUpdatedAt ? toW3CDate(seoUpdatedAt) : null;
	return seo && Date.parse(seo) > Date.parse(content) ? seo : content;
}

interface SitemapCollectionRow {
	slug: string;
	url_pattern: string | null;
}

/** Routable, SEO-enabled collections with a valid slug (optionally one collection). */
async function getSitemapCollections(
	db: Kysely<Database>,
	collectionSlug?: string,
): Promise<SitemapCollectionRow[]> {
	let query = db
		.selectFrom("_emdash_collections")
		.select(["slug", "url_pattern"])
		.where("has_seo", "=", 1)
		.where("routable", "=", 1);

	if (collectionSlug) {
		query = query.where("slug", "=", collectionSlug);
	}

	const collections = await query.execute();
	return collections.filter((col) => {
		// Should always pass (slugs are validated on creation), but guards the
		// table-name identifier against corrupted DB data.
		try {
			validateIdentifier(col.slug, "collection slug");
			return true;
		} catch {
			console.warn(`[SITEMAP] Skipping collection with invalid slug: ${col.slug}`);
			return false;
		}
	});
}

/**
 * Published, non-deleted rows with a slug that are not marked noindex.
 * Content without an SEO row is indexable by default.
 */
function indexableRows(collection: string, db: Kysely<Database>) {
	// SQL TRIM defaults to ASCII space; match the URL resolver's String.trim().
	const whitespace =
		" \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
	const slug = isPostgres(db)
		? sql`btrim(c.slug, ${whitespace})`
		: sql`trim(c.slug, ${whitespace})`;
	return sql`
		FROM ${sql.ref(`ec_${collection}`)} c
		LEFT JOIN _emdash_seo s
			ON s.collection = ${collection}
			AND s.content_id = c.id
		WHERE c.status = 'published'
		AND c.deleted_at IS NULL
		AND c.slug IS NOT NULL
		AND ${slug} <> ''
		AND (s.seo_no_index IS NULL OR s.seo_no_index = 0)
	`;
}

function sitemapImageUrl(value: string | null, siteUrl: string): string | null {
	// Keep optional image locations within the sitemap protocol's URL length limit.
	if (!value || value.length >= 2048) return null;
	const image = resolveValidSeoImageUrl(value, siteUrl);
	if (!image || !URL.canParse(image, siteUrl)) return null;
	const url = new URL(image, siteUrl);
	if (url.username || url.password || url.href.length >= 2048) return null;
	return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
}

interface SitemapUrlOptions {
	siteUrl: string;
	basePath?: string;
	trailingSlash?: "always" | "never" | "ignore";
}

type SitemapUrlEntry = Pick<
	SitemapContentEntry,
	"id" | "slug" | "publishedAt" | "locale" | "canonical"
>;

async function resolveSitemapUrl(
	entry: SitemapUrlEntry,
	collection: string,
	urlPattern: string | null,
	options: SitemapUrlOptions,
): Promise<string | null> {
	const absolute = await resolveEntryPublicUrl({
		...options,
		collection,
		urlPattern,
		id: entry.id,
		slug: entry.slug,
		publishedAt: entry.publishedAt,
		locale: entry.locale,
		status: "published",
		routable: true,
	});
	if (!absolute || !entry.canonical) return absolute;
	const override = resolveExplicitCanonicalUrl(entry.canonical, options.siteUrl);
	return !override || canonicalUrlsMatch(override, absolute, options) ? absolute : null;
}

/**
 * List the child sitemaps for the sitemap index: one per page of each
 * SEO-enabled collection that has indexable content, with the page's latest
 * update as `lastmod`.
 */
export async function handleSitemapIndexData(
	db: Kysely<Database>,
	pageSize = SITEMAP_PAGE_SIZE,
	options?: SitemapUrlOptions,
): Promise<ApiResult<{ sitemaps: SitemapIndexEntry[] }>> {
	try {
		const collections = await getSitemapCollections(db);
		const bytes = byteLength(db);
		const canonical = sitemapCanonical(db);
		const sitemaps: SitemapIndexEntry[] = [];

		for (const col of collections) {
			// A missing or broken table skips that collection instead of failing
			// the whole index.
			try {
				// Number shards before filtering. Collapse ordinary rows per locale, but
				// keep overrides separate so no JSON aggregate can exceed D1's row limit.
				const pages = new Map<number, string>();
				let afterId: string | undefined;
				while (true) {
					const { rows } = await sql<
						Omit<SitemapUrlEntry, "id"> & {
							id: string | null;
							cursor_id: string;
							page: number | string;
							lastmod: string;
							seo_lastmod: string | null;
							total: number | string;
						}
					>`
						WITH numbered AS (
							SELECT (ROW_NUMBER() OVER (ORDER BY c.id) - 1) / CAST(${pageSize} AS INTEGER) AS page,
								c.id AS entry_id, c.locale, c.updated_at, s.updated_at AS seo_updated_at,
								CASE WHEN ${options ? sql`NULLIF(s.seo_canonical, '') IS NOT NULL` : sql`FALSE`} THEN c.id END AS id,
								${bytes(canonical)} + ${bytes("c.slug")} + ${bytes("c.published_at")} AS payload
							${indexableRows(col.slug, db)}
						), summaries AS (
							SELECT page, locale, id, MAX(entry_id) AS cursor_id, MAX(updated_at) AS lastmod, MAX(seo_updated_at) AS seo_lastmod,
								CASE WHEN id IS NULL THEN 0 ELSE MAX(payload) END AS payload
							FROM numbered GROUP BY page, locale, id
						), measured AS (
							SELECT summaries.*, 256 + payload + ${bytes("id")} + ${bytes("locale")} + ${bytes("lastmod")} + ${bytes("seo_lastmod")} AS row_bytes
							FROM summaries
						), candidates AS (
							SELECT measured.*, COUNT(*) OVER () AS total FROM measured
							WHERE row_bytes <= ${batchBytes}
							${afterId === undefined ? sql`` : sql`AND cursor_id > ${afterId}`}
							ORDER BY cursor_id LIMIT ${Math.ceil(batchBytes / 256)}
						), sized AS (
							SELECT candidates.*, SUM(row_bytes) OVER (ORDER BY cursor_id) AS cumulative
							FROM candidates
						)
						SELECT b.page, b.locale, b.id, b.cursor_id, b.lastmod, b.seo_lastmod, b.total,
							c.slug, c.published_at AS "publishedAt", ${canonical} AS canonical
						FROM sized b
						LEFT JOIN ${sql.ref(`ec_${col.slug}`)} c ON b.id = c.id
						LEFT JOIN _emdash_seo s ON s.collection = ${col.slug} AND b.id = s.content_id
						WHERE b.cumulative <= ${batchBytes}
						ORDER BY b.cursor_id
					`.execute(db);
					for (const row of rows) {
						if (options) {
							const url =
								row.id === null
									? await localizePath("/", row.locale)
									: await resolveSitemapUrl(
											{ ...row, id: row.id },
											col.slug,
											col.url_pattern,
											options,
										);
							if (url === null) continue;
						}
						const page = Number(row.page) + 1;
						const stamp = latestModification(row.lastmod, row.seo_lastmod);
						const previous = pages.get(page);
						if (!previous || Date.parse(stamp) > Date.parse(previous)) pages.set(page, stamp);
					}
					if (!rows[0] || rows.length >= Number(rows[0].total)) break;
					afterId = rows.at(-1)!.cursor_id;
				}
				for (const [page, lastmod] of pages) sitemaps.push({ collection: col.slug, page, lastmod });
			} catch (err) {
				console.warn(`[SITEMAP] Failed to query collection "${col.slug}":`, err);
			}
		}

		return { success: true, data: { sitemaps } };
	} catch (error) {
		console.error("[SITEMAP_ERROR]", error);
		return {
			success: false,
			error: { code: "SITEMAP_ERROR", message: "Failed to generate sitemap index" },
		};
	}
}

/**
 * Collect one page of published, indexable content per SEO-enabled
 * collection for sitemap generation, ordered by ID so editing an entry does
 * not move it to another page.
 *
 * With URL options, resolve and filter each batch before retaining entries so
 * long canonical overrides do not accumulate in the Worker.
 */
export async function handleSitemapData(
	db: Kysely<Database>,
	/** When set, only return data for this collection. */
	collectionSlug?: string,
	options: { page?: number; pageSize?: number; urls?: SitemapUrlOptions } = {},
): Promise<ApiResult<SitemapDataResponse>> {
	const page = options.page ?? 1;
	const pageSize = options.pageSize ?? SITEMAP_PAGE_SIZE;
	try {
		const collections = await getSitemapCollections(db, collectionSlug);
		const result: SitemapCollectionData[] = [];

		for (const col of collections) {
			// A missing or broken table skips that collection instead of failing
			// the whole sitemap.
			try {
				const from = indexableRows(col.slug, db);
				const bytes = byteLength(db);
				const canonical = sitemapCanonical(db);
				// SQLite can truncate text at NUL before the URL validator sees it.
				const noNul = isPostgres(db) ? sql`` : sql`AND instr(s.seo_image, char(0)) = 0`;
				const usableImage = sql`${options.urls ? sql`c.id IN (SELECT id FROM page) AND` : sql``} ${bytes("s.seo_image")} < 3 * 2048 AND length(s.seo_image) < 2048 ${noNul}`;
				const entries: SitemapContentEntry[] = [];
				const translations: SitemapContentEntry[] = [];
				let afterId: string | undefined;
				while (true) {
					const { rows } = await sql<{
						total: number | string;
						slug: string | null;
						id: string;
						updated_at: string;
						published_at: string | null;
						locale: string;
						translation_group: string | null;
						seo_image: string | null;
						seo_canonical: string | null;
						seo_updated_at: string | null;
						on_page: number | string;
					}>`
					WITH page AS (
						SELECT c.id, c.translation_group
						${from}
						ORDER BY c.id
						LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
					), measured AS (
						SELECT c.id,
							CASE WHEN c.id IN (SELECT id FROM page) THEN 1 ELSE 0 END AS on_page,
							256 + ${bytes("c.id")} + ${bytes("c.slug")} + ${bytes("c.updated_at")} + ${bytes("c.published_at")}
							+ ${bytes("c.locale")} + ${bytes("c.translation_group")}
							+ CASE WHEN ${usableImage} THEN ${bytes("s.seo_image")} ELSE 0 END
							+ ${bytes(canonical)} + ${bytes("s.updated_at")} AS payload
						${from}
						AND (c.id IN (SELECT id FROM page) OR c.translation_group IN (SELECT translation_group FROM page))
					), candidates AS (
						SELECT * FROM measured WHERE payload <= ${batchBytes}
						${afterId === undefined ? sql`` : sql`AND id > ${afterId}`}
						ORDER BY id LIMIT ${Math.ceil(batchBytes / 256) + 1}
					), sized AS (
						SELECT id, COUNT(*) OVER () AS total, on_page, SUM(payload) OVER (ORDER BY id) AS cumulative FROM candidates
					)
					SELECT c.slug, c.id, c.updated_at, c.published_at, c.locale, c.translation_group,
						CASE WHEN ${usableImage} THEN s.seo_image END AS seo_image,
						${canonical} AS seo_canonical, s.updated_at AS seo_updated_at, b.total, b.on_page
					FROM sized b
					JOIN ${sql.ref(`ec_${col.slug}`)} c ON b.id = c.id
					LEFT JOIN _emdash_seo s ON s.collection = ${col.slug} AND b.id = s.content_id
					WHERE b.cumulative <= ${batchBytes}
					ORDER BY b.id
				`.execute(db);

					for (const row of rows) {
						const entry: SitemapContentEntry = {
							id: row.id,
							slug: row.slug,
							updatedAt: latestModification(row.updated_at, row.seo_updated_at),
							publishedAt: row.published_at ?? null,
							locale: row.locale,
							translationGroup: row.translation_group,
							image: row.seo_image ?? null,
							...(row.seo_canonical ? { canonical: row.seo_canonical } : {}),
						};
						if (options.urls) {
							const url = await resolveSitemapUrl(entry, col.slug, col.url_pattern, options.urls);
							if (!url) continue;
							entry.url = url;
							delete entry.canonical;
							entry.image = Number(row.on_page)
								? sitemapImageUrl(entry.image, options.urls.siteUrl)
								: null;
						}
						(Number(row.on_page) === 1 ? entries : translations).push(entry);
					}
					if (!rows[0] || rows.length >= Number(rows[0].total)) break;
					afterId = rows.at(-1)!.id;
				}

				if (entries.length === 0) continue;

				result.push({
					collection: col.slug,
					urlPattern: col.url_pattern,
					entries,
					translations,
				});
			} catch (err) {
				console.warn(`[SITEMAP] Failed to query collection "${col.slug}":`, err);
				continue;
			}
		}

		return { success: true, data: { collections: result } };
	} catch (error) {
		console.error("[SITEMAP_ERROR]", error);
		return {
			success: false,
			error: { code: "SITEMAP_ERROR", message: "Failed to generate sitemap data" },
		};
	}
}
