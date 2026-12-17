/**
 * CSRF protection utilities.
 *
 * Three mechanisms:
 * 1. Custom header check (X-EmDash-Request: 1) — used for authenticated API routes.
 *    Browsers block cross-origin custom headers, so presence proves same-origin.
 * 2. Origin check — used for public API routes that skip auth. Compares the Origin
 *    header against the request origin. Same approach as Astro's `checkOrigin`.
 * 3. Strict Origin check — used for session-authenticated HTML form posts, which
 *    cannot send a custom header. The Origin header must be present and match.
 */

import { apiError } from "./error.js";

/**
 * Origin-based CSRF check for public API routes that skip auth.
 *
 * State-changing requests (POST/PUT/DELETE) to public endpoints must either:
 *   1. Include the X-EmDash-Request: 1 header (custom header blocked cross-origin), OR
 *   2. Have an Origin header matching the request origin (or the configured public origin)
 *
 * This prevents cross-origin form submissions (which can't set custom headers)
 * and cross-origin fetch (blocked by CORS unless allowed). Same-origin requests
 * always include a matching Origin header.
 *
 * Returns a 403 Response if the check fails, or null if allowed.
 *
 * @param request  The incoming request
 * @param url      The request URL (internal origin)
 * @param publicOrigin  The public-facing origin from config.siteUrl. Must be
 *        `undefined` when absent — never `null` or `""` (security invariant H-1a).
 */
export function checkPublicCsrf(
	request: Request,
	url: URL,
	publicOrigin?: string,
): Response | null {
	// Custom header present — browser blocks cross-origin custom headers
	const csrfHeader = request.headers.get("X-EmDash-Request");
	if (csrfHeader === "1") return null;

	// Check Origin header — present on all POST/PUT/DELETE from browsers
	// oxlint-disable-next-line emdash/no-request-origin -- request check: the page that sent the request
	const origin = request.headers.get("Origin");
	if (origin) {
		if (isSiteOrigin(origin, url, publicOrigin)) return null;

		return apiError("CSRF_REJECTED", "Cross-origin request blocked", 403);
	}

	// No Origin header — non-browser client (curl, server-to-server).
	// Allow these through since CSRF is a browser-specific attack vector.
	// Server-to-server requests don't carry ambient credentials (cookies).
	return null;
}

/**
 * Strict Origin check for HTML form posts that act on the session cookie.
 *
 * A form cannot send the X-EmDash-Request header, so the Origin header is the
 * only evidence of which page submitted it. Unlike {@link checkPublicCsrf}, a
 * missing Origin is rejected: browsers send it on every form POST, and a
 * request that relies on a session cookie comes from a browser. `Origin: null`
 * (sandboxed frames, cross-origin redirects) is rejected too.
 *
 * Cookie attributes cannot stand in for this check. SameSite treats sibling
 * subdomains and other ports on the same host as same-site, and either can
 * set cookies the browser then sends to this site.
 *
 * @param request  The incoming request
 * @param url      The request URL (internal origin)
 * @param publicOrigin  The public-facing origin from config.siteUrl. Must be
 *        `undefined` when absent — never `null` or `""` (security invariant H-1a).
 */
export function isSameOriginFormPost(request: Request, url: URL, publicOrigin?: string): boolean {
	// oxlint-disable-next-line emdash/no-request-origin -- request check: the page that sent the request
	const origin = request.headers.get("Origin");
	return !!origin && isSiteOrigin(origin, url, publicOrigin);
}

/** Whether an Origin header value is the internal or the public origin of this site. */
function isSiteOrigin(origin: string, url: URL, publicOrigin?: string): boolean {
	try {
		const originUrl = new URL(origin);
		// oxlint-disable-next-line emdash/no-request-origin -- request check: same-origin with the host the request was sent to
		if (originUrl.origin === url.origin) return true;
		if (publicOrigin && originUrl.origin === publicOrigin) return true;
	} catch {
		// Malformed Origin — reject
	}
	return false;
}
