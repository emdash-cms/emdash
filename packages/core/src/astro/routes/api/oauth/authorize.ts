/**
 * GET/POST /_emdash/oauth/authorize
 *
 * OAuth 2.1 Authorization Endpoint. Handles both the consent page (GET)
 * and consent submission (POST).
 *
 * GET: Renders an HTML consent page showing which client is requesting
 *      access and which scopes are being requested.
 * POST: Processes the user's decision (approve/deny) and redirects
 *       to the client's redirect_uri with an authorization code or error.
 *
 * Requires an authenticated user (not token auth). With an external auth
 * provider, the middleware verifies the provider and answers 401 when it
 * fails. Otherwise the user comes from the session, and an unauthenticated
 * GET redirects to login with a return URL.
 */

import type { APIRoute } from "astro";

import { isSameOriginFormPost } from "#api/csrf.js";
import { escapeHtml } from "#api/escape.js";
import {
	buildDeniedRedirect,
	handleAuthorizationApproval,
	validateRedirectUri,
} from "#api/handlers/oauth-authorization.js";
import { lookupOAuthClient, validateClientRedirectUri } from "#api/handlers/oauth-clients.js";
import {
	APPROVE_GUARD_MS,
	APPROVE_GUARD_PATH,
	getApproveGuardVersion,
} from "#api/oauth-approve-guard.js";
import { withBase } from "#api/public-url.js";
import { BodyTooLargeError, readRequestFormData } from "#api/request-body.js";
import { getSiteOrigin, resolveSiteOrigin } from "#api/site-origin.js";
import { isValidScope } from "#auth/api-tokens.js";

export const prerender = false;

// ---------------------------------------------------------------------------
// CSRF (SEC-18): Synchronizer token kept in the session
// ---------------------------------------------------------------------------

// The token lives in the server-side session rather than in a cookie of its
// own: a same-site origin (sibling subdomain, another port on the host) can set
// cookies for this site, so a cookie that matches the form field proves nothing.
const CSRF_SESSION_KEY = "oauthConsentCsrf";

