/**
 * Share links for one entry
 *
 * GET  /_emdash/api/content/{collection}/{id}/preview-links - Active links and the lifetime settings
 * POST /_emdash/api/content/{collection}/{id}/preview-links - Create a link
 */

import type { APIRoute } from "astro";

import { unwrapResult } from "#api/error.js";
import { handlePreviewLinkCreate, handlePreviewLinkList } from "#api/handlers/preview-links.js";
import { isParseError, parseOptionalBody } from "#api/parse.js";
import { resolvePreviewLinkEntry } from "#api/preview-link-entry.js";
import { previewLinkCreateBody } from "#api/schemas.js";
import { resolveSecretsCached } from "#config/secrets.js";

export const prerender = false;

const pathPatternFromEnv = () => import.meta.env.EMDASH_PREVIEW_PATH_PATTERN || null;

export const GET: APIRoute = async ({ params, locals, url }) => {
	const resolved = await resolvePreviewLinkEntry(
		locals,
		params.collection!,
		params.id!,
		pathPatternFromEnv(),
		url,
	);
	if (resolved instanceof Response) return resolved;
	const { previewSecret } = await resolveSecretsCached(resolved.db);
	const result = await handlePreviewLinkList(resolved.db, {
		entry: resolved.entry,
		actor: locals.user!,
		secret: previewSecret,
	});
	return unwrapResult(result);
};

export const POST: APIRoute = async ({ params, request, locals, url }) => {
	const resolved = await resolvePreviewLinkEntry(
		locals,
		params.collection!,
		params.id!,
		pathPatternFromEnv(),
		url,
	);
	if (resolved instanceof Response) return resolved;
	const body = await parseOptionalBody(request, previewLinkCreateBody, {});
	if (isParseError(body)) return body;
	const { previewSecret } = await resolveSecretsCached(resolved.db);
	const result = await handlePreviewLinkCreate(resolved.db, {
		entry: resolved.entry,
		actor: locals.user!,
		secret: previewSecret,
		label: body.label,
		expiresIn: body.expiresIn,
	});
	return unwrapResult(result, 201);
};
