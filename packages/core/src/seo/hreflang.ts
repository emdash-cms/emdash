/**
 * hreflang alternate resolution for translated content (#1690).
 *
 * Mirrors the sitemap route's semantics so the render path and the
 * sitemap always agree:
 *
 * - Alternates are emitted per published locale variant of a
 *   translation group, including a self-referencing entry (Google
 *   recommends the page annotate itself).
 * - `x-default` points at the default-locale variant, falling back to
 *   the first routable variant when the default locale has no
 *   translation.
 * - Variants whose locale isn't in the configured `i18n.locales` list
 *   are dropped: linking to a route the site can't serve is worse than
 *   no link at all.
 * - Variants flagged `noindex` in the SEO panel are excluded — the
 *   sitemap doesn't list them, and pointing search engines at a page
 *   that asks not to be indexed is a contradictory signal. When the
 *   entry itself is noindex the result is empty: a page opting out of
 *   indexing shouldn't announce an hreflang set at all.
 * - When i18n is disabled (or no absolute site URL can be resolved,
 *   which hreflang requires) the result is empty and no queries run.
 */

import type { Kysely } from "kysely";

import { withBasePath } from "../api/public-url.js";
import { ContentRepository } from "../database/repositories/content.js";
import type { Database } from "../database/types.js";
import { getI18nConfig, isI18nEnabled } from "../i18n/config.js";
import { requestCached } from "../request-cache.js";
import { getCollectionInfoWithDb } from "../schema/query.js";
import { getSiteSettingsWithDb } from "../settings/index.js";
import { canonicalUrlsMatch, resolveExplicitCanonicalUrl } from "./canonical.js";
import { resolveEntryPublicUrl } from "./public-url.js";

const ABSOLUTE_URL_RE = /^https?:\/\//i;

interface VariantSeoHints {
	noindexIds: Set<string>;
	canonicals: Map<string, string>;
}

/**
 * Fetch `noindex` and canonical overrides for a translation group in one query.
 * Entries without an `_emdash_seo` row are indexable and self-canonical by
 * default (same as the sitemap). The id list is bounded by the number of
 * configured locales, so no chunking is needed.
 */
async function findVariantSeoHints(
	db: Kysely<Database>,
	collection: string,
	ids: string[],
): Promise<VariantSeoHints> {
	const noindexIds = new Set<string>();
	const canonicals = new Map<string, string>();
	if (ids.length === 0) return { noindexIds, canonicals };
	const rows = await db
		.selectFrom("_emdash_seo")
		.select(["content_id", "seo_no_index", "seo_canonical"])
		.where("collection", "=", collection)
		.where("content_id", "in", ids)
		.execute();
	for (const row of rows) {
		if (row.seo_no_index === 1) noindexIds.add(row.content_id);
		if (typeof row.seo_canonical === "string" && row.seo_canonical.trim()) {
			canonicals.set(row.content_id, row.seo_canonical.trim());
		}
	}
	return { noindexIds, canonicals };
}

/** A single alternate link, ready to render as `<link rel="alternate">`. */
export interface HreflangAlternate {
	/** Locale code, or `"x-default"` for the default variant */
	hreflang: string;
	/** Absolute URL of the variant */
	href: string;
}

export interface HreflangOptions {
	/**
	 * Absolute site origin (e.g. `https://example.com`) used to build
	 * the alternate URLs. Astro's `base` is appended unless the URL
	 * already ends with it. Falls back to the site settings URL; when
	 * neither is available the result is empty, since hreflang
	 * requires fully-qualified URLs.
	 */
	siteUrl?: string;
	/** Astro's route trailing-slash policy. */
	trailingSlash?: "always" | "never" | "ignore";
}

/**
 * Resolve hreflang alternates for a content entry.
 *
 * @example
 * ```astro
 * ---
 * import { getHreflangAlternates } from "emdash";
 *
 * const alternates = await getHreflangAlternates("posts", entry.data.id, {
 *   siteUrl: Astro.url.origin,
 * });
 * ---
 * <head>
 *   {alternates.map((a) => <link rel="alternate" hreflang={a.hreflang} href={a.href} />)}
 * </head>
 * ```
 */
