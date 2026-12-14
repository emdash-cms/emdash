/**
 * GET /.well-known/oauth-authorization-server/_emdash
 *
 * RFC 8414 Authorization Server Metadata. The path follows the RFC 8414
 * convention: the issuer's pathname (/_emdash) is appended after
 * /.well-known/oauth-authorization-server, so MCP clients can discover
 * it automatically from the authorization_servers URL.
 *
 * Public, unauthenticated.
 */

import type { APIRoute } from "astro";
// @ts-ignore - virtual module
import virtualConfig from "virtual:emdash/config";

import { getOAuthDiscoveryScopes } from "#api/oauth-discovery-scopes.js";
import { getSiteOrigin } from "#api/site-origin.js";

export const prerender = false;

export const GET: APIRoute = async ({ url, locals }) => {
	// Same fallback as oauth-protected-resource.ts (#2016).
	const config = locals.emdash?.config ?? virtualConfig;
	const origin = getSiteOrigin(url, config);
	const issuer = `${origin}/_emdash`;

	return Response.json(
		{
			issuer,
			authorization_endpoint: `${origin}/_emdash/oauth/authorize`,
			token_endpoint: `${origin}/_emdash/api/oauth/token`,
			scopes_supported: await getOAuthDiscoveryScopes(locals.emdash, config?.mcp !== false),
			response_types_supported: ["code"],
			grant_types_supported: [
				"authorization_code",
				"refresh_token",
				"urn:ietf:params:oauth:grant-type:device_code",
			],
			code_challenge_methods_supported: ["S256"],
			registration_endpoint: `${origin}/_emdash/api/oauth/register`,
			token_endpoint_auth_methods_supported: ["none"],
			device_authorization_endpoint: `${origin}/_emdash/api/oauth/device/code`,
		},
		{
			headers: {
				"Cache-Control": "private, no-store",
				"Access-Control-Allow-Origin": "*",
			},
		},
	);
};
