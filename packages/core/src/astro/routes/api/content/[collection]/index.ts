/**
 * Content list and create endpoints - injected by EmDash integration
 *
 * GET  /_emdash/api/content/{collection} - List content
 * POST /_emdash/api/content/{collection} - Create content
 */

import { hasPermission } from "@emdash-cms/auth";
import type { APIRoute } from "astro";

import { requirePerm, requireOwnerPerm, toPublishedListView } from "#api/authorize.js";
import { apiError, apiSuccess, mapErrorStatus, unwrapResult } from "#api/error.js";
import { parseBody, parseQuery, isParseError } from "#api/parse.js";
import { contentListQuery, contentCreateBody } from "#api/schemas.js";

export const prerender = false;

export const GET: APIRoute = async ({ params, url, locals }) => {
	const { emdash, user } = locals;
	if (!emdash?.handleContentList) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}
	const denied = requirePerm(user, "content:read");
	if (denied) return denied;
	const collection = params.collection!;
	const query = parseQuery(url, contentListQuery);
	if (isParseError(query)) return query;

	// Subscribers must only see published content; force the status filter
	// regardless of caller-supplied value. Any user with content:read_drafts
	// (CONTRIBUTOR+) keeps the requested filter.
	const readDrafts = hasPermission(user, "content:read_drafts");
	const result = await emdash.handleContentList(
		collection,
		readDrafts ? query : { ...query, status: "published", visibleTermsOnly: true },
	);
	if (result.success && !readDrafts) {
		// A published entry can still carry a pending draft.
		return apiSuccess(toPublishedListView(result.data));
	}
	return unwrapResult(result);
};

export const POST: APIRoute = async ({ params, request, locals }) => {
	const { emdash, user } = locals;
	if (!emdash?.handleContentCreate || !emdash?.handleContentGetById) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}
	const denied = requirePerm(user, "content:create");
	if (denied) return denied;
	const collection = params.collection!;
	const body = await parseBody(request, contentCreateBody);
	if (isParseError(body)) return body;

	// Creating a translation requires edit permission on the source item
	if (body.translationOf) {
		const source = await emdash.handleContentGetById(collection, body.translationOf);
		if (!source.success) {
			return apiError(
				source.error?.code ?? "NOT_FOUND",
				source.error?.message ?? "Translation source not found",
				mapErrorStatus(source.error?.code),
			);
		}
		const sourceAuthor = source.data.item.authorId ?? "";
		const translationDenied = requireOwnerPerm(
			user,
			sourceAuthor,
			"content:edit_own",
			"content:edit_any",
		);
		if (translationDenied) return translationDenied;
	}

	// Only EDITOR+ can write publishedAt / createdAt directly — incl. clearing to null.
	const hasDateOverride = body.publishedAt !== undefined || body.createdAt !== undefined;
	if (hasDateOverride && !hasPermission(user, "content:publish_any")) {
		return apiError(
			"FORBIDDEN",
			"Writing publishedAt or createdAt requires content:publish_any permission",
			403,
		);
	}

	const actor = user ? { id: user.id, role: user.role, source: "api" as const } : undefined;

	// Auto-set authorId to current user when creating content
	const result = await emdash.handleContentCreate(collection, {
		...body,
		authorId: user?.id,
		locale: body.locale,
		translationOf: body.translationOf,
		actor,
	});

	return unwrapResult(result, 201);
};
