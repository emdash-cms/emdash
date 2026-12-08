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
 *   3. the **Site URL** setting (`site:url`), origin only; plain HTTP only on loopback
 *   4. the origin recorded during setup (`emdash:site_url`), when the caller supplies it
 *   5. the request's own origin, only in {@link getSiteOrigin} and only when
 *      none of the above is known
 *
 * Public pages, sitemaps and `robots.txt` use `order: "setting-first"`, which
 * moves the **Site URL** (any http or https URL) ahead of steps 1 and 2, so a
 * site whose CMS is configured on one host can publish under another.
 *
 * The setup origin is a record of the host setup ran on, so only callers with
 * no browser on the site to follow (emails, plugin `site.url`, background
 * work) supply it. Request-time values stop at the Site URL so a site reachable
 * on several hostnames with none chosen keeps working on each of them.
 *
 * Workers-safe: no Node.js imports beyond the request context.
 */

import { getRequestContext } from "../request-context.js";

/** Minimal config shape — avoids importing the full EmDashConfig type tree. */
export interface SiteUrlConfig {
	siteUrl?: string;
}

export interface SiteOriginSources {
	config?: SiteUrlConfig;
	/**
	 * The stored `site:url` setting. When omitted, the value this isolate last
	 * read from the database is used (see {@link rememberSiteUrlSetting}).
	 */
	siteUrlSetting?: unknown;
	/** The `emdash:site_url` option recorded during setup. */
	setupUrl?: unknown;
	/** `"setting-first"` for public pages, sitemaps and `robots.txt`. */
	order?: "configured-first" | "setting-first";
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

interface RememberedSiteUrl {
	known: boolean;
	value: unknown;
}

const REMEMBERED_KEY = Symbol.for("emdash:site-origin:site-url-setting");
const g = globalThis as Record<symbol, unknown>;
const remembered: RememberedSiteUrl =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[REMEMBERED_KEY] as RememberedSiteUrl | undefined) ??
	(() => {
		const r: RememberedSiteUrl = { known: false, value: undefined };
		g[REMEMBERED_KEY] = r;
		return r;
	})();

/**
 * Record the `site:url` value this isolate read from the configured database,
 * so request-time callers can honour it without a query of their own.
 */
export function rememberSiteUrlSetting(value: unknown): void {
	if (getRequestContext()?.dbIsIsolated) return;
	remembered.known = true;
	remembered.value = value;
}

/** @internal Test-only. */
export function _forgetSiteUrlSetting(): void {
	remembered.known = false;
	remembered.value = undefined;
}

function rememberedSiteUrlSetting(): unknown {
	// Playground and preview databases are not the one the value was read from.
	if (!remembered.known || getRequestContext()?.dbIsIsolated) return undefined;
	return remembered.value;
}

/** The site's known origin in the precedence above, or `undefined` when none is known. */
export function resolveSiteOrigin(sources: SiteOriginSources = {}): string | undefined {
	const siteUrlSetting =
		"siteUrlSetting" in sources ? sources.siteUrlSetting : rememberedSiteUrlSetting();
	if (sources.order === "setting-first") {
		return (
			httpOrigin(siteUrlSetting) ??
			getConfiguredOrigin(sources.config) ??
			httpOrigin(sources.setupUrl)
		);
	}
	return (
		getConfiguredOrigin(sources.config) ??
		siteUrlSettingOrigin(siteUrlSetting) ??
		httpOrigin(sources.setupUrl)
	);
}

/**
 * The site's canonical origin. Falls back to the request's own origin only
 * when no origin is known: local development, first run before setup, and
 * sites that have chosen none.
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
 * passkey ceremonies and same-origin redirect checks: the configured origin
 * (behind a proxy the request URL is internal), else the request's own.
 * Not for values that leave the request; use {@link getSiteOrigin}.
 */
export function getBrowserOrigin(requestUrl: URL, config?: SiteUrlConfig): string {
	// oxlint-disable-next-line emdash/no-request-origin -- request checks compare with the host the browser used
	return getConfiguredOrigin(config) ?? requestUrl.origin;
}
