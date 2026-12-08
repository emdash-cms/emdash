/**
 * Base-path helpers and the passkey origin allow-list. The site's origin is
 * decided in `site-origin.ts`.
 *
 * Workers-safe: no Node.js imports.
 */

import { _resetEnvSiteUrlCache, getSiteOrigin, type SiteUrlConfig } from "./site-origin.js";

export {
	getConfiguredOrigin,
	getEnvSiteUrl,
	getSiteOrigin,
	type SiteUrlConfig,
} from "./site-origin.js";

const TRAILING_SLASH_RE = /\/$/;

/** @internal Reset cached env values — test-only. */
export function _resetEnvCache(): void {
	_resetEnvSiteUrlCache();
	_envAllowedOrigins = null;
}

/**
 * The site's canonical origin.
 *
 * @deprecated Use `getSiteOrigin`. Kept for plugins that import it from
 * `emdash/api/route-utils`.
 */
export function getPublicOrigin(url: URL, config?: SiteUrlConfig): string {
	return getSiteOrigin(url, config);
}

/**
 * Resolve additional accepted passkey origins from runtime environment.
 *
 * Reads `EMDASH_ALLOWED_ORIGINS` (comma-separated list of origins) for
 * multi-origin deployments where the same RP is reachable under several
 * hostnames sharing the registrable parent domain (e.g. apex + preview).
 *
 * Each entry is parsed via `new URL()` and reduced to its `origin`. Unlike
 * `getEnvSiteUrl` (which silently falls back to `url.origin` on bad input),
 * this throws on any unparseable or non-http(s) entry — `EMDASH_ALLOWED_ORIGINS`
 * is an allowlist for passkey verification, so silently dropping a typo would
 * surface as "I can't authenticate on this origin" with no diagnostic. Fail
 * loud at first read.
 *
 * Uses `process.env` (Vite leaves it untouched at runtime). Result is cached
 * on success.
 */
let _envAllowedOrigins: string[] | null = null;

export function getEnvAllowedOrigins(): string[] {
	if (_envAllowedOrigins !== null) return _envAllowedOrigins;
	const raw = typeof process !== "undefined" ? process.env?.EMDASH_ALLOWED_ORIGINS || "" : "";
	const parsed: string[] = [];
	for (const entry of raw.split(",")) {
		const trimmed = entry.trim();
		if (!trimmed) continue;
		let u: URL;
		try {
			u = new URL(trimmed);
		} catch (e) {
			throw new Error(`EmDash config error in EMDASH_ALLOWED_ORIGINS: invalid URL: "${trimmed}"`, {
				cause: e,
			});
		}
		if (u.protocol !== "http:" && u.protocol !== "https:") {
			throw new Error(
				`EmDash config error in EMDASH_ALLOWED_ORIGINS: origin must be http or https: "${trimmed}" (got ${u.protocol})`,
			);
		}
		parsed.push(u.origin);
	}
	_envAllowedOrigins = parsed;
	return parsed;
}

/**
 * The site root including Astro's base. Keeps the path of a stored **Site URL**
 * when that setting decides the origin.
 */
export function getPublicSiteUrl(
	url: URL,
	config: SiteUrlConfig | undefined,
	siteUrlSetting: string | undefined,
	base: string,
): string {
	const origin = getSiteOrigin(url, config, { siteUrlSetting, order: "setting-first" });
	const root =
		siteUrlSetting && URL.canParse(siteUrlSetting) && new URL(siteUrlSetting).origin === origin
			? siteUrlSetting
			: origin;
	return withBasePath(root, base);
}

/** Astro's base without its trailing slash: `""` at the root, `"/blog"` under a base. */
export function getBasePath(): string {
	// Packages that Vite leaves external, such as the workerd plugin bridge,
	// load this module natively, where `import.meta.env` is undefined.
	return (import.meta.env?.BASE_URL ?? "/").replace(TRAILING_SLASH_RE, "");
}

/**
 * `pathname` without Astro's base, for comparing with base-free route paths
 * such as `/_emdash/api`. Astro also serves routes without the base, so a
 * pathname that does not start with it is returned unchanged.
 *
 * Astro serves a base such as `/über` at its percent-encoded form, so the base
 * is compared with the decoded leading segments. The rest of the pathname
 * keeps its original encoding.
 */
export function stripBasePath(pathname: string): string {
	const base = getBasePath();
	if (!base) return pathname;
	if (pathname.startsWith(`${base}/`)) return pathname.slice(base.length);

	const baseSegments = base.slice(1).split("/");
	const segments = pathname.slice(1).split("/");
	if (!pathname.startsWith("/") || segments.length <= baseSegments.length) return pathname;
	for (const [index, baseSegment] of baseSegments.entries()) {
		const segment = decodePathSegment(segments[index] ?? "");
		if (segment === undefined || segment !== (decodePathSegment(baseSegment) ?? baseSegment)) {
			return pathname;
		}
	}
	return `/${segments.slice(baseSegments.length).join("/")}`;
}

function decodePathSegment(segment: string): string | undefined {
	try {
		return decodeURIComponent(segment);
	} catch {
		return undefined;
	}
}

/** Prefix a root-relative site path with Astro's base. */
export function withBase(path: string): string {
	return `${getBasePath()}${path}`;
}

/** Append Astro's base to an absolute site URL unless its pathname already ends with it. */
export function withBasePath(siteUrl: string, base: string): string {
	const trimmed = siteUrl.replace(TRAILING_SLASH_RE, "");
	const basePath = base.replace(TRAILING_SLASH_RE, "");
	if (!basePath) return trimmed;
	const pathname = new URL(trimmed).pathname.replace(TRAILING_SLASH_RE, "");
	return pathname.endsWith(basePath) ? trimmed : `${trimmed}${basePath}`;
}
