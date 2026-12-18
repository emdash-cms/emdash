/**
 * Connected Schema.org `@graph` assembly and node extension engine.
 *
 * Replaces isolated JSON-LD blocks with one connected `@graph` where site,
 * page, article, author, image, and breadcrumb nodes reference each other by
 * stable `@id`. Plugins extend or replace individual nodes via `jsonld-node`
 * contributions, while `{ kind: "jsonld", id: "primary" }` still replaces the
 * entire core graph.
 */

import { getBasePath, withBasePath } from "../api/public-url.js";
import { getSiteOrigin, type SiteUrlConfig } from "../api/site-origin.js";
import type {
	BylineInfo,
	JsonLdNodeContributionMode,
	PageMetadataContribution,
	PublicPageContext,
} from "../plugins/types.js";
import type { CollectionSeoSchemaType } from "../schema/types.js";
import { resolvePageCanonicalUrl } from "../seo/canonical.js";
import type { SiteSettings } from "../settings/types.js";
import { tryPath, upstreamPath } from "../utils/api-path.js";
import { absolutizeMediaUrl } from "./absolute-url.js";
import { cleanJsonLd } from "./jsonld.js";

const TRAILING_SLASH_RE = /\/+$/;
const HTTPS_URL_RE = /^https:\/\//i;
const HTTP_URL_RE = /^https?:\/\//i;
const ISO_OFFSET_RE = /(Z|[+-]\d{2}:\d{2})$/i;
const EXPLICIT_OFFSET_RE = /[+-]\d{2}:\d{2}$/;
const GMT_PREFIX_RE = /^GMT/;
const ZERO_MS_Z_RE = /\.000Z$/;
const TRAILING_Z_RE = /Z$/;
const LEADING_AT_RE = /^@/;

export type CoreGraphNodeKey =
	| "publisher"
	| "logo"
	| "website"
	| "webpage"
	| "article"
	| "primaryimage"
	| "breadcrumb"
	| `author:${string}`;

export interface GraphIdContext {
	siteUrl: string;
	canonical?: string | null;
	publisherType?: "Organization" | "Person";
	authorArchiveUrls?: Readonly<Record<string, string>>;
}

export interface PageGraphBuildOptions {
	defaultOgImage?: string | null;
	config?: SiteUrlConfig;
	siteSettings?: Partial<SiteSettings> | null;
	schemaType?: CollectionSeoSchemaType;
	trailingSlash?: "always" | "never" | "ignore";
	basePath?: string;
}

export interface BuiltGraphNode {
	key: string;
	node: Record<string, unknown>;
}

export interface BuiltPageGraph {
	siteUrl: string;
	canonical: string | null;
	nodes: Map<string, Record<string, unknown>>;
	ids: Map<string, string>;
}

/**
 * Compute the core `@id` for a Schema.org graph node key.
 *
 * Plugins use this helper to reference core nodes (for example
 * `provider: { "@id": graphId("publisher", { siteUrl }) }`) without hardcoding
 * the `@id` URL pattern.
 */
export function graphId(key: CoreGraphNodeKey | (string & {}), context: GraphIdContext): string {
	const baseSiteUrl = context.siteUrl.replace(TRAILING_SLASH_RE, "");
	const canonical = context.canonical ?? baseSiteUrl;

	switch (key) {
		case "publisher":
			return context.publisherType === "Person"
				? `${baseSiteUrl}/#person`
				: `${baseSiteUrl}/#organization`;
		case "logo":
			return `${baseSiteUrl}/#logo`;
		case "website":
			return `${baseSiteUrl}/#website`;
		case "webpage":
			return `${canonical}#webpage`;
		case "article":
			return `${canonical}#article`;
		case "primaryimage":
			return `${canonical}#primaryimage`;
		case "breadcrumb":
			return `${canonical}#breadcrumb`;
		default: {
			if (key.startsWith("author:")) {
				const translationGroup = key.slice("author:".length);
				const archiveUrl = context.authorArchiveUrls?.[translationGroup];
				if (archiveUrl) return `${archiveUrl}#person`;
				const fragment = String(upstreamPath`/schema/person/${translationGroup}`);
				return `${baseSiteUrl}/#${fragment}`;
			}
			return `${canonical}#${encodeURIComponent(key)}`;
		}
	}
}

