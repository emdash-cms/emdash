/**
 * Visual builder document endpoints
 *
 * GET /_emdash/api/visual-builder/layout - Read the draft the canvas edits
 * PUT /_emdash/api/visual-builder/layout - Save a draft. Never publishes.
 *
 * The store checks the permission for the target: `layout:manage` for the
 * header and footer, the content edit permissions for a page.
 */

import type { APIRoute } from "astro";
import { z } from "zod";

import { apiError, apiSuccess } from "#api/error.js";
import { isParseError, parseBody, validate } from "#api/parse.js";

import {
	layoutErrorResponse,
	layoutTargetSchema,
	localeSchema,
	revSchema,
} from "../../../../visual-builder/http.js";
import { createRequestLayoutStore } from "../../../../visual-builder/store.js";

export const prerender = false;

const saveBody = z.object({
	target: layoutTargetSchema,
	locale: localeSchema,
	document: z.unknown(),
	rev: revSchema,
});

function actorOf(user: { id: string; role: number } | null | undefined) {
	return user ? { id: user.id, role: user.role } : null;
}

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
		const store = createRequestLayoutStore({ locals, cache });
		return apiSuccess(await store.readDraft(actorOf(locals.user), target, locale));
	} catch (error) {
		return layoutErrorResponse(error, "Failed to read the layout", "LAYOUT_READ_ERROR");
	}
};

export const PUT: APIRoute = async ({ request, locals, cache }) => {
	if (!locals.emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	try {
		const body = await parseBody(request, saveBody);
		if (isParseError(body)) return body;

		const store = createRequestLayoutStore({ locals, cache });
		const saved = await store.saveDraft(
			actorOf(locals.user),
			body.target,
			body.locale,
			body.document,
			{ rev: body.rev },
		);
		return apiSuccess(saved);
	} catch (error) {
		return layoutErrorResponse(error, "Failed to save the layout", "LAYOUT_SAVE_ERROR");
	}
};
