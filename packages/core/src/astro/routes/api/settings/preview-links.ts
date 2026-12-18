/**
 * Share link lifetimes
 *
 * GET /_emdash/api/settings/preview-links - Default and longest lifetimes, and how many links are active
 * PUT /_emdash/api/settings/preview-links - Change the lifetimes
 */

import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, unwrapResult } from "#api/error.js";
import {
	handlePreviewLinkSettingsGet,
	handlePreviewLinkSettingsUpdate,
} from "#api/handlers/preview-links.js";
import { isParseError, parseBody } from "#api/parse.js";
import { previewLinkSettingsBody } from "#api/schemas.js";

export const prerender = false;

export const GET: APIRoute = async ({ locals }) => {
	const { emdash, user } = locals;
	if (!emdash?.db) return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	const denied = requirePerm(user, "settings:read");
	if (denied) return denied;
	return unwrapResult(await handlePreviewLinkSettingsGet(emdash.db));
};

export const PUT: APIRoute = async ({ request, locals }) => {
	const { emdash, user } = locals;
	if (!emdash?.db) return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	const denied = requirePerm(user, "settings:manage");
	if (denied) return denied;
	const body = await parseBody(request, previewLinkSettingsBody);
	if (isParseError(body)) return body;
	return unwrapResult(await handlePreviewLinkSettingsUpdate(emdash.db, body));
};
