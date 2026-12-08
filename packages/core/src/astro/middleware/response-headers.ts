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
	/** The response sets a cookie, directly or through Astro's cookie jar. */
	setsCookie: boolean;
	/** The response is built from stored bytes alone and is the same for every viewer. */
	viewerIndependent?: boolean;
}

type FrameAncestors = "'none'" | "'self'";

/**
 * EmDash responses that the site's own pages may embed. Media files are
 * referenced from site content, which can frame them on the site's origin.
 */
const SAME_ORIGIN_FRAMED_EMDASH_PREFIXES = ["/_emdash/api/media/file/"];

const UNSHARED_CACHE_CONTROL = "private, no-store";

/** Cache-Control variants that only shared caches read; they override `Cache-Control` there. */
const SHARED_CACHE_ONLY_HEADERS = [
	"CDN-Cache-Control",
	"Cloudflare-CDN-Cache-Control",
	"Netlify-CDN-Cache-Control",
	"Vercel-CDN-Cache-Control",
	"Surrogate-Control",
];

const PRIVATE_RE = /(?:^|,)\s*private\s*(?:,|=|$)/i;
const NO_STORE_RE = /(?:^|,)\s*no-store\s*(?:,|$)/i;
const SANDBOX_DIRECTIVE_RE = /(?:^|[;,])\s*sandbox(?:\s|;|,|$)/i;
const FRAME_ANCESTORS_DIRECTIVE_RE = /(?:^|[;,])\s*frame-ancestors(?:\s+([^;,]*))?/gi;
const TRAILING_SEPARATOR_RE = /[\s;]+$/;

function frameAncestorsFor(publicPath: string): FrameAncestors {
	const isEmDashPath = publicPath === "/_emdash" || publicPath.startsWith("/_emdash/");
	if (!isEmDashPath) return "'self'";
	if (SAME_ORIGIN_FRAMED_EMDASH_PREFIXES.some((prefix) => publicPath.startsWith(prefix))) {
		return "'self'";
	}
	return "'none'";
}

function frameAncestorsValues(csp: string): string[] {
	return Array.from(csp.matchAll(FRAME_ANCESTORS_DIRECTIVE_RE), (match) =>
		(match[1] ?? "").trim().toLowerCase(),
	);
}

function applyFraming(headers: Headers, policy: FrameAncestors): void {
	const csp = headers.get("Content-Security-Policy");
	if (csp !== null) {
		if (frameAncestorsValues(csp).length === 0) {
			headers.set(
				"Content-Security-Policy",
				`${csp.replace(TRAILING_SEPARATOR_RE, "")}; frame-ancestors ${policy}`,
			);
		}
	} else if (policy === "'none'") {
		headers.set("Content-Security-Policy", "frame-ancestors 'none'");
	}

	if (headers.has("X-Frame-Options")) return;
	const values = frameAncestorsValues(headers.get("Content-Security-Policy") ?? "");
	if (values.length === 0) {
		headers.set("X-Frame-Options", policy === "'none'" ? "DENY" : "SAMEORIGIN");
	} else if (values.every((value) => value === "'none'")) {
		headers.set("X-Frame-Options", "DENY");
	} else if (values.every((value) => value === "'self'")) {
		headers.set("X-Frame-Options", "SAMEORIGIN");
	}
}

function isSharedCacheable(request: ResponseBaselineRequest): boolean {
	if (request.draftAccess || request.setsCookie) return false;
	return !request.credentialed || request.viewerIndependent === true;
}

function keepOutOfSharedCaches(headers: Headers): void {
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
	applyFraming(headers, frameAncestorsFor(request.publicPath));
	if (!isSharedCacheable(request)) keepOutOfSharedCaches(headers);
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
