/**
 * Public page context builder
 *
 * Templates call this to describe the page being rendered.
 * The resulting context is passed to EmDashHead / EmDashBodyStart / EmDashBodyEnd.
 */

import type {
	BreadcrumbItem,
	BylineInfo,
	PublicBylineInput,
	PublicPageContext,
} from "../plugins/types.js";

function sanitizeBylineInfo(raw: Partial<BylineInfo>): Partial<BylineInfo> {
	const clean: Partial<BylineInfo> = {};
	if (raw.id !== undefined) clean.id = raw.id;
	if (raw.slug !== undefined) clean.slug = raw.slug;
	if (raw.displayName !== undefined) clean.displayName = raw.displayName;
	if (raw.bio !== undefined) clean.bio = raw.bio;
	if (raw.websiteUrl !== undefined) clean.websiteUrl = raw.websiteUrl;
	if (raw.avatarMediaId !== undefined) clean.avatarMediaId = raw.avatarMediaId;
	if (raw.locale !== undefined) clean.locale = raw.locale;
	if (raw.translationGroup !== undefined) clean.translationGroup = raw.translationGroup;
	if (raw.jobTitle !== undefined) clean.jobTitle = raw.jobTitle;
	if (raw.profileLinks !== undefined) clean.profileLinks = raw.profileLinks;
	return clean;
}

function sanitizePublicBylineEntry(entry: PublicBylineInput): PublicBylineInput {
	if ("byline" in entry) {
		return {
			byline: sanitizeBylineInfo(entry.byline),
			...(entry.sortOrder !== undefined ? { sortOrder: entry.sortOrder } : {}),
			...(entry.roleLabel !== undefined ? { roleLabel: entry.roleLabel } : {}),
			...(entry.source !== undefined ? { source: entry.source } : {}),
		};
	}
	return sanitizeBylineInfo(entry);
}

function sanitizePublicByline(
	value: PublicBylineInput | PublicBylineInput[] | null | undefined,
): PublicBylineInput | PublicBylineInput[] | null | undefined {
	if (value === null || value === undefined) return value;
	if (Array.isArray(value)) return value.map(sanitizePublicBylineEntry);
	return sanitizePublicBylineEntry(value);
}

/** Fields shared by both input forms */
interface PageContextFields {
	kind: "content" | "custom";
	pageType?: string;
	title?: string | null;
	pageTitle?: string | null;
	description?: string | null;
	canonical?: string | null;
	image?: string | null;
	content?: { collection: string; id: string; slug?: string | null };
	/** SEO overrides for OG/Twitter meta generation */
	seo?: {
		ogTitle?: string | null;
		ogDescription?: string | null;
		ogImage?: string | null;
		robots?: string | null;
	};
	/** Article metadata for Open Graph article: tags */
	articleMeta?: {
		publishedTime?: string | null;
		modifiedTime?: string | null;
		author?: string | null;
	};
	/** Author or byline for author archive pages. */
	author?: PublicBylineInput | PublicBylineInput[] | null;
	/** Byline information for author archive pages. */
	byline?: PublicBylineInput | PublicBylineInput[] | null;
	/** Site name for structured data and og:site_name */
	siteName?: string;
	/**
	 * Breadcrumb trail for this page, root first. Pass an empty array
	 * to explicitly opt out of breadcrumbs (e.g. homepage), or omit the
	 * field to let consumers fall back to their own derivation.
	 */
	breadcrumbs?: BreadcrumbItem[];
	/** Public-facing site URL (origin) for structured data */
	siteUrl?: string;
}

/** Input with Astro global -- used in .astro files */
interface AstroInput extends PageContextFields {
	Astro: { url: URL; currentLocale?: string };
}

/** Input with explicit URL -- used outside .astro files */
interface UrlInput extends PageContextFields {
	url: URL | string;
	locale?: string;
}

export type CreatePublicPageContextInput = AstroInput | UrlInput;

function isAstroInput(input: CreatePublicPageContextInput): input is AstroInput {
	return "Astro" in input;
}

/**
 * Build a PublicPageContext from template input.
 */
export function createPublicPageContext(input: CreatePublicPageContextInput): PublicPageContext {
	let url: string;
	let path: string;
	let locale: string | null;

	if (isAstroInput(input)) {
		url = input.Astro.url.href;
		path = input.Astro.url.pathname;
		locale = input.Astro.currentLocale ?? null;
	} else {
		const parsed = typeof input.url === "string" ? new URL(input.url) : input.url;
		url = parsed.href;
		path = parsed.pathname;
		locale = input.locale ?? null;
	}

	return {
		url,
		path,
		locale,
		kind: input.kind,
		pageType: input.pageType ?? (input.kind === "content" ? "article" : "website"),
		title: input.title ?? null,
		pageTitle: input.pageTitle ?? null,
		description: input.description ?? null,
		canonical: input.canonical ?? null,
		image: input.image ?? null,
		content: input.content
			? {
					collection: input.content.collection,
					id: input.content.id,
					slug: input.content.slug ?? null,
				}
			: undefined,
		seo: input.seo,
		articleMeta: input.articleMeta,
		author: sanitizePublicByline(input.author),
		byline: sanitizePublicByline(input.byline),
		siteName: input.siteName,
		breadcrumbs: input.breadcrumbs,
		siteUrl: input.siteUrl,
	};
}
