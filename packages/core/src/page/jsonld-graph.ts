/**
 * Connected Schema.org `@graph` assembly and node extension engine.
 *
 * Replaces isolated JSON-LD blocks with one connected `@graph` where site,
 * page, article, author, image, and breadcrumb nodes reference each other by
 * stable `@id`. Plugins extend or replace individual nodes via `jsonld-node`
 * contributions, while `{ kind: "jsonld", id: "primary" }` still replaces the
 * entire core graph.
 */

import { getBasePath, stripQueryAndFragment, withBasePath } from "../api/public-url.js";
import { isValidAuthorUrlPattern } from "../api/schemas/settings.js";
import { getSiteOrigin, type SiteUrlConfig } from "../api/site-origin.js";
import type {
	BylineInfo,
	JsonLdNodeContributionMode,
	PageMetadataContribution,
	PublicPageContext,
} from "../plugins/types.js";
import type { CollectionSeoSchemaType } from "../schema/types.js";
import { canonicalUrlsMatch, resolvePageCanonicalUrl } from "../seo/canonical.js";
import { resolveSeoCanonicalUrl } from "../seo/media-url.js";
import type { SiteSettings } from "../settings/types.js";
import { tryPath, upstreamPath } from "../utils/api-path.js";
import { absolutizeMediaUrl, resolvePrimaryImageUrl } from "./absolute-url.js";
import { cleanJsonLd } from "./jsonld.js";

const HTTPS_URL_RE = /^https:\/\//i;
const HTTP_URL_RE = /^https?:\/\//i;
const ISO_OFFSET_RE = /(Z|[+-]\d{2}:\d{2})$/i;
const EXPLICIT_OFFSET_RE = /[+-]\d{2}:\d{2}$/;
const GMT_PREFIX_RE = /^GMT/;
const ZERO_MS_Z_RE = /\.000Z$/;
const TRAILING_Z_RE = /Z$/;
const LEADING_AT_RE = /^@/;
const YOUTUBE_CHANNEL_ID = /^UC[\w-]{22}$/;

function stripTrailingSlashes(value: string): string {
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 47) {
		end--;
	}
	return end === value.length ? value : value.slice(0, end);
}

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
	/** Pre-resolved core `@id` map (for example `event.page.graphIds` in `page:metadata` hooks). */
	graphIds?: Readonly<Record<string, string>>;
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
 * Compute or look up the core `@id` for a Schema.org graph node key.
 *
 * Plugins inside `page:metadata` hooks can pass `event.page` directly
 * (`graphId("publisher", event.page)`), which reads `event.page.graphIds` when
 * populated by `<EmDashHead>` and falls back to deriving the `@id` from
 * `siteUrl` and `canonical`.
 */
export function graphId(
	key: CoreGraphNodeKey | (string & {}),
	context: GraphIdContext | Pick<PublicPageContext, "siteUrl" | "canonical" | "url" | "graphIds">,
): string {
	if (context.graphIds && Object.hasOwn(context.graphIds, key)) {
		const resolvedFromMap = context.graphIds[key];
		if (typeof resolvedFromMap === "string" && resolvedFromMap.length > 0) {
			return resolvedFromMap;
		}
	}

	const rawSiteUrl =
		context.siteUrl || ("url" in context && typeof context.url === "string" ? context.url : "");
	const baseSiteUrl = stripTrailingSlashes(rawSiteUrl);
	const canonical = context.canonical ?? baseSiteUrl;
	const publisherType = "publisherType" in context ? context.publisherType : undefined;
	const authorArchiveUrls = "authorArchiveUrls" in context ? context.authorArchiveUrls : undefined;

	switch (key) {
		case "publisher": {
			if (publisherType === "Person") return `${baseSiteUrl}/#person`;
			// Existing BlogPosting nodes identify the organization by origin, even on subpath sites.
			const origin = URL.canParse(baseSiteUrl) ? new URL(baseSiteUrl).origin : baseSiteUrl;
			return `${origin}/#organization`;
		}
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
				const archiveUrl = authorArchiveUrls?.[translationGroup];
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
			const parsed = new URL(stripQueryAndFragment(trimmed));
			return withBasePath(parsed.href, basePath);
		}
	}
	if (URL.canParse(page.url)) {
		return withBasePath(getSiteOrigin(new URL(page.url), options.config), basePath);
	}
	const fallback = page.canonical || page.url;
	return stripTrailingSlashes(fallback);
}

