/**
 * Cookies that carry or stand for authentication: a sign-in flow's state or
 * nonce, a preview or playground grant, or stored credentials. The Astro
 * session cookie follows the same naming, see `sessionCookieUpdate()`.
 *
 * On HTTPS each one is named with the `__Host-` prefix, which browsers accept
 * only with `Secure`, `Path=/` and no `Domain`, so a sibling subdomain or a
 * plain-HTTP response cannot set or overwrite it. Browsers refuse `__Host-`
 * cookies from insecure origins and disagree about whether `http://localhost`
 * counts as secure, so over HTTP the cookie keeps its unprefixed name and path.
 *
 * Workers-safe: no Node.js imports.
 */

import type { AstroCookies } from "astro";

import { getBrowserOrigin, type SiteUrlConfig } from "../api/site-origin.js";
import { keepOutOfSharedCaches } from "../astro/middleware/response-headers.js";

export const HOST_COOKIE_PREFIX = "__Host-";

type CookieJar = Pick<AstroCookies, "get" | "set" | "delete">;

export interface AuthCookie {
	/** Name without the `__Host-` prefix, used over HTTP. */
	name: string;
	sameSite: "lax" | "strict";
	/** False only for a cookie a client script reads. */
	httpOnly?: boolean;
	/** Path of the unprefixed cookie. `__Host-` cookies always use `/`. */
	unprefixedPath?: string;
}

/**
 * Whether this response reaches the browser over HTTPS. Behind a
 * TLS-terminating proxy the request URL can be `http:` while browsers see
 * `https:`, so this follows the configured site URL when there is one. The
 * stored **Site URL** is not used: it can name another scheme than the one
 * serving this request, and a `__Host-` cookie on a plain-HTTP response is
 * dropped.
 */
export function publicOriginIsHttps(url: URL, config?: SiteUrlConfig): boolean {
	return new URL(getBrowserOrigin(url, config)).protocol === "https:";
}

export function authCookieName(cookie: AuthCookie, secure: boolean): string {
	return secure ? withHostPrefix(cookie.name) : cookie.name;
}

export function setAuthCookie(
	cookies: CookieJar,
	cookie: AuthCookie,
	secure: boolean,
	value: string,
	maxAge?: number,
): void {
	markAuthCookieSet(cookies);
	cookies.set(authCookieName(cookie, secure), value, {
		path: secure ? "/" : (cookie.unprefixedPath ?? "/"),
		secure,
		httpOnly: cookie.httpOnly ?? true,
		sameSite: cookie.sameSite,
		...(maxAge === undefined ? {} : { maxAge }),
	});
}

const AUTH_COOKIE_SET = Symbol.for("emdash:auth-cookie-set");

/**
 * Record on the request's cookie jar that EmDash set or cleared an auth
 * cookie, so the response is kept out of shared caches. Cookies the site sets
 * itself are not recorded and leave its caching alone.
 */
export function markAuthCookieSet(cookies: object): void {
	Reflect.set(cookies, AUTH_COOKIE_SET, true);
}

export function hasAuthCookieSet(cookies: object): boolean {
	return Reflect.get(cookies, AUTH_COOKIE_SET) === true;
}

/**
 * Wraps middleware that can answer without calling `next()`, before EmDash's
 * response baseline runs. Such an answer that set or cleared an auth cookie is
 * sent `private, no-store`, so a shared cache never replays the cookie.
 */
export function keepEarlyAuthCookieResponsesUnshared<C extends { cookies: object }>(
	handler: (context: C, next: () => Promise<Response>) => Promise<Response>,
): (context: C, next: () => Promise<Response>) => Promise<Response> {
	return async (context, next) => {
		let passedOn = false;
		const response = await handler(context, () => {
			passedOn = true;
			return next();
		});
		if (!passedOn && hasAuthCookieSet(context.cookies)) keepOutOfSharedCaches(response.headers);
		return response;
	};
}

/**
 * The cookie's value, preferring the `__Host-` name. Over HTTP the prefixed
 * name is still read first, because a browser on HTTPS behind a proxy that
 * the server sees as HTTP can set it from a client script.
 */
export function getAuthCookie(
	cookies: CookieJar,
	cookie: AuthCookie,
	secure: boolean,
): string | undefined {
	const prefixed = cookies.get(withHostPrefix(cookie.name))?.value;
	if (prefixed) return prefixed;
	if (secure) return readUnprefixedFallback(cookies, cookie);
	return cookies.get(cookie.name)?.value || undefined;
}

/** Clears both names, whichever the browser holds. */
export function deleteAuthCookie(cookies: CookieJar, cookie: AuthCookie): void {
	markAuthCookieSet(cookies);
	const httpOnly = cookie.httpOnly ?? true;
	cookies.delete(withHostPrefix(cookie.name), {
		path: "/",
		secure: true,
		httpOnly,
		sameSite: cookie.sameSite,
	});
	if (cookie.name.startsWith(HOST_COOKIE_PREFIX)) return;
	cookies.delete(cookie.name, { path: cookie.unprefixedPath ?? "/" });
}

