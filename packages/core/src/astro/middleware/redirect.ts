/**
 * Redirect middleware
 *
 * Intercepts incoming requests and checks for matching redirect rules.
 * Runs after runtime init (needs db) but before setup/auth (should handle
 * ALL routes, including public ones, and should be fast).
 *
 * Skip paths:
 * - /_emdash/* (admin UI, API routes, auth endpoints)
 * - /_image (Astro image optimization)
 *
 * Astro's server islands route (/_server-islands/[name], or custom
 * serverIslands.routePrefix) skips redirect matching and 404 logging while
 * keeping route-cache 404 TTL clamping and settings freshness verification.
 *
 * File paths (with extensions) only match exact rules and skip 404 logging.
 *
 * 404 logging happens post-response: if next() returns 404 and the path
 * wasn't already matched by a redirect, log it. `notFoundLog: false` in the
 * EmDash config turns logging off.
 */

import type { APIContext } from "astro";
import { defineMiddleware } from "astro:middleware";
// @ts-ignore - virtual module
import virtualConfig from "virtual:emdash/config";

import { after } from "../../after.js";
import { stripBasePath } from "../../api/public-url.js";
import { RedirectRepository } from "../../database/repositories/redirect.js";
import { getDb } from "../../loader.js";
import { createRedirectSource } from "../../redirects/artifacts.js";
import type { CachedRedirects, RedirectRule } from "../../redirects/cache.js";
import { loadCachedRedirects, matchCachedPatterns } from "../../redirects/cache.js";
import { isSiteRelativeDestination } from "../../redirects/destination.js";
import { isTerminalStatus } from "../../redirects/status.js";
import { peekRequestCache } from "../../request-cache.js";
import {
	getRequestContext,
	runWithContext,
	type EmDashRequestContext,
} from "../../request-context.js";
import { invalidateSiteSettingsSnapshot, peekSiteSettingsSnapshot } from "../../settings/index.js";
import { normalizeSiteSettingsVersion, siteSettingsVersionQuery } from "../../settings/version.js";

/** Paths that should never be intercepted by redirects */
const SKIP_PREFIXES = ["/_emdash", "/_image"];
const SERVER_ISLAND_LOCALS_KEY = Symbol.for("emdash.serverIslandRequest");

function isServerIslandRequest(context: APIContext): boolean {
	if (Reflect.get(context.locals, SERVER_ISLAND_LOCALS_KEY) === true) return true;
	if (context.isPrerendered) return false;
	const configured: unknown = virtualConfig?.serverIslandRoute;
	if (typeof configured !== "string" || configured.length === 0) return false;
	if (context.routePattern === configured) {
		Reflect.set(context.locals, SERVER_ISLAND_LOCALS_KEY, true);
		return true;
	}
	return false;
}

const FILE_EXTENSION = /\.\w{1,10}$/;

type RedirectCode = 301 | 302 | 303 | 307 | 308;

function isRedirectCode(code: number): code is RedirectCode {
	return code === 301 || code === 302 || code === 303 || code === 307 || code === 308;
}

function warnUnsafeDestination(id: string): void {
	console.warn(
		`[emdash:redirects] Skipping redirect ${id}: destination is not a site-relative path`,
	);
}

function recordHitInBackground(repo: RedirectRepository, id: string): void {
	after(async () => {
		try {
			await repo.recordHit(id);
		} catch (error) {
			console.error("[emdash:redirects] failed to record redirect hit:", error);
		}
	});
}

interface RedirectMatch {
	redirect: RedirectRule;
	destination: string;
}

/** Exact rules first, with or without a trailing slash, then patterns in precedence order. */
function matchRedirect(
	cached: CachedRedirects,
	pathname: string,
	includePatterns = true,
): RedirectMatch | null {
	let exact = cached.exact.get(pathname);
	if (!exact && pathname.length > 1) {
		const alt = pathname.endsWith("/") ? pathname.slice(0, -1) : `${pathname}/`;
		exact = cached.exact.get(alt);
	}
	if (exact) return { redirect: exact, destination: exact.destination };
	return includePatterns ? matchCachedPatterns(cached.patterns, pathname) : null;
}

/** The response for a matched rule, or null when its destination is not safe to send. */
function redirectResponse(
	context: APIContext,
	repo: RedirectRepository,
	{ redirect, destination }: RedirectMatch,
): Response | null {
	// Terminal statuses (410 Gone / 451): serve the status directly,
	// with no Location header.
	if (isTerminalStatus(redirect.type)) {
		recordHitInBackground(repo, redirect.id);
		return new Response(null, { status: redirect.type });
	}
	if (!isSiteRelativeDestination(destination)) {
		warnUnsafeDestination(redirect.id);
		return null;
	}
	recordHitInBackground(repo, redirect.id);
	const code = isRedirectCode(redirect.type) ? redirect.type : 301;
	// Astro's memory provider omits tracking parameters from its default cache key.
	if (virtualConfig?.routeCacheProvider === "memory" && context.cache?.enabled) {
		context.cache.set(false);
	}
	if (context.url.search) {
		const hashIndex = destination.indexOf("#");
		const pathAndQuery = hashIndex === -1 ? destination : destination.slice(0, hashIndex);
		const fragment = hashIndex === -1 ? "" : destination.slice(hashIndex);
		if (!pathAndQuery.includes("?")) {
			destination = `${pathAndQuery}${context.url.search}${fragment}`;
		}
	}
	return context.redirect(encodeLocation(destination), code);
}

