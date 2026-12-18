/**
 * Canonical URL normalization and resolution.
 *
 * Implements Google Search Central canonicalization rules:
 * - Always absolute http(s) URL, never a fragment.
 * - Query parameters are stripped by default; callers opt in specific
 *   identifying parameters (such as `["cursor"]` on cursor-paginated archives)
 *   via `canonicalQueryParams`, preserved in the listed order when non-empty.
 * - Request paths on custom routes follow Astro's `trailingSlash` setting so
 *   `/about` and `/about/` resolve to the same canonical.
 */

import { getSiteOrigin, type SiteUrlConfig } from "../api/site-origin.js";
import { HOST_CREDENTIAL_QUERY_PARAMS } from "../plugins/hook-declarations.js";
import type { PublicPageContext } from "../plugins/types.js";
import { resolveSeoCanonicalUrl } from "./media-url.js";

const TRAILING_SLASH_RE = /\/$/;
const ABSOLUTE_HTTP_URL_RE = /^https?:\/\//i;

export interface NormalizeCanonicalUrlOptions {
	/** Query parameter names that identify a distinct page (e.g. `["cursor"]`). */
	canonicalQueryParams?: readonly string[];
	/** Astro's `trailingSlash` policy for path normalization. */
	trailingSlash?: "always" | "never" | "ignore";
}

/**
 * Normalize a pathname according to Astro's `trailingSlash` setting.
 * Root `"/"` is always `"/"`.
 */
export function normalizeCanonicalPath(
	pathname: string,
	trailingSlash?: "always" | "never" | "ignore",
): string {
	const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
	if (path === "/") return "/";
	if (trailingSlash === "always") {
		return path.endsWith("/") ? path : `${path}/`;
	}
	if (trailingSlash === "never") {
		return path.replace(TRAILING_SLASH_RE, "") || "/";
	}
	return path;
}

/**
 * Normalize a URL string into a canonical URL:
 * - drops fragments (`#...`)
 * - filters query parameters to only non-empty values for `canonicalQueryParams`
 *   in the order listed (strips all query params when omitted/empty)
 * - optionally applies Astro's `trailingSlash` policy to the pathname
 *
 * Returns `null` for non-http(s) or unparseable URLs.
 */
export function normalizeCanonicalUrl(
	rawUrl: string,
	options: NormalizeCanonicalUrlOptions = {},
): string | null {
	const trimmed = rawUrl.trim();
	if (!trimmed || !ABSOLUTE_HTTP_URL_RE.test(trimmed) || !URL.canParse(trimmed)) {
		return null;
	}
	const parsed = new URL(trimmed);
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return null;
	}

	parsed.hash = "";

	if (options.trailingSlash) {
		parsed.pathname = normalizeCanonicalPath(parsed.pathname, options.trailingSlash);
	}

	const originalParams = new URLSearchParams(parsed.search);
	const nextParams = new URLSearchParams();
	if (options.canonicalQueryParams && options.canonicalQueryParams.length > 0) {
		const seen = new Set<string>();
		for (const name of options.canonicalQueryParams) {
			if (!name || seen.has(name) || HOST_CREDENTIAL_QUERY_PARAMS.has(name)) continue;
			seen.add(name);
			const value = originalParams.get(name);
			if (value !== null && value !== "") {
				nextParams.set(name, value);
			}
		}
	}
	parsed.search = nextParams.toString();

	return parsed.toString();
}

/**
 * Resolve a custom route's fallback canonical URL from site origin (or request
 * origin when `siteUrl` is unset), normalizing the request pathname with
 * Astro's `trailingSlash` policy and filtering query parameters.
 */
export function buildRequestCanonicalUrl(
	requestUrl: string,
	options: {
		siteUrl?: string | null;
		config?: SiteUrlConfig;
		canonicalQueryParams?: readonly string[];
		trailingSlash?: "always" | "never" | "ignore";
	} = {},
): string | null {
	if (!requestUrl || !URL.canParse(requestUrl)) return null;
	const parsedRequest = new URL(requestUrl);
	if (parsedRequest.protocol !== "http:" && parsedRequest.protocol !== "https:") {
		return null;
	}

	let origin: string;
	const candidate = options.siteUrl?.trim();
	if (candidate && ABSOLUTE_HTTP_URL_RE.test(candidate) && URL.canParse(candidate)) {
		origin = new URL(candidate).origin;
	} else {
		origin = getSiteOrigin(parsedRequest, options.config);
	}

	const target = new URL(origin);
	target.pathname = parsedRequest.pathname;
	target.search = parsedRequest.search;
	return normalizeCanonicalUrl(target.toString(), {
		canonicalQueryParams: options.canonicalQueryParams,
		trailingSlash: options.trailingSlash,
	});
}

