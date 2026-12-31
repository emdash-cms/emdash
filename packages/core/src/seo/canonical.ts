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

import { getBasePath, stripUrlFragment, withBasePath } from "../api/public-url.js";
import { getSiteOrigin, type SiteUrlConfig } from "../api/site-origin.js";
import { HOST_CREDENTIAL_QUERY_PARAMS } from "../plugins/hook-declarations.js";
import type { PublicPageContext } from "../plugins/types.js";
import { resolveSeoCanonicalUrl } from "./media-url.js";

const TRAILING_SLASH_RE = /\/$/;
const PERCENT_ESCAPE_RE = /%[a-f\d]{2}/gi;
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

function canonicalParams(
	source: URLSearchParams,
	names: readonly string[] = [],
	existing?: URLSearchParams,
) {
	const params = new URLSearchParams();
	for (const name of new Set(names)) {
		if (!name || HOST_CREDENTIAL_QUERY_PARAMS.has(name) || existing?.has(name)) continue;
		for (const value of source.getAll(name)) {
			if (value) params.append(name, value);
		}
	}
	return params;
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
	const trimmed = stripUrlFragment(rawUrl);
	if (!trimmed || !ABSOLUTE_HTTP_URL_RE.test(trimmed) || !URL.canParse(trimmed)) {
		return null;
	}
	const parsed = new URL(trimmed);
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return null;
	}

	if (options.trailingSlash) {
		parsed.pathname = normalizeCanonicalPath(parsed.pathname, options.trailingSlash);
	}

	parsed.search = options.canonicalQueryParams?.length
		? canonicalParams(parsed.searchParams, options.canonicalQueryParams).toString()
		: "";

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
	const parsedRequest = new URL(stripUrlFragment(requestUrl));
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
	const trimmed = stripUrlFragment(canonical);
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
	const ua = new URL(stripUrlFragment(a));
	const ub = new URL(stripUrlFragment(b));
	if (options?.trailingSlash === "always" || options?.trailingSlash === "never") {
		ua.pathname = normalizeCanonicalPath(ua.pathname, options.trailingSlash);
		ub.pathname = normalizeCanonicalPath(ub.pathname, options.trailingSlash);
	} else {
		ua.pathname = normalizeCanonicalPath(ua.pathname, "never");
		ub.pathname = normalizeCanonicalPath(ub.pathname, "never");
	}
	const normalizeEscapes = (url: URL) =>
		url.href.replace(PERCENT_ESCAPE_RE, (escape) => escape.toUpperCase());
	return normalizeEscapes(ua) === normalizeEscapes(ub);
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
		basePath?: string;
	} = {},
): string | null {
	if (page.canonical) {
		const siteUrl =
			options.siteUrl ||
			page.siteUrl ||
			(URL.canParse(page.url) ? getSiteOrigin(new URL(page.url), options.config) : undefined);
		const explicit = resolveExplicitCanonicalUrl(
			page.canonical,
			siteUrl && URL.canParse(siteUrl)
				? withBasePath(siteUrl, options.basePath ?? getBasePath())
				: siteUrl,
		);
		if (explicit) {
			// A self-override must use the same slash form as the sitemap and hreflang.
			return options.entryPublicUrl && canonicalUrlsMatch(explicit, options.entryPublicUrl, options)
				? (resolveExplicitCanonicalUrl(options.entryPublicUrl) ?? explicit)
				: explicit;
		}
	}
	if (options.entryPublicUrl) {
		const fromEntry = resolveExplicitCanonicalUrl(options.entryPublicUrl);
		if (fromEntry) {
			if (!page.canonicalQueryParams?.length || !URL.canParse(page.url)) return fromEntry;
			const target = new URL(fromEntry);
			const request = new URL(stripUrlFragment(page.url));
			const extra = canonicalParams(
				request.searchParams,
				page.canonicalQueryParams,
				target.searchParams,
			);
			if (extra.size) target.search += `${target.search ? "&" : ""}${extra}`;
			return target.href;
		}
	}
	return buildRequestCanonicalUrl(page.url, {
		siteUrl: options.siteUrl ?? page.siteUrl,
		config: options.config,
		canonicalQueryParams: page.canonicalQueryParams,
		trailingSlash: options.trailingSlash,
	});
}
