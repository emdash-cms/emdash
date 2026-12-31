import { Permissions } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { monotonicFactory } from "ulidx";

import { chunks, SQL_BATCH_SIZE } from "../../utils/chunks.js";
import type { Database } from "../types.js";
import { decodeCursor, encodeCursor } from "./types.js";

/** Ids made in the same millisecond still sort in the order they were made. */
const nextLinkId = monotonicFactory();

export interface PreviewLink {
	id: string;
	collection: string;
	entryId: string;
	label: string | null;
	createdBy: string;
	createdByName: string | null;
	createdAt: string;
	expiresAt: string;
	revokedAt: string | null;
	lastViewedAt: string | null;
	viewCount: number;
}

interface PreviewLinkRow {
	id: string;
	collection: string;
	entry_id: string;
	label: string | null;
	created_by: string;
	created_by_name: string | null;
	created_at: string;
	expires_at: string;
	revoked_at: string | null;
	last_viewed_at: string | null;
	view_count: number;
}

function toLink(row: PreviewLinkRow): PreviewLink {
	return {
		id: row.id,
		collection: row.collection,
		entryId: row.entry_id,
		label: row.label,
		createdBy: row.created_by,
		createdByName: row.created_by_name,
		createdAt: row.created_at,
		expiresAt: row.expires_at,
		revokedAt: row.revoked_at,
		lastViewedAt: row.last_viewed_at,
		viewCount: Number(row.view_count),
	};
}

/**
 * Stores share links. Timestamps are ISO 8601 strings from the application
 * clock, so they compare correctly as text on every dialect.
 */
export class PreviewLinkRepository {
	constructor(private db: Kysely<Database>) {}

	private select() {
		return this.db
			.selectFrom("_emdash_preview_links as l")
			.leftJoin("users as u", "u.id", "l.created_by")
			.select([
				"l.id",
				"l.collection",
				"l.entry_id",
				"l.label",
				"l.created_by",
				"u.name as created_by_name",
				"l.created_at",
				"l.expires_at",
				"l.revoked_at",
				"l.last_viewed_at",
				"l.view_count",
			]);
	}

	async create(input: {
		collection: string;
		entryId: string;
		label: string | null;
		createdBy: string;
		expiresAt: Date;
		now: Date;
	}): Promise<PreviewLink> {
		const id = nextLinkId(input.now.getTime());
		await this.db
			.insertInto("_emdash_preview_links")
			.values({
				id,
				collection: input.collection,
				entry_id: input.entryId,
				label: input.label,
				created_by: input.createdBy,
				created_at: input.now.toISOString(),
				expires_at: input.expiresAt.toISOString(),
				revoked_at: null,
				revoked_by: null,
				last_viewed_at: null,
			})
			.execute();
		const created = await this.findById(id);
		if (!created) throw new Error("Preview link was not stored");
		return created;
	}

	/** Links that can still open their draft: not turned off, not expired, and made by someone who can still read drafts. */
	private active(now: Date) {
		return this.select()
			.where("l.revoked_at", "is", null)
			.where("l.expires_at", ">", now.toISOString())
			.where("u.disabled", "=", 0)
			.where("u.role", ">=", Permissions["content:read_drafts"]);
	}

	async findById(id: string): Promise<PreviewLink | null> {
		const row = await this.select().where("l.id", "=", id).executeTakeFirst();
		return row ? toLink(row) : null;
	}

	/** The caller's newest unlabelled link for the entry that expires between `expiresAfter` and `expiresBy`. */
	async findReusable(input: {
		collection: string;
		entryId: string;
		createdBy: string;
		expiresAfter: Date;
		expiresBy: Date;
	}): Promise<PreviewLink | null> {
		const row = await this.select()
			.where("l.collection", "=", input.collection)
			.where("l.entry_id", "=", input.entryId)
			.where("l.created_by", "=", input.createdBy)
			.where("l.label", "is", null)
			.where("l.revoked_at", "is", null)
			.where("l.expires_at", ">", input.expiresAfter.toISOString())
			.where("l.expires_at", "<=", input.expiresBy.toISOString())
			.orderBy("l.id", "desc")
			.limit(1)
			.executeTakeFirst();
		return row ? toLink(row) : null;
	}

	async listActiveForEntry(collection: string, entryId: string, now: Date): Promise<PreviewLink[]> {
		const rows = await this.active(now)
			.where("l.collection", "=", collection)
			.where("l.entry_id", "=", entryId)
			.orderBy("l.id", "desc")
			.limit(100)
			.execute();
		return rows.map(toLink);
	}

