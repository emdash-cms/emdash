/**
 * One share link
 *
 * PATCH  /_emdash/api/preview-links/{linkId} - Restart its lifetime from now
 * DELETE /_emdash/api/preview-links/{linkId} - Turn it off
 *
 * The link's creator may do either; anyone else needs `content:edit_any`.
 */

import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, unwrapResult } from "#api/error.js";
import { handlePreviewLinkExtend, handlePreviewLinkRevoke } from "#api/handlers/preview-links.js";
import { isParseError, parseOptionalBody } from "#api/parse.js";
import { previewLinkExtendBody } from "#api/schemas.js";
import { requireScope } from "#auth/scopes.js";

export const prerender = false;

function authorize(locals: App.Locals): Response | null {
	if (!locals.emdash?.db) return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	return requirePerm(locals.user, "content:read_drafts");
}

export const PATCH: APIRoute = async ({ params, request, locals }) => {
	// A longer link is more draft access, so a token needs content:read as it does to create one.
	const denied = authorize(locals) ?? requireScope(locals, "content:read");
	if (denied) return denied;
	const body = await parseOptionalBody(request, previewLinkExtendBody, {});
	if (isParseError(body)) return body;
	const result = await handlePreviewLinkExtend(locals.emdash!.db, {
		linkId: params.linkId!,
		actor: locals.user!,
		expiresIn: body.expiresIn,
	});
	return unwrapResult(result);
};

export const DELETE: APIRoute = async ({ params, locals }) => {
	const denied = authorize(locals);
	if (denied) return denied;
	const result = await handlePreviewLinkRevoke(locals.emdash!.db, {
		linkId: params.linkId!,
		actor: locals.user!,
	});
	return unwrapResult(result);
};
