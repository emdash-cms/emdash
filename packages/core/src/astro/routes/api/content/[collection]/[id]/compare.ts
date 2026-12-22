/**
 * Compare live and draft revisions
 *
 * GET /_emdash/api/content/{collection}/{id}/compare
 */

import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, unwrapResult } from "#api/error.js";

export const prerender = false;

export const GET: APIRoute = async ({ params, url, locals }) => {
	const { emdash, user } = locals;
	if (!emdash?.handleContentCompare) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}
	const denied = requirePerm(user, "content:read_drafts");
	if (denied) return denied;
	const collection = params.collection!;
	const id = params.id!;

	const locale = url.searchParams.get("locale") || undefined;

	const result = await emdash.handleContentCompare(collection, id, locale);

	return unwrapResult(result);
};
