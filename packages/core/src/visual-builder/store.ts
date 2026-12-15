/**
 * Visual builder storage: save, publish and restore layout documents.
 *
 * Header and footer are their own per-locale documents, each with a draft, a
 * published revision and an append-only revision history. A page layout is
 * not a second store: it lives in a field of the collection entry and goes
 * through the existing content draft and publish path, with its permission
 * and version checks.
 *
 * Every write validates the document with `parseLayout` before anything
 * reaches the database, so unknown keys and unsafe URLs are never stored.
 */

import { canActOnOwn, hasPermission, PermissionError, type Actor } from "@emdash-cms/auth";
import { parseLayout, type LayoutDocument } from "@emdash-cms/visual-builder/document";
import type { Kysely } from "kysely";

import { handleContentPublish, handleContentUpdate } from "../api/handlers/content.js";
import { handleRevisionRestore } from "../api/handlers/revision.js";
import { withTransaction } from "../database/transaction.js";
import type { Database } from "../database/types.js";
import { ContentRepository } from "../database/repositories/content.js";
import { createRevisionId, RevisionRepository } from "../database/repositories/revision.js";

/** The entry field that holds a page's layout document. */
export const PAGE_LAYOUT_FIELD = "layout";

export type LayoutTarget =
	| { kind: "header" | "footer" }
	| { kind: "page"; collection: string; id: string };

type SiteTarget = { kind: "header" | "footer" };

export type LayoutStoreErrorCode =
	| "INVALID_TARGET"
	| "NOT_FOUND"
	| "NOTHING_TO_PUBLISH"
	| "CONFLICT"
	| "CONTENT_ERROR";

export class LayoutStoreError extends Error {
	constructor(
		public code: LayoutStoreErrorCode,
		message: string,
	) {
		super(message);
		this.name = "LayoutStoreError";
	}
}

export interface SaveOptions {
	/** Page targets only: the entry's `_rev` token, checked before the write. */
	rev?: string;
}

export interface WriteResult {
	/** The new revision of a header or footer; the entry id for a page. */
	id: string;
	/** Page targets only: the entry's new `_rev` token. */
	rev?: string;
}

export interface LayoutStore {
	saveDraft(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
		input: unknown,
		options?: SaveOptions,
	): Promise<WriteResult>;
	publish(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
		options?: SaveOptions,
	): Promise<WriteResult>;
	/** The published document, or `null` when none has been published. */
	readPublished(target: LayoutTarget, locale: string): Promise<LayoutDocument | null>;
	/**
	 * Make an earlier revision the draft. The published document does not change
	 * until the draft is published.
	 */
	restoreRevision(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
		revisionId: string,
	): Promise<WriteResult>;
}

function isSiteTarget(target: LayoutTarget): target is SiteTarget {
	return target.kind === "header" || target.kind === "footer";
}

function assertTarget(target: LayoutTarget, locale: string): void {
	if (typeof locale !== "string" || locale === "") {
		throw new LayoutStoreError("INVALID_TARGET", "A locale is required");
	}
	if (target.kind === "page") {
		if (!target.collection || !target.id) {
			throw new LayoutStoreError("INVALID_TARGET", "A page target needs a collection and an id");
		}
		return;
	}
	if (target.kind !== "header" && target.kind !== "footer") {
		throw new LayoutStoreError("INVALID_TARGET", "Unknown layout target");
	}
}

function assertSiteLayoutPermission(actor: Actor | null | undefined): asserts actor is Actor {
	if (!actor) throw new PermissionError("unauthorized", "Authentication required");
	if (!hasPermission(actor, "layout:manage")) {
		throw new PermissionError("forbidden", "Missing permission: layout:manage");
	}
}

function toStoreError(
	error: { code: string; message: string },
	fallback: LayoutStoreErrorCode = "CONTENT_ERROR",
): LayoutStoreError {
	if (error.code === "NOT_FOUND") return new LayoutStoreError("NOT_FOUND", error.message);
	if (error.code === "CONFLICT") return new LayoutStoreError("CONFLICT", error.message);
	return new LayoutStoreError(fallback, error.message);
}