function resolveGraphSiteUrl(page: PublicPageContext, options: PageGraphBuildOptions): string {
	const basePath = options.basePath ?? getBasePath();
	const candidates = [page.siteUrl, options.siteSettings?.url];
	for (const candidate of candidates) {
		const trimmed = candidate?.trim();
		if (trimmed && HTTP_URL_RE.test(trimmed) && URL.canParse(trimmed)) {
			const parsed = new URL(trimmed);
			parsed.search = "";
			parsed.hash = "";
			return withBasePath(parsed.href, basePath);
		}
	}
	if (URL.canParse(page.url)) {
		return withBasePath(getSiteOrigin(new URL(page.url), options.config), basePath);
	}
	const fallback = page.canonical || page.url;
	return fallback.replace(TRAILING_SLASH_RE, "");
}

function resolveAbsoluteUrl(
	raw: string | null | undefined,
	siteUrl: string,
	basePath = "",
): string | null {
	const trimmed = raw?.trim();
	if (!trimmed) return null;
	if (HTTP_URL_RE.test(trimmed) && URL.canParse(trimmed)) return trimmed;
	if (trimmed.startsWith("/") && !trimmed.startsWith("//") && URL.canParse(siteUrl)) {
		const parsedSite = new URL(siteUrl);
		const siteBase = parsedSite.pathname.replace(TRAILING_SLASH_RE, "");
		const effectiveBase = siteBase || basePath.replace(TRAILING_SLASH_RE, "");
		if (effectiveBase && trimmed !== effectiveBase && !trimmed.startsWith(`${effectiveBase}/`)) {
			return new URL(`${effectiveBase}${trimmed === "/" ? "" : trimmed}` || "/", parsedSite.origin)
				.href;
		}
		return new URL(trimmed, parsedSite.origin).href;
	}
	return null;
}

/**
 * Resolve an author's public archive URL from `seo.authorUrlPattern` when set.
 */
export function resolveAuthorArchiveUrl(
	author: Pick<BylineInfo, "id" | "slug">,
	authorUrlPattern: string | null | undefined,
	siteUrl: string,
	trailingSlash?: "always" | "never" | "ignore",
	basePath?: string,
): string | null {
	const pattern = authorUrlPattern?.trim();
	if (!pattern || !URL.canParse(siteUrl)) return null;
	if (pattern.includes("{slug}") && !author.slug) return null;
	if (pattern.includes("{id}") && !author.id) return null;
	const resolvedPath = pattern
		.replaceAll("{slug}", encodeURIComponent(author.slug ?? ""))
		.replaceAll("{id}", encodeURIComponent(author.id ?? ""));
	if (!resolvedPath || resolvedPath.includes("{") || resolvedPath.includes("}")) return null;
	let path = resolvedPath.startsWith("/") ? resolvedPath : `/${resolvedPath}`;
	if (path !== "/") {
		if (trailingSlash === "always" && !path.endsWith("/")) path = `${path}/`;
		else if (trailingSlash === "never" && path.endsWith("/")) path = path.slice(0, -1) || "/";
	}
	const baseSiteUrl = withBasePath(siteUrl, basePath ?? "");
	return `${baseSiteUrl.replace(TRAILING_SLASH_RE, "")}${path}`;
}

/**
 * Format an ISO 8601 timestamp with an explicit timezone offset.
 *
 * Timestamps that already include an offset (`+02:00` or `Z`) are preserved
 * when timezone conversion is not needed; timestamps without an offset or with
 * `Z` are formatted in the site's IANA timezone when provided and valid.
 */
