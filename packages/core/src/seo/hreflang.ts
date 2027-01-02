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
import { resolveLocalizedContentRoutePath } from "../i18n/resolve.js";
import { requestCached } from "../request-cache.js";
import { getSiteSettingsWithDb } from "../settings/index.js";

const ABSOLUTE_URL_RE = /^https?:\/\//i;

async function getHreflangMetadata(db: Kysely<Database>, collection: string, ids: string[]) {
	// Anchor both joins on the requested slug so a missing pattern row cannot hide noindex flags.
	const rows = await db
		.selectFrom(db.selectNoFrom((eb) => eb.val(collection).as("slug")).as("requested"))
		.leftJoin("_emdash_collections as c", "c.slug", "requested.slug")
		.leftJoin("_emdash_seo as seo", (join) =>
			join
				.onRef("seo.collection", "=", "requested.slug")
				.on("seo.content_id", "in", ids)
				.on("seo.seo_no_index", "=", 1),
		)
		.select(["c.url_pattern", "seo.content_id"])
		.execute();
	const noindexIds = new Set<string>();
	for (const row of rows) {
		if (row.content_id !== null) noindexIds.add(row.content_id);
	}
	return { urlPattern: rows[0]?.url_pattern ?? null, noindexIds };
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
	siteUrl = withBasePath(siteUrl, import.meta.env.BASE_URL);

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

	// Exclude noindex variants, matching the sitemap's `_emdash_seo`
	// filter so head and sitemap agree on which variants are
	// discoverable. When the requested entry itself is noindex, emit
	// nothing: a page opting out of indexing shouldn't announce an
	// hreflang set.
	const { urlPattern, noindexIds } = await getHreflangMetadata(
		db,
		collection,
		published.map((v) => v.id),
	);
	if (noindexIds.has(item.id)) return [];
	published = published.filter((v) => !noindexIds.has(v.id));

	const resolved: Array<{ locale: string; href: string }> = [];
	for (const variant of published) {
		const locale = variant.locale || "en";
		const path = await resolveLocalizedContentRoutePath({
			pattern: urlPattern,
			collection,
			slug: variant.slug || variant.id,
			id: variant.id,
			date: variant.publishedAt,
			locale,
			trailingSlash: options.trailingSlash,
		});
		if (path === null) continue;
		resolved.push({ locale, href: `${siteUrl}${path}` });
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
