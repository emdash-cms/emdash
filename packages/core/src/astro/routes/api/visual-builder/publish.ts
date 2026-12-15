/**
 * Visual builder publish endpoint
 *
 * POST /_emdash/api/visual-builder/publish - Publish the draft of a header,
 * footer or page.
 *
 * The store is built from the request, so it gets the request's route cache and
 * a header or footer publish purges the pages cached with it.
 */

import type { APIRoute } from "astro";
import { z } from "zod";

import { apiError, apiSuccess } from "#api/error.js";
import { isParseError, parseBody } from "#api/parse.js";

import {
	layoutErrorResponse,
	layoutTargetSchema,
	localeSchema,
	revSchema,
} from "../../../../visual-builder/http.js";
import { createRequestLayoutStore } from "../../../../visual-builder/store.js";

export const prerender = false;

const publishBody = z.object({
	target: layoutTargetSchema,
	locale: localeSchema,
	rev: revSchema,
});

export const POST: APIRoute = async ({ request, locals, cache }) => {
	if (!locals.emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	try {
		const body = await parseBody(request, publishBody);
		if (isParseError(body)) return body;

		const { user } = locals;
		const store = createRequestLayoutStore({ locals, cache });
		const published = await store.publish(
			user ? { id: user.id, role: user.role } : null,
			body.target,
			body.locale,
			{ rev: body.rev },
		);
		return apiSuccess(published);
	} catch (error) {
		return layoutErrorResponse(error, "Failed to publish the layout", "LAYOUT_PUBLISH_ERROR");
	}
};
