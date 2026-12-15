/**
 * Visual builder history endpoint
 *
 * GET /_emdash/api/visual-builder/history - List the revisions of a header,
 * footer or page, newest first.
 *
 * The store checks the permission for the target, as it does for a draft read.
 */

import type { APIRoute } from "astro";

import { apiError, apiSuccess } from "#api/error.js";
import { isParseError, validate } from "#api/parse.js";

import {
	layoutErrorResponse,
	layoutTargetSchema,
	localeSchema,
} from "../../../../visual-builder/http.js";
import { createRequestLayoutStore } from "../../../../visual-builder/store.js";

export const prerender = false;

export const GET: APIRoute = async ({ url, locals, cache }) => {
	if (!locals.emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const params = url.searchParams;
	const target = validate(layoutTargetSchema, {
		kind: params.get("kind"),
		collection: params.get("collection") ?? undefined,
		id: params.get("id") ?? undefined,
	});
	if (isParseError(target)) return target;
	const locale = validate(localeSchema, params.get("locale"));
	if (isParseError(locale)) return locale;

	try {
		const { user } = locals;
		const store = createRequestLayoutStore({ locals, cache });
		const revisions = await store.listRevisions(
			user ? { id: user.id, role: user.role } : null,
			target,
			locale,
		);
		return apiSuccess({ revisions });
	} catch (error) {
		return layoutErrorResponse(error, "Failed to list the revisions", "LAYOUT_HISTORY_ERROR");
	}
};
