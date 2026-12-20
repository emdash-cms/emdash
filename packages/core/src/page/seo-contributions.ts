/**
 * Generate base SEO metadata contributions from PublicPageContext.
 *
 * EmDashHead.astro composes the final contribution list as
 * `[...staging, ...plugin, ...site, ...base]` and feeds it to
 * `resolvePageMetadata()`, which is first-wins. That ordering means plugin
 * contributions override site-level ones override base ones for any given
 * key -- base values are the fallback, not the source of truth. For content
 * pages, the entry's SEO panel values and canonical URL are resolved onto the
 * page context before the base contributions (and JSON-LD) are generated, so
 * editor-set values override the template-provided fields.
 */

import { getBasePath, withBasePath } from "../api/public-url.js";
import { getSiteOrigin, type SiteUrlConfig } from "../api/site-origin.js";
import { getRuntimeHolder } from "../astro/runtime-holder.js";
import type { ContentSeo } from "../database/repositories/types.js";
import type { PageMetadataContribution, PublicPageContext } from "../plugins/types.js";
import { getRequestContext } from "../request-context.js";
import type { CollectionSeoSchemaType } from "../schema/types.js";
import { resolveExplicitCanonicalUrl, resolvePageCanonicalUrl } from "../seo/canonical.js";
import { resolveValidSeoImageUrl } from "../seo/media-url.js";
import { resolveEntryPublicUrl } from "../seo/public-url.js";
import { getSiteSettings, peekLoadedSiteSettings } from "../settings/index.js";
import type { SeoSettings, SiteSettings } from "../settings/types.js";
import { absolutizeMediaUrl, resolvePrimaryImageUrl } from "./absolute-url.js";
import { type EntryHeadMetadata, peekEntryHeadMetadata } from "./entry-head-metadata.js";
import { applyJsonLdNodeContributions, buildCorePageGraph } from "./jsonld-graph.js";
import { peekSeoPanel } from "./seo-panel.js";

export interface GenerateBaseSeoOptions {
	siteSettings?: Partial<SiteSettings> | null;
	schemaType?: CollectionSeoSchemaType;
	trailingSlash?: "always" | "never" | "ignore";
	/**
	 * When false, omits the `"primary"` JSON-LD contribution so the caller
	 * (such as `EmDashHead.astro`) can pass a `coreGraph` to
	 * `resolvePageMetadata()` and let `jsonld-node` contributions extend it.
	 */
	includeJsonLd?: boolean;
}

/**
 * Generate base metadata contributions from a page context's SEO data.
 *
 * @param page - Page context produced by the runtime for the current request.
 * @param defaultOgImage - Optional site-wide fallback image URL, used when
 *   the page has no own OG image (i.e., neither `seo.ogImage` nor `image`).
 * @param config - The EmDash config, for its `siteUrl`.
 * @param options - Optional graph and canonicalization options.
 */
