/**
 * Content-taxonomy association endpoint
 *
 * GET /_emdash/api/content/:collection/:id/terms/:taxonomy - Get terms for an entry
 * POST /_emdash/api/content/:collection/:id/terms/:taxonomy - Set terms for an entry
 */

import { hasPermission } from "@emdash-cms/auth";
import type { APIRoute } from "astro";
import { sql } from "kysely";

import {
	entryEditAccess,
	requireAnyPerm,
	requireEntryEditPerm,
	requirePerm,
} from "#api/authorize.js";
import { apiError, apiSuccess, handleError, mapErrorStatus } from "#api/error.js";
import { parseBody, isParseError } from "#api/parse.js";
import { contentTermsBody } from "#api/schemas.js";
import { taxonomyTag } from "#cache/chrome-tags.js";
import { invalidateRouteCache } from "#cache/route-cache.js";
import { isPostgres } from "#db/dialect-helpers.js";
import { ContentRepository } from "#db/repositories/content.js";
import {
	TaxonomyRepository,
	type TaxonomyAssignmentResolution,
} from "#db/repositories/taxonomy.js";
import { withTransaction } from "#db/transaction.js";
import { validateIdentifier } from "#db/validate.js";
import { chunks } from "#utils/chunks.js";

import { resolveEntry } from "../../../../../../../content/entry-ref.js";
import { getI18nConfig } from "../../../../../../../i18n/config.js";
import { invalidateTaxonomyAssignmentsObjectCache } from "../../../../../../../object-cache/index.js";

export const prerender = false;

const MAX_CACHE_PURGE_TAGS = 100;

/**
 * `includeUnresolved` must be false for a caller without `content:read_drafts`.
 * Assignments span the content translation group, so one with no variant in
 * this entry's locale chain was made while editing another translation, which
 * may be unpublished. The site never renders those for this entry; only the
 * editor's taxonomy sidebar needs them.
 */
function assignmentResponse(
	assignments: TaxonomyAssignmentResolution[],
	entryLocale: string,
	includeUnresolved: boolean,
) {
	const config = getI18nConfig();
	const defaultLocale = config?.defaultLocale ?? "en";
	return {
		terms: assignments.flatMap(({ term }) =>
			term
				? [
						{
							id: term.id,
							name: term.name,
							slug: term.slug,
							label: term.label,
							parentId: term.parentId,
							locale: term.locale,
							translationGroup: term.translationGroup,
						},
					]
				: [],
		),
		unresolved: includeUnresolved
			? assignments
					.filter(({ term }) => term === null)
					.map(({ translationGroup, availableLocales, translations }) => ({
						translationGroup,
						availableLocales,
						translations,
					}))
			: [],
		entryLocale,
		defaultLocale,
		implicitDefaultLocale: config === null,
	};
}

/**
 * Get terms assigned to an entry
 */
export const GET: APIRoute = async ({ params, url, locals }) => {
	const { emdash, user } = locals;
	const { collection, id, taxonomy } = params;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}
	const denied = requirePerm(user, "content:read");
	if (denied) return denied;

	if (!collection || !id || !taxonomy) {
		return apiError("VALIDATION_ERROR", "Collection, id, and taxonomy required", 400);
	}

	try {
		// Assignments store content and term translation groups. Resolve the
		// entry's locale server-side so the response includes only that locale's
		// term variant.
		const entry = await resolveEntry(new ContentRepository(emdash.db), collection, id, {
			locale: url.searchParams.get("locale") || undefined,
			access: "read",
		});
		if (!entry || (entry.status !== "published" && !hasPermission(user, "content:read_drafts"))) {
			return apiError("NOT_FOUND", "Content not found", 404);
		}
		const locale = entry.locale || getI18nConfig()?.defaultLocale || "en";
		const defaultLocale = getI18nConfig()?.defaultLocale ?? "en";

		const repo = new TaxonomyRepository(emdash.db);
		const assignments = await repo.getTermAssignmentsForEntry(
			collection,
			entry.id,
			taxonomy,
			locale,
			defaultLocale,
		);

		return apiSuccess(
			assignmentResponse(assignments, locale, hasPermission(user, "content:read_drafts")),
		);
	} catch (error) {
		return handleError(error, "Failed to get entry terms", "TERMS_GET_ERROR");
	}
};

/**
 * Set terms for an entry (replaces existing)
 */