/**
 * Reads a cookie that a browser on HTTPS still holds under its unprefixed
 * name. Delete this function after one release, along with
 * `adoptUnprefixedSessionCookie()`; HTTPS reads then use the `__Host-` name only.
 */
function readUnprefixedFallback(cookies: CookieJar, cookie: AuthCookie): string | undefined {
	return cookies.get(cookie.name)?.value || undefined;
}

export const DEFAULT_SESSION_COOKIE = "astro-session";
export const HOST_SESSION_COOKIE = HOST_COOKIE_PREFIX + DEFAULT_SESSION_COOKIE;

type SessionCookieOption =
	| string
	| {
			name?: string;
			path?: string;
			domain?: string;
			secure?: boolean;
			sameSite?: "strict" | "lax" | "none" | boolean;
			maxAge?: number;
	  };

/**
 * The `session.cookie` settings to merge into the Astro config, or undefined
 * to leave the site's cookie alone. Only production builds are renamed:
 * Astro sets `Secure` on the session cookie there and not under `astro dev`.
 * A site that names the cookie or sets attributes `__Host-` forbids keeps its
 * own cookie.
 */
export function hostSessionCookieSettings(
	session: { cookie?: SessionCookieOption } | false | undefined,
	command: string,
): { name: string; secure: true } | undefined {
	if (command !== "build" || session === false) return undefined;
	const cookie = session?.cookie;
	if (typeof cookie === "string") return undefined;
	if (
		cookie &&
		(cookie.name !== undefined ||
			cookie.domain !== undefined ||
			cookie.secure === false ||
			(cookie.path !== undefined && cookie.path !== "/"))
	) {
		return undefined;
	}
	return { name: HOST_SESSION_COOKIE, secure: true };
}

/** The unprefixed session cookie to carry over, and the attributes Astro gives the new one. */
export interface SessionCookieCarryOver {
	from: string;
	sameSite?: "strict" | "lax" | "none" | boolean;
	maxAge?: number;
}

/**
 * The final session cookie name and, when EmDash renamed it, what to carry
 * over from the unprefixed name.
 */
export function resolveSessionCookie(
	session: { cookie?: SessionCookieOption } | false | undefined,
	renamed: boolean,
): { name: string; carryOver?: SessionCookieCarryOver } {
	const cookie = session ? session.cookie : undefined;
	const name =
		typeof cookie === "string"
			? cookie || DEFAULT_SESSION_COOKIE
			: (cookie?.name ?? DEFAULT_SESSION_COOKIE);
	if (!renamed || name !== HOST_SESSION_COOKIE || typeof cookie !== "object") return { name };
	return {
		name,
		carryOver: {
			from: DEFAULT_SESSION_COOKIE,
			...(cookie.sameSite === undefined ? {} : { sameSite: cookie.sameSite }),
			...(cookie.maxAge === undefined ? {} : { maxAge: cookie.maxAge }),
		},
	};
}

/**
 * Copies a session id that the browser holds only under the unprefixed session
 * cookie name to the `__Host-` name, before anything reads the session, so
 * Astro's session layer finds it. Astro reads cookies set earlier in the same
 * request, so no session lookup is added. Returns the id it copied.
 *
 * The unprefixed cookie is left in place, so a request served by the previous
 * version during a rollback or gradual deployment still finds the session.
 * Once the browser holds the `__Host-` cookie this does nothing, so a cookie
 * the site cannot delete (one a sibling app set with a `Domain`) never adds a
 * `Set-Cookie` to later responses.
 *
 * Delete this function after one release, along with `readUnprefixedFallback()`.
 */
export function adoptUnprefixedSessionCookie(
	cookies: CookieJar,
	name: string,
	carryOver: SessionCookieCarryOver | undefined,
): string | undefined {
	if (!carryOver || cookies.get(name)?.value) return undefined;
	const legacy = cookies.get(carryOver.from)?.value;
	if (!legacy) return undefined;
	markAuthCookieSet(cookies);
	cookies.set(name, legacy, {
		path: "/",
		secure: true,
		httpOnly: true,
		sameSite: carryOver.sameSite ?? "lax",
		...(carryOver.maxAge === undefined ? {} : { maxAge: carryOver.maxAge }),
	});
	return legacy;
}

/**
 * Clears the unprefixed session cookie that {@link adoptUnprefixedSessionCookie}
 * leaves in place, at sign-out. Delete it along with that function.
 */
export function deleteUnprefixedSessionCookie(
	cookies: CookieJar,
	carryOver: SessionCookieCarryOver | undefined,
): void {
	if (carryOver && cookies.get(carryOver.from)?.value) {
		markAuthCookieSet(cookies);
		cookies.delete(carryOver.from, { path: "/" });
	}
}

function withHostPrefix(name: string): string {
	return name.startsWith(HOST_COOKIE_PREFIX) ? name : HOST_COOKIE_PREFIX + name;
}
