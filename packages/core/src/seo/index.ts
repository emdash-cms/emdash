/**
 * SEO Helpers
 *
 * Public API functions for generating SEO meta tags in Astro templates.
 *
 * @example
 * ```astro
 * ---
 * import { getEmDashEntry } from "emdash";
 * import { getSeoMeta } from "emdash/seo";
 *
 * const post = await getEmDashEntry("posts", Astro.params.slug);
 * const meta = await getSeoMeta(post, {
 *   siteTitle: "My Blog",
 *   siteUrl: Astro.url.origin,
 * });
 * ---
 * <html>
 *   <head>
 *     <title>{meta.title}</title>
 *     <meta name="description" content={meta.description} />
 *     <meta property="og:title" content={meta.ogTitle} />
 *     <meta property="og:description" content={meta.ogDescription} />
 *     {meta.ogImage && <meta property="og:image" content={meta.ogImage} />}
 *     <link rel="canonical" href={meta.canonical} />
 *     {meta.robots && <meta name="robots" content={meta.robots} />}
 *   </head>
 * </html>
 * ```
 */

import { getBasePath, withBasePath } from "../api/public-url.js";
import type { ContentSeo } from "../database/repositories/types.js";
import { resolveExplicitCanonicalUrl } from "./canonical.js";
import { resolveSeoCanonicalUrl, resolveValidSeoImageUrl } from "./media-url.js";
import { getEntryTitleField } from "./title-field.js";

export { getHreflangAlternates, getHreflangAlternatesWithDb } from "./hreflang.js";
export type { HreflangAlternate, HreflangOptions } from "./hreflang.js";
export { resolveEntryPublicUrl } from "./public-url.js";
export type { ResolveEntryPublicUrlInput } from "./public-url.js";
export {
	normalizeCanonicalPath,
	normalizeCanonicalUrl,
	buildRequestCanonicalUrl,
	resolveExplicitCanonicalUrl,
	canonicalUrlsMatch,
	resolvePageCanonicalUrl,
} from "./canonical.js";
export type { NormalizeCanonicalUrlOptions } from "./canonical.js";

const LEADING_SLASHES_RE = /^\/+/;

/**
 * Content input for SEO functions.
 * Accepts both ContentEntry<T> (from query functions) and ContentItem (internal).
 */
export interface SeoContentInput<T = Record<string, unknown>> {
	/** Content data object */
	data: T & {
		title?: unknown;
		excerpt?: unknown;
		seo?: ContentSeo;
	};
	/** SEO metadata (legacy location, prefer data.seo) */
	seo?: ContentSeo;
}

/** Resolved SEO meta tags ready for use in templates */
export interface SeoMeta {
	/** Full <title> tag content (e.g., "Post Title | Site Name") */
	title: string;
	/** Meta description */
	description: string | null;
	/** OG title (same as title by default) */
	ogTitle: string;
	/** OG description */
	ogDescription: string | null;
	/** OG image URL (absolute) */
	ogImage: string | null;
	/** Canonical URL */
	canonical: string | null;
	/** Robots directive (e.g., "noindex, nofollow") or null if default */
	robots: string | null;
}

/** Options for generating SEO meta from a content item */
export interface SeoMetaOptions {
	/** Site title for the suffix (e.g., "My Blog") */
	siteTitle?: string;
	/** Site URL origin for building absolute URLs (e.g., "https://example.com") */
	siteUrl?: string;
	/** Title separator between page title and site title */
	titleSeparator?: string;
	/** Path to this content (e.g., "/posts/my-post") for canonical fallback */
	path?: string;
	/** Default OG image URL if content has none */
	defaultOgImage?: string;
	/**
	 * Default page title used when the SEO panel has none. Ranks above the
	 * entry-title fallback, so computed titles (e.g. `` `${title} (cover of
	 * ${artist})` ``) apply while an editor-set SEO title still wins.
	 */
	defaultTitle?: string;
	/**
	 * Default description used when the SEO panel has none. Ranks above the
	 * `data.excerpt` fallback; an editor-set SEO description still wins.
	 */
	defaultDescription?: string;
}

/**
 * Generate resolved SEO meta tags from a content item.
 *
 * Uses the content item's SEO fields, falling back to content data. The
 * title falls back to the collection's `titleField` (on an entry from
 * `getEmDashEntry()` or `resolveEmDashPath()`), then `data.title`; the
 * description to `data.excerpt`.
 *
 * @param content - The content item (from getEmDashEntry, etc.)
 * @param options - Configuration for title construction, canonical URLs, etc.
 * @returns Resolved meta tags ready for template use
 */
export function getSeoMeta<T>(content: SeoContentInput<T>, options: SeoMetaOptions = {}): SeoMeta {
	const { siteTitle, siteUrl, path, defaultOgImage, defaultTitle, defaultDescription } = options;
	const separator = options.titleSeparator || " | ";
	// SEO can be in content.seo (ContentItem) or content.data.seo (ContentEntry)
	const seo = content.seo ??
		content.data.seo ?? {
			title: null,
			description: null,
			image: null,
			canonical: null,
			noIndex: false,
		};

	// Title: SEO panel title > caller default > collection's title field > content title
	const titleField = getEntryTitleField(content.data);
	const fieldTitle: unknown = titleField ? Reflect.get(content.data, titleField) : undefined;
	const pageTitle =
		seo.title ||
		defaultTitle ||
		(typeof fieldTitle === "string" ? fieldTitle : null) ||
		(typeof content.data.title === "string" ? content.data.title : null) ||
		"";

	const fullTitle = siteTitle && pageTitle ? `${pageTitle}${separator}${siteTitle}` : pageTitle;

	// Description: SEO panel description > caller default > excerpt
	const description =
		seo.description ||
		defaultDescription ||
		(typeof content.data.excerpt === "string" ? content.data.excerpt : null) ||
		null;

	// OG image: SEO image > default
	const ogImage = resolveValidSeoImageUrl(seo.image, siteUrl) ?? defaultOgImage ?? null;

	let canonical: string | null = null;
	if (seo.canonical) {
		canonical =
			resolveExplicitCanonicalUrl(seo.canonical, siteUrl) ??
			(resolveSeoCanonicalUrl(seo.canonical, siteUrl) || null);
	}
	if (!canonical && siteUrl && path) {
		const safePath = `/${path.replace(LEADING_SLASHES_RE, "")}`;
		canonical = resolveExplicitCanonicalUrl(
			safePath,
			URL.canParse(siteUrl) ? withBasePath(siteUrl, getBasePath()) : siteUrl,
		);
	}

	// Robots
	const robots = seo.noIndex ? "noindex, nofollow" : null;

	return {
		title: fullTitle,
		description,
		ogTitle: pageTitle || fullTitle,
		ogDescription: description,
		ogImage,
		canonical,
		robots,
	};
}

/**
 * Extract SEO data from a content item.
 *
 * Convenience accessor for the raw SEO fields without template resolution.
 *
 * @param content - The content item
 * @returns The content's SEO fields
 */
export function getContentSeo<T>(content: SeoContentInput<T>): ContentSeo | undefined {
	return content.seo ?? content.data.seo;
}
