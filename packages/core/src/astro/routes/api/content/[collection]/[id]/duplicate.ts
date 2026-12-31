/**
 * Duplicate content endpoint - injected by EmDash integration
 *
 * POST /_emdash/api/content/{collection}/{id}/duplicate - Create a copy
 */

import type { APIRoute } from "astro";

import { requirePerm, requireOwnerPerm } from "#api/authorize.js";
import { apiError, mapErrorStatus, unwrapResult } from "#api/error.js";

export const prerender = false;

export const POST: APIRoute = async ({ params, request, locals }) => {
	const { emdash, user } = locals;
	const collection = params.collection!;
	const id = params.id!;

	if (!emdash?.handleContentDuplicate || !emdash?.handleContentGetForWrite) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}
	const denied = requirePerm(user, "content:create");
	if (denied) return denied;

	// Fetch item to check ownership — duplicating requires read access to the source
	const locale = new URL(request.url).searchParams.get("locale") || undefined;
	const existing = await emdash.handleContentGetForWrite(collection, id, locale);
	if (!existing.success) {
		return apiError(
			existing.error?.code ?? "UNKNOWN_ERROR",
			existing.error?.message ?? "Unknown error",
			mapErrorStatus(existing.error?.code),
		);
	}

	const existingItem = existing.data.item;
	const authorId = existingItem.authorId ?? "";
	// Duplicating requires read access to the source — check ownership-based edit permissions
	// since content:read is flat (no own/any split). This ensures authors can only duplicate their own.
	const readDenied = requireOwnerPerm(user, authorId, "content:edit_own", "content:edit_any");
	if (readDenied) return readDenied;

	const resolvedId = existingItem.id;
	const result = await emdash.handleContentDuplicate(collection, resolvedId, user?.id);

	return unwrapResult(result, 201);
};
