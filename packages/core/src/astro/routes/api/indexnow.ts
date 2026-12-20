import type { APIRoute } from "astro";
import { z } from "zod";

import { requireOwnerPerm, requirePerm } from "#api/authorize.js";
import { apiError, apiSuccess, handleError } from "#api/error.js";
import { isParseError, parseBody } from "#api/parse.js";
import {
	canSubmitIndexNow,
	configureIndexNow,
	indexNowInfo,
	notifyIndexNow,
} from "#seo/indexnow-runtime.js";

export const prerender = false;

const input = z.union([
	z.object({ action: z.enum(["enable", "disable", "rotate"]) }).strict(),
	z
		.object({
			action: z.literal("submit"),
			collection: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
			id: z.string().min(1).max(255),
		})
		.strict(),
]);

export const GET: APIRoute = async ({ locals: { emdash, user } }) => {
	if (!emdash?.db) return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	const denied = requirePerm(user, "content:publish_own");
	if (denied) return denied;
	try {
		const info = await indexNowInfo(emdash.db);
		return apiSuccess(
			requirePerm(user, "settings:manage") ? { enabled: info.enabled, reason: info.reason } : info,
		);
	} catch (error) {
		return handleError(error, "Failed to read IndexNow status", "INDEXNOW_READ_ERROR");
	}
};

export const POST: APIRoute = async ({ request, locals: { emdash, user } }) => {
	if (!emdash?.db) return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	const body = await parseBody(request, input);
	if (isParseError(body)) return body;
	try {
		if (body.action === "submit") {
			const denied = requirePerm(user, "content:publish_own");
			if (denied) return denied;
			const existing = await emdash.handleContentGetForWrite(body.collection, body.id);
			if (!existing.success || existing.data.item.id !== body.id)
				return apiError("NOT_FOUND", "Entry not found", 404);
			const ownerDenied = requireOwnerPerm(
				user,
				existing.data.item.authorId ?? "",
				"content:publish_own",
				"content:publish_any",
			);
			if (ownerDenied) return ownerDenied;
			if (
				(await indexNowInfo(emdash.db)).reason ||
				!(await canSubmitIndexNow(emdash.db, body.collection, body.id))
			)
				return apiError("INDEXNOW_INACTIVE", "This URL cannot be submitted", 409);
			notifyIndexNow(emdash.db, { collection: body.collection, id: body.id });
			return apiSuccess({ queued: true }, 202);
		}
		const denied = requirePerm(user, "settings:manage");
		if (denied) return denied;
		if (!(await configureIndexNow(emdash.db, body.action)))
			return apiError("CONFLICT", "Reload the IndexNow settings", 409);
		return apiSuccess(await indexNowInfo(emdash.db));
	} catch (error) {
		return handleError(error, "Failed to update IndexNow", "INDEXNOW_UPDATE_ERROR");
	}
};
