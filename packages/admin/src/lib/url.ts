/**
 * Shared URL validation and transformation utilities
 */

const DEFAULT_REDIRECT = "/_emdash/admin";
const LEADING_SLASHES = /^\/+/;
// eslint-disable-next-line no-control-regex -- rejecting control characters is the whole point of this regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export interface ContentUrlOptions {
	locale?: string | null;
	i18n?: {
		defaultLocale: string;
		locales: string[];
		prefixDefaultLocale?: boolean;
	};
	/** Entry id used to resolve `{id}` tokens in the pattern. */
	id?: string;
	/** Publish date used to resolve `{year}`/`{month}`/... tokens in the pattern. */
	date?: string | null;
	/** Astro's `base` without its trailing slash, prepended to the whole path. */
	basePath?: string;
}

/**
 * Sanitize a redirect URL to prevent open-redirect and javascript: XSS attacks.
 *
 * Only allows relative paths starting with `/`. Rejects protocol-relative
 * URLs (`//evil.com`), backslash tricks (`/\evil.com`), control characters
 * (`/\t/evil.com` — browsers strip tab/CR/LF), and non-path schemes like
 * `javascript:`.
 *
 * Returns the default admin URL when the input is unsafe.
 */
export function sanitizeRedirectUrl(raw: string): string {
	if (
		raw.startsWith("/") &&
		!raw.startsWith("//") &&
		!raw.includes("\\") &&
		!CONTROL_CHARACTERS.test(raw)
	) {
		return raw;
	}
	return DEFAULT_REDIRECT;
}

const DATE_TOKEN = /\{(year|month|day|hour|minute|second)\}/g;
// SQLite-style datetime without timezone info; stored values are UTC.
const OFFSETLESS_DATETIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;
const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * Substitute WordPress-style date tokens from a publish date (zero-padded).
 * Tokens are left untouched when no valid date is available. Kept in sync with
 * the core `interpolateUrlPattern` resolver used for sitemap/canonical URLs.
 */
function applyDateTokens(path: string, date?: string | null): string {
	if (date == null) return path;
	const offsetless = OFFSETLESS_DATETIME.exec(date);
	const d = new Date(offsetless ? `${offsetless[1]}T${offsetless[2]}Z` : date);
	if (Number.isNaN(d.getTime())) return path;
	const parts: Record<string, string> = {
		year: String(d.getUTCFullYear()),
		month: pad2(d.getUTCMonth() + 1),
		day: pad2(d.getUTCDate()),
		hour: pad2(d.getUTCHours()),
		minute: pad2(d.getUTCMinutes()),
		second: pad2(d.getUTCSeconds()),
	};
	return path.replace(DATE_TOKEN, (match, key: string) => parts[key] ?? match);
}

/**
 * Build a public content URL from collection metadata and slug.
 *
 * Uses the collection's `urlPattern` when available (e.g. `/blog/{slug}`),
 * otherwise falls back to `/{collection}/{slug}`. Also resolves the date
 * tokens `{year}`/`{month}`/`{day}`/`{hour}`/`{minute}`/`{second}` from the
 * entry's publish `date` (for WordPress-style permalinks). Leading slashes are
 * stripped from the slug to prevent protocol-relative URLs.
 */
export function contentUrl(
	collection: string,
	slug: string,
	urlPattern?: string,
	options?: ContentUrlOptions,
): string {
	const safe = slug.replace(LEADING_SLASHES, "");
	// Date tokens resolve against the pattern before the slug is inserted, so
	// a slug that happens to contain `{year}`-style text stays untouched.
	let pattern = urlPattern && applyDateTokens(urlPattern, options?.date);
	if (pattern && options?.id) pattern = pattern.replaceAll("{id}", options.id);
	const path = pattern ? pattern.replaceAll("{slug}", safe) : `/${collection}/${safe}`;
	const { locale, i18n, basePath = "" } = options ?? {};
	const shouldPrefix =
		locale && i18n && (locale !== i18n.defaultLocale || i18n.prefixDefaultLocale === true);

	return `${basePath}${shouldPrefix ? `/${locale}/${path.replace(LEADING_SLASHES, "")}` : path}`;
}

/** Request an authenticated draft render without enabling inline editing controls. */
export function editorPreviewUrl(path: string): string {
	const url = new URL(path, "https://emdash.invalid");
	url.searchParams.set("_edit", "1");
	return url.pathname + url.search + url.hash;
}

const SAFE_HREF_SCHEME_RE = /^(https?:|mailto:|tel:)/i;
const SITE_RELATIVE_HREF_RE = /^(\/(?![/\\])|#)/;
const HREF_BASE = new URL("https://emdash.invalid/");

/** Mirrors the API's rule for menu links, so a form refuses exactly what the server refuses. */
export function isSafeHref(url: string): boolean {
	if (CONTROL_CHARACTERS.test(url)) return false;
	if (SAFE_HREF_SCHEME_RE.test(url)) return URL.canParse(url);
	if (!SITE_RELATIVE_HREF_RE.test(url)) return false;
	try {
		return new URL(url, HREF_BASE).origin === HREF_BASE.origin;
	} catch {
		return false;
	}
}

/** Matches http:// or https:// URLs */
export const SAFE_URL_RE = /^https?:\/\//i;

/** Returns true if the URL uses a safe scheme (http/https) */
export function isSafeUrl(url: string): boolean {
	return SAFE_URL_RE.test(url);
}

/**
 * Build an icon URL with a width query param, or return null for unsafe URLs.
 * Validates the URL scheme and appends `?w=<width>` for image resizing.
 */
export function safeIconUrl(url: string, width: number): string | null {
	if (!SAFE_URL_RE.test(url)) return null;
	try {
		const u = new URL(url);
		u.searchParams.set("w", String(width));
		return u.href;
	} catch {
		return null;
	}
}