export const POST: APIRoute = async ({ params, request, url, locals, cache }) => {
	const { emdash, user } = locals;
	const { collection, id, taxonomy } = params;

	if (!collection || !id || !taxonomy) {
		return apiError("VALIDATION_ERROR", "Collection, id, and taxonomy required", 400);
	}

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}
	const denied = requireAnyPerm(user, ["content:edit_own", "content:edit_own_drafts"]);
	if (denied) return denied;

	if (!emdash.handleContentGetForWrite) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	// Verify the content exists before modifying its terms
	const existing = await emdash.handleContentGetForWrite(
		collection,
		id,
		url.searchParams.get("locale") || undefined,
	);
	if (!existing.success) {
		return apiError(
			existing.error?.code ?? "NOT_FOUND",
			existing.error?.message ?? "Content not found",
			mapErrorStatus(existing.error?.code),
		);
	}

	// Check ownership for edit permission
	const existingItem = existing.data.item;
	const authorId = existingItem.authorId ?? "";
	const editDenied = requireEntryEditPerm(user, { authorId, status: existingItem.status });
	if (editDenied) return editDenied;
	const draftOnly = entryEditAccess(user, { authorId, status: existingItem.status }) === "draft";

	// Resolve the canonical content ID from the handler result.
	// The URL `id` param may be a slug; we must use the real ID for term storage.
	const canonicalId = existingItem.id;
	// The assignment spans the content translation group, while the response
	// includes only the term variant matching this entry's locale.
	const entryLocale =
		typeof existingItem?.locale === "string"
			? existingItem.locale
			: (getI18nConfig()?.defaultLocale ?? "en");

	try {
		const body = await parseBody(request, contentTermsBody);
		if (isParseError(body)) return body;
		const { termIds, expected } = body;

		const repo = new TaxonomyRepository(emdash.db);

		// Verify all term IDs exist and belong to the correct taxonomy
		for (const termId of termIds) {
			const term = await repo.findById(termId);
			if (!term) {
				return apiError("NOT_FOUND", `Term ID '${termId}' not found`, 404);
			}
			if (term.name !== taxonomy) {
				return apiError(
					"VALIDATION_ERROR",
					`Term ID '${termId}' does not belong to taxonomy '${taxonomy}'`,
					400,
				);
			}
		}

		// Set the terms (replaces existing) using the canonical ID
		const written = await withTransaction(emdash.db, async (trx) => {
			// Postgres reads without a lock, so two changes could both find the terms they
			// were based on, or a publish could land after the draft check. Every translation
			// shares the terms, so each one's row is locked, in id order so that two changes
			// can't deadlock.
			if ((expected || draftOnly) && isPostgres(trx)) {
				validateIdentifier(collection, "collection slug");
				const table = sql.ref(`ec_${collection}`);
				await sql`SELECT id FROM ${table} WHERE id = ${canonicalId} OR translation_group = (SELECT translation_group FROM ${table} WHERE id = ${canonicalId}) ORDER BY id FOR UPDATE`.execute(
					trx,
				);
			}
			// A draft-only grant covers the entry only while it is still a draft.
			const stillEditable = async () => {
				const current = await new ContentRepository(trx).findById(collection, canonicalId);
				return (
					!!current &&
					!!entryEditAccess(user, { authorId: current.authorId ?? "", status: current.status })
				);
			};
			if (draftOnly && !(await stillEditable())) return "entry-changed";
			if (expected) {
				const current = await new TaxonomyRepository(trx).getTermAssignmentsForEntry(
					collection,
					canonicalId,
					taxonomy,
					entryLocale,
					getI18nConfig()?.defaultLocale ?? "en",
				);
				// The admin lists an assignment with no term in the entry's locale by its first translation.
				const stored = current
					.flatMap(({ term, translations }) => {
						const termId = term?.id ?? translations[0]?.id;
						return termId ? [termId] : [];
					})
					.toSorted();
				const wanted = [...expected].toSorted();
				if (stored.length !== wanted.length || stored.some((termId, i) => termId !== wanted[i])) {
					return "terms-changed";
				}
			}
			// D1 runs these statements without a transaction, so another change can land after the
			// check. Writing only this change, rather than the whole list, keeps that one too.
			// A draft-only change writes each statement only while the entry is still the
			// user's draft, since D1 can run a publish between these statements.
			await new TaxonomyRepository(trx).setTermsForEntry(
				collection,
				canonicalId,
				taxonomy,
				termIds,
				expected,
				{ whileDraftBy: draftOnly ? user?.id : undefined },
			);
			if (draftOnly && !(await stillEditable())) return "entry-changed";
			return "written";
		});
		if (written === "entry-changed") {
			return apiError(
				"CONFLICT",
				"Content has been modified since last read (version conflict)",
				409,
			);
		}
		if (written === "terms-changed") {
			return apiError(
				"LIST_CONFLICT",
				"The entry's terms changed. Read them again and apply the change to them.",
				409,
			);
		}

		// Term assignments changed — invalidate the hasAnyTermAssignments cache
		// so hydration on subsequent reads issues a fresh query.
		invalidateTaxonomyAssignmentsObjectCache();
		if (cache?.enabled) {
			const translationGroup = existingItem?.translationGroup;
			const siblingIds =
				typeof translationGroup === "string"
					? await new ContentRepository(emdash.db).findTranslationIds(collection, translationGroup)
					: [];
			const tags = [collection, ...new Set([canonicalId, ...siblingIds]), taxonomyTag(taxonomy)];
			for (const tagBatch of chunks(tags, MAX_CACHE_PURGE_TAGS)) {
				await invalidateRouteCache(cache, tagBatch);
			}
		}

		// Get the updated terms using the canonical ID, scoped to the entry locale
		const assignments = await repo.getTermAssignmentsForEntry(
			collection,
			canonicalId,
			taxonomy,
			entryLocale,
			getI18nConfig()?.defaultLocale ?? "en",
		);

		return apiSuccess(
			assignmentResponse(assignments, entryLocale, hasPermission(user, "content:read_drafts")),
		);
	} catch (error) {
		return handleError(error, "Failed to set entry terms", "TERMS_SET_ERROR");
	}
};
