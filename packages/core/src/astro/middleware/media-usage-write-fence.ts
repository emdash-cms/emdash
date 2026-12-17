import { defineMiddleware } from "astro:middleware";

import { apiError } from "#api/error.js";
import { stripBasePath } from "#api/public-url.js";

import {
	readSiteWriteFence,
	recordSiteWrite,
	type SiteWriteFenceError,
} from "../../transfer/fence.js";

const API_PREFIX = "/_emdash/api/";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const SLASH = 0x2f;

export interface SiteWriteRequestScope {
	transfer: boolean;
	mediaUsage: boolean;
	readOnly: boolean;
	/** Whether a successful response is recorded as a write for running exports. */
	recordWrite: boolean;
}

/** A rule's scope; `mediaUsage` left out follows {@link MEDIA_USAGE_FENCED_PATHS}. */
type RuleScope = Omit<SiteWriteRequestScope, "mediaUsage"> & { mediaUsage?: boolean };

interface RouteRule {
	paths: readonly RegExp[];
	/** Methods the rule applies to; every write method when left out. */
	methods?: readonly string[];
	/** null: the request fence never checks the route. */
	scope: RuleScope | null;
}

/** A path as a regular expression source, where each `{id}` stands for one segment. */
function pathSource(path: string): string {
	return path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("\\{id\\}", "[^/]+");
}

/** Exactly the path. */
function exact(path: string): RegExp {
	return new RegExp(`^${pathSource(path)}$`);
}

/** The path itself and everything below it. */
function under(path: string): RegExp {
	return new RegExp(`^${pathSource(path)}(?:/|$)`);
}

/** Write paths that media usage activation fences, in addition to transfer imports. */
const MEDIA_USAGE_FENCED_PATHS = [
	"/_emdash/api/content",
	"/_emdash/api/schema",
	"/_emdash/api/admin/media-usage/repair",
	"/_emdash/api/revisions",
	"/_emdash/api/import",
].map(under);

/**
 * Routes the request fence never checks: the transfer API, MCP (which fences
 * each tool call itself, since every MCP request is a POST whether the tool
 * reads or writes), the read-only switch, dev-only tooling, and routes that
 * write no site data.
 */
const EXEMPT_PATHS = [
	...[
		"/_emdash/api/admin/transfer",
		"/_emdash/api/mcp",
		"/_emdash/api/admin/read-only",
		"/_emdash/api/well-known",
		"/_emdash/api/auth/dev-bypass",
		"/_emdash/api/setup/dev-bypass",
		"/_emdash/api/setup/dev-reset",
		"/_emdash/api/dev",
		"/_emdash/api/typegen",
		"/_emdash/api/settings/cache/invalidate",
	].map(under),
	exact("/_emdash/api/visual-editing/action-token"),
];

/** Identity writes that stay available while frozen: signing in and out, and removing access. */
const KEPT_IDENTITY_RULES: readonly RouteRule[] = [
	{
		methods: ["POST"],
		paths: [
			"/_emdash/api/auth/logout",
			"/_emdash/api/auth/handover",
			"/_emdash/api/auth/passkey/options",
			"/_emdash/api/auth/passkey/verify",
			"/_emdash/api/auth/magic-link/send",
			"/_emdash/api/auth/magic-link/verify",
			"/_emdash/api/auth/atproto/login",
			"/_emdash/api/oauth/token",
			"/_emdash/api/oauth/token/refresh",
			"/_emdash/api/oauth/token/revoke",
			"/_emdash/api/oauth/device/code",
			"/_emdash/api/oauth/device/token",
			"/_emdash/api/oauth/device/authorize",
			"/_emdash/api/admin/users/{id}/disable",
		].map(exact),
		scope: null,
	},
	{
		methods: ["DELETE"],
		paths: [
			"/_emdash/api/auth/passkey/{id}",
			"/_emdash/api/admin/api-tokens/{id}",
			"/_emdash/api/admin/oauth-clients/{id}",
		].map(exact),
		scope: null,
	},
];

/**
 * Sign-in, accounts and access. Read-only mode refuses every other write
 * under them, including routes added later, until {@link KEPT_IDENTITY_RULES}
 * lists them.
 */
const IDENTITY_PATHS = [
	"/_emdash/api/auth",
	"/_emdash/api/oauth",
	"/_emdash/api/admin/users",
	"/_emdash/api/admin/api-tokens",
	"/_emdash/api/admin/oauth-clients",
	"/_emdash/api/admin/allowed-domains",
].map(under);

/**
 * Joining a co-editing room, editorial comment threads and entry edit locks
 * hold no portable data, so neither a transfer import nor a running export
 * cares about them. Read-only mode still refuses them.
 */
const ROOM_AND_THREAD_PATHS = [
	exact("/_emdash/api/content/{id}/{id}/room"),
	under("/_emdash/api/content/{id}/{id}/threads"),
];
const ENTRY_LOCK_PATH = exact("/_emdash/api/content/{id}/{id}/lock");

/**
 * Plugin lifecycle routes check the site write fence themselves, after
 * authorization; fencing them here as well would query it twice. Their
 * successful writes are still recorded for running exports.
 */
