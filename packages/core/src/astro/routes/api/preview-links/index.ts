/**
 * GET /_emdash/api/preview-links?cursor=&limit= - Every active share link on the site
 */

import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, unwrapResult } from "#api/error.js";
import { handlePreviewLinkSiteList } from "#api/handlers/preview-links.js";

export const prerender = false;

export const GET: APIRoute = async ({ locals, url }) => {
	const { emdash, user } = locals;
	if (!emdash?.db) return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	const denied = requirePerm(user, "settings:manage");
	if (denied) return denied;

	const limitParam = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
	const result = await handlePreviewLinkSiteList(emdash.db, {
		actor: user!,
		cursor: url.searchParams.get("cursor") || undefined,
		limit: Number.isNaN(limitParam) ? undefined : limitParam,
	});
	return unwrapResult(result);
};