export async function getHreflangAlternates(
	collection: string,
	entryId: string,
	options: HreflangOptions = {},
): Promise<HreflangAlternate[]> {
	if (!isI18nEnabled()) return [];
	const key = `hreflang:${collection}:${entryId}:${options.siteUrl ?? ""}:${options.trailingSlash ?? "ignore"}`;
	return requestCached(key, async () => {
		const { getDb } = await import("../loader.js");
		const db = await getDb();
		return getHreflangAlternatesWithDb(db, collection, entryId, options);
	});
}

/**
 * Resolve hreflang alternates with an explicit db handle.
 *
 * @internal Use `getHreflangAlternates()` in templates. This variant is
 * for routes/components that already have a database handle.
 */
export async function getHreflangAlternatesWithDb(
	db: Kysely<Database>,
	collection: string,
	entryId: string,
	options: HreflangOptions = {},
): Promise<HreflangAlternate[]> {
	if (!isI18nEnabled()) return [];

	let siteUrl = options.siteUrl;
	if (!siteUrl) {
		const settings = await getSiteSettingsWithDb(db);
		siteUrl = settings.url;
	}
	// hreflang requires fully-qualified URLs; a relative site URL would
	// produce invalid output (and EmDashHead's isSafeHref would drop it).
	if (!siteUrl || !ABSOLUTE_URL_RE.test(siteUrl) || !URL.canParse(siteUrl)) return [];

	const repo = new ContentRepository(db);
	const item = await repo.findByIdOrSlug(collection, entryId);
	if (!item) return [];

	// Legacy rows imported before i18n may have no translation_group;
	// treat them as a single-variant group.
	const group = item.translationGroup || item.id;
	let variants = await repo.findTranslations(collection, group);
	if (variants.length === 0) variants = [item];

	let published = variants.filter((v) => v.status === "published");
	if (published.length === 0) return [];

	// Exclude noindex variants and variants whose canonical override points to
	// another URL, matching the sitemap's `_emdash_seo` filter so head and
	// sitemap agree on which variants are discoverable. When the requested entry
	// itself is noindex or non-canonical, emit nothing: a page opting out of
	// indexing shouldn't announce an hreflang set.
	const { noindexIds, canonicals } = await findVariantSeoHints(
		db,
		collection,
		published.map((v) => v.id),
	);
	if (noindexIds.has(item.id)) return [];
	published = published.filter((v) => !noindexIds.has(v.id));

	const info = await getCollectionInfoWithDb(db, collection);
	const urlPattern = info?.urlPattern ?? null;

	const resolved: Array<{ id: string; locale: string; href: string }> = [];
	const routable = info?.routable ?? true;
	const basePath = import.meta.env.BASE_URL;
	const publicSiteUrl = withBasePath(siteUrl, basePath);
	for (const variant of published) {
		const locale = variant.locale || "en";
		const href = await resolveEntryPublicUrl({
			collection,
			id: variant.id,
			slug: variant.slug || variant.id,
			status: variant.status,
			publishedAt: variant.publishedAt,
			locale,
			urlPattern,
			routable,
			siteUrl,
			basePath,
			trailingSlash: options.trailingSlash,
		});
		if (href === null) continue;
		const canonicalOverride = canonicals.get(variant.id);
		if (canonicalOverride) {
			const resolvedOverride = resolveExplicitCanonicalUrl(canonicalOverride, publicSiteUrl);
			if (
				resolvedOverride &&
				!canonicalUrlsMatch(resolvedOverride, href, { trailingSlash: options.trailingSlash })
			) {
				if (variant.id === item.id) return [];
				continue;
			}
		}
		resolved.push({ id: variant.id, locale, href });
	}
	if (resolved.length === 0) return [];

	resolved.sort((a, b) => a.locale.localeCompare(b.locale));
	const alternates: HreflangAlternate[] = resolved.map((r) => ({
		hreflang: r.locale,
		href: r.href,
	}));

	// x-default: default-locale variant, else the first routable one.
	// Same fallback the sitemap route uses.
	const defaultLocale = getI18nConfig()?.defaultLocale;
	const xDefault = resolved.find((r) => r.locale === defaultLocale) ?? resolved[0];
	if (xDefault) {
		alternates.push({ hreflang: "x-default", href: xDefault.href });
	}

	return alternates;
}