/** Generate a 32-byte random token as hex. */
function generateCsrfToken(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Build a mutable 302 redirect response (`Response.redirect()` returns immutable headers). */
function redirectResponse(location: string): Response {
	return new Response(null, {
		status: 302,
		headers: {
			Location: location,
			"Cache-Control": "no-store",
		},
	});
}

// ---------------------------------------------------------------------------
// Human-readable scope labels
// ---------------------------------------------------------------------------

const SCOPE_LABELS: Record<string, string> = {
	"content:read": "Read content (posts, pages, etc.)",
	"content:write": "Create, edit, and delete content; manage menus and taxonomies",
	"media:read": "View media files",
	"media:write": "Upload and manage media files",
	"schema:read": "View collection schemas",
	"schema:write": "Create and modify collection schemas",
	"taxonomies:manage": "Manage taxonomies",
	"menus:manage": "Manage navigation menus",
	"settings:read": "View site settings",
	"settings:manage": "Modify site settings",
	"mcp:tools": "Use MCP tools from all enabled plugins",
	"transfer:export":
		"Export a copy of the entire site: all content, drafts, media, settings, and author names and emails",
	"transfer:analyze": "Upload site packages and check whether they can be imported into this site",
	"transfer:execute": "Import a site package into this empty site, overwriting its initial setup",
	admin: "Full administrative access",
};

// ---------------------------------------------------------------------------
// GET: Render consent page
// ---------------------------------------------------------------------------

export const GET: APIRoute = async ({ url, locals, session }) => {
	const { emdash, user } = locals;

	// Validate required OAuth params before rendering
	const clientId = url.searchParams.get("client_id");
	const redirectUri = url.searchParams.get("redirect_uri");
	const responseType = url.searchParams.get("response_type");
	const codeChallenge = url.searchParams.get("code_challenge");
	const codeChallengeMethod = url.searchParams.get("code_challenge_method");
	const scope = url.searchParams.get("scope");
	const state = url.searchParams.get("state");

	// Basic validation — detailed validation happens on POST
	if (!clientId || !redirectUri || responseType !== "code" || !codeChallenge) {
		return new Response(
			renderErrorPage("Invalid authorization request. Missing required parameters."),
			{
				status: 400,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			},
		);
	}

	if (codeChallengeMethod && codeChallengeMethod !== "S256") {
		return new Response(renderErrorPage("Only S256 code challenge method is supported."), {
			status: 400,
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}

	// Validate client_id is registered and redirect_uri is in the allowlist.
	// This check happens BEFORE authentication so we never redirect to an
	// unregistered URI (even for the login redirect, we only redirect to our
	// own login page, not to the client's redirect_uri).
	if (emdash?.db) {
		const client = await lookupOAuthClient(emdash.db, clientId);
		if (!client) {
			return new Response(renderErrorPage("Unknown client application."), {
				status: 400,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		}

		const clientUriError = validateClientRedirectUri(redirectUri, client.redirectUris);
		if (clientUriError) {
			return new Response(renderErrorPage("The redirect URI is not registered for this client."), {
				status: 400,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		}
	}

	// If not authenticated, redirect to login with return URL
	if (!user) {
		const loginUrl = new URL("/_emdash/admin/login", getSiteOrigin(url, emdash?.config));
		loginUrl.searchParams.set("redirect", url.pathname + url.search);
		return redirectResponse(loginUrl.toString());
	}

	// Parse and validate scopes
	const requestedScopes = [
		...new Set((scope ?? "").split(" ").filter(Boolean).filter(isValidScope)),
	];

	if (requestedScopes.length === 0) {
		return new Response(renderErrorPage("No valid scopes requested."), {
			status: 400,
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}

	// SEC-18: CSRF token for the consent form. One token per session and user, so
	// consent pages open in several tabs stay valid and rendering one costs a
	// single session-store write. Astro keeps session data when the session is
	// regenerated, so a token issued to another user is replaced, not reused.
	const stored = await session?.get(CSRF_SESSION_KEY);
	let csrfToken = stored?.userId === user.id ? stored.token : undefined;
	if (!csrfToken) {
		csrfToken = generateCsrfToken();
		session?.set(CSRF_SESSION_KEY, { token: csrfToken, userId: user.id });
	}

	// Render the consent page
	const html = renderConsentPage({
		clientId,
		scopes: requestedScopes,
		redirectUri,
		responseType,
		codeChallenge,
		codeChallengeMethod: codeChallengeMethod ?? "S256",
		state: state ?? "",
		resource: url.searchParams.get("resource") ?? "",
		userName: user.name ?? user.email,
		csrfToken,
		guardSrc: `${withBase(APPROVE_GUARD_PATH)}?v=${await getApproveGuardVersion()}`,
	});

	return new Response(html, {
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			// The auth middleware's CSP doesn't cover this path, and its
			// `form-action 'self'` would block the redirect to the client.
			"Content-Security-Policy": "frame-ancestors 'none'; script-src 'self'",
			"X-Frame-Options": "DENY",
		},
	});
};

// ---------------------------------------------------------------------------
// POST: Process consent
// ---------------------------------------------------------------------------

export const POST: APIRoute = async ({ request, locals, session }) => {
	const { emdash, user } = locals;

	if (!emdash?.db) {
		return new Response(renderErrorPage("EmDash is not initialized."), {
			status: 500,
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}

	if (!user) {
		return new Response(renderErrorPage("Authentication required."), {
			status: 401,
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}

	// Only the consent page this route rendered may submit the form. A form
	// cannot send X-EmDash-Request, so its Origin header is checked instead.
	const requestUrl = new URL(request.url);
	if (!isSameOriginFormPost(request, requestUrl, resolveSiteOrigin({ config: emdash.config }))) {
		return new Response(renderErrorPage("Cross-origin request blocked."), {
			status: 403,
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}

	let formData: FormData;
	try {
		formData = await readRequestFormData(request);
	} catch (error) {
		if (error instanceof BodyTooLargeError) {
			return new Response(renderErrorPage("Request body too large."), {
				status: 413,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		}
		throw error;
	}
	const field = (name: string, fallback = ""): string => {
		const v = formData.get(name);
		return typeof v === "string" ? v : fallback;
	};
	const requestedScopes = new Set(
		(requestUrl.searchParams.get("scope") ?? "").split(" ").filter(Boolean).filter(isValidScope),
	);
	const selectedScopes = [
		...new Set(
			formData
				.getAll("scope")
				.filter((value): value is string => typeof value === "string")
				.filter(isValidScope)
				.filter((scope) => requestedScopes.has(scope)),
		),
	];

	// SEC-18: Validate CSRF token. The form's hidden csrf_token field must carry
	// the token this session was given when the consent page was rendered for
	// the user now signed in.
	const formCsrf = field("csrf_token");
	const stored = await session?.get(CSRF_SESSION_KEY);
	const sessionCsrf = stored?.userId === user.id ? stored.token : undefined;
	const csrfError = new Response(
		renderErrorPage("Invalid or missing CSRF token. Please try again."),
		{ status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } },
	);
	if (!formCsrf || !sessionCsrf) return csrfError;

	// Constant-time comparison: hash both values to fixed-length 32-byte digests,
	// then XOR every byte pair. This avoids crypto.subtle.timingSafeEqual which is
	// a Cloudflare Workers extension and doesn't exist in Node.js.
	// The SHA-256 pre-hash ensures fixed length, eliminating length-leaking.
	const csrfEncoder = new TextEncoder();
	const [csrfHashA, csrfHashB] = await Promise.all([
		crypto.subtle.digest("SHA-256", csrfEncoder.encode(formCsrf)),
		crypto.subtle.digest("SHA-256", csrfEncoder.encode(sessionCsrf)),
	]);
	const a = new Uint8Array(csrfHashA);
	const b = new Uint8Array(csrfHashB);
	let diff = 0;
	// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- tsgo needs these
	for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
	if (diff !== 0) return csrfError;

	const action = field("action");
	const redirectUri = field("redirect_uri");
	const state = field("state") || undefined;

	if (!redirectUri) {
		return new Response(renderErrorPage("Missing redirect_uri."), {
			status: 400,
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}

	// Validate redirect_uri scheme/host before using it for any redirect
	const uriError = validateRedirectUri(redirectUri);
	if (uriError) {
		return new Response(renderErrorPage(escapeHtml(uriError)), {
			status: 400,
			headers: { "Content-Type": "text/html; charset=utf-8" },
		});
	}

	// User denied — SEC-44: validate redirect_uri against client's registered URIs
	// before redirecting, to prevent open redirect on the deny path.
	if (action === "deny") {
		const clientId = field("client_id");
		if (!clientId) {
			return new Response(renderErrorPage("Missing client_id."), {
				status: 400,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		}

		const client = await lookupOAuthClient(emdash.db, clientId);
		if (!client) {
			return new Response(renderErrorPage("Unknown client application."), {
				status: 400,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		}

		const clientUriError = validateClientRedirectUri(redirectUri, client.redirectUris);
		if (clientUriError) {
			return new Response(renderErrorPage("The redirect URI is not registered for this client."), {
				status: 400,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		}

		const denyUrl = buildDeniedRedirect(redirectUri, state);
		return redirectResponse(denyUrl);
	}

	// User approved — process the authorization
	const result = await handleAuthorizationApproval(emdash.db, user.id, user.role, {
		response_type: field("response_type", "code"),
		client_id: field("client_id"),
		redirect_uri: redirectUri,
		scope: selectedScopes.join(" "),
		state,
		code_challenge: field("code_challenge"),
		code_challenge_method: field("code_challenge_method", "S256"),
		resource: field("resource") || undefined,
	});

	if (!result.success) {
		const errMsg = result.error?.message ?? "Authorization failed";
		const invalidScope = result.error?.code === "INVALID_SCOPE";
		// On error, redirect back with error params — use generic description to avoid
		// leaking internal error details to the (already-validated) redirect target
		try {
			const errorUrl = new URL(redirectUri);
			errorUrl.searchParams.set("error", invalidScope ? "invalid_scope" : "server_error");
			errorUrl.searchParams.set(
				"error_description",
				invalidScope ? "No selected permission can be granted" : "Authorization failed",
			);
			if (state) errorUrl.searchParams.set("state", state);
			return redirectResponse(errorUrl.toString());
		} catch {
			return new Response(renderErrorPage(escapeHtml(errMsg)), {
				status: 400,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		}
	}

	return redirectResponse(result.data.redirect_url);
};

// ---------------------------------------------------------------------------
// HTML rendering
// ---------------------------------------------------------------------------

function renderConsentPage(params: {
	clientId: string;
	scopes: string[];
	redirectUri: string;
	responseType: string;
	codeChallenge: string;
	codeChallengeMethod: string;
	state: string;
	resource: string;
	userName: string;
	csrfToken: string;
	guardSrc: string;
}): string {
	const scopeList = params.scopes
		.map((s) => {
			const label = SCOPE_LABELS[s] ?? getPluginScopeLabel(s) ?? s;
			return `<li><label><input type="checkbox" name="scope" value="${escapeHtml(s)}" checked><span>${escapeHtml(label)}</span></label></li>`;
		})
		.join("\n");

	// The referrer policy is set in the page because the POST handler requires the
	// form's Origin header, and under a site-wide `Referrer-Policy: no-referrer`
	// browsers send `Origin: null` even to the same origin.
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>Authorize Application — EmDash</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, sans-serif; background: #0a0a0a; color: #e5e5e5; display: flex; justify-content: center; align-items: center; min-height: 100vh; padding: 1rem; }
  .card { background: #171717; border: 1px solid #262626; border-radius: 12px; max-width: 420px; width: 100%; padding: 2rem; }
  h1 { font-size: 1.25rem; font-weight: 600; margin-bottom: 0.5rem; }
  .client-id { color: #a3a3a3; font-size: 0.875rem; word-break: break-all; margin-bottom: 1.5rem; }
  .user { color: #a3a3a3; font-size: 0.875rem; margin-bottom: 1rem; }
  h2 { font-size: 0.875rem; font-weight: 500; color: #a3a3a3; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 0.75rem; }
  ul { list-style: none; margin-bottom: 1.5rem; }
  li { padding: 0.5rem 0; border-bottom: 1px solid #262626; font-size: 0.875rem; }
  li:last-child { border-bottom: none; }
  label { display: flex; align-items: flex-start; gap: 0.625rem; cursor: pointer; }
  input[type="checkbox"] { margin-top: 0.125rem; accent-color: #2563eb; }
  .actions { display: flex; gap: 0.75rem; }
  button { flex: 1; padding: 0.625rem 1rem; border-radius: 8px; border: none; font-size: 0.875rem; font-weight: 500; cursor: pointer; }
  .approve { background: #2563eb; color: white; }
  .approve:hover { background: #1d4ed8; }
  .approve { position: relative; overflow: hidden; }
  .approve::after { content: ""; position: absolute; inset-block: 0; inset-inline-end: 0; inline-size: 0; background: rgba(0, 0, 0, 0.5); }
  .approve[aria-disabled="true"] { cursor: default; }
  .approve[aria-disabled="true"]::after { inline-size: 100%; }
  .approve[data-filling]::after { inline-size: 0; transition: inline-size ${APPROVE_GUARD_MS}ms linear; }
  @media (prefers-reduced-motion: reduce) { .approve[data-filling]::after { inline-size: 100%; transition: none; } }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .help { color: #a3a3a3; font-size: 0.875rem; margin-top: 0.75rem; }
  .deny { background: #262626; color: #e5e5e5; }
  .deny:hover { background: #333; }
</style>
</head>
<body>
<div class="card">
  <h1>Authorize Application</h1>
  <p class="client-id">${escapeHtml(params.clientId)}</p>
  <p class="user">Signed in as <strong>${escapeHtml(params.userName)}</strong></p>
  <form method="POST">
    <h2>Permissions requested</h2>
    <ul>${scopeList}</ul>
    <input type="hidden" name="csrf_token" value="${escapeHtml(params.csrfToken)}">
    <input type="hidden" name="response_type" value="${escapeHtml(params.responseType)}">
    <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}">
    <input type="hidden" name="state" value="${escapeHtml(params.state)}">
    <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}">
    <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.codeChallengeMethod)}">
    <input type="hidden" name="resource" value="${escapeHtml(params.resource)}">
    <div class="actions">
      <button type="submit" name="action" value="deny" class="deny">Deny</button>
      <button type="submit" name="action" value="approve" class="approve" disabled aria-disabled="true">Approve</button>
      <span id="approve-status" class="sr-only" role="status"></span>
    </div>
    <p id="approve-help" class="help">Approve is available once this page's script runs.</p>
  </form>
</div>
<script src="${escapeHtml(params.guardSrc)}"></script>
</body>
</html>`;
}

function getPluginScopeLabel(scope: string): string | null {
	const pluginId = scope.startsWith("mcp:tools:") ? scope.slice("mcp:tools:".length) : "";
	return pluginId ? `Use MCP tools from ${pluginId}` : null;
}

function renderErrorPage(message: string): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorization Error — EmDash</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, sans-serif; background: #0a0a0a; color: #e5e5e5; display: flex; justify-content: center; align-items: center; min-height: 100vh; padding: 1rem; }
  .card { background: #171717; border: 1px solid #262626; border-radius: 12px; max-width: 420px; width: 100%; padding: 2rem; }
  h1 { font-size: 1.25rem; font-weight: 600; margin-bottom: 1rem; color: #ef4444; }
  p { font-size: 0.875rem; color: #a3a3a3; }
</style>
</head>
<body>
<div class="card">
  <h1>Authorization Error</h1>
  <p>${escapeHtml(message)}</p>
</div>
</body>
</html>`;
}