export function formatIsoDateWithTimezone(
	raw: string | null | undefined,
	timeZone?: string | null,
): string | undefined {
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;

	// If input already carries a non-Z explicit offset, keep it intact.
	if (EXPLICIT_OFFSET_RE.test(trimmed)) return trimmed;

	const parsed = new Date(ISO_OFFSET_RE.test(trimmed) ? trimmed : `${trimmed.replace(" ", "T")}Z`);
	if (Number.isNaN(parsed.getTime())) return trimmed;

	const tz = timeZone?.trim() || "UTC";
	try {
		const formatter = new Intl.DateTimeFormat("en-CA", {
			timeZone: tz,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hour12: false,
			timeZoneName: "longOffset",
		});
		const parts = formatter.formatToParts(parsed);
		const map: Record<string, string> = {};
		for (const part of parts) {
			if (part.type !== "literal") map[part.type] = part.value;
		}
		const hour = map.hour === "24" ? "00" : map.hour;
		const offsetRaw = map.timeZoneName ?? "GMT";
		const offset =
			offsetRaw === "GMT" || offsetRaw === "UTC" ? "+00:00" : offsetRaw.replace(GMT_PREFIX_RE, "");
		if (map.year && map.month && map.day && hour && map.minute && map.second) {
			return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}:${map.second}${offset}`;
		}
	} catch {
		// Invalid timezone name: fall back to ISO UTC string with +00:00.
	}

	return parsed.toISOString().replace(ZERO_MS_Z_RE, "+00:00").replace(TRAILING_Z_RE, "+00:00");
}

function buildSocialProfileUrl(platform: string, handle: string): string | null {
	const cleaned = handle.replace(LEADING_AT_RE, "");
	if (!cleaned) return null;
	let path: string | undefined;
	let origin: string | null = null;
	switch (platform) {
		case "twitter":
			origin = "https://x.com";
			path = tryPath(() => upstreamPath`/${cleaned}`);
			break;
		case "github":
			origin = "https://github.com";
			path = tryPath(() => upstreamPath`/${cleaned}`);
			break;
		case "facebook":
			origin = "https://www.facebook.com";
			path = tryPath(() => upstreamPath`/${cleaned}`);
			break;
		case "instagram":
			origin = "https://www.instagram.com";
			path = tryPath(() => upstreamPath`/${cleaned}`);
			break;
		case "linkedin":
			origin = "https://www.linkedin.com";
			path = tryPath(() => upstreamPath`/in/${cleaned}`);
			break;
		case "youtube": {
			origin = "https://www.youtube.com";
			const ytHandle = handle.startsWith("@") ? handle : `@${handle}`;
			path = tryPath(() => upstreamPath`/${ytHandle}`);
			break;
		}
		default:
			return null;
	}
	if (!origin || !path) return null;
	const candidate = `${origin}${path}`;
	return URL.canParse(candidate) ? candidate : null;
}

function collectSocialSameAs(social: SiteSettings["social"] | undefined): string[] {
	if (!social) return [];
	const urls: string[] = [];
	const seen = new Set<string>();
	for (const [key, raw] of Object.entries(social)) {
		const trimmed = typeof raw === "string" ? raw.trim() : "";
		if (!trimmed) continue;
		let resolved: string | null = null;
		if (HTTPS_URL_RE.test(trimmed) && URL.canParse(trimmed)) {
			resolved = trimmed;
		} else if (!trimmed.includes("://")) {
			resolved = buildSocialProfileUrl(key, trimmed);
		}
		if (resolved && !seen.has(resolved)) {
			seen.add(resolved);
			urls.push(resolved);
		}
	}
	return urls;
}

function collectAuthorSameAs(author: BylineInfo): string[] {
	if (!author.profileLinks || author.profileLinks.length === 0) return [];
	const urls: string[] = [];
	const seen = new Set<string>();
	for (const link of author.profileLinks) {
		if (link.sameAs === false) continue;
		const val = link.value.trim();
		if (HTTPS_URL_RE.test(val) && URL.canParse(val) && !seen.has(val)) {
			seen.add(val);
			urls.push(val);
		}
	}
	return urls;
}

function webPageTypeForPage(page: PublicPageContext): string {
	switch (page.pageType) {
		case "archive":
		case "collection":
		case "taxonomy":
			return "CollectionPage";
		case "author":
		case "profile":
			return "ProfilePage";
		case "search":
			return "SearchResultsPage";
		default:
			return "WebPage";
	}
}

function safeRunBuilder(
	key: string,
	fn: () => Record<string, unknown> | null,
): Record<string, unknown> | null {
	try {
		return fn();
	} catch (error) {
		console.warn(`[seo] JSON-LD node builder "${key}" failed:`, error);
		return null;
	}
}

/**
 * Assemble the core connected Schema.org `@graph` nodes for a page.
 */
export function buildCorePageGraph(
	page: PublicPageContext,
	options: PageGraphBuildOptions = {},
): BuiltPageGraph {
	const basePath = options.basePath ?? getBasePath();
	const siteUrl = resolveGraphSiteUrl(page, { ...options, basePath });
	const canonical =
		resolvePageCanonicalUrl(page, {
			siteUrl: page.siteUrl ?? options.siteSettings?.url ?? siteUrl,
			config: options.config,
			trailingSlash: options.trailingSlash,
		}) ??
		page.canonical ??
		null;

	const siteName = page.siteName || options.siteSettings?.title || undefined;
	const siteDescription = options.siteSettings?.tagline || undefined;
	const authorUrlPattern = options.siteSettings?.seo?.authorUrlPattern;
	const timeZone = options.siteSettings?.timezone;

	const authors = page.authors ?? [];
	const authorArchiveUrls: Record<string, string> = {};
	for (const author of authors) {
		const archiveUrl = resolveAuthorArchiveUrl(
			author,
			authorUrlPattern,
			siteUrl,
			options.trailingSlash,
			basePath,
		);
		if (archiveUrl) {
			authorArchiveUrls[author.translationGroup] = archiveUrl;
		}
	}

	const idCtx: GraphIdContext = {
		siteUrl,
		canonical,
		publisherType: "Organization",
		authorArchiveUrls,
	};

	const nodes = new Map<string, Record<string, unknown>>();
	const ids = new Map<string, string>();

	const registerNode = (key: string, builder: () => Record<string, unknown> | null) => {
		const node = safeRunBuilder(key, builder);
		if (!node) return;
		const cleaned = cleanJsonLd(node);
		const nodeId = typeof cleaned["@id"] === "string" ? cleaned["@id"] : graphId(key, idCtx);
		cleaned["@id"] = nodeId;
		nodes.set(key, cleaned);
		ids.set(key, nodeId);
	};

	// 1. logo
	const logoUrl = absolutizeMediaUrl(
		options.siteSettings?.logo?.url,
		options.siteSettings?.url,
		page,
		options.config,
	);
	const logoId = graphId("logo", idCtx);
	if (logoUrl) {
		registerNode("logo", () => ({
			"@type": "ImageObject",
			"@id": logoId,
			url: logoUrl,
			contentUrl: logoUrl,
			width: options.siteSettings?.logo?.width,
			height: options.siteSettings?.logo?.height,
			caption: options.siteSettings?.logo?.alt || siteName,
		}));
	}

	// 2. publisher
	const publisherId = graphId("publisher", idCtx);
	const publisherSameAs = collectSocialSameAs(options.siteSettings?.social);
	registerNode("publisher", () => ({
		"@type": "Organization",
		"@id": publisherId,
		name: siteName,
		url: siteUrl,
		logo: nodes.has("logo") ? { "@id": logoId } : undefined,
		sameAs: publisherSameAs.length > 0 ? publisherSameAs : undefined,
	}));

	// 3. website (sameAs is never set on WebSite)
	const websiteId = graphId("website", idCtx);
	registerNode("website", () => ({
		"@type": "WebSite",
		"@id": websiteId,
		url: siteUrl,
		name: siteName,
		description: siteDescription,
		inLanguage: page.locale || undefined,
		publisher: nodes.has("publisher") ? { "@id": publisherId } : undefined,
	}));

	// 4. primaryimage (shares URL with og:image)
	const ogImageRaw = page.seo?.ogImage || page.image || options.defaultOgImage || null;
	const primaryImageUrl = ogImageRaw
		? (absolutizeMediaUrl(ogImageRaw, options.siteSettings?.url, page, options.config) ??
			ogImageRaw)
		: null;
	const primaryImageId = graphId("primaryimage", idCtx);
	if (primaryImageUrl) {
		registerNode("primaryimage", () => ({
			"@type": "ImageObject",
			"@id": primaryImageId,
			url: primaryImageUrl,
			contentUrl: primaryImageUrl,
		}));
	}

	// 5. breadcrumb
	const breadcrumbId = graphId("breadcrumb", idCtx);
	if (page.breadcrumbs && page.breadcrumbs.length > 0) {
		registerNode("breadcrumb", () => {
			const itemListElement = page.breadcrumbs!.map((crumb, index) => {
				const isLast = index === page.breadcrumbs!.length - 1;
				const resolvedItem = resolveAbsoluteUrl(crumb.url, siteUrl, basePath);
				return cleanJsonLd({
					"@type": "ListItem",
					position: index + 1,
					name: crumb.name,
					item: isLast && !resolvedItem ? undefined : (resolvedItem ?? crumb.url),
				});
			});
			return {
				"@type": "BreadcrumbList",
				"@id": breadcrumbId,
				itemListElement,
			};
		});
	}

	// 6. author:{translationGroup} nodes
	const authorIds: string[] = [];
	const seenAuthorGroups = new Set<string>();
	for (const author of authors) {
		if (!author.translationGroup || seenAuthorGroups.has(author.translationGroup)) continue;
		seenAuthorGroups.add(author.translationGroup);
		const authorKey: CoreGraphNodeKey = `author:${author.translationGroup}`;
		const authorId = graphId(authorKey, idCtx);
		const archiveUrl = authorArchiveUrls[author.translationGroup];
		const authorUrl =
			archiveUrl ??
			(author.websiteUrl && HTTP_URL_RE.test(author.websiteUrl) && URL.canParse(author.websiteUrl)
				? author.websiteUrl
				: undefined);
		const sameAs = collectAuthorSameAs(author);
		registerNode(authorKey, () => ({
			"@type": "Person",
			"@id": authorId,
			name: author.displayName,
			description: author.bio || undefined,
			jobTitle: author.jobTitle || undefined,
			url: authorUrl,
			sameAs: sameAs.length > 0 ? sameAs : undefined,
		}));
		if (nodes.has(authorKey)) {
			authorIds.push(authorId);
		}
	}

	// 7. webpage
	const webpageId = graphId("webpage", idCtx);
	const webpageType = webPageTypeForPage(page);
	const pageHeadline = page.seo?.ogTitle ?? page.pageTitle ?? page.title;
	const pageDescription = page.seo?.ogDescription || page.description;
	const publishedIso = formatIsoDateWithTimezone(page.articleMeta?.publishedTime, timeZone);
	const modifiedIso = formatIsoDateWithTimezone(
		page.articleMeta?.modifiedTime || page.articleMeta?.publishedTime,
		timeZone,
	);
	const isProfilePage = webpageType === "ProfilePage";
	const profileMainEntity = isProfilePage && authorIds[0] ? { "@id": authorIds[0] } : undefined;

	if (canonical) {
		registerNode("webpage", () => ({
			"@type": webpageType,
			"@id": webpageId,
			url: canonical,
			name: pageHeadline || siteName,
			description: pageDescription || undefined,
			inLanguage: page.locale || undefined,
			isPartOf: nodes.has("website") ? { "@id": websiteId } : undefined,
			primaryImageOfPage: nodes.has("primaryimage") ? { "@id": primaryImageId } : undefined,
			breadcrumb: nodes.has("breadcrumb") ? { "@id": breadcrumbId } : undefined,
			datePublished: !isProfilePage ? publishedIso : undefined,
			dateModified: modifiedIso,
			dateCreated: isProfilePage ? publishedIso : undefined,
			mainEntity: profileMainEntity,
		}));
	}

	// 8. article
	const effectiveSchemaType = options.schemaType ?? "BlogPosting";
	const shouldEmitArticle =
		page.pageType === "article" && Boolean(canonical) && effectiveSchemaType !== "WebPage";

	if (shouldEmitArticle && canonical) {
		const articleId = graphId("article", idCtx);
		const authorRefs =
			authorIds.length === 1
				? { "@id": authorIds[0] }
				: authorIds.length > 1
					? authorIds.map((id) => ({ "@id": id }))
					: page.articleMeta?.author
						? { "@type": "Person", name: page.articleMeta.author }
						: undefined;

		const paywallProps =
			page.access !== undefined
				? {
						isAccessibleForFree: page.access.free,
						...(page.access.free === false && page.access.selector
							? {
									hasPart: {
										"@type": "WebPageElement",
										isAccessibleForFree: false,
										cssSelector: page.access.selector,
									},
								}
							: {}),
					}
				: {};

		registerNode("article", () => ({
			"@type": effectiveSchemaType,
			"@id": articleId,
			headline: pageHeadline || undefined,
			description: pageDescription || undefined,
			url: canonical,
			inLanguage: page.locale || undefined,
			datePublished: publishedIso,
			dateModified: modifiedIso,
			image: nodes.has("primaryimage") ? { "@id": primaryImageId } : undefined,
			author: authorRefs,
			publisher: nodes.has("publisher") ? { "@id": publisherId } : undefined,
			mainEntityOfPage: nodes.has("webpage") ? { "@id": webpageId } : undefined,
			isPartOf: nodes.has("webpage") ? { "@id": webpageId } : undefined,
			...paywallProps,
		}));
	}

	return {
		siteUrl,
		canonical,
		nodes,
		ids,
	};
}

function isIdRefToRemoved(value: unknown, removedIds: ReadonlySet<string>): boolean {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const keys = Object.keys(value);
	if (keys.length !== 1 || keys[0] !== "@id") return false;
	const refId: unknown = Reflect.get(value, "@id");
	return typeof refId === "string" && removedIds.has(refId);
}

function pruneNodeObject(
	record: Record<string, unknown>,
	removedIds: ReadonlySet<string>,
): Record<string, unknown> {
	if (removedIds.size === 0) return record;
	const next: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(record)) {
		if (isIdRefToRemoved(v, removedIds)) continue;
		const pruned = pruneRemovedReferences(v, removedIds);
		if (pruned !== undefined) {
			next[k] = pruned;
		}
	}
	return next;
}

function pruneRemovedReferences(value: unknown, removedIds: ReadonlySet<string>): unknown {
	if (removedIds.size === 0) return value;
	if (Array.isArray(value)) {
		const filtered = value
			.filter((item) => !isIdRefToRemoved(item, removedIds))
			.map((item) => pruneRemovedReferences(item, removedIds));
		return filtered.length > 0 ? filtered : undefined;
	}
	if (value && typeof value === "object") {
		const next: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			if (isIdRefToRemoved(v, removedIds)) continue;
			const pruned = pruneRemovedReferences(v, removedIds);
			if (pruned !== undefined) {
				next[k] = pruned;
			}
		}
		return next;
	}
	return value;
}

export type JsonLdNodeContribution = Extract<PageMetadataContribution, { kind: "jsonld-node" }>;

/**
 * Apply `jsonld-node` contributions onto a built core graph and assemble the
 * final `{ "@context": "https://schema.org", "@graph": [...] }` document.
 *
 * First contribution wins per node key.
 * - `replace`: replaces the node, preserving core `@id` unless the contribution sets one.
 * - `merge`: shallow-merges properties into the existing node (arrays replaced, not concatenated).
 * - `remove`: deletes the node and prunes `{ "@id": ... }` references to it from remaining nodes.
 * - Unknown key with `replace` or `merge` and a `node` payload adds a new node.
 */
export function applyJsonLdNodeContributions(
	graph: BuiltPageGraph,
	contributions: readonly JsonLdNodeContribution[],
): Record<string, unknown> | null {
	const nodes = new Map<string, Record<string, unknown>>();
	for (const [key, node] of graph.nodes) {
		nodes.set(key, { ...node });
	}

	const appliedKeys = new Set<string>();
	const removedIds = new Set<string>();

	for (const contrib of contributions) {
		if (!contrib.id || appliedKeys.has(contrib.id)) continue;
		const mode: JsonLdNodeContributionMode = contrib.mode;
		const existing = nodes.get(contrib.id);
		const coreId = graph.ids.get(contrib.id);

		switch (mode) {
			case "remove": {
				appliedKeys.add(contrib.id);
				if (existing) {
					if (typeof existing["@id"] === "string") removedIds.add(existing["@id"]);
					if (coreId) removedIds.add(coreId);
					nodes.delete(contrib.id);
				}
				break;
			}
			case "replace": {
				if (!contrib.node || typeof contrib.node !== "object" || Array.isArray(contrib.node)) {
					continue;
				}
				appliedKeys.add(contrib.id);
				const next = cleanJsonLd({ ...contrib.node });
				if (typeof next["@id"] !== "string" && coreId) {
					next["@id"] = coreId;
				}
				nodes.set(contrib.id, next);
				break;
			}
			case "merge": {
				if (!contrib.node || typeof contrib.node !== "object" || Array.isArray(contrib.node)) {
					continue;
				}
				appliedKeys.add(contrib.id);
				if (existing) {
					const merged = cleanJsonLd({ ...existing, ...contrib.node });
					if (typeof merged["@id"] !== "string" && coreId) {
						merged["@id"] = coreId;
					}
					nodes.set(contrib.id, merged);
				} else {
					const added = cleanJsonLd({ ...contrib.node });
					nodes.set(contrib.id, added);
				}
				break;
			}
			default: {
				const _exhaustive: never = mode;
				void _exhaustive;
				break;
			}
		}
	}

	const finalNodes: Array<Record<string, unknown>> = [];
	for (const node of nodes.values()) {
		finalNodes.push(pruneNodeObject(node, removedIds));
	}

	if (finalNodes.length === 0) return null;

	return {
		"@context": "https://schema.org",
		"@graph": finalNodes,
	};
}
