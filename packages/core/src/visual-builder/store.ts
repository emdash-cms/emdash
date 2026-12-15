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

import { encodeRev } from "../api/rev.js";
import type { EmDashHandlers } from "../astro/types.js";
import { layoutTag } from "../cache/chrome-tags.js";
import {
	invalidateRouteCache,
	invalidateRouteCacheTagBatches,
	type RouteCache,
} from "../cache/route-cache.js";
import { ContentRepository } from "../database/repositories/content.js";
import { createRevisionId, RevisionRepository } from "../database/repositories/revision.js";
import { withTransaction } from "../database/transaction.js";
import type { Database } from "../database/types.js";
import { SchemaRegistry } from "../schema/registry.js";
import { PAGE_LAYOUT_FIELD } from "./page-layout.js";

/** How many revisions the canvas history lists. */
const HISTORY_LIMIT = 50;

export interface RevisionSummary {
	id: string;
	createdAt: string;
	/** The author's display name, or `null` when none was recorded. */
	author: string | null;
}

export type LayoutTarget =
	| { kind: "header" | "footer" }
	| { kind: "page"; collection: string; id: string };

type SiteTarget = { kind: "header" | "footer" };

/**
 * The runtime's content handlers. A page save has to stage its draft the way an
 * editor's save does, through the runtime, which writes draft revisions and
 * leaves the published row alone. The store takes the handlers rather than
 * writing the content row itself.
 */
export type LayoutContentHandlers = Pick<
	EmDashHandlers,
	"handleContentUpdate" | "handleContentPublish" | "handleRevisionRestore"
>;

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

export interface DraftRead {
	/** What an editor sees on the canvas, or `null` when nothing has been saved. */
	document: LayoutDocument | null;
	/** Page targets only: the entry's `_rev` token, to send back with the next save. */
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
	 * The document an editor works on: the draft, else the published document.
	 * Needs the permission to save the document.
	 */
	readDraft(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
	): Promise<DraftRead>;
	/**
	 * The revisions of a target, newest first, for the canvas history. Needs the
	 * permission to save the document.
	 */
	listRevisions(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
	): Promise<RevisionSummary[]>;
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

/** The entry id and `_rev` a content handler's success data carries. */
function readEntryWrite(data: unknown, rev?: string): WriteResult {
	const item = data && typeof data === "object" && "item" in data ? data.item : undefined;
	const id = item && typeof item === "object" && "id" in item ? item.id : undefined;
	if (typeof id !== "string") {
		throw new LayoutStoreError("CONTENT_ERROR", "The content handler returned no entry");
	}
	const token = rev ?? (data && typeof data === "object" && "_rev" in data ? data._rev : undefined);
	return { id, rev: typeof token === "string" ? token : undefined };
}

function toStoreError(
	error: { code: string; message: string },
	fallback: LayoutStoreErrorCode = "CONTENT_ERROR",
): LayoutStoreError {
	if (error.code === "NOT_FOUND") return new LayoutStoreError("NOT_FOUND", error.message);
	if (error.code === "CONFLICT") return new LayoutStoreError("CONFLICT", error.message);
	return new LayoutStoreError(fallback, error.message);
}

/**
 * The store a request handler uses: the runtime's content handlers and database
 * with the request's route cache, so a header or footer publish purges the pages
 * cached with it. Build the store for a publish here, not with `createLayoutStore`.
 */
export function createRequestLayoutStore(context: {
	locals: { emdash?: EmDashHandlers };
	cache?: RouteCache;
}): LayoutStore {
	const { emdash } = context.locals;
	if (!emdash) throw new Error("EmDash runtime is not initialized");
	return createLayoutStore(emdash.db, emdash, context.cache);
}

export function createLayoutStore(
	db: Kysely<Database>,
	content: LayoutContentHandlers,
	/** The request's route cache, or `undefined` when there is none. Passed explicitly so a publish cannot skip the purge by omission. */
	cache: RouteCache | undefined,
): LayoutStore {
	/**
	 * A page layout is only safe where a draft save stays off the live row, which
	 * takes revisions, and where the layout has a JSON field to live in.
	 */
	async function assertPageCollection(collection: string): Promise<void> {
		const found = await new SchemaRegistry(db).getCollectionWithFields(collection);
		if (!found) {
			throw new LayoutStoreError("INVALID_TARGET", `Collection not found: ${collection}`);
		}
		// The same test as `holdsPageLayouts`, with a message for each way it fails.
		if (!found.supports.includes("revisions")) {
			throw new LayoutStoreError(
				"INVALID_TARGET",
				`Collection "${collection}" must support revisions to hold page layouts`,
			);
		}
		const field = found.fields.find((candidate) => candidate.slug === PAGE_LAYOUT_FIELD);
		if (field?.type !== "json") {
			throw new LayoutStoreError(
				"INVALID_TARGET",
				`Collection "${collection}" needs a json field named "${PAGE_LAYOUT_FIELD}"`,
			);
		}
	}

	async function pageAuthorId(target: { collection: string; id: string }): Promise<string> {
		await assertPageCollection(target.collection);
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
		const result = await content.handleContentUpdate(target.collection, target.id, {
			data: { [PAGE_LAYOUT_FIELD]: document },
			locale,
			_rev: options.rev,
			actor: { id: actor.id, role: actor.role },
		});
		if (!result.success) throw toStoreError(result.error);
		return readEntryWrite(result.data, result.saved?.rev);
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
			const result = await content.handleContentPublish(target.collection, target.id, {
				_rev: options.rev,
				actor: { id: actor.id, role: actor.role },
			});
			if (!result.success) throw toStoreError(result.error);
			return readEntryWrite(result.data);
		}

		assertSiteLayoutPermission(actor);
		const document = await db
			.selectFrom("_emdash_layout_documents")
			.select(["live_revision_id", "draft_revision_id"])
			.where("kind", "=", target.kind)
			.where("locale", "=", locale)
			.executeTakeFirst();
		const draftId = document?.draft_revision_id;
		const previousLiveId = document?.live_revision_id ?? null;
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
		try {
			// The purge must propagate: pages cached with the old header or footer
			// would otherwise outlive the publish the editor was told succeeded.
			await invalidateRouteCacheTagBatches(cache, [layoutTag(target.kind, locale)]);
		} catch (error) {
			try {
				await withTransaction(db, async (trx) => {
					// Put the previous document back live, and the draft back as the draft
					// unless a save landed in the meantime.
					await trx
						.updateTable("_emdash_layout_documents")
						.set({ live_revision_id: previousLiveId })
						.where("kind", "=", target.kind)
						.where("locale", "=", locale)
						.where("live_revision_id", "=", draftId)
						.execute();
					await trx
						.updateTable("_emdash_layout_documents")
						.set({ draft_revision_id: draftId })
						.where("kind", "=", target.kind)
						.where("locale", "=", locale)
						.where("draft_revision_id", "is", null)
						.execute();
				});
			} catch (rollbackError) {
				// The purge error is the one the caller needs; the failed rollback is logged.
				console.error(
					`[visual-builder] Could not undo the ${target.kind} publish after its cache purge failed:`,
					rollbackError,
				);
			}
			// A page cached while the new document was live, or whichever document stays
			// live now, must not outlive this. This purge never throws.
			await invalidateRouteCache(cache, [layoutTag(target.kind, locale)]);
			throw error;
		}
		return { id: draftId };
	}

