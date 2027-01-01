/**
 * Transport layer for the EmDash client.
 *
 * Implements a composable interceptor pipeline that modifies requests
 * and responses. The client calls `transport.fetch(request)` — everything
 * else (auth, CSRF, retry) is handled by interceptors.
 */

// Regex patterns for transport utilities
const COOKIE_NAME_VALUE_PATTERN = /^([^;]+)/;

/**
 * An interceptor can modify the request, call next(), inspect
 * the response, and optionally retry.
 */
export type Interceptor = (
	request: Request,
	next: (request: Request) => Promise<Response>,
) => Promise<Response>;

export interface TransportOptions {
	interceptors?: Interceptor[];
}

const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetches a request, following redirects only while they stay on the
 * request's origin. Requests carry credentials in headers and bodies, so a
 * redirect to another origin, or one that would resend a body (307/308), is
 * returned to the caller unfollowed.
 */
export async function fetchSameOrigin(request: Request): Promise<Response> {
	let current = request;
	for (let hops = 0; ; hops++) {
		const response = await globalThis.fetch(current, { redirect: "manual" });
		const location = response.headers.get("location");
		if (!REDIRECT_STATUSES.has(response.status) || !location || hops >= MAX_REDIRECTS) {
			return response;
		}

		const target = new URL(location, current.url);
		if (target.origin !== new URL(current.url).origin) return response;

		const switchToGet =
			response.status === 303
				? current.method !== "GET" && current.method !== "HEAD"
				: (response.status === 301 || response.status === 302) && current.method === "POST";
		if (!switchToGet && current.body) return response;

		const headers = new Headers(current.headers);
		if (switchToGet) {
			for (const name of [
				"content-type",
				"content-length",
				"content-encoding",
				"content-language",
			]) {
				headers.delete(name);
			}
		}
		await response.body?.cancel().catch(() => {});
		current = new Request(target, {
			method: switchToGet ? "GET" : current.method,
			headers,
			signal: current.signal,
		});
	}
}

/**
 * Creates a fetch function that runs requests through an interceptor pipeline.
 */
export function createTransport(options: TransportOptions = {}): {
	fetch: (request: Request) => Promise<Response>;
} {
	const interceptors = options.interceptors ?? [];

	// Build the chain once — interceptors don't change after construction
	let chain: (request: Request) => Promise<Response> = fetchSameOrigin;
	for (let i = interceptors.length - 1; i >= 0; i--) {
		const interceptor = interceptors[i];
		const next = chain;
		chain = (req) => interceptor(req, next);
	}

	return { fetch: chain };
}

// ---------------------------------------------------------------------------
// Built-in interceptors
// ---------------------------------------------------------------------------

/**
 * Adds X-EmDash-Request: 1 and Origin headers to mutation requests
 * (POST, PUT, DELETE). The custom header satisfies EmDash's CSRF check;
 * the Origin header satisfies Astro's built-in origin verification which
 * rejects server-side POST requests that lack a matching Origin.
 */
export function csrfInterceptor(): Interceptor {
	const MUTATION_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);

	return (request, next) => {
		if (MUTATION_METHODS.has(request.method)) {
			const headers = new Headers(request.headers);
			headers.set("X-EmDash-Request", "1");
			if (!headers.has("Origin")) {
				const url = new URL(request.url);
				headers.set("Origin", url.origin);
			}
			return next(new Request(request, { headers }));
		}
		return next(request);
	};
}

/**
 * Adds Authorization: Bearer header from a static token.
 */
export function tokenInterceptor(token: string): Interceptor {
	return (request, next) => {
		const headers = new Headers(request.headers);
		headers.set("Authorization", `Bearer ${token}`);
		return next(new Request(request, { headers }));
	};
}

/**
 * Dev bypass interceptor. Calls the dev-bypass endpoint on first request
 * to establish a session, then forwards the session cookie on subsequent
 * requests.
 */
