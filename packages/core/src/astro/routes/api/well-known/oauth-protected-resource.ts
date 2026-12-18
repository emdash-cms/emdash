/**
 * GET /.well-known/oauth-protected-resource
 *
 * RFC 9728 Protected Resource Metadata. Tells MCP clients where to find
 * the authorization server. Injected at the site root (not under /_emdash/)
 * because RFC 9728 requires it at the well-known URI of the resource's origin.
 *
 * Also serves as `/.well-known/oauth-protected-resource/_emdash/api/mcp`
 * (path-scoped variant) when Astro's routing allows.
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
	// Anonymous discovery requests omit runtime config; use build-time config
	// so `siteUrl` can override the proxy's internal origin (#2016).
	const config = locals.emdash?.config ?? virtualConfig;
	const origin = getSiteOrigin(url, config);

	return Response.json(
		{
			resource: `${origin}/_emdash/api/mcp`,
			authorization_servers: [`${origin}/_emdash`],
			scopes_supported: await getOAuthDiscoveryScopes(locals.emdash, config?.mcp !== false),
			bearer_methods_supported: ["header"],
		},
		{
			headers: {
				"Cache-Control": "private, no-store",
				"Access-Control-Allow-Origin": "*",
			},
		},
	);
};
