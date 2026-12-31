/**
 * POST /_emdash/api/preview-links/revoke - Turn off every active share link on the site
 */

import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, unwrapResult } from "#api/error.js";
import { handlePreviewLinksRevokeAll } from "#api/handlers/preview-links.js";

export const prerender = false;

export const POST: APIRoute = async ({ locals }) => {
	const { emdash, user } = locals;
	if (!emdash?.db) return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	const denied = requirePerm(user, "settings:manage");
	if (denied) return denied;

	const result = await handlePreviewLinksRevokeAll(emdash.db, { actor: user! });
	return unwrapResult(result);
};
