/**
 * Schema field CRUD endpoints
 *
 * GET    /_emdash/api/schema/collections/{slug}/fields/{fieldSlug} - Get field
 * PUT    /_emdash/api/schema/collections/{slug}/fields/{fieldSlug} - Update field
 * DELETE /_emdash/api/schema/collections/{slug}/fields/{fieldSlug} - Delete field
 */

import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, unwrapResult } from "#api/error.js";
import {
	handleSchemaFieldGet,
	handleSchemaFieldUpdate,
	handleSchemaFieldDelete,
} from "#api/handlers/schema.js";
import { parseBody, isParseError } from "#api/parse.js";
import { updateFieldBody } from "#api/schemas.js";

export const prerender = false;

export const GET: APIRoute = async ({ params, locals }) => {
	const { emdash, user } = locals;
	const collectionSlug = params.slug!;
	const fieldSlug = params.fieldSlug!;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const denied = requirePerm(user, "schema:read");
	if (denied) return denied;

	const result = await handleSchemaFieldGet(emdash.db, collectionSlug, fieldSlug);
	return unwrapResult(result);
};

export const PUT: APIRoute = async ({ params, request, locals }) => {
	const { emdash, user } = locals;
	const collectionSlug = params.slug!;
	const fieldSlug = params.fieldSlug!;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const denied = requirePerm(user, "schema:manage");
	if (denied) return denied;

	const body = await parseBody(request, updateFieldBody);
	if (isParseError(body)) return body;

	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- body is Zod-validated via parseBody(request, updateFieldBody) above
	const result = await handleSchemaFieldUpdate(emdash.db, collectionSlug, fieldSlug, body);
	return unwrapResult(result);
};

export const DELETE: APIRoute = async ({ params, url, locals }) => {
	const { emdash, user } = locals;
	const collectionSlug = params.slug!;
	const fieldSlug = params.fieldSlug!;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const denied = requirePerm(user, "schema:manage");
	if (denied) return denied;

	// DELETE carries no body, so the cascade opt-in rides on the query string,
	// matching `?force=true` on collection delete.
	const result = await handleSchemaFieldDelete(emdash.db, collectionSlug, fieldSlug, {
		deleteRelation: url.searchParams.get("deleteRelation") === "true",
	});
	return unwrapResult(result);
};