	async function readPublished(
		target: LayoutTarget,
		locale: string,
	): Promise<LayoutDocument | null> {
		assertTarget(target, locale);
		if (!isSiteTarget(target)) {
			await assertPageCollection(target.collection);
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

	async function readDraft(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
	): Promise<DraftRead> {
		assertTarget(target, locale);
		if (!isSiteTarget(target)) {
			await assertPageCollection(target.collection);
			const entry = await new ContentRepository(db).findById(target.collection, target.id);
			if (!entry) {
				throw new LayoutStoreError("NOT_FOUND", `Page not found: ${target.collection}/${target.id}`);
			}
			assertPagePermission(actor, entry.authorId ?? "", "content:edit_own", "content:edit_any");
			let data = entry.data;
			if (entry.draftRevisionId) {
				const revision = await new RevisionRepository(db).findById(entry.draftRevisionId);
				if (revision) data = revision.data;
			}
			const layout = data[PAGE_LAYOUT_FIELD];
			return {
				document: layout === undefined || layout === null ? null : parseLayout(layout),
				rev: encodeRev(entry),
			};
		}

		assertSiteLayoutPermission(actor);
		const document = await db
			.selectFrom("_emdash_layout_documents")
			.select(["live_revision_id", "draft_revision_id"])
			.where("kind", "=", target.kind)
			.where("locale", "=", locale)
			.executeTakeFirst();
		const revisionId = document?.draft_revision_id ?? document?.live_revision_id;
		if (!revisionId) return { document: null };
		const row = await db
			.selectFrom("_emdash_layout_revisions")
			.select("data")
			.where("id", "=", revisionId)
			.executeTakeFirst();
		return { document: row ? parseLayout(JSON.parse(row.data)) : null };
	}

	async function listRevisions(
		actor: Actor | null | undefined,
		target: LayoutTarget,
		locale: string,
	): Promise<RevisionSummary[]> {
		assertTarget(target, locale);
		if (!isSiteTarget(target)) {
			const authorId = await pageAuthorId(target);
			assertPagePermission(actor, authorId, "content:edit_own", "content:edit_any");
			const revisions = await new RevisionRepository(db).findByEntry(target.collection, target.id, {
				limit: HISTORY_LIMIT,
			});
			return revisions
				.filter((revision) => revision.data[PAGE_LAYOUT_FIELD] !== undefined)
				.map((revision) => ({
					id: revision.id,
					createdAt: revision.createdAt,
					author: revision.author?.name ?? null,
				}));
		}

		assertSiteLayoutPermission(actor);
		const rows = await db
			.selectFrom("_emdash_layout_revisions")
			.leftJoin("users", "users.id", "_emdash_layout_revisions.author_id")
			.select([
				"_emdash_layout_revisions.id as id",
				"_emdash_layout_revisions.created_at as created_at",
				"users.name as author_name",
			])
			.where("_emdash_layout_revisions.kind", "=", target.kind)
			.where("_emdash_layout_revisions.locale", "=", locale)
			.orderBy("_emdash_layout_revisions.id", "desc")
			.limit(HISTORY_LIMIT)
			.execute();
		return rows.map((row) => ({
			id: row.id,
			createdAt: row.created_at,
			author: row.author_name?.trim() || null,
		}));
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
			const result = await content.handleRevisionRestore(revisionId, actor.id, actor.role);
			if (!result.success) throw toStoreError(result.error);
			return readEntryWrite(result.data);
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

	return { saveDraft, publish, readPublished, readDraft, listRevisions, restoreRevision };
}