/**
 * Resolve an explicit canonical override (from template or SEO panel) into an
 * absolute, fragment-free canonical URL.
 *
 * Explicit overrides keep their own path and query string intact (only
 * resolving relative paths against `siteUrl` and stripping any fragment),
 * because an editor or template deliberately pointed at that exact URL.
 */
export function resolveExplicitCanonicalUrl(
	canonical: string,
	siteUrl?: string | null,
): string | null {
	const trimmed = canonical.trim();
	if (!trimmed) return null;
	const resolved = resolveSeoCanonicalUrl(trimmed, siteUrl || undefined);
	if (!ABSOLUTE_HTTP_URL_RE.test(resolved) || !URL.canParse(resolved)) {
		return null;
	}
	const parsed = new URL(resolved);
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return null;
	}
	if (parsed.search) {
		const rawPairs = parsed.search.slice(1).split("&");
		const keptPairs: string[] = [];
		let removedAny = false;
		for (const pair of rawPairs) {
			const eq = pair.indexOf("=");
			const rawKey = eq === -1 ? pair : pair.slice(0, eq);
			let decodedKey = rawKey;
			try {
				decodedKey = decodeURIComponent(rawKey.replaceAll("+", " "));
			} catch {
				// Keep rawKey if malformed percent-encoding.
			}
			if (HOST_CREDENTIAL_QUERY_PARAMS.has(decodedKey)) {
				removedAny = true;
			} else {
				keptPairs.push(pair);
			}
		}
		if (removedAny) {
			parsed.search = keptPairs.length > 0 ? `?${keptPairs.join("&")}` : "";
		}
	}
	parsed.hash = "";
	return parsed.toString();
}

/**
 * Compare two canonical URLs after normalizing fragments, origin case, and
 * optional trailing-slash policy. Used to detect whether an editor's canonical
 * override points away from an entry's own public URL (e.g. for sitemap
 * exclusion) without dropping self-canonicals that differ only in trailing
 * slash form.
 */
export function canonicalUrlsMatch(
	a: string,
	b: string,
	options?: { trailingSlash?: "always" | "never" | "ignore" },
): boolean {
	if (!URL.canParse(a) || !URL.canParse(b)) return a.trim() === b.trim();
	const ua = new URL(a);
	const ub = new URL(b);
	ua.hash = "";
	ub.hash = "";
	if (options?.trailingSlash === "always" || options?.trailingSlash === "never") {
		ua.pathname = normalizeCanonicalPath(ua.pathname, options.trailingSlash);
		ub.pathname = normalizeCanonicalPath(ub.pathname, options.trailingSlash);
	} else {
		ua.pathname = normalizeCanonicalPath(ua.pathname, "never");
		ub.pathname = normalizeCanonicalPath(ub.pathname, "never");
	}
	return ua.toString() === ub.toString();
}

/**
 * Resolve the effective canonical URL for a page context.
 *
 * Uses an explicit `page.canonical` (from template or SEO panel overlay) first,
 * resolved to an absolute URL without fragments or host-credential parameters.
 * Falls back to `entryPublicUrl` (resolved via `resolveEntryPublicUrl`) for
 * content pages, preserving any allowlisted `canonicalQueryParams` from the
 * request URL, and otherwise normalizes the request URL under the site origin
 * with `trailingSlash` and `canonicalQueryParams`.
 */
export function resolvePageCanonicalUrl(
	page: PublicPageContext,
	options: {
		siteUrl?: string | null;
		config?: SiteUrlConfig;
		trailingSlash?: "always" | "never" | "ignore";
		entryPublicUrl?: string | null;
	} = {},
): string | null {
	if (page.canonical) {
		const explicit = resolveExplicitCanonicalUrl(page.canonical, options.siteUrl ?? page.siteUrl);
		if (explicit) return explicit;
	}
	if (options.entryPublicUrl) {
		let entryTarget = options.entryPublicUrl;
		if (
			page.canonicalQueryParams &&
			page.canonicalQueryParams.length > 0 &&
			page.url &&
			URL.canParse(page.url) &&
			URL.canParse(entryTarget)
		) {
			const requestSearch = new URL(page.url).search;
			if (requestSearch) {
				const withRequestQuery = new URL(entryTarget);
				withRequestQuery.search = requestSearch;
				entryTarget = withRequestQuery.toString();
			}
		}
		const fromEntry = normalizeCanonicalUrl(entryTarget, {
			canonicalQueryParams: page.canonicalQueryParams,
		});
		if (fromEntry) return fromEntry;
	}
	return buildRequestCanonicalUrl(page.url, {
		siteUrl: options.siteUrl ?? page.siteUrl,
		config: options.config,
		canonicalQueryParams: page.canonicalQueryParams,
		trailingSlash: options.trailingSlash,
	});
}
