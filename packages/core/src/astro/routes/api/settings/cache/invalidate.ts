import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, handleError, unwrapResult } from "#api/error.js";
import { isParseError, parseBody } from "#api/parse.js";
import { cacheInvalidateBody } from "#api/schemas.js";
import { requireScope } from "#auth/scopes.js";
import { handleManualCacheInvalidate } from "#cache/manual-invalidation.js";
import { extractRequestMeta } from "#plugins/request-meta.js";

export const prerender = false;

export const POST: APIRoute = async ({ request, locals, cache }) => {
	const { emdash, user } = locals;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const denied = requirePerm(user, "settings:manage");
	if (denied) return denied;

	try {
		const body = await parseBody(request, cacheInvalidateBody, {
			emptyBodyMessage: "Specify all: true or at least one of entries, paths, or tags",
		});
		if (isParseError(body)) return body;

		if (body.entries && body.entries.length > 0) {
			const scopeDenied = requireScope(locals, "content:read");
			if (scopeDenied) return scopeDenied;
		}

		const meta = extractRequestMeta(request, emdash.config);
		const result = await handleManualCacheInvalidate({
			db: emdash.db,
			cache,
			input: body,
			actorId: user?.id,
			actorIp: meta.ip ?? undefined,
			tokenScopes: locals.tokenScopes,
		});
		return unwrapResult(result);
	} catch (error) {
		return handleError(error, "Failed to invalidate cache", "CACHE_INVALIDATE_FAILED");
	}
};