export function generateBaseSeoContributions(
	page: PublicPageContext,
	defaultOgImage?: string | null,
	config?: SiteUrlConfig,
	options: GenerateBaseSeoOptions = {},
): PageMetadataContribution[] {
	const contributions: PageMetadataContribution[] = [];

	const description = page.description;
	const ogTitle = page.seo?.ogTitle ?? page.pageTitle ?? page.title;
	const ogDescription = page.seo?.ogDescription || description;
	const ogImage = resolvePrimaryImageUrl(page, defaultOgImage, config, options.siteSettings?.url);
	const robots = page.seo?.robots;
	const canonical = resolvePageCanonicalUrl(page, {
		siteUrl: page.siteUrl ?? options.siteSettings?.url,
		config,
		trailingSlash: options.trailingSlash,
	});
	const siteName = page.siteName ?? options.siteSettings?.title;

	// -- Meta tags --

	if (description) {
		contributions.push({ kind: "meta", name: "description", content: description });
	}

	if (robots) {
		contributions.push({ kind: "meta", name: "robots", content: robots });
	}

	// -- Canonical link --

	if (canonical) {
		contributions.push({ kind: "link", rel: "canonical", href: canonical });
	}

	// -- Open Graph --

	contributions.push({
		kind: "property",
		property: "og:type",
		content: page.pageType === "article" ? "article" : "website",
	});

	if (ogTitle) {
		contributions.push({ kind: "property", property: "og:title", content: ogTitle });
	}

	if (ogDescription) {
		contributions.push({ kind: "property", property: "og:description", content: ogDescription });
	}

	if (ogImage) {
		contributions.push({ kind: "property", property: "og:image", content: ogImage });
	}

	if (canonical) {
		contributions.push({ kind: "property", property: "og:url", content: canonical });
	}

	if (siteName) {
		contributions.push({ kind: "property", property: "og:site_name", content: siteName });
	}

	// -- Twitter Card --

	contributions.push({
		kind: "meta",
		name: "twitter:card",
		content: ogImage ? "summary_large_image" : "summary",
	});

	if (ogTitle) {
		contributions.push({ kind: "meta", name: "twitter:title", content: ogTitle });
	}

	if (ogDescription) {
		contributions.push({ kind: "meta", name: "twitter:description", content: ogDescription });
	}

	if (ogImage) {
		contributions.push({ kind: "meta", name: "twitter:image", content: ogImage });
	}

	// -- Article metadata --

	if (page.pageType === "article" && page.articleMeta) {
		const { publishedTime, modifiedTime, author } = page.articleMeta;
		if (publishedTime) {
			contributions.push({
				kind: "property",
				property: "article:published_time",
				content: publishedTime,
			});
		}
		if (modifiedTime) {
			contributions.push({
				kind: "property",
				property: "article:modified_time",
				content: modifiedTime,
			});
		}
		if (author) {
			contributions.push({
				kind: "property",
				property: "article:author",
				content: author,
			});
		}
	}

	// -- JSON-LD --

	if (options.includeJsonLd !== false) {
		const pageWithCanonical =
			canonical && canonical !== page.canonical ? { ...page, canonical } : page;
		const coreGraph = buildCorePageGraph(pageWithCanonical, {
			defaultOgImage: defaultOgImage ?? null,
			config,
			siteSettings: options.siteSettings,
			schemaType: options.schemaType,
			trailingSlash: options.trailingSlash,
		});
		const assembled = applyJsonLdNodeContributions(coreGraph, []);
		if (assembled) {
			contributions.push({ kind: "jsonld", id: "primary", graph: assembled });
		}
	}

	return contributions;
}

type SeoConfig = SiteUrlConfig & {
	trailingSlash?: "always" | "never" | "ignore";
	siteSettings?: Partial<SiteSettings> | null;
};

interface ResolvedSeoHead {
	hookPage: PublicPageContext;
	page: PublicPageContext;
	coreGraph: ReturnType<typeof buildCorePageGraph>;
	defaultOgImage: string | null;
	schemaType?: CollectionSeoSchemaType;
}

type SeoPanelOverlay = {
	seo: ContentSeo | null;
	headMetadata: EntryHeadMetadata | null;
	siteUrl: string;
	awaitingSettings: boolean;
	trailingSlash: SeoConfig["trailingSlash"];
	siteSettings: SeoConfig["siteSettings"];
	promise: Promise<ResolvedSeoHead>;
};

const OVERLAYS_KEY = Symbol.for("emdash:seo-panel-overlays");
const REQUEST_OVERLAYS_KEY = Symbol.for("emdash:seo-panel-request-overlays");
const g = globalThis as Record<symbol, unknown>;
const seoPanelOverlays =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton shared across SSR chunks
	(g[OVERLAYS_KEY] as WeakMap<PublicPageContext, SeoPanelOverlay> | undefined) ??
	(() => {
		const cache = new WeakMap<PublicPageContext, SeoPanelOverlay>();
		g[OVERLAYS_KEY] = cache;
		return cache;
	})();
const requestSeoPanelOverlays =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton shared across SSR chunks
	(g[REQUEST_OVERLAYS_KEY] as
		| WeakMap<object, WeakMap<PublicPageContext, SeoPanelOverlay>>
		| undefined) ??
	(() => {
		const cache = new WeakMap<object, WeakMap<PublicPageContext, SeoPanelOverlay>>();
		g[REQUEST_OVERLAYS_KEY] = cache;
		return cache;
	})();

