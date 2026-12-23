/**
 * Preview URL endpoint - returns a share link for the entry's draft
 *
 * POST /_emdash/api/content/{collection}/{id}/preview-url
 *
 * Request body:
 * {
 *   expiresIn?: string | number;  // Default: the site's share link lifetime. At most the site's longest.
 *   pathPattern?: string;         // Overrides the resolved path (see `resolveEntryPreviewPath`)
 * }
 *
 * Returns the caller's own unlabelled link for the entry while more than half
 * the requested lifetime is left, and creates a new one otherwise.
 *
 * Response:
 * {
 *   url: string;       // The preview URL with token
 *   expiresAt: number; // Unix timestamp when the link expires
 *   id: string;        // The share link's id
 * }
 */

import type { APIRoute } from "astro";

import { apiSuccess, unwrapResult } from "#api/error.js";
import { handlePreviewLinkCreate } from "#api/handlers/preview-links.js";
import { isParseError, parseOptionalBody } from "#api/parse.js";
import { authorizePreviewLinks, resolvePreviewLinkEntry } from "#api/preview-link-entry.js";
import { contentPreviewUrlBody } from "#api/schemas.js";
import { resolveSecretsCached } from "#config/secrets.js";

export const prerender = false;

export const POST: APIRoute = async ({ params, request, locals }) => {
	const denied = authorizePreviewLinks(locals);
	if (denied) return denied;
	const body = await parseOptionalBody(request, contentPreviewUrlBody, {});
	if (isParseError(body)) return body;

	const resolved = await resolvePreviewLinkEntry(
		locals,
		params.collection!,
		params.id!,
		body.pathPattern || import.meta.env.EMDASH_PREVIEW_PATH_PATTERN || null,
	);
	if (resolved instanceof Response) return resolved;

	const { previewSecret } = await resolveSecretsCached(resolved.db);
	const result = await handlePreviewLinkCreate(resolved.db, {
		entry: resolved.entry,
		actor: locals.user!,
		secret: previewSecret,
		expiresIn: body.expiresIn,
		reuse: true,
	});
	if (!result.success) return unwrapResult(result);

	const { link } = result.data;
	return apiSuccess({
		url: link.url,
		expiresAt: Math.floor(Date.parse(link.expiresAt) / 1000),
		id: link.id,
	});
};
