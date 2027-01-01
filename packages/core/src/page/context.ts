/**
 * Public page context builder
 *
 * Templates call this to describe the page being rendered.
 * The resulting context is passed to EmDashHead / EmDashBodyStart / EmDashBodyEnd.
 */

import type { BylineSummary, ContentBylineCredit } from "../database/repositories/types.js";
import type { BreadcrumbItem, BylineInfo, PublicPageContext } from "../plugins/types.js";

/**
 * Author input accepted by `createPublicPageContext`.
 *
 * Templates can pass `BylineInfo`, `BylineSummary`, or `ContentBylineCredit`
 * directly (for example `entry.data.bylines`). Each item is stripped down to
 * the public `BylineInfo` projection so `userId`, `isGuest`, and custom
 * byline fields never reach `page:metadata` hooks.
 */
export type PublicPageAuthorInput = BylineInfo | BylineSummary | ContentBylineCredit;

function isCreditInput(author: PublicPageAuthorInput): author is ContentBylineCredit {
	return "byline" in author && typeof author.byline === "object" && author.byline !== null;
}

function sanitizeProfileLinks(raw: unknown): NonNullable<BylineInfo["profileLinks"]> | undefined {
	if (!Array.isArray(raw)) return undefined;
	const links: NonNullable<BylineInfo["profileLinks"]> = [];
	for (const entry of raw) {
		if (!entry || typeof entry !== "object") continue;
		const platform: unknown = Reflect.get(entry, "platform");
		const value: unknown = Reflect.get(entry, "value");
		const label: unknown = Reflect.get(entry, "label");
		const relMe: unknown = Reflect.get(entry, "relMe");
		const sameAs: unknown = Reflect.get(entry, "sameAs");
		if (typeof platform !== "string" || typeof value !== "string") continue;
		links.push({
			platform,
			value,
			...(typeof label === "string" ? { label } : {}),
			...(typeof relMe === "boolean" ? { relMe } : {}),
			...(typeof sameAs === "boolean" ? { sameAs } : {}),
		});
	}
	return links;
}

/**
 * Strip a `BylineInfo`, `BylineSummary`, or `ContentBylineCredit` down to the
 * public `BylineInfo` shape. Never retains `userId`, `isGuest`, or custom fields.
 */
export function sanitizePublicAuthor(author: PublicPageAuthorInput): BylineInfo {
	const raw = isCreditInput(author) ? author.byline : author;
	const rawJobTitle: unknown = Reflect.get(raw, "jobTitle");
	const jobTitle =
		typeof rawJobTitle === "string" ? rawJobTitle : rawJobTitle === null ? null : undefined;
	const profileLinks = sanitizeProfileLinks(Reflect.get(raw, "profileLinks"));

	return {
		id: raw.id,
		slug: raw.slug,
		displayName: raw.displayName,
		bio: raw.bio ?? null,
		websiteUrl: raw.websiteUrl ?? null,
		avatarMediaId: raw.avatarMediaId ?? null,
		locale: raw.locale,
		translationGroup: raw.translationGroup ?? raw.id,
		...(jobTitle !== undefined ? { jobTitle } : {}),
		...(profileLinks !== undefined ? { profileLinks } : {}),
	};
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
	/**
	 * Query parameters that identify distinct pages (for example `["cursor"]`
	 * on paginated archives). All other query parameters are stripped from
	 * canonical URLs.
	 */
	canonicalQueryParams?: string[];
	/**
	 * Public author profiles credited on this page (or the subject of an
	 * author archive). Accepts `BylineInfo`, `BylineSummary`, or
	 * `ContentBylineCredit` (such as `entry.data.bylines`) and strips every
	 * entry to `BylineInfo`.
	 */
	authors?: PublicPageAuthorInput[];
	/**
	 * Paywalled or subscription-gated content metadata for Schema.org
	 * `isAccessibleForFree` / `hasPart` markup.
	 */
	access?: {
		free: boolean;
		selector?: string;
	};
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

	const canonicalQueryParams = input.canonicalQueryParams
		? [...input.canonicalQueryParams]
		: undefined;
	const authors = input.authors?.map((author, index) => {
		const projected = sanitizePublicAuthor(author);
		if (index !== 0 || (input.pageType !== "author" && input.pageType !== "profile"))
			return projected;
		const subject = isCreditInput(author) ? author.byline : author;
		if (
			!("createdAt" in subject) ||
			typeof subject.createdAt !== "string" ||
			typeof subject.updatedAt !== "string"
		)
			return projected;
		return { ...projected, createdAt: subject.createdAt, updatedAt: subject.updatedAt };
	});
	const access = input.access
		? {
				free: input.access.free,
				...(input.access.selector ? { selector: input.access.selector } : {}),
			}
		: undefined;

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
		siteName: input.siteName,
		breadcrumbs: input.breadcrumbs,
		siteUrl: input.siteUrl,
		...(canonicalQueryParams !== undefined ? { canonicalQueryParams } : {}),
		...(authors !== undefined ? { authors } : {}),
		...(access !== undefined ? { access } : {}),
	};
}
