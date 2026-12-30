/**
 * The site's canonical origin.
 *
 * Every server value that names the site to someone outside the current
 * request (email links, redirects, discovery documents, callback URLs, feeds,
 * sitemaps, URLs handed to other services) comes from {@link getSiteOrigin} or
 * {@link resolveSiteOrigin}. Precedence:
 *
 *   1. `config.siteUrl` (from `astro.config.mjs`, origin-normalized at startup)
 *   2. `EMDASH_SITE_URL`, then `SITE_URL`, read from `process.env` at runtime
 *   3. the **Site URL** setting (`site:url`), origin only; plain HTTP only on
 *      loopback, when the caller supplies it
 *   4. the origin recorded during setup (`emdash:site_url`), when the caller
 *      supplies it
 *   5. the request's own origin, only in {@link getSiteOrigin} and only when
 *      none of the above is known
 *
 * Stored values are supplied only by callers that read them from the database
 * themselves: emails, plugin `site.url` and media usage. Authentication,
 * redirects and discovery documents use the configured origin, else the
 * request's, so a CMS served on another host than its **Site URL**, or a
 * staging copy of a production database, keeps signing in where it is. Public
 * pages, sitemaps and `robots.txt` put the **Site URL** first themselves.
 *
 * Workers-safe: no Node.js imports.
 */

/** Minimal config shape — avoids importing the full EmDashConfig type tree. */
export interface SiteUrlConfig {
	siteUrl?: string;
}

export interface SiteOriginSources {
	config?: SiteUrlConfig;
	/** The stored `site:url` setting. */
	siteUrlSetting?: unknown;
	/** The `emdash:site_url` option recorded during setup. */
	setupUrl?: unknown;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Reads `process.env`, not `import.meta.env`: Vite inlines `import.meta.env` at
 * build time, and container deployments set these at runtime. On Workers
 * `process.env` is empty unless `nodejs_compat_populate_process_env` is on.
 */
let _envSiteUrl: string | undefined | null = null;

/** @internal Reset cached env values — test-only. */
export function _resetEnvSiteUrlCache(): void {
	_envSiteUrl = null;
}

export function getEnvSiteUrl(): string | undefined {
	if (_envSiteUrl !== null) return _envSiteUrl || undefined;
	try {
		const value =
			(typeof process !== "undefined" && process.env?.EMDASH_SITE_URL) ||
			(typeof process !== "undefined" && process.env?.SITE_URL) ||
			"";
		if (value) {
			const parsed = new URL(value);
			_envSiteUrl =
				parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : "";
		} else {
			_envSiteUrl = "";
		}
	} catch {
		_envSiteUrl = "";
	}
	return _envSiteUrl || undefined;
}

/** The operator-configured origin: `config.siteUrl`, then the env vars. */
export function getConfiguredOrigin(config?: SiteUrlConfig): string | undefined {
	return config?.siteUrl || getEnvSiteUrl() || undefined;
}

/** Sign-in tokens travel in links built from this, so plain HTTP is only accepted for loopback hosts. */
export function siteUrlSettingOrigin(value: unknown): string | undefined {
	if (typeof value !== "string" || !URL.canParse(value)) return undefined;
	const url = new URL(value);
	if (url.protocol === "https:") return url.origin;
	if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) return url.origin;
	return undefined;
}

function httpOrigin(value: unknown): string | undefined {
	if (typeof value !== "string" || !URL.canParse(value)) return undefined;
	const url = new URL(value);
	return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
}

/** The site's known origin in the precedence above, or `undefined` when none is known. */
export function resolveSiteOrigin(sources: SiteOriginSources = {}): string | undefined {
	return (
		getConfiguredOrigin(sources.config) ??
		siteUrlSettingOrigin(sources.siteUrlSetting) ??
		httpOrigin(sources.setupUrl)
	);
}

/**
 * The site's canonical origin. Falls back to the request's own origin only
 * when no origin is known: local development, first run before setup, and
 * sites that have configured none.
 *
 * @param requestUrl The request URL (`new URL(request.url)` or `Astro.url`)
 * @param config The EmDash config (`locals.emdash?.config`)
 * @param stored Stored values the caller has already read
 */
export function getSiteOrigin(
	requestUrl: URL,
	config?: SiteUrlConfig,
	stored?: Omit<SiteOriginSources, "config">,
): string {
	// oxlint-disable-next-line emdash/no-request-origin -- the one fallback to the request when no origin is known
	return resolveSiteOrigin({ ...stored, config }) ?? requestUrl.origin;
}

/**
 * The origin the browser sent this request to, for request checks such as
 * passkey ceremonies, same-origin checks and whether a cookie is `Secure`:
 * the configured origin (behind a proxy the request URL is internal), else
 * the request's own. Not for values that leave the request; use
 * {@link getSiteOrigin}.
 */
export function getBrowserOrigin(requestUrl: URL, config?: SiteUrlConfig): string {
	// oxlint-disable-next-line emdash/no-request-origin -- request checks compare with the host the browser used
	return getConfiguredOrigin(config) ?? requestUrl.origin;
}
