/**
 * MCP Streamable HTTP endpoint
 *
 * Exposes an MCP server at /_emdash/api/mcp using the Streamable HTTP
 * transport (Web Standard variant). The server runs stateless — each
 * request creates a fresh transport, so no session tracking is needed.
 * Authentication is handled by the existing EmDash auth middleware.
 *
 * POST /_emdash/api/mcp — JSON-RPC tool calls
 * GET  /_emdash/api/mcp — SSE stream (not used in stateless mode)
 * DELETE /_emdash/api/mcp — Session close (not used in stateless mode)
 */

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { APIRoute } from "astro";

import { apiError } from "#api/error.js";
import { boundedRequest, DEFAULT_REQUEST_BODY_BYTES } from "#api/request-body.js";
import { DEFAULT_MAX_UPLOAD_SIZE } from "#api/schemas/media.js";
import { createMcpServer } from "#mcp/server.js";

export const prerender = false;

/**
 * `media_upload` carries the file base64-encoded inside the JSON-RPC message,
 * so the budget leaves room for a file of the upload size limit.
 */
function mcpBodyBudget(maxUploadSize: number | undefined): number {
	const fileBytes = maxUploadSize ?? DEFAULT_MAX_UPLOAD_SIZE;
	return Math.ceil(fileBytes / 3) * 4 + DEFAULT_REQUEST_BODY_BYTES;
}

export const POST: APIRoute = async ({ request, locals, cache }) => {
	const { emdash, user } = locals;

	if (!emdash) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	if (!user) {
		return apiError("UNAUTHORIZED", "Authentication required", 401);
	}

	const pluginTools = await emdash.getEnabledPluginMcpTools();
	const server = createMcpServer(pluginTools, request);

	const bounded = boundedRequest(request, mcpBodyBudget(emdash.config.maxUploadSize));

	try {
		const transport = new WebStandardStreamableHTTPServerTransport({
			// Stateless: no session management
			sessionIdGenerator: undefined,
		});

		await server.connect(transport);

		const response = await transport.handleRequest(bounded.request, {
			authInfo: {
				token: "",
				clientId: "emdash-admin",
				scopes: [],
				extra: {
					emdash,
					user,
					userId: user.id,
					userRole: user.role,
					tokenScopes: locals.tokenScopes,
					tokenId: locals.tokenId,
					cache,
				},
			},
		});
		// The transport answers a body it could not read as a JSON parse error;
		// its Accept and Content-Type refusals come before any read.
		if (bounded.exceeded() && response.status === 400) {
			await response.body?.cancel().catch(() => {});
			await server.close().catch(() => {});
			return new Response(
				JSON.stringify({
					jsonrpc: "2.0",
					error: { code: -32000, message: "Request body too large" },
					id: null,
				}),
				{
					status: 413,
					headers: {
						"Content-Type": "application/json",
						"Cache-Control": "private, no-store",
					},
				},
			);
		}
		return response;
	} catch (error) {
		console.error("[MCP]", error);
		await server.close().catch(() => {});

		return new Response(
			JSON.stringify({
				jsonrpc: "2.0",
				error: {
					code: -32603,
					message: "Internal server error",
				},
				id: null,
			}),
			{
				status: 500,
				headers: {
					"Content-Type": "application/json",
					"Cache-Control": "private, no-store",
				},
			},
		);
	}
};

/**
 * GET — SSE stream. Not used in stateless mode.
 */
export const GET: APIRoute = async () => {
	return new Response(
		JSON.stringify({
			jsonrpc: "2.0",
			error: {
				code: -32000,
				message: "Method not allowed. This is a stateless MCP endpoint — use POST.",
			},
			id: null,
		}),
		{
			status: 405,
			headers: {
				"Content-Type": "application/json",
				"Cache-Control": "private, no-store",
			},
		},
	);
};

/**
 * DELETE — Session close. Not used in stateless mode.
 */
export const DELETE: APIRoute = async () => {
	return new Response(
		JSON.stringify({
			jsonrpc: "2.0",
			error: {
				code: -32000,
				message: "Method not allowed. This is a stateless MCP endpoint.",
			},
			id: null,
		}),
		{
			status: 405,
			headers: {
				"Content-Type": "application/json",
				"Cache-Control": "private, no-store",
			},
		},
	);
};
