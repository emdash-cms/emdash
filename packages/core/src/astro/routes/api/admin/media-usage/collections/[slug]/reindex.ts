import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, unwrapResult } from "#api/error.js";
import { handleMediaUsageCollectionReindex } from "#api/handlers/media-usage.js";
import { isParseError, validate } from "#api/parse.js";
import { mediaUsageCollectionParams } from "#api/schemas.js";
import { requireScope } from "#auth/scopes.js";

export const prerender = false;

export const POST: APIRoute = async ({ params, locals }) => {
	const { emdash, user } = locals;
	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const denied = requirePerm(user, "schema:manage");
	if (denied) return denied;
	const scopeDenied = requireScope(locals, "admin");
	if (scopeDenied) return scopeDenied;

	const parsed = validate(mediaUsageCollectionParams, params);
	if (isParseError(parsed)) return parsed;

	return unwrapResult(await handleMediaUsageCollectionReindex(emdash.db, parsed.slug));
};
