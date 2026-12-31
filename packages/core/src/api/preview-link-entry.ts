import type { User } from "@emdash-cms/auth";
import type { Kysely } from "kysely";

import type { EmDashHandlers } from "../astro/types.js";
import { requireScope } from "../auth/scopes.js";
import type { Database } from "../database/types.js";
import { requirePerm } from "./authorize.js";
import { apiError, unwrapResult } from "./error.js";
import type { PreviewLinkEntry } from "./handlers/preview-links.js";
import { resolveEntryPreviewPath } from "./preview-paths.js";
import { getSiteOrigin } from "./site-origin.js";

export interface PreviewLinkLocals {
	user?: User;
	tokenScopes?: string[];
	emdash?: EmDashHandlers;
}

export interface ResolvedPreviewLinkEntry {
	db: Kysely<Database>;
	entry: PreviewLinkEntry;
	authorId: string;
}

/**
 * Whether the caller may see and make preview links.
 *
 * A link lets whoever opens it read the entry's draft, so the caller needs
 * `content:read_drafts`, and a token also needs `content:read`, on top of the
 * `content:write` the middleware asks of every POST.
 */
export function authorizePreviewLinks(locals: PreviewLinkLocals): Response | null {
	if (!locals.emdash?.db) return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	return requirePerm(locals.user, "content:read_drafts") ?? requireScope(locals, "content:read");
}

/**
 * Checks {@link authorizePreviewLinks}, then resolves the entry and the site
 * path its links open.
 */
export async function resolvePreviewLinkEntry(
	locals: PreviewLinkLocals,
	collection: string,
	id: string,
	explicitPattern: string | null,
	/** The request URL, when link URLs should be absolute. */
	requestUrl?: URL,
): Promise<ResolvedPreviewLinkEntry | Response> {
	const denied = authorizePreviewLinks(locals);
	if (denied) return denied;
	const emdash = locals.emdash!;

	const result = await emdash.handleContentGet(collection, id, undefined, undefined, {
		includeStagedSlug: true,
	});
	if (!result.success) return unwrapResult(result);
	const item = result.data.item;
	const entryId = typeof item.id === "string" ? item.id : id;

	const path = await resolveEntryPreviewPath(emdash.db, {
		collection,
		entry: {
			id: entryId,
			slug: typeof item.slug === "string" ? item.slug : null,
			locale: typeof item.locale === "string" ? item.locale : null,
		},
		routeId: id,
		explicitPattern,
	});

	return {
		db: emdash.db,
		entry: {
			collection,
			entryId,
			path,
			origin: requestUrl ? getSiteOrigin(requestUrl, emdash.config) : undefined,
		},
		authorId: typeof item.authorId === "string" ? item.authorId : "",
	};
}