export function devBypassInterceptor(baseUrl: string): Interceptor {
	let sessionCookie: string | null = null;
	let initializing: Promise<Response | null> | null = null;

	async function init(): Promise<Response | null> {
		const bypassUrl = new URL("/_emdash/api/auth/dev-bypass", baseUrl);
		const res = await globalThis.fetch(bypassUrl, { redirect: "manual" });

		if (res.status === 409) {
			return res;
		}

		// Extract session cookie from Set-Cookie header
		const setCookie = res.headers.get("set-cookie");
		if (setCookie) {
			// Extract just the cookie name=value part
			const match = setCookie.match(COOKIE_NAME_VALUE_PATTERN);
			if (match) {
				sessionCookie = match[1]!;
			}
		}

		// Consume the response body
		if (res.body) {
			await res.text().catch(() => {});
		}
		return null;
	}

	return async (request, next) => {
		// Concurrent requests share the same authentication attempt.
		if (!sessionCookie) {
			if (!initializing) {
				initializing = init();
			}
			const attempt = initializing;
			const setupRequiredResponse = await attempt;
			if (setupRequiredResponse) {
				if (initializing === attempt) initializing = null;
				return setupRequiredResponse.clone();
			}
		}

		if (sessionCookie) {
			const headers = new Headers(request.headers);
			const existing = headers.get("cookie");
			headers.set("cookie", existing ? `${existing}; ${sessionCookie}` : sessionCookie);
			return next(new Request(request, { headers }));
		}

		return next(request);
	};
}

/**
 * Auto-refreshes expired OAuth tokens on 401 responses.
 * Requires a refresh token and the token endpoint URL.
 */
export function refreshInterceptor(options: {
	refreshToken: string;
	tokenEndpoint: string;
	onTokenRefreshed?: (accessToken: string, refreshToken: string, expiresAt: string) => void;
	fetch?: (request: Request) => Promise<Response>;
}): Interceptor {
	const send = options.fetch ?? fetchSameOrigin;
	let refreshing: Promise<string | null> | null = null;
	let accessToken: string | null = null;

	async function refresh(): Promise<string | null> {
		const res = await send(
			new Request(options.tokenEndpoint, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					grant_type: "refresh_token",
					refresh_token: options.refreshToken,
				}),
			}),
		);

		if (!res.ok) return null;

		interface TokenFields {
			access_token: string;
			refresh_token?: string;
			expires_in?: number;
		}

		const json = (await res.json()) as Record<string, unknown>;

		// The token endpoint wraps the response in { success, data: ... } via apiSuccess.
		// Handle both wrapped and bare shapes for robustness.
		const tokenData: TokenFields =
			json.data && typeof json.data === "object" && "access_token" in json.data
				? (json.data as TokenFields)
				: (json as unknown as TokenFields);

		const expiresAt = tokenData.expires_in
			? new Date(Date.now() + tokenData.expires_in * 1000).toISOString()
			: new Date(Date.now() + 3600_000).toISOString();

		if (options.onTokenRefreshed) {
			options.onTokenRefreshed(
				tokenData.access_token,
				tokenData.refresh_token ?? options.refreshToken,
				expiresAt,
			);
		}

		accessToken = tokenData.access_token;
		return accessToken;
	}

	return async (request, next) => {
		if (accessToken) {
			const headers = new Headers(request.headers);
			headers.set("Authorization", `Bearer ${accessToken}`);
			request = new Request(request, { headers });
		}
		// A request body can only be read once; clone before sending so the
		// 401 retry has an unconsumed request to rebuild from.
		const retryTemplate = request.body ? request.clone() : request;

		const response = await next(request);

		if (response.status === 401) {
			let newToken = accessToken;
			// A delayed 401 may belong to a token another request already refreshed.
			if (!newToken || request.headers.get("Authorization") === `Bearer ${newToken}`) {
				if (!refreshing) {
					refreshing = refresh().finally(() => {
						refreshing = null;
					});
				}
				newToken = await refreshing;
			}
			if (newToken) {
				// Retry with new token
				const headers = new Headers(retryTemplate.headers);
				headers.set("Authorization", `Bearer ${newToken}`);
				return next(new Request(retryTemplate, { headers }));
			}
		}

		return response;
	};
}
