/**
 * The response-header baseline for everything EmDash serves: content-type
 * sniffing, framing, the referrer and permissions defaults, and whether a
 * shared cache may store the response.
 *
 * The baseline only adds or tightens. A policy a route or the site already set
 * is kept unless it is weaker than the baseline requires.
 */

export interface ResponseBaselineRequest {
	/** Request path with the configured base path removed. */
	publicPath: string;
	/** EmDash resolved a credential: a session, an API or OAuth token, an external provider. */
	credentialed: boolean;
	/** The response was rendered with draft access: edit mode or a valid preview token. */
	draftAccess: boolean;
	/**
	 * EmDash set an auth cookie on the response (see {@link markAuthCookieSet})
	 * or a session cookie. Cookies the site sets itself do not count.
	 */
	setsAuthCookie: boolean;
	/**
	 * The response's bytes are the same for every viewer: the image endpoint,
	 * stored media files and the OAuth consent page's versioned script.
	 */
	viewerIndependent?: boolean;
}

/**
 * Media files under `/_emdash/` keep the framing they have outside it: a
 * headless front end on another origin embeds them in an `iframe` or `object`.
 */
const FRAMEABLE_EMDASH_PREFIXES = ["/_emdash/api/media/file/"];

const UNSHARED_CACHE_CONTROL = "private, no-store";

/** Cache-Control variants that only shared caches read; they override `Cache-Control` there. */
const SHARED_CACHE_ONLY_HEADERS = [
	"CDN-Cache-Control",
	"Cloudflare-CDN-Cache-Control",
	"Netlify-CDN-Cache-Control",
	"Vercel-CDN-Cache-Control",
	"Surrogate-Control",
];

/** An unqualified `private`; `private="Set-Cookie"` lets shared caches store the rest. */
const PRIVATE_RE = /(?:^|,)\s*private\s*(?:,|$)/i;
const NO_STORE_RE = /(?:^|,)\s*no-store\s*(?:,|$)/i;
const SANDBOX_DIRECTIVE_RE = /(?:^|[;,])\s*sandbox(?:\s|;|,|$)/i;
const FRAME_ANCESTORS_RE = /^frame-ancestors(?:\s|$)/i;

function isUnframeableEmDashPath(publicPath: string): boolean {
	const isEmDashPath = publicPath === "/_emdash" || publicPath.startsWith("/_emdash/");
	return isEmDashPath && !FRAMEABLE_EMDASH_PREFIXES.some((prefix) => publicPath.startsWith(prefix));
}

/**
 * Under `/_emdash/` nothing may frame the response: every `frame-ancestors`
 * becomes `'none'` and `X-Frame-Options` is `DENY`. No route there sets a
 * wider `frame-ancestors` on purpose.
 *
 * Everywhere else, including the media exception, framing is the site's: a
 * response without a Content-Security-Policy gets `X-Frame-Options:
 * SAMEORIGIN`, and nothing else is changed. Adding `frame-ancestors` to a
 * site's own policy could block framing it allows, and browsers ignore
 * `X-Frame-Options` once `frame-ancestors` is present.
 */
function applyFraming(headers: Headers, publicPath: string): void {
	if (!isUnframeableEmDashPath(publicPath)) {
		if (!headers.has("Content-Security-Policy")) headers.set("X-Frame-Options", "SAMEORIGIN");
		return;
	}
	const csp = headers.get("Content-Security-Policy");
	const policies = (csp ?? "").split(",").map((policy) =>
		[
			...policy
				.split(";")
				.map((directive) => directive.trim())
				.filter((directive) => directive && !FRAME_ANCESTORS_RE.test(directive)),
			"frame-ancestors 'none'",
		].join("; "),
	);
	headers.set("Content-Security-Policy", policies.join(", "));
	headers.set("X-Frame-Options", "DENY");
}

/** Already kept out of shared caches: `private` or `no-store`, and no shared-cache-only override. */
function isUnshared(headers: Headers): boolean {
	const cacheControl = headers.get("Cache-Control") ?? "";
	if (!PRIVATE_RE.test(cacheControl) && !NO_STORE_RE.test(cacheControl)) return false;
	return SHARED_CACHE_ONLY_HEADERS.every((name) => !headers.has(name));
}

/**
 * Whether the response must be sent `private, no-store`:
 *
 * - Rendered with draft access (edit mode, preview): always.
 * - Setting or clearing an EmDash auth or session cookie: whenever a shared
 *   cache could otherwise store it, whatever the path, because a cache would
 *   replay the `Set-Cookie` to other visitors.
 * - Signed in: only when the response could otherwise be stored by a shared
 *   cache and can differ by viewer, such as HTML pages, feeds and other
 *   site-rendered routes, and API JSON. Viewer-independent responses (see
 *   {@link ResponseBaselineRequest.viewerIndependent}) keep their policy.
 * - Anonymous, setting no EmDash cookie: never. Cookies the site sets itself,
 *   such as a locale or A/B bucket, leave its caching alone.
 *
 * A response that is already `private` or `no-store` keeps its own policy
 * (revalidation, a browser cache lifetime).
 */
function needsUnsharedPolicy(request: ResponseBaselineRequest, headers: Headers): boolean {
	if (request.draftAccess) return true;
	if (request.setsAuthCookie) return !isUnshared(headers);
	if (!request.credentialed) return false;
	if (request.viewerIndependent === true) return false;
	return !isUnshared(headers);
}

/** Sends the response `private, no-store` and drops shared-cache-only headers. */
export function keepOutOfSharedCaches(headers: Headers): void {
	const cacheControl = headers.get("Cache-Control") ?? "";
	if (!PRIVATE_RE.test(cacheControl) || !NO_STORE_RE.test(cacheControl)) {
		headers.set("Cache-Control", UNSHARED_CACHE_CONTROL);
	}
	for (const name of SHARED_CACHE_ONLY_HEADERS) headers.delete(name);
}

/**
 * Apply the baseline to a response in place. The response's headers must be
 * mutable.
 */
export function applyResponseBaseline(response: Response, request: ResponseBaselineRequest): void {
	const { headers } = response;
	if (headers.get("X-Content-Type-Options")?.trim().toLowerCase() !== "nosniff") {
		headers.set("X-Content-Type-Options", "nosniff");
	}
	if (!headers.has("Referrer-Policy")) {
		headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
	}
	if (!headers.has("Permissions-Policy")) {
		headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
	}
	applyFraming(headers, request.publicPath);
	if (needsUnsharedPolicy(request, headers)) keepOutOfSharedCaches(headers);
}

/**
 * Set EmDash's own Content-Security-Policy on an admin or API response. A
 * response that sandboxes itself keeps its own policy: it cannot run script,
 * so replacing it would only loosen it.
 */
export function applyEmDashContentSecurityPolicy(headers: Headers, policy: string): void {
	const existing = headers.get("Content-Security-Policy");
	if (existing !== null && SANDBOX_DIRECTIVE_RE.test(existing)) return;
	headers.set("Content-Security-Policy", policy);
}

const DRAFT_ACCESS = Symbol.for("emdash:draft-access");

/**
 * Record on the request's locals that the response is rendered with draft
 * access. Middleware further out reads it after the inner request context has
 * ended.
 */
export function markDraftAccess(locals: object): void {
	Reflect.set(locals, DRAFT_ACCESS, true);
}

export function hasDraftAccess(locals: object): boolean {
	return Reflect.get(locals, DRAFT_ACCESS) === true;
}
