import {
	sql,
	type ExpressionBuilder,
	type Kysely,
	type SelectQueryBuilder,
	type SqlBool,
} from "kysely";
import { ulid } from "ulidx";

import { normalizeFocalPoint, type FocalPointUpdate } from "../../media/focal-point.js";
import type { Storage } from "../../storage/types.js";
import { chunks, SQL_BATCH_SIZE } from "../../utils/chunks.js";
import { computeLegacyContentHash, computeStreamContentHash } from "../../utils/hash.js";
import { textPosition } from "../dialect-helpers.js";
import { jsonTextValues } from "../json-recordset.js";
import type { Database, MediaRow } from "../types.js";
import { chunkJsonRows } from "./media-usage.js";
import type { FindManyResult } from "./types.js";
import { encodeCursor, decodeCursor } from "./types.js";

const SHA256_CONTENT_HASH_RE = /^sha256:[a-f0-9]{64}$/;

/** Escape LIKE wildcard characters and the escape char itself in user-supplied values */
function escapeLike(value: string): string {
	return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

/**
 * Normalize a mimeType filter (string or array) into a clean string[].
 * Entries that are empty strings are dropped.
 */
function normalizeMimeFilter(input?: string | readonly string[]): string[] {
	if (!input) return [];
	const arr = Array.isArray(input) ? input : [input];
	return arr
		.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
		.map((entry) =>
			entry.endsWith("/") ? entry.toLowerCase() : entry.split(";")[0].trim().toLowerCase(),
		);
}

function normalizeListLimit(limit: unknown): number {
	const integer = typeof limit === "number" && !Number.isNaN(limit) ? Math.trunc(limit) : 50;
	return Math.min(Math.max(integer, 1), 100);
}

/**
 * Build a WHERE clause that matches `mime_type` against any of the given
 * filter entries — exact equality for full MIMEs, LIKE prefix for entries
 * ending in "/".
 */
function mimeMatchExpr(eb: ExpressionBuilder<Database, "media">, filters: string[]) {
	return eb.or(
		filters.map((entry) =>
			entry.endsWith("/")
				? sql<SqlBool>`mime_type LIKE ${`${escapeLike(entry)}%`} ESCAPE '\\'`
				: eb("mime_type", "=", entry),
		),
	);
}

export type MediaStatus = "pending" | "ready" | "failed";

export interface MediaItem {
	id: string;
	filename: string;
	mimeType: string;
	size: number | null;
	width: number | null;
	height: number | null;
	focalX: number | null;
	focalY: number | null;
	alt: string | null;
	caption: string | null;
	storageKey: string;
	status: MediaStatus;
	contentHash: string | null;
	blurhash: string | null;
	dominantColor: string | null;
	createdAt: string;
	authorId: string | null;
	folderId?: string | null;
}

export interface CreateMediaInput {
	filename: string;
	mimeType: string;
	size?: number;
	width?: number;
	height?: number;
	alt?: string;
	caption?: string;
	storageKey: string;
	contentHash?: string;
	blurhash?: string;
	dominantColor?: string;
	status?: MediaStatus;
	authorId?: string;
	folderId?: string | null;
}

export interface FindManyMediaOptions {
	limit?: number;
	cursor?: string;
	/** Filter by MIME type. Pass a string for a single prefix/exact, or an array to match any. Strings ending with "/" are treated as LIKE prefix matches; others are exact equality. */
	mimeType?: string | readonly string[];
	status?: MediaStatus | "all"; // Filter by status, defaults to "ready"
	/** Case-insensitive substring matched against filename, storage key, or ID. Media URLs search by their last path segment. */
	q?: string;
	/** Omit for all media, pass null for the Main library, or pass a folder ID. */
	folderId?: string | null;
}

export interface UpdateMediaInput extends FocalPointUpdate {
	alt?: string | null;
	caption?: string | null;
	width?: number;
	height?: number;
	folderId?: string | null;
}

export interface ReplaceReadyMediaInput {
	size: number;
	width: number;
	height: number;
	contentHash: string;
}

export interface FindMediaPageOptions extends Omit<FindManyMediaOptions, "cursor"> {
	page: number;
}

export interface MediaPageResult {
	items: MediaItem[];
	totalCount: number;
}

/** Lifetime of the signed upload URLs EmDash issues for pending media. */
export const SIGNED_UPLOAD_URL_EXPIRES_IN_SECONDS = 3600;

// A retired signed upload key is cleaned up only once this age has passed, so it
// must not be shorter than the lifetime of the URL that can still write to it.
const UPLOAD_ATTEMPT_CLEANUP_AGE_MS = SIGNED_UPLOAD_URL_EXPIRES_IN_SECONDS * 1000;
const UPLOAD_ATTEMPT_CLEANUP_BATCH_SIZE = 100;

/**
 * Media repository for database operations
 */
export class MediaRepository {
	constructor(private db: Kysely<Database>) {}

	/**
	 * Create a new media item
	 */
	async create(input: CreateMediaInput): Promise<MediaItem> {
		const id = ulid();
		const now = new Date().toISOString();

		const row: Omit<MediaRow, "rowid"> = {
			id,
			filename: input.filename,
			mime_type: input.mimeType,
			size: input.size ?? null,
			width: input.width ?? null,
			height: input.height ?? null,
			focal_x: null,
			focal_y: null,
			alt: input.alt ?? null,
			caption: input.caption ?? null,
			storage_key: input.storageKey,
			content_hash: input.contentHash ?? null,
			blurhash: input.blurhash ?? null,
			dominant_color: input.dominantColor ?? null,
			status: input.status ?? "ready",
			created_at: now,
			author_id: input.authorId ?? null,
			folder_id: input.folderId ?? null,
		};

		await this.db.insertInto("media").values(row).execute();

		return this.rowToItem(row);
	}

	/**
	 * Create a pending media item (for signed URL upload flow)
	 */
	async createPending(input: {
		filename: string;
		mimeType: string;
		size?: number;
		storageKey: string;
		contentHash?: string;
		authorId?: string;
		folderId?: string | null;
	}): Promise<MediaItem> {
		return this.create({
			...input,
			status: "pending",
		});
	}

	async createUploadAttempt(mediaId: string, storageKey: string): Promise<void> {
		const now = new Date().toISOString();
		await this.db
			.insertInto("_emdash_media_upload_attempts")
			.values({
				media_id: mediaId,
				storage_key: storageKey,
				status: "active",
				created_at: now,
				updated_at: now,
			})
			.execute();
	}

	/**
	 * Register a stored object for cleanup before its media row is removed,
	 * so a failed storage delete is retried by the cleanup sweep instead of
	 * leaving the object unreferenced and unreachable.
	 */
	async trackStorageKeyForCleanup(mediaId: string, storageKey: string): Promise<void> {
		const now = new Date().toISOString();
		await this.db
			.insertInto("_emdash_media_upload_attempts")
			.values({
				media_id: mediaId,
				storage_key: storageKey,
				status: "cleanup",
				created_at: now,
				updated_at: now,
			})
			.onConflict((oc) =>
				oc.column("storage_key").doUpdateSet({ status: "cleanup", updated_at: now }),
			)
			.execute();
	}

	async hasUploadAttempt(storageKey: string): Promise<boolean> {
		const row = await this.db
			.selectFrom("_emdash_media_upload_attempts")
			.select("storage_key")
			.where("storage_key", "=", storageKey)
			.executeTakeFirst();
		return row !== undefined;
	}

	async claimUploadAttemptForCleanup(storageKey: string): Promise<boolean> {
		const result = await this.db
			.updateTable("_emdash_media_upload_attempts")
			.set({ status: "cleanup", updated_at: new Date().toISOString() })
			.where("storage_key", "=", storageKey)
			.where((eb) =>
				eb.not(
					eb.exists(
						eb
							.selectFrom("media")
							.select("media.id")
							.whereRef("media.storage_key", "=", "_emdash_media_upload_attempts.storage_key"),
					),
				),
			)
			.executeTakeFirst();

		return Number(result.numUpdatedRows ?? 0) > 0;
	}

	async deleteUploadAttempt(storageKey: string): Promise<void> {
		await this.db
			.deleteFrom("_emdash_media_upload_attempts")
			.where("storage_key", "=", storageKey)
			.execute();
	}

	async deferUploadAttemptCleanup(storageKey: string): Promise<void> {
		await this.db
			.updateTable("_emdash_media_upload_attempts")
			.set({ updated_at: new Date().toISOString() })
			.where("storage_key", "=", storageKey)
			.execute();
	}

	async deleteCompletedUploadAttempts(): Promise<number> {
		const result = await this.db
			.deleteFrom("_emdash_media_upload_attempts")
			.where("status", "=", "active")
			.where((eb) =>
				eb.exists(
					eb
						.selectFrom("media")
						.select("media.id")
						.whereRef("media.id", "=", "_emdash_media_upload_attempts.media_id")
						.whereRef("media.storage_key", "=", "_emdash_media_upload_attempts.storage_key")
						.where("media.status", "=", "ready"),
				),
			)
			.executeTakeFirst();
		return Number(result.numDeletedRows ?? 0);
	}

	async findUploadAttemptsForCleanup(
		maxAgeMs: number = UPLOAD_ATTEMPT_CLEANUP_AGE_MS,
		limit: number = UPLOAD_ATTEMPT_CLEANUP_BATCH_SIZE,
	): Promise<string[]> {
		const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
		const rows = await this.db
			.selectFrom("_emdash_media_upload_attempts")
			.select("storage_key")
			.where((eb) => eb.or([eb("status", "=", "cleanup"), eb("created_at", "<", cutoff)]))
			.where((eb) =>
				eb.not(
					eb.exists(
						eb
							.selectFrom("media")
							.select("media.id")
							.whereRef("media.storage_key", "=", "_emdash_media_upload_attempts.storage_key"),
					),
				),
			)
			.orderBy("updated_at", "asc")
			.limit(limit)
			.execute();

		return rows.map((row) => row.storage_key);
	}

	async publishPendingStorageKey(
		id: string,
		expectedStorageKey: string,
		storageKey: string,
		contentHash?: string,
	): Promise<boolean> {
		const result = await this.db
			.updateTable("media")
			.set({
				storage_key: storageKey,
				...(contentHash !== undefined ? { content_hash: contentHash } : {}),
			})
			.where("id", "=", id)
			.where("status", "=", "pending")
			.where("storage_key", "=", expectedStorageKey)
			.where((eb) =>
				eb.exists(
					eb
						.selectFrom("_emdash_media_upload_attempts")
						.select("storage_key")
						.where("media_id", "=", id)
						.where("storage_key", "=", storageKey)
						.where("status", "=", "active"),
				),
			)
			.executeTakeFirst();

		return Number(result.numUpdatedRows ?? 0) > 0;
	}

	/**
	 * Confirm upload (mark as ready)
	 */
	async confirmUpload(
		id: string,
		metadata?: {
			width?: number;
			height?: number;
			size?: number;
			blurhash?: string;
			dominantColor?: string;
			contentHash?: string | null;
		},
		expectedStorageKey?: string,
	): Promise<MediaItem | null> {
		const updates: Partial<MediaRow> = {
			status: "ready",
		};
		if (metadata?.width !== undefined) updates.width = metadata.width;
		if (metadata?.height !== undefined) updates.height = metadata.height;
		if (metadata?.size !== undefined) updates.size = metadata.size;
		if (metadata?.blurhash !== undefined) updates.blurhash = metadata.blurhash;
		if (metadata?.dominantColor !== undefined) updates.dominant_color = metadata.dominantColor;
		if (metadata?.contentHash !== undefined) updates.content_hash = metadata.contentHash;

		let query = this.db
			.updateTable("media")
			.set(updates)
			.where("id", "=", id)
			.where("status", "=", "pending");
		if (expectedStorageKey !== undefined) {
			query = query.where("storage_key", "=", expectedStorageKey);
		}

		const row = await query.returningAll().executeTakeFirst();

		return row ? this.rowToItem(row) : null;
	}

	/**
	 * Mark upload as failed
	 */
	async markFailed(id: string, expectedStorageKey?: string): Promise<MediaItem | null> {
		let query = this.db.updateTable("media").set({ status: "failed" }).where("id", "=", id);
		if (expectedStorageKey !== undefined) {
			query = query.where("status", "=", "pending").where("storage_key", "=", expectedStorageKey);
		}

		const row = await query.returningAll().executeTakeFirst();
		return row ? this.rowToItem(row) : null;
	}

	/**
	 * Find the pending media row minted for a signed upload URL.
	 */
	async findPendingByStorageKey(storageKey: string): Promise<MediaItem | null> {
		const row = await this.db
			.selectFrom("media")
			.selectAll()
			.where("storage_key", "=", storageKey)
			.where("status", "=", "pending")
			.executeTakeFirst();

		return row ? this.rowToItem(row) : null;
	}

	/**
	 * Find media by ID
	 */
	async findById(id: string): Promise<MediaItem | null> {
		const row = await this.db
			.selectFrom("media")
			.selectAll()
			.where("id", "=", id)
			.executeTakeFirst();

		return row ? this.rowToItem(row) : null;
	}

	/**
	 * Map each storage key to the id of its media item, in one query per JSON
	 * bind's worth of keys. Unknown keys are left out.
	 */
	async findIdsByStorageKeys(storageKeys: readonly string[]): Promise<Map<string, string>> {
		const ids = new Map<string, string>();
		for (const batch of chunkJsonRows(storageKeys)) {
			const result = await sql<{ id: string; storage_key: string }>`
				WITH requested AS (${jsonTextValues(this.db, batch)})
				SELECT media.id, media.storage_key
				FROM media
				INNER JOIN requested ON requested.value = media.storage_key
				ORDER BY media.id
			`.execute(this.db);
			for (const row of result.rows) {
				if (!ids.has(row.storage_key)) ids.set(row.storage_key, row.id);
			}
		}
		return ids;
	}

	/**
	 * Find the original upload filename for a storage key.
	 *
	 * Used by the public media file route to name the download after the file
	 * the editor uploaded rather than after its storage key. Selects the single
	 * column it needs: this runs on every unauthenticated download.
	 */
	async findFilenameByStorageKey(storageKey: string): Promise<string | null> {
		const row = await this.db
			.selectFrom("media")
			.select("filename")
			.where("storage_key", "=", storageKey)
			.executeTakeFirst();

		return row?.filename ?? null;
	}

	/**
	 * Find media by filename
	 * Useful for idempotent imports
	 */
	async findByFilename(filename: string): Promise<MediaItem | null> {
		const row = await this.db
			.selectFrom("media")
			.selectAll()
			.where("filename", "=", filename)
			.executeTakeFirst();

		return row ? this.rowToItem(row) : null;
	}

	async findAvailableFilename(filename: string): Promise<string> {
		const exists = async (candidate: string) =>
			Boolean(
				await this.db
					.selectFrom("media")
					.select("id")
					.where(sql<string>`lower(filename)`, "=", candidate.toLowerCase())
					.executeTakeFirst(),
			);
		if (!(await exists(filename))) return filename;

		const extensionIndex = filename.lastIndexOf(".");
		const hasExtension = extensionIndex > 0;
		const extension = hasExtension ? filename.slice(extensionIndex) : "";
		const stem = hasExtension ? filename.slice(0, extensionIndex) : filename;
		let copyNumber = 2;
		let candidate = `${stem}-${copyNumber}${extension}`;
		while (await exists(candidate)) {
			copyNumber += 1;
			candidate = `${stem}-${copyNumber}${extension}`;
		}
		return candidate;
	}

	/**
	 * Find media by content hash
	 * Used for deduplication - same content = same hash
	 */
	async findByContentHash(contentHash: string): Promise<MediaItem | null> {
		const row = await this.db
			.selectFrom("media")
			.selectAll()
			.where("content_hash", "=", contentHash)
			.where("status", "=", "ready")
			.executeTakeFirst();

		return row ? this.rowToItem(row) : null;
	}

	async findDuplicateContent(
		storage: Pick<Storage, "download">,
		contentHash: string,
		{
			size,
			mimeType,
			legacyContent,
		}: {
			size: number;
			mimeType: string;
			legacyContent?: string | Uint8Array | ArrayBuffer;
		},
	): Promise<MediaItem | null> {
		if (!SHA256_CONTENT_HASH_RE.test(contentHash)) return null;

		const exact = await this.findByContentHash(contentHash);
		if (exact || legacyContent === undefined) return exact;

		const legacyHash =
			typeof legacyContent === "string"
				? legacyContent
				: await computeLegacyContentHash(legacyContent);
		const legacy = await this.findByContentHash(legacyHash);
		if (!legacy || legacy.size !== size || legacy.mimeType !== mimeType) return null;

		try {
			const download = await storage.download(legacy.storageKey);
			if (download.size !== size) {
				await download.body.cancel();
				return null;
			}
			return (await computeStreamContentHash(download.body, size)) === contentHash ? legacy : null;
		} catch {
			return null;
		}
	}

	/**
	 * Find many media items with cursor pagination
	 *
	 * Uses keyset pagination (cursor-based) for consistent results.
	 * The cursor encodes the created_at and id of the last item.
	 */
	async findMany(options: FindManyMediaOptions = {}): Promise<FindManyResult<MediaItem>> {
		const limit = normalizeListLimit(options.limit);

		let query = this.applyListFilters(this.db.selectFrom("media"), options)
			.selectAll()
			.orderBy("created_at", "desc")
			.orderBy("id", "desc")
			.limit(limit + 1);

		// Handle cursor-based pagination — throws on invalid cursor.
		if (options.cursor) {
			const { orderValue: createdAt, id: cursorId } = decodeCursor(options.cursor);

			// Keyset pagination: get items where (created_at, id) < cursor
			query = query.where((eb) =>
				eb.or([
					eb("created_at", "<", createdAt),
					eb.and([eb("created_at", "=", createdAt), eb("id", "<", cursorId)]),
				]),
			);
		}

		const rows = await query.execute();

		const hasMore = rows.length > limit;
		const items = rows.slice(0, limit).map((row) => this.rowToItem(row));

		let nextCursor: string | undefined;
		if (hasMore && items.length > 0) {
			const lastItem = items.at(-1)!;
			nextCursor = encodeCursor(lastItem.createdAt, lastItem.id);
		}

		return { items, nextCursor };
	}

	async findPage(options: FindMediaPageOptions): Promise<MediaPageResult> {
		const limit = normalizeListLimit(options.limit);
		const offset = (options.page - 1) * limit;
		const filtered = this.applyListFilters(this.db.selectFrom("media"), options);
		const rows = await filtered
			.selectAll()
			.orderBy("created_at", "desc")
			.orderBy("id", "desc")
			.limit(limit)
			.offset(offset)
			.execute();
		const count = await filtered
			.select((eb) => eb.fn.count<number>("id").as("count"))
			.executeTakeFirst();

		return {
			items: rows.map((row) => this.rowToItem(row)),
			totalCount: Number(count?.count ?? 0),
		};
	}

	/**
	 * Update media metadata
	 */
	async update(id: string, input: UpdateMediaInput): Promise<MediaItem | null> {
		const existing = await this.findById(id);
		if (!existing) {
			return null;
		}

		const updates: Partial<MediaRow> = {};
		if (input.alt !== undefined) updates.alt = input.alt;
		if (input.caption !== undefined) updates.caption = input.caption;
		if (input.width !== undefined) updates.width = input.width;
		if (input.height !== undefined) updates.height = input.height;
		if (input.folderId !== undefined) updates.folder_id = input.folderId;
		if (input.focalX !== undefined && input.focalY !== undefined) {
			updates.focal_x = input.focalX;
			updates.focal_y = input.focalY;
		}

		if (Object.keys(updates).length > 0) {
			await this.db.updateTable("media").set(updates).where("id", "=", id).execute();
		}

		return this.findById(id);
	}

	async updateReadyMetadata(
		id: string,
		input: Pick<UpdateMediaInput, "alt" | "caption" | "focalX" | "focalY">,
	): Promise<MediaItem | null> {
		const updates: Partial<MediaRow> = {};
		if (input.alt !== undefined) updates.alt = input.alt;
		if (input.caption !== undefined) updates.caption = input.caption;
		if (input.focalX !== undefined && input.focalY !== undefined) {
			updates.focal_x = input.focalX;
			updates.focal_y = input.focalY;
		}

		if (Object.keys(updates).length === 0) {
			throw new TypeError("Media metadata update requires at least one field");
		}

		const row = await this.db
			.updateTable("media")
			.set(updates)
			.where("id", "=", id)
			.where("status", "=", "ready")
			.returningAll()
			.executeTakeFirst();
		return row ? this.rowToItem(row) : null;
	}

	async replaceReadyFile(
		id: string,
		expectedStorageKey: string,
		input: ReplaceReadyMediaInput,
	): Promise<MediaItem | null> {
		const row = await this.db
			.updateTable("media")
			.set({
				size: input.size,
				width: input.width,
				height: input.height,
				content_hash: input.contentHash,
				blurhash: null,
				dominant_color: null,
				focal_x: null,
				focal_y: null,
			})
			.where("id", "=", id)
			.where("status", "=", "ready")
			.where("storage_key", "=", expectedStorageKey)
			.returningAll()
			.executeTakeFirst();

		return row ? this.rowToItem(row) : null;
	}

	/**
	 * Delete media item
	 */
	async deleteWithStorageKey(id: string): Promise<string | null> {
		const deleted = await this.db
			.deleteFrom("media")
			.where("id", "=", id)
			.returning("storage_key")
			.executeTakeFirst();
		if (deleted) return deleted.storage_key;
		return null;
	}

	async isStorageKeyReferenced(storageKey: string): Promise<boolean> {
		const row = await this.db
			.selectFrom("media")
			.select("id")
			.where("storage_key", "=", storageKey)
			.executeTakeFirst();
		return row !== undefined;
	}

	async delete(id: string): Promise<boolean> {
		return (await this.deleteWithStorageKey(id)) !== null;
	}

	/**
	 * Count media items
	 */
	async count(mimeType?: string | readonly string[]): Promise<number> {
		const filters = normalizeMimeFilter(mimeType);
		let query = this.db.selectFrom("media").select((eb) => eb.fn.count<number>("id").as("count"));

		if (filters.length > 0) {
			query = query.where((eb) => mimeMatchExpr(eb, filters));
		}

		const result = await query.executeTakeFirst();
		return Number(result?.count || 0);
	}

	private applyListFilters<O>(
		query: SelectQueryBuilder<Database, "media", O>,
		options: Omit<FindManyMediaOptions, "cursor" | "limit">,
	): SelectQueryBuilder<Database, "media", O> {
		const mimeFilters = normalizeMimeFilter(options.mimeType);
		if (mimeFilters.length > 0) {
			query = query.where((eb) => mimeMatchExpr(eb, mimeFilters));
		}

		let term = options.q?.trim() ?? "";
		if (term.includes("/")) {
			const queryIndex = term.indexOf("?");
			if (queryIndex !== -1) term = term.slice(0, queryIndex);
			const fragmentIndex = term.indexOf("#");
			if (fragmentIndex !== -1) term = term.slice(0, fragmentIndex);
			term = term.slice(term.lastIndexOf("/") + 1).trim();
		}
		if (term) {
			query = query.where((eb) =>
				eb.or(
					(["filename", "storage_key", "id"] as const).map((column) =>
						eb(textPosition(this.db, sql`lower(${sql.ref(column)})`, sql`lower(${term})`), ">", 0),
					),
				),
			);
		}

		if (options.status !== "all") {
			query = query.where("status", "=", options.status ?? "ready");
		}

		if (options.folderId === null) {
			query = query.where("folder_id", "is", null);
		} else if (options.folderId !== undefined) {
			query = query.where("folder_id", "=", options.folderId);
		}

		return query;
	}

	/**
	 * Delete pending uploads older than the given age.
	 * Pending uploads that were never confirmed indicate abandoned upload flows.
	 *
	 * Returns the storage keys of deleted rows so callers can remove the
	 * corresponding files from object storage.
	 */
	async cleanupPendingUploads(maxAgeMs: number = 60 * 60 * 1000): Promise<string[]> {
		const cutoff = new Date(Date.now() - maxAgeMs).toISOString();

		const rows = await this.db
			.deleteFrom("media")
			.where("status", "=", "pending")
			.where("created_at", "<", cutoff)
			.returning("storage_key")
			.execute();

		const keys = rows.map((r) => r.storage_key);
		if (keys.length === 0) return keys;

		// A stored object may still back another media row (for example after a
		// legacy duplicate registration); never hand such a key to storage deletion.
		const stillReferenced = new Set<string>();
		for (const batch of chunks(keys, SQL_BATCH_SIZE)) {
			const refs = await this.db
				.selectFrom("media")
				.select("storage_key")
				.where("storage_key", "in", batch)
				.execute();
			for (const ref of refs) stillReferenced.add(ref.storage_key);
		}

		return keys.filter((key) => !stillReferenced.has(key));
	}

	/**
	 * Convert database row to MediaItem
	 */
	private rowToItem(row: MediaRow): MediaItem {
		const focalPoint = normalizeFocalPoint(row.focal_x, row.focal_y);
		return {
			id: row.id,
			filename: row.filename,
			mimeType: row.mime_type,
			size: row.size,
			width: row.width,
			height: row.height,
			focalX: focalPoint?.focalX ?? null,
			focalY: focalPoint?.focalY ?? null,
			alt: row.alt,
			caption: row.caption,
			storageKey: row.storage_key,
			contentHash: row.content_hash,
			blurhash: row.blurhash,
			dominantColor: row.dominant_color,
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- DB stores string; validated at insert but linter can't follow
			status: row.status as MediaStatus,
			createdAt: row.created_at,
			authorId: row.author_id,
			folderId: row.folder_id,
		};
	}
}