function resolveAbsoluteUrl(raw: string | null | undefined, siteUrl: string): string | null {
	const trimmed = raw?.trim();
	if (!trimmed) return null;
	if (HTTP_URL_RE.test(trimmed) && URL.canParse(trimmed)) return trimmed;
	if (trimmed.startsWith("/") && !trimmed.startsWith("//") && URL.canParse(siteUrl)) {
		return new URL(trimmed === "/" ? siteUrl : resolveSeoCanonicalUrl(trimmed, siteUrl)).href;
	}
	return null;
}

/**
 * Resolve an author's public archive URL from `seo.authorUrlPattern` when set.
 */
export function resolveAuthorArchiveUrl(
	author: Pick<BylineInfo, "id" | "slug">,
	pattern: string | null | undefined,
	siteUrl: string,
	trailingSlash?: "always" | "never" | "ignore",
	basePath?: string,
): string | null {
	if (!pattern || !isValidAuthorUrlPattern(pattern) || !URL.canParse(siteUrl)) return null;
	if (pattern.includes("{slug}") && !author.slug) return null;
	if (pattern.includes("{id}") && !author.id) return null;
	let path = pattern
		.replaceAll("{slug}", encodeURIComponent(author.slug ?? ""))
		.replaceAll("{id}", encodeURIComponent(author.id ?? ""));
	if (path !== "/") {
		if (trailingSlash === "always" && !path.endsWith("/")) path = `${path}/`;
		else if (trailingSlash === "never" && path.endsWith("/")) path = path.slice(0, -1) || "/";
	}
	const baseSiteUrl = withBasePath(siteUrl, basePath ?? "");
	return resolveAbsoluteUrl(path, baseSiteUrl);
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

	const tz = typeof timeZone === "string" ? timeZone.trim() || "UTC" : "UTC";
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
		case "youtube":
			origin = "https://www.youtube.com";
			path = YOUTUBE_CHANNEL_ID.test(handle)
				? tryPath(() => upstreamPath`/channel/${cleaned}`)
				: tryPath(() => upstreamPath`/@${cleaned}`);
			break;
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
			siteUrl,
			basePath,
			config: options.config,
			trailingSlash: options.trailingSlash,
		}) ??
		page.canonical ??
		null;

	const siteName = page.siteName || options.siteSettings?.title || undefined;
	const siteDescription = options.siteSettings?.tagline || undefined;
	const authorUrlPattern = options.siteSettings?.seo?.authorUrlPattern;
	const timeZone = options.siteSettings?.timezone;

	const effectiveSchemaType = options.schemaType ?? "BlogPosting";
	const shouldEmitArticle =
		page.pageType === "article" && Boolean(canonical) && effectiveSchemaType !== "WebPage";
	const webpageType = webPageTypeForPage(page);
	const isProfilePage = webpageType === "ProfilePage";
	const authors = page.authors ?? [];
	const authorArchiveUrls: Record<string, string> = Object.create(null);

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

	// WebSite never carries sameAs (social profiles belong on the publisher node).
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

	const primaryImageUrl = resolvePrimaryImageUrl(
		page,
		options.defaultOgImage,
		options.config,
		options.siteSettings?.url,
	);
	const primaryImageId = graphId("primaryimage", idCtx);
	if (primaryImageUrl) {
		registerNode("primaryimage", () => ({
			"@type": "ImageObject",
			"@id": primaryImageId,
			url: primaryImageUrl,
			contentUrl: primaryImageUrl,
		}));
	}

	const breadcrumbId = graphId("breadcrumb", idCtx);
	if (page.breadcrumbs && page.breadcrumbs.length > 0) {
		registerNode("breadcrumb", () => {
			const itemListElement = page.breadcrumbs!.map((crumb, index) => {
				const isLast = index === page.breadcrumbs!.length - 1;
				let resolvedItem = resolveAbsoluteUrl(crumb.url, siteUrl);
				if (
					isLast &&
					resolvedItem &&
					canonical &&
					(canonicalUrlsMatch(resolvedItem, canonical) ||
						(page.kind === "content" &&
							canonicalUrlsMatch(resolvedItem, resolveAbsoluteUrl(page.path, siteUrl) ?? page.url)))
				) {
					resolvedItem = canonical;
				}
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

	const authorIds: string[] = [];
	const seenAuthorGroups = new Set<string>();
	const creditedAuthors = shouldEmitArticle ? authors : isProfilePage ? authors.slice(0, 1) : [];
	for (const author of creditedAuthors) {
		if (!author.translationGroup || seenAuthorGroups.has(author.translationGroup)) continue;
		seenAuthorGroups.add(author.translationGroup);
		const authorKey: CoreGraphNodeKey = `author:${author.translationGroup}`;
		registerNode(authorKey, () => {
			const archiveUrl = resolveAuthorArchiveUrl(
				author,
				authorUrlPattern,
				siteUrl,
				options.trailingSlash,
				basePath,
			);
			if (archiveUrl) authorArchiveUrls[author.translationGroup] = archiveUrl;
			const authorUrl =
				archiveUrl ??
				(author.websiteUrl && HTTP_URL_RE.test(author.websiteUrl) && URL.canParse(author.websiteUrl)
					? author.websiteUrl
					: undefined);
			const sameAs = collectAuthorSameAs(author);
			return {
				"@type": "Person",
				"@id": graphId(authorKey, idCtx),
				name: author.displayName,
				description: author.bio || undefined,
				jobTitle: author.jobTitle || undefined,
				url: authorUrl,
				sameAs: sameAs.length > 0 ? sameAs : undefined,
			};
		});
		const authorId = ids.get(authorKey);
		if (authorId) authorIds.push(authorId);
	}

	const webpageId = graphId("webpage", idCtx);
	const pageHeadline = page.seo?.ogTitle ?? page.pageTitle ?? page.title;
	const pageDescription = page.seo?.ogDescription || page.description;
	const publishedIso = formatIsoDateWithTimezone(
		isProfilePage ? authors[0]?.createdAt : page.articleMeta?.publishedTime,
		timeZone,
	);
	const modifiedIso = formatIsoDateWithTimezone(
		isProfilePage
			? authors[0]?.updatedAt
			: page.articleMeta?.modifiedTime || page.articleMeta?.publishedTime,
		timeZone,
	);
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

const MAX_NODE_DEPTH = 64;
const MAX_NODE_VALUES = 10_000;
const MAX_GRAPH_CONTRIBUTION_VALUES = 50_000;

// Count children before queuing them so a wide array cannot grow the stack past the budget.
function fitsTraversalBudget(
	node: Record<string, unknown>,
	budget: { remaining: number },
): boolean {
	const stack: Array<{ value: unknown; depth: number }> = [{ value: node, depth: 0 }];
	budget.remaining--;
	let count = 1;
	while (stack.length > 0) {
		const entry = stack.pop()!;
		const { value, depth } = entry;
		if (!value || typeof value !== "object") continue;
		if (depth >= MAX_NODE_DEPTH) return false;
		for (const key in value) {
			if (!Object.hasOwn(value, key)) continue;
			count++;
			if (count > MAX_NODE_VALUES || budget.remaining <= 0) return false;
			budget.remaining--;
			stack.push({ value: Reflect.get(value, key), depth: depth + 1 });
		}
	}
	return true;
}

const MAX_REPLACEMENT_ID_BYTES = 2048;
const MAX_REWRITTEN_REFERENCE_BYTES = 256 * 1024;
const encoder = new TextEncoder();
const SCRIPT_ESCAPES = /[<>\u2028\u2029]/g;

function replacementIdBytes(id: string): number {
	if (id.length > MAX_REPLACEMENT_ID_BYTES) return Infinity;
	// Script-safe JSON escapes each of these characters as six ASCII bytes.
	return encoder.encode(JSON.stringify(id).replace(SCRIPT_ESCAPES, "\\u003c")).length - 2;
}

function countReferences(value: unknown, counts: Map<string, number>): void {
	if (!value || typeof value !== "object") return;
	if (Array.isArray(value)) {
		for (const item of value) countReferences(item, counts);
		return;
	}
	for (const [key, child] of Object.entries(value)) {
		if (key === "@id" && typeof child === "string" && counts.has(child)) {
			counts.set(child, (counts.get(child) ?? 0) + 1);
		} else {
			countReferences(child, counts);
		}
	}
}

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
	hookGraphIds?: Readonly<Record<string, string>>,
): Record<string, unknown> | null {
	const nextNodes = new Map<string, Record<string, unknown>>();
	for (const [key, node] of graph.nodes) {
		nextNodes.set(key, { ...node });
	}

	const budget = { remaining: MAX_GRAPH_CONTRIBUTION_VALUES };
	const appliedKeys = new Set<string>();
	const removedIds = new Set<string>();
	const replacements = new Map<string, { key: string; id: string; bytes: number }>();

	for (const contrib of contributions) {
		if (budget.remaining <= 0) break;
		if (!contrib.id || appliedKeys.has(contrib.id)) continue;
		const mode: JsonLdNodeContributionMode = contrib.mode;
		const existing = nextNodes.get(contrib.id);
		const coreId = graph.ids.get(contrib.id);
		const previousId =
			(existing && typeof existing["@id"] === "string" ? existing["@id"] : undefined) ?? coreId;

		switch (mode) {
			case "remove": {
				appliedKeys.add(contrib.id);
				if (existing) {
					if (typeof existing["@id"] === "string") removedIds.add(existing["@id"]);
					if (coreId) removedIds.add(coreId);
					nextNodes.delete(contrib.id);
				}
				break;
			}
			case "replace":
			case "merge": {
				if (!contrib.node || typeof contrib.node !== "object" || Array.isArray(contrib.node)) {
					continue;
				}
				const candidate = prepareContributionNode(
					contrib.node,
					contrib.id,
					budget,
					mode === "replace" || existing ? coreId : undefined,
					mode === "merge" ? existing : undefined,
				);
				if (!candidate) continue;
				const id = candidate["@id"];
				if (id !== undefined && (typeof id !== "string" || !id.trim())) continue;
				if (previousId && typeof id === "string" && id !== previousId) {
					const bytes = replacementIdBytes(id);
					if (bytes > MAX_REPLACEMENT_ID_BYTES) continue;
					replacements.set(previousId, { key: contrib.id, id, bytes });
				}
				appliedKeys.add(contrib.id);
				nextNodes.set(contrib.id, candidate);
				break;
			}
			default: {
				const _exhaustive: never = mode;
				void _exhaustive;
				break;
			}
		}
	}

	const aliases = new Map<string, string>();
	if (hookGraphIds && contributions.length) {
		for (const [key, id] of Object.entries(hookGraphIds)) {
			if (id !== graph.ids.get(key)) aliases.set(id, key);
		}
	}
	const rewrittenIds = new Map<string, string>();
	if (replacements.size > 0 || aliases.size > 0) {
		const counts = new Map<string, number>();
		for (const id of replacements.keys()) counts.set(id, 0);
		for (const id of aliases.keys()) counts.set(id, 0);
		for (const node of nextNodes.values()) {
			for (const value of Object.values(node)) countReferences(value, counts);
		}
		// Restoring a rejected node can reintroduce references to earlier replacements.
		for (const { key } of replacements.values()) {
			const original = graph.nodes.get(key);
			if (original) {
				for (const value of Object.values(original)) countReferences(value, counts);
			}
		}
		let remaining = MAX_REWRITTEN_REFERENCE_BYTES;
		for (const [previousId, { key, id, bytes }] of replacements) {
			const cost = bytes * (counts.get(previousId) ?? 0);
			if (cost > remaining) {
				const original = graph.nodes.get(key);
				if (original) nextNodes.set(key, original);
				else nextNodes.delete(key);
				continue;
			}
			remaining -= cost;
			rewrittenIds.set(previousId, id);
		}
		// Resolve hook IDs only after replacements have been accepted or rolled back.
		for (const [previousId, key] of aliases) {
			const count = counts.get(previousId) ?? 0;
			if (!count) continue;
			const id = nextNodes.get(key)?.["@id"];
			if (id === previousId) continue;
			const bytes = typeof id === "string" ? replacementIdBytes(id) : Infinity;
			if (typeof id !== "string" || bytes > MAX_REPLACEMENT_ID_BYTES || bytes * count > remaining) {
				removedIds.add(previousId);
				continue;
			}
			remaining -= bytes * count;
			rewrittenIds.set(previousId, id);
		}
	}

	const finalNodes: Array<Record<string, unknown>> = [];
	for (const node of nextNodes.values()) {
		const pruned = pruneNodeObject(node, removedIds);
		finalNodes.push(rewrittenIds.size > 0 ? rewriteNodeReferences(pruned, rewrittenIds) : pruned);
	}

	if (finalNodes.length === 0) return null;

	return {
		"@context": "https://schema.org",
		"@graph": finalNodes,
	};
}

function prepareContributionNode(
	raw: Record<string, unknown>,
	id: string,
	budget: { remaining: number },
	fallbackId?: string,
	base?: Record<string, unknown>,
): Record<string, unknown> | null {
	try {
		// Merge and validate inside try so throwing getters, BigInts, and cycles drop only this contribution.
		const merged = base ? { ...base, ...raw } : { ...raw };
		const serialized = JSON.stringify(merged);
		if (typeof serialized !== "string") return null;
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse of a serialized object yields a plain record
		const cloned = JSON.parse(serialized) as Record<string, unknown>;
		if (!fitsTraversalBudget(cloned, budget)) return null;
		const cleaned = cleanJsonLd(cloned);
		if (typeof cleaned["@id"] !== "string" && fallbackId) {
			cleaned["@id"] = fallbackId;
		}
		return cleaned;
	} catch (error) {
		console.warn(`[page:metadata] Dropped unserializable jsonld-node contribution "${id}":`, error);
		return null;
	}
}

function rewriteNodeReferences(
	record: Record<string, unknown>,
	rewrittenIds: ReadonlyMap<string, string>,
): Record<string, unknown> {
	const next: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(record)) {
		next[k] = rewriteReferenceValue(v, rewrittenIds);
	}
	return next;
}

function rewriteReferenceValue(value: unknown, rewrittenIds: ReadonlyMap<string, string>): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => rewriteReferenceValue(item, rewrittenIds));
	}
	if (value && typeof value === "object") {
		const keys = Object.keys(value);
		if (keys.length === 1 && keys[0] === "@id") {
			const refId: unknown = Reflect.get(value, "@id");
			if (typeof refId === "string") {
				const replacement = rewrittenIds.get(refId);
				if (replacement) return { "@id": replacement };
			}
			return value;
		}
		const next: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			next[k] = rewriteReferenceValue(v, rewrittenIds);
		}
		return next;
	}
	return value;
}