	async listActive(input: {
		now: Date;
		limit: number;
		cursor?: string;
	}): Promise<{ items: PreviewLink[]; nextCursor?: string }> {
		let query = this.active(input.now);
		if (input.cursor) {
			query = query.where("l.id", "<", decodeCursor(input.cursor).id);
		}
		const rows = await query
			.orderBy("l.id", "desc")
			.limit(input.limit + 1)
			.execute();
		const items = rows.slice(0, input.limit).map(toLink);
		const last = items.at(-1);
		return rows.length > input.limit && last
			? { items, nextCursor: encodeCursor(last.id, last.id) }
			: { items };
	}

	async countActive(now: Date): Promise<number> {
		const row = await this.db
			.selectFrom("_emdash_preview_links as l")
			.innerJoin("users as u", "u.id", "l.created_by")
			.select((eb) => eb.fn.countAll<number | string>().as("count"))
			.where("l.revoked_at", "is", null)
			.where("l.expires_at", ">", now.toISOString())
			.where("u.disabled", "=", 0)
			.where("u.role", ">=", Permissions["content:read_drafts"])
			.executeTakeFirst();
		return Number(row?.count ?? 0);
	}

	/** Sets a new expiry on an active link. Returns false when the link is gone, expired or turned off. */
	async extend(id: string, expiresAt: Date, now: Date): Promise<boolean> {
		const result = await this.db
			.updateTable("_emdash_preview_links")
			.set({ expires_at: expiresAt.toISOString() })
			.where("id", "=", id)
			.where("revoked_at", "is", null)
			.where("expires_at", ">", now.toISOString())
			.executeTakeFirst();
		return Number(result.numUpdatedRows) > 0;
	}

	async revoke(id: string, revokedBy: string, now: Date): Promise<boolean> {
		const result = await this.db
			.updateTable("_emdash_preview_links")
			.set({ revoked_at: now.toISOString(), revoked_by: revokedBy })
			.where("id", "=", id)
			.where("revoked_at", "is", null)
			.executeTakeFirst();
		return Number(result.numUpdatedRows) > 0;
	}

	async revokeForEntry(
		collection: string,
		entryId: string,
		revokedBy: string,
		now: Date,
	): Promise<number> {
		const result = await this.db
			.updateTable("_emdash_preview_links")
			.set({ revoked_at: now.toISOString(), revoked_by: revokedBy })
			.where("collection", "=", collection)
			.where("entry_id", "=", entryId)
			.where("revoked_at", "is", null)
			.where("expires_at", ">", now.toISOString())
			.executeTakeFirst();
		return Number(result.numUpdatedRows);
	}

	/** Turns off every active link a user made, so restoring the user later doesn't bring them back. */
	async revokeForCreator(createdBy: string, revokedBy: string, now: Date): Promise<number> {
		const result = await this.db
			.updateTable("_emdash_preview_links")
			.set({ revoked_at: now.toISOString(), revoked_by: revokedBy })
			.where("created_by", "=", createdBy)
			.where("revoked_at", "is", null)
			.where("expires_at", ">", now.toISOString())
			.executeTakeFirst();
		return Number(result.numUpdatedRows);
	}

	async revokeAll(revokedBy: string, now: Date): Promise<number> {
		const result = await this.db
			.updateTable("_emdash_preview_links")
			.set({ revoked_at: now.toISOString(), revoked_by: revokedBy })
			.where("revoked_at", "is", null)
			.where("expires_at", ">", now.toISOString())
			.executeTakeFirst();
		return Number(result.numUpdatedRows);
	}

	async recordView(id: string, now: Date): Promise<void> {
		await this.db
			.updateTable("_emdash_preview_links")
			.set((eb) => ({
				view_count: eb("view_count", "+", 1),
				last_viewed_at: now.toISOString(),
			}))
			.where("id", "=", id)
			.execute();
	}

	/** Deletes up to `limit` links that expired or were turned off before `before`. */
	async deleteStale(before: Date, limit: number): Promise<number> {
		const cutoff = before.toISOString();
		const stale = await this.db
			.selectFrom("_emdash_preview_links")
			.select("id")
			.where((eb) => eb.or([eb("expires_at", "<", cutoff), eb("revoked_at", "<", cutoff)]))
			.limit(limit)
			.execute();
		if (stale.length === 0) return 0;
		let deleted = 0;
		for (const batch of chunks(
			stale.map((row) => row.id),
			SQL_BATCH_SIZE,
		)) {
			// oxlint-disable-next-line no-await-in-loop -- one statement per batch keeps D1 under its bind limit
			const result = await this.db
				.deleteFrom("_emdash_preview_links")
				.where("id", "in", batch)
				.executeTakeFirst();
			deleted += Number(result.numDeletedRows);
		}
		return deleted;
	}
}
