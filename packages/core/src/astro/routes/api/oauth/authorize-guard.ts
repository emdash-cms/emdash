/**
 * GET /_emdash/oauth/authorize-guard
 *
 * The script that delays Approve on the OAuth consent page. The page requests
 * it with the script's hash in the query string, so each version can be cached
 * for good.
 */

import type { APIRoute } from "astro";

import { APPROVE_GUARD_SCRIPT } from "#api/oauth-approve-guard.js";

export const prerender = false;

export const GET: APIRoute = () =>
	new Response(APPROVE_GUARD_SCRIPT, {
		headers: {
			"Content-Type": "text/javascript; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "public, max-age=31536000, immutable",
		},
	});