const ROUTE_CHECKED_PATHS = [
	/^\/_emdash\/api\/admin\/plugins\/[^/]+\/(?:enable|disable|uninstall|update)$/,
	/^\/_emdash\/api\/admin\/plugins\/marketplace\/[^/]+\/install$/,
	/^\/_emdash\/api\/admin\/plugins\/registry\/[^/]+\/(?:uninstall|update)$/,
	/^\/_emdash\/api\/admin\/plugins\/registry\/install$/,
];

/**
 * Plugin routes, including the editor extensions plugins add to the content
 * editor. Plugins read over POST, so read-only mode leaves the routes
 * reachable and the guard triggers refuse their writes.
 */
const PLUGIN_ROUTE_PATHS = [
	under("/_emdash/api/plugins"),
	under("/_emdash/api/content/{id}/{id}/plugin-extensions"),
];

/** Writes that change nothing a freeze protects. */
const READ_ONLY_ALLOWLIST = [
	"/_emdash/api/content/{id}/{id}/preview-url",
	"/_emdash/api/themes/preview",
	"/_emdash/api/site/domain-proof",
	"/_emdash/api/settings/backups/archives",
].map(exact);

/** Only read-only mode applies, and nothing is recorded for exports. */
const READ_ONLY_ONLY: RuleScope = {
	transfer: false,
	mediaUsage: false,
	readOnly: true,
	recordWrite: false,
};

const SITE_WRITE: RuleScope = { transfer: true, readOnly: true, recordWrite: true };
const UNFROZEN_SITE_WRITE: RuleScope = { ...SITE_WRITE, readOnly: false };

/** First match wins; a write no rule matches is a {@link SITE_WRITE}. */
const ROUTE_RULES: readonly RouteRule[] = [
	{ paths: EXEMPT_PATHS, scope: null },
	...KEPT_IDENTITY_RULES,
	{ paths: IDENTITY_PATHS, scope: READ_ONLY_ONLY },
	{ paths: ROOM_AND_THREAD_PATHS, scope: READ_ONLY_ONLY },
	{
		paths: [ENTRY_LOCK_PATH],
		scope: { transfer: false, mediaUsage: true, readOnly: true, recordWrite: false },
	},
	{
		paths: ROUTE_CHECKED_PATHS,
		scope: { transfer: false, mediaUsage: false, readOnly: false, recordWrite: true },
	},
	{ paths: PLUGIN_ROUTE_PATHS, scope: UNFROZEN_SITE_WRITE },
	{ methods: ["POST"], paths: READ_ONLY_ALLOWLIST, scope: UNFROZEN_SITE_WRITE },
];

function normalizePathname(pathname: string): string {
	let decoded = pathname;
	try {
		decoded = decodeURI(pathname);
	} catch {
		// Keep the raw pathname; the router cannot match it either.
	}
	return trimTrailingSlashes(decoded.toLowerCase());
}

function trimTrailingSlashes(path: string): string {
	let end = path.length;
	while (end > 0 && path.charCodeAt(end - 1) === SLASH) end--;
	return path.slice(0, end);
}

function matchRule(method: string, path: string): RuleScope | null {
	for (const rule of ROUTE_RULES) {
		if (rule.methods && !rule.methods.includes(method)) continue;
		if (rule.paths.some((pattern) => pattern.test(path))) return rule.scope;
	}
	return SITE_WRITE;
}

/** Which fences apply to a request, or null when it is not a site write. */
export function siteWriteFenceScope(
	method: string,
	pathname: string,
): SiteWriteRequestScope | null {
	const upperMethod = method.toUpperCase();
	if (SAFE_METHODS.has(upperMethod)) return null;
	const path = normalizePathname(pathname);
	if (!path.startsWith(API_PREFIX)) return null;
	const scope = matchRule(upperMethod, path);
	if (!scope) return null;
	return {
		...scope,
		mediaUsage: scope.mediaUsage ?? MEDIA_USAGE_FENCED_PATHS.some((pattern) => pattern.test(path)),
	};
}

/** Only signed-in callers see the administrator's message. */
function fenceErrorResponse(error: SiteWriteFenceError, signedIn: boolean): Response {
	const details = signedIn && error.readOnly ? { ...error.readOnly } : undefined;
	return apiError(error.code, error.message, error.status, details);
}

export const onRequest = defineMiddleware(async (context, next) => {
	const scope = siteWriteFenceScope(context.request.method, stripBasePath(context.url.pathname));
	if (!scope) return next();
	const db = context.locals.emdash?.db;
	if (!db) return next();
	if (!scope.transfer && !scope.mediaUsage && !scope.readOnly) {
		const response = await next();
		if (scope.recordWrite && response.ok) await recordSiteWrite(db);
		return response;
	}
	const fence = await readSiteWriteFence(db, scope);
	if (fence.error) return fenceErrorResponse(fence.error, Boolean(context.locals.user));
	const response = await next();
	// Recorded after the write so an export whose fence was captured while
	// this request ran still sees it. While frozen, what passes the fence
	// can't change portable data.
	if (scope.recordWrite && fence.exportRunning && !fence.readOnly && response.ok) {
		await recordSiteWrite(db);
	}
	return response;
});

export default onRequest;