function getOverlayStore(
	requestContext: object | undefined,
): WeakMap<PublicPageContext, SeoPanelOverlay> {
	if (!requestContext) return seoPanelOverlays;
	let store = requestSeoPanelOverlays.get(requestContext);
	if (!store) {
		store = new WeakMap<PublicPageContext, SeoPanelOverlay>();
		requestSeoPanelOverlays.set(requestContext, store);
	}
	return store;
}

/**
 * Resolve the page context for rendering.
 *
 * Overlays the entry's SEO panel values when primed for this request, computes
 * the canonical URL from shared entry routing metadata (zero DB queries, from
 * request cache) or normalized request URL fallback, and attaches the resolved
 * graph site URL and core node `@id` map (`graphIds`).
 *
 * The first component to render determines the context shared by both hooks.
 * The head can use settings loaded after a body fragment ran.
 */
export async function resolveSeoPanelPage(
	page: PublicPageContext,
	siteUrl?: string,
	config?: SeoConfig,
): Promise<PublicPageContext> {
	return (await resolveSeoHead(page, siteUrl, config)).hookPage;
}

export async function resolveBodyHookPage(
	page: PublicPageContext,
	config?: SeoConfig,
): Promise<PublicPageContext> {
	// The first fragment runs both hooks, so its graph needs the same settings as the head.
	const hooks = getRuntimeHolder().instance?.hooks;
	if (hooks && !hooks.hasHooks("page:fragments") && !hooks.hasHooks("page:metadata")) {
		return resolveSeoPanelPage(page, undefined, config);
	}
	const siteSettings = await getSiteSettings();
	return resolveSeoPanelPage(page, undefined, { ...config, siteSettings });
}

export async function resolveSeoHead(
	page: PublicPageContext,
	siteUrl?: string,
	config?: SeoConfig,
): Promise<ResolvedSeoHead> {
	const requestContext = getRequestContext();
	const overlayStore = getOverlayStore(requestContext);
	const seo = page.content ? await peekSeoPanel(page.content.collection, page.content.id) : null;
	const headMetadata = page.content
		? await peekEntryHeadMetadata(page.content.collection, page.content.id)
		: null;
	const trailingSlash = config?.trailingSlash;
	const loadedSiteSettings = config?.siteSettings ?? (await peekLoadedSiteSettings());

	const cached = overlayStore.get(page);
	const siteSettings = loadedSiteSettings ?? {};

	const resolvedSiteUrl =
		siteUrl ||
		page.siteUrl ||
		siteSettings.url ||
		(URL.canParse(page.url) ? getSiteOrigin(new URL(page.url), config) : "");

	let priorHooks: Promise<ResolvedSeoHead> | undefined;
	if (
		cached &&
		cached.seo === seo &&
		cached.headMetadata === headMetadata &&
		cached.trailingSlash === trailingSlash
	) {
		if (requestContext && !siteUrl && !loadedSiteSettings) return cached.promise;
		const sameSite = cached.siteUrl === resolvedSiteUrl;
		if (sameSite && cached.siteSettings === loadedSiteSettings) return cached.promise;
		// A body fragment can run both hooks before the head loads settings. Keep
		// their cache identity, but render the head with the full settings snapshot.
		if (
			requestContext &&
			(sameSite || (cached.awaitingSettings && resolvedSiteUrl === siteSettings.url))
		) {
			priorHooks = cached.promise;
		}
	}

	const promise = (async () => {
		const basePath = getBasePath();
		const publicSiteUrl =
			resolvedSiteUrl && URL.canParse(resolvedSiteUrl)
				? withBasePath(resolvedSiteUrl, basePath)
				: resolvedSiteUrl;

		let nextPage = seo ? applySeoPanelToPageContext(page, seo, { siteUrl: resolvedSiteUrl }) : page;

		const entryPublicUrl =
			headMetadata && resolvedSiteUrl
				? await resolveEntryPublicUrl({
						...headMetadata,
						siteUrl: resolvedSiteUrl,
						basePath,
						trailingSlash,
					})
				: null;

		const resolvedCanonical = resolvePageCanonicalUrl(nextPage, {
			siteUrl: publicSiteUrl || undefined,
			config,
			trailingSlash,
			entryPublicUrl,
		});

		if (resolvedCanonical && resolvedCanonical !== nextPage.canonical) {
			nextPage = { ...nextPage, canonical: resolvedCanonical };
		}

		const defaultOgImage = absolutizeMediaUrl(
			siteSettings.seo?.defaultOgImage?.url,
			siteSettings.url,
			nextPage,
			config,
		);
		const coreGraph = buildCorePageGraph(
			publicSiteUrl && !nextPage.siteUrl ? { ...nextPage, siteUrl: publicSiteUrl } : nextPage,
			{
				defaultOgImage,
				config,
				siteSettings,
				schemaType: headMetadata?.schemaType,
				trailingSlash,
				basePath,
			},
		);
		const resolved = {
			...nextPage,
			siteUrl: coreGraph.siteUrl || nextPage.siteUrl,
			graphIds: Object.fromEntries(coreGraph.ids),
		};
		return {
			page: resolved,
			hookPage: priorHooks ? (await priorHooks).hookPage : resolved,
			coreGraph,
			defaultOgImage,
			schemaType: headMetadata?.schemaType,
		};
	})();

	const entry: SeoPanelOverlay = {
		seo,
		headMetadata,
		siteUrl: resolvedSiteUrl,
		awaitingSettings: !siteUrl && !page.siteUrl && !loadedSiteSettings,
		trailingSlash,
		siteSettings: loadedSiteSettings,
		promise,
	};
	overlayStore.set(page, entry);
	try {
		return await promise;
	} catch (error) {
		if (overlayStore.get(page) === entry) {
			overlayStore.delete(page);
		}
		throw error;
	}
}