const NON_ASCII = /[^\p{ASCII}]+/gu;

/**
 * Percent-encode non-ASCII characters, since a Location header only accepts
 * ByteStrings. Everything else is left as is so the path is not re-resolved.
 */
function encodeLocation(destination: string): string {
	return destination.replace(NON_ASCII, encodeURIComponent);
}

/** Whether Astro's route cache will store the response: it does once a max age or a tag is set. */
function routeCacheStores(cache: APIContext["cache"] | undefined): boolean {
	if (!cache?.enabled) return false;
	const { maxAge, tags } = cache.options;
	return maxAge !== undefined || (tags?.length ?? 0) > 0;
}

export const onRequest = defineMiddleware(async (context, next) => {
	const { pathname } = context.url;
	const isServerIsland = isServerIslandRequest(context);

	// Skip internal paths before loading redirect rules.
	const skipPath = stripBasePath(pathname);
	if (!isServerIsland && SKIP_PREFIXES.some((prefix) => skipPath.startsWith(prefix))) {
		return next();
	}
	const routeCache: APIContext["cache"] | undefined = context.cache?.enabled
		? context.cache
		: undefined;
	if (isServerIsland && !routeCache) {
		return next();
	}
	const isFilePath = FILE_EXTENSION.test(pathname);

	// Public visitors hit the runtime's anonymous fast path, which intentionally
	// omits `db` from `locals.emdash` to keep the public render boundary minimal
	// (issue #808). Fall back to `getDb()`, which transparently returns the
	// per-request scoped db (set in ALS by the runtime middleware) or the
	// singleton — same path the loader and template helpers use.
	const resolveDb = async () => {
		const existing = context.locals.emdash?.db;
		if (existing) return existing;
		return getDb();
	};

	let db = isServerIsland ? undefined : context.locals.emdash?.db;
	if (!isServerIsland && !db) {
		try {
			db = await getDb();
		} catch {
			return next();
		}
	}

	const renderedSettings = new Set<string>();
	let currentSettingsVersion: string | null | undefined;
	const checkSettings = () => {
		if (currentSettingsVersion === undefined || renderedSettings.size === 0) return;
		if (currentSettingsVersion === null) {
			routeCache?.set(false);
		} else if ([...renderedSettings].some((v) => v !== currentSettingsVersion)) {
			routeCache?.set(false);
			invalidateSiteSettingsSnapshot();
		}
	};
	const requestSettings: NonNullable<EmDashRequestContext["siteSettings"]> = {
		onRead(version) {
			renderedSettings.add(version);
			checkSettings();
		},
	};
	const finalizeSettings = async () => {
		if (!routeCacheStores(routeCache)) return;
		if (requestSettings.live) {
			if (currentSettingsVersion == null) routeCache?.set(false);
			return;
		}
		const prefetched =
			await peekRequestCache<NonNullable<ReturnType<typeof peekSiteSettingsSnapshot>>>(
				"siteSettingsSnapshot",
			);
		if (prefetched) requestSettings.onRead(prefetched.version);
		const snapshot = peekSiteSettingsSnapshot();
		// Layouts and head components can first read settings after cache headers
		// are sent. Pin the verified snapshot before handing off the stream.
		if (currentSettingsVersion == null) {
			routeCache?.set(false);
		} else if (!snapshot) {
			requestSettings.version = currentSettingsVersion;
		} else if (snapshot.version !== currentSettingsVersion) {
			routeCache?.set(false);
			invalidateSiteSettingsSnapshot();
		} else {
			requestSettings.snapshot = snapshot;
		}
	};
	const run = async () => {
		if (isServerIsland) {
			const response = await next();
			try {
				if (response.status === 404 && routeCacheStores(routeCache)) {
					routeCache?.set({
						maxAge: Math.min(routeCache.options.maxAge ?? 60, 60),
						swr: 0,
					});
				}
				if (routeCacheStores(routeCache)) {
					const islandDb = await resolveDb();
					const row = await islandDb
						.selectNoFrom(siteSettingsVersionQuery(islandDb).as("settings_version"))
						.executeTakeFirst()
						.catch(() => undefined);
					currentSettingsVersion =
						typeof row?.settings_version === "string"
							? normalizeSiteSettingsVersion(row.settings_version)
							: null;
					checkSettings();
					await finalizeSettings();
				}
			} catch {
				routeCache?.set(false);
			}
			return response;
		}

		if (!db) return next();

		let repo: RedirectRepository | undefined;
		let source: ReturnType<typeof createRedirectSource> | undefined;
		let cached: CachedRedirects | undefined;
		let match: RedirectMatch | null = null;
		let verified = false;

		try {
			repo = new RedirectRepository(db);
			source = createRedirectSource(
				db,
				routeCache?.enabled
					? (version) => {
							currentSettingsVersion = version;
							checkSettings();
						}
					: undefined,
			);

			// One query loads the published rules into the cache; warm requests
			// issue zero queries, and an expired cache checks the published version
			// in the background. Empty-redirect sites cache an empty Map + array.
			// A response the route cache stores is served to every visitor until it
			// is purged, so before one is returned the rules are verified current.
			cached = await loadCachedRedirects(source);
			// A cold load already observes redirect and settings state. A caller
			// sharing another request's in-flight load has no settings observation.
			verified = currentSettingsVersion !== undefined;
			match = matchRedirect(cached, pathname, !isFilePath);
			if (
				virtualConfig?.routeCacheProvider === "memory" &&
				match &&
				!isTerminalStatus(match.redirect.type) &&
				isSiteRelativeDestination(match.destination)
			) {
				routeCache?.set(false);
			}
			if (!verified && match && routeCacheStores(routeCache)) {
				cached = await loadCachedRedirects(source, { verify: true });
				verified = true;
				match = matchRedirect(cached, pathname, !isFilePath);
			}
		} catch {
			// If the redirects table doesn't exist yet (pre-migration), skip silently.
			// Without a freshness check, a settings snapshot must not be edge-cached.
			currentSettingsVersion = null;
			routeCache?.set(false);
			return next();
		}

		if (match) {
			const redirected = redirectResponse(context, repo, match);
			if (redirected) return redirected;
		}

		const response = await next();
		if (isFilePath && !routeCacheStores(routeCache)) return response;

		// Post-response work must not re-run the route either. Swallow errors here
		// and return the response the route already produced.
		try {
			// Missing entries have no entry tag to purge on publish. Retain the
			// route's collection tags, but bound staleness even without a matching
			// tag or when a purge fails. Do not re-enable a route's explicit opt-out.
			if (!isFilePath && response.status === 404 && routeCacheStores(routeCache)) {
				routeCache?.set({
					maxAge: Math.min(routeCache.options.maxAge ?? 60, 60),
					swr: 0,
				});
			}

			if (!verified && routeCacheStores(routeCache) && source && cached) {
				currentSettingsVersion = undefined;
				const current = await loadCachedRedirects(source, { verify: true }).catch(() => cached);
				if (currentSettingsVersion === undefined) {
					currentSettingsVersion = null;
					checkSettings();
				}
				const late = current === cached ? null : matchRedirect(current, pathname, !isFilePath);
				const redirected = late && redirectResponse(context, repo, late);
				if (redirected) {
					routeCache?.set(false);
					// Finish the discarded render instead of cancelling it: a render cut off
					// with its request never settles an isolate-wide fetch it started, and
					// every later render awaiting that fetch hangs.
					after(() => response.body?.pipeTo(new WritableStream()));
					return redirected;
				}
			}

			if (isFilePath) return response;

			try {
				await finalizeSettings();
			} catch {
				routeCache?.set(false);
			}

			// Log misses under the path the visitor requested.
			// Two shapes count as a miss: a 404 response (an unmatched route, or a
			// page answering a content miss with Astro.rewrite("/404")), and a
			// matched route answering a content miss with a redirect to /404 —
			// there the missed path exists only on this first pass, before the
			// browser follows the redirect. The error page itself is never logged: /404
			// answers 404 by design and carries no path information.
			const location = response.headers.get("location");
			const missedByRedirect =
				isRedirectCode(response.status) && (location === "/404" || location === "/404/");
			const missedDirectly = response.status === 404 && pathname !== "/404" && pathname !== "/404/";
			if (virtualConfig?.notFoundLog !== false && (missedDirectly || missedByRedirect)) {
				const referrer = context.isPrerendered
					? null
					: (context.request.headers.get("referer") ?? null);
				const userAgent = context.isPrerendered
					? null
					: (context.request.headers.get("user-agent") ?? null);
				after(async () => {
					try {
						await repo.log404({
							path: pathname,
							referrer,
							userAgent,
						});
					} catch (error) {
						console.error("[emdash:redirects] failed to log 404:", error);
					}
				});
			}
		} catch (error) {
			console.error("[emdash:redirects] post-response step failed:", error);
		}

		return response;
	};
	if (!routeCache?.enabled) return run();
	const parent = getRequestContext();
	if (parent) {
		const previousSettings = parent.siteSettings;
		requestSettings.live = parent.routeCacheFill === true;
		parent.siteSettings = requestSettings;
		try {
			return await run();
		} finally {
			if (previousSettings) parent.siteSettings = previousSettings;
		}
	}
	return runWithContext({ editMode: false, siteSettings: requestSettings }, run);
});
