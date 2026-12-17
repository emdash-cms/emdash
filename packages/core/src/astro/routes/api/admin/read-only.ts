/**
 * Read-only mode
 *
 * GET    /_emdash/api/admin/read-only - Status, including who has entries open
 * PUT    /_emdash/api/admin/read-only - Turn the mode on, or replace its message
 * DELETE /_emdash/api/admin/read-only - Turn the mode off
 */

import type { APIContext, APIRoute } from "astro";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requirePerm } from "#api/authorize.js";
import { apiError, unwrapResult } from "#api/error.js";
import { disableReadOnly, enableReadOnly, getReadOnlyStatus } from "#api/handlers/read-only.js";
import { isParseError, parseOptionalBody } from "#api/parse.js";
import { requireScope } from "#auth/scopes.js";
import type { Database } from "#db/types.js";
import { extractRequestMeta } from "#plugins/request-meta.js";

export const prerender = false;

const readOnlyBody = z.object({ message: z.string().nullish() });

interface Authorized {
	db: Kysely<Database>;
	userId: string;
}

function authorize(locals: APIContext["locals"]): Authorized | Response {
	const { emdash, user } = locals;
	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}
	const denied = requirePerm(user, "settings:manage");
	if (denied) return denied;
	const scopeDenied = requireScope(locals, "admin");
	if (scopeDenied) return scopeDenied;
	if (!user) return apiError("UNAUTHORIZED", "Not authenticated", 401);
	return { db: emdash.db, userId: user.id };
}

export const GET: APIRoute = async ({ locals }) => {
	const auth = authorize(locals);
	if (auth instanceof Response) return auth;
	return unwrapResult(await getReadOnlyStatus(auth.db));
};

export const PUT: APIRoute = async ({ request, locals }) => {
	const auth = authorize(locals);
	if (auth instanceof Response) return auth;
	const body = await parseOptionalBody(request, readOnlyBody, {});
	if (isParseError(body)) return body;
	const ip = extractRequestMeta(request, locals.emdash?.config).ip;
	return unwrapResult(await enableReadOnly(auth.db, { id: auth.userId, ip }, body.message));
};

export const DELETE: APIRoute = async ({ request, locals }) => {
	const auth = authorize(locals);
	if (auth instanceof Response) return auth;
	const ip = extractRequestMeta(request, locals.emdash?.config).ip;
	return unwrapResult(await disableReadOnly(auth.db, { id: auth.userId, ip }));
};