export function createLayoutStore(db: Kysely<Database>): LayoutStore {
	async function pageAuthorId(target: { collection: string; id: string }): Promise<string> {
		const entry = await new ContentRepository(db).findById(target.collection, target.id);
		if (!entry) {
			throw new LayoutStoreError("NOT_FOUND", `Page not found: ${target.collection}/${target.id}`);
		}
		return entry.authorId ?? "";
	}

	function assertPagePermission(
		actor: Actor | null | undefined,
		authorId: string,
		own: "content:edit_own" | "content:publish_own",
		any: "content:edit_any" | "content:publish_any",
	): asserts actor is Actor {
		if (!actor) throw new PermissionError("unauthorized", "Authentication required");
		if (!canActOnOwn(actor, authorId, own, any)) {
			throw new PermissionError("forbidden", `Missing permission: ${any}`);
		}
	}

	async function saveSiteDraft(
		actor: Actor,
		target: SiteTarget,
		locale: string,
		document: LayoutDocument,
	): Promise<WriteResult> {
		const revisionId = createRevisionId();
		const now = new Date().toISOString();
		await withTransaction(db, async (trx) => {
			await trx
				.insertInto("_emdash_layout_revisions")
				.values({
					id: revisionId,
					kind: target.kind,
					locale,
					data: JSON.stringify(document),
					author_id: actor.id,
					created_at: now,
				})
				.execute();
			await trx
				.insertInto("_emdash_layout_documents")
				.values({
					kind: target.kind,
					locale,
					live_revision_id: null,
					draft_revision_id: revisionId,
					updated_at: now,
				})
				.onConflict((conflict) =>
					conflict
						.columns(["kind", "locale"])
						.doUpdateSet({ draft_revision_id: revisionId, updated_at: now }),
				)
				.execute();
		});
		return { id: revisionId };
	}

	async function saveDraft(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
		input: unknown,
		options: SaveOptions = {},
	): Promise<WriteResult> {
		assertTarget(target, locale);
		if (isSiteTarget(target)) {
			assertSiteLayoutPermission(actor);
			const document = parseLayout(input);
			return saveSiteDraft(actor, target, locale, document);
		}
		const authorId = await pageAuthorId(target);
		assertPagePermission(actor, authorId, "content:edit_own", "content:edit_any");
		const document = parseLayout(input);
		const result = await handleContentUpdate(
			db,
			target.collection,
			target.id,
			{ data: { [PAGE_LAYOUT_FIELD]: document }, locale, _rev: options.rev },
			{ exactId: true },
		);
		if (!result.success) throw toStoreError(result.error);
		return { id: result.data.item.id, rev: result.data._rev };
	}

	async function publish(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
		options: SaveOptions = {},
	): Promise<WriteResult> {
		assertTarget(target, locale);
		if (!isSiteTarget(target)) {
			const authorId = await pageAuthorId(target);
			assertPagePermission(actor, authorId, "content:publish_own", "content:publish_any");
			const result = await handleContentPublish(db, target.collection, target.id, {
				_rev: options.rev,
			});
			if (!result.success) throw toStoreError(result.error);
			return { id: result.data.item.id, rev: result.data._rev };
		}

		assertSiteLayoutPermission(actor);
		const document = await db
			.selectFrom("_emdash_layout_documents")
			.select("draft_revision_id")
			.where("kind", "=", target.kind)
			.where("locale", "=", locale)
			.executeTakeFirst();
		const draftId = document?.draft_revision_id;
		if (!draftId) {
			throw new LayoutStoreError("NOTHING_TO_PUBLISH", `No ${target.kind} draft to publish`);
		}
		// The draft pointer in the WHERE clause keeps a save that landed after
		// the read from being published unseen.
		const updated = await db
			.updateTable("_emdash_layout_documents")
			.set({
				live_revision_id: draftId,
				draft_revision_id: null,
				updated_at: new Date().toISOString(),
			})
			.where("kind", "=", target.kind)
			.where("locale", "=", locale)
			.where("draft_revision_id", "=", draftId)
			.executeTakeFirst();
		if (Number(updated.numUpdatedRows) !== 1) {
			throw new LayoutStoreError(
				"CONFLICT",
				`The ${target.kind} draft changed while publishing; review it and publish again`,
			);
		}
		return { id: draftId };
	}

	async function readPublished(target: LayoutTarget, locale: string): Promise<LayoutDocument | null> {
		assertTarget(target, locale);
		if (!isSiteTarget(target)) {
			const entry = await new ContentRepository(db).findById(target.collection, target.id);
			if (entry?.status !== "published") return null;
			const layout = entry.data[PAGE_LAYOUT_FIELD];
			return layout === undefined || layout === null ? null : parseLayout(layout);
		}
		const row = await db
			.selectFrom("_emdash_layout_documents")
			.innerJoin(
				"_emdash_layout_revisions",
				"_emdash_layout_revisions.id",
				"_emdash_layout_documents.live_revision_id",
			)
			.select("_emdash_layout_revisions.data")
			.where("_emdash_layout_documents.kind", "=", target.kind)
			.where("_emdash_layout_documents.locale", "=", locale)
			.executeTakeFirst();
		return row ? parseLayout(JSON.parse(row.data)) : null;
	}

	async function restoreRevision(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
		revisionId: string,
	): Promise<WriteResult> {
		assertTarget(target, locale);
		if (!isSiteTarget(target)) {
			const authorId = await pageAuthorId(target);
			assertPagePermission(actor, authorId, "content:edit_own", "content:edit_any");
			const revision = await new RevisionRepository(db).findById(revisionId);
			if (
				!revision ||
				revision.collection !== target.collection ||
				revision.entryId !== target.id
			) {
				throw new LayoutStoreError("NOT_FOUND", `Revision not found: ${revisionId}`);
			}
			// A revision from before the field held a layout restores nothing to render.
			if (revision.data[PAGE_LAYOUT_FIELD] !== undefined) {
				parseLayout(revision.data[PAGE_LAYOUT_FIELD]);
			}
			const result = await handleRevisionRestore(db, revisionId, actor.id);
			if (!result.success) throw toStoreError(result.error);
			return { id: result.data.item.id, rev: result.data._rev };
		}

		assertSiteLayoutPermission(actor);
		const stored = await db
			.selectFrom("_emdash_layout_revisions")
			.select("data")
			.where("id", "=", revisionId)
			.where("kind", "=", target.kind)
			.where("locale", "=", locale)
			.executeTakeFirst();
		if (!stored) throw new LayoutStoreError("NOT_FOUND", `Revision not found: ${revisionId}`);
		// Restoring writes a new draft revision, so history stays append-only and the
		// stored document is checked against today's rules like any other save.
		return saveSiteDraft(actor, target, locale, parseLayout(JSON.parse(stored.data)));
	}

	return { saveDraft, publish, readPublished, restoreRevision };
}
