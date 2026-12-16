/**
 * POST /_emdash/api/content/{collection}/{id}/preview-links/revoke
 *
 * Turns off every active share link for the entry.
 */

import type { APIRoute } from "astro";

import { requireOwnerPerm } from "#api/authorize.js";
import { unwrapResult } from "#api/error.js";
import { handlePreviewLinksRevokeForEntry } from "#api/handlers/preview-links.js";
import { resolvePreviewLinkEntry } from "#api/preview-link-entry.js";

export const prerender = false;

export const POST: APIRoute = async ({ params, locals }) => {
	const resolved = await resolvePreviewLinkEntry(locals, params.collection!, params.id!, null);
	if (resolved instanceof Response) return resolved;
	const denied = requireOwnerPerm(
		locals.user,
		resolved.authorId,
		"content:edit_own",
		"content:edit_any",
	);
	if (denied) return denied;
	const result = await handlePreviewLinksRevokeForEntry(resolved.db, {
		collection: resolved.entry.collection,
		entryId: resolved.entry.entryId,
		actor: locals.user!,
	});
	return unwrapResult(result);
};
