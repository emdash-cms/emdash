/**
 * Visual builder restore endpoint
 *
 * POST /_emdash/api/visual-builder/restore - Make an earlier revision the draft
 * of a header, footer or page. Never publishes.
 */

import type { APIRoute } from "astro";
import { z } from "zod";

import { apiError, apiSuccess } from "#api/error.js";
import { isParseError, parseBody } from "#api/parse.js";

import {
	layoutErrorResponse,
	layoutTargetSchema,
	localeSchema,
} from "../../../../visual-builder/http.js";
import { createRequestLayoutStore } from "../../../../visual-builder/store.js";

export const prerender = false;

const restoreBody = z.object({
	target: layoutTargetSchema,
	locale: localeSchema,
	revisionId: z.string().min(1).max(200),
});

export const POST: APIRoute = async ({ request, locals, cache }) => {
	if (!locals.emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	try {
		const body = await parseBody(request, restoreBody);
		if (isParseError(body)) return body;

		const { user } = locals;
		const store = createRequestLayoutStore({ locals, cache });
		const restored = await store.restoreRevision(
			user ? { id: user.id, role: user.role } : null,
			body.target,
			body.locale,
			body.revisionId,
		);
		return apiSuccess(restored);
	} catch (error) {
		return layoutErrorResponse(error, "Failed to restore the revision", "LAYOUT_RESTORE_ERROR");
	}
};