/**
 * Overlay a content entry's SEO panel data onto the page context.
 *
 * `<EmDashHead>` applies this overlay before anything consumes the context:
 * editor-set panel values override whatever the template passed in, and
 * because the overlaid context feeds plugin hooks, the base contributions,
 * and the JSON-LD builders alike, structured data and head tags always
 * agree. Plugins still override the rendered output via first-wins dedup.
 *
 * The `<title>` element itself stays the template's responsibility --
 * head components can't replace it -- so `seo.title` feeds
 * `og:title` / `twitter:title` / the JSON-LD headline only. Templates that
 * want the panel title in `<title>` keep using `getSeoMeta()`.
 *
 * Unset panel fields fall back to the template-provided values, so pages
 * without SEO data are unaffected.
 */
export function applySeoPanelToPageContext(
	page: PublicPageContext,
	seo: ContentSeo,
	options: { siteUrl?: string | null } = {},
): PublicPageContext {
	const siteUrl = options.siteUrl ?? undefined;
	const image = resolveValidSeoImageUrl(seo.image, siteUrl);
	const canonical = seo.canonical ? resolveExplicitCanonicalUrl(seo.canonical, siteUrl) : null;

	return {
		...page,
		description: seo.description || page.description,
		canonical: canonical || page.canonical,
		// Mirror the resolved image into the top-level field too, so consumers
		// reading page.image (e.g. page:metadata hooks) agree with og:image and
		// the JSON-LD graph.
		image: image || page.image,
		seo: {
			...page.seo,
			ogTitle: seo.title || page.seo?.ogTitle,
			ogDescription: seo.description || page.seo?.ogDescription,
			ogImage: image || page.seo?.ogImage,
			robots: seo.noIndex ? "noindex, nofollow" : page.seo?.robots,
		},
	};
}

/**
 * Generate site-level SEO metadata contributions from SiteSettings.seo.
 *
 * These tags apply to every page (search engine ownership verification),
 * so they're sourced from site settings rather than per-page context.
 * Returns an empty array when no relevant settings are configured.
 */
export function generateSiteSeoContributions(
	seoSettings: SeoSettings | undefined,
): PageMetadataContribution[] {
	const contributions: PageMetadataContribution[] = [];

	if (!seoSettings) {
		return contributions;
	}

	if (seoSettings.googleVerification) {
		contributions.push({
			kind: "meta",
			name: "google-site-verification",
			content: seoSettings.googleVerification,
		});
	}

	if (seoSettings.bingVerification) {
		contributions.push({
			kind: "meta",
			name: "msvalidate.01",
			content: seoSettings.bingVerification,
		});
	}

	return contributions;
}
