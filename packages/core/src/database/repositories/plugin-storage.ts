/**
 * Plugin Storage Repository
 *
 * Provides a document store API for plugin data storage.
 * Uses a single _plugin_storage table with JSON documents and expression indexes.
 *
 * @see PLUGIN-SYSTEM.md § Plugin Storage > Full API Reference
 */

import type { CompiledQuery, Kysely, RawBuilder } from "kysely";
import { sql } from "kysely";

import {
	assertStorageKey,
	assertStorageRevision,
	serializeConditionalValue,
} from "../../plugins/conditional-storage.js";
import {
	buildWhereClause,
	validateWhereClause,
	validateOrderByClause,
	getIndexedFields,
	jsonOrderExtract,
	StorageQueryError,
	isInFilter,
	StorageSerializationError,
} from "../../plugins/storage-query.js";
import { parseStorageUpdate } from "../../plugins/storage-update.js";
import type {
	StorageCollection,
	QueryOptions,
	PaginatedResult,
	WhereClause,
	UpdateIfResult,
	VersionedValue,
	ConditionalWriteResult,
	ConditionalDeleteResult,
} from "../../plugins/types.js";
import { chunks, SQL_BATCH_SIZE } from "../../utils/chunks.js";
import { isPostgres, pluginDataWriteExpr, pluginDataUpdateGuard } from "../dialect-helpers.js";
import { withTransaction } from "../transaction.js";
import type { Database } from "../types.js";
import {
	encodeCursor,
	decodeCursor,
	InvalidCursorError,
	MAX_CURSOR_LENGTH,
	type SortFieldBoundary,
} from "./types.js";

/**
 * SQLSTATEs a losing concurrent `updateIf` writer can abort with.
 *
 * `40001` (serialization_failure) is raised only above READ COMMITTED, where
 * the loser cannot re-evaluate its guard against a newer snapshot. `40P01`
 * (deadlock_detected) is not tied to isolation level: it needs only two
 * transactions taking row locks in opposite order, which a caller reaches at
 * READ COMMITTED by wrapping several `updateIf` calls in one transaction.
 */
const SERIALIZATION_SQLSTATES = new Set(["40001", "40P01"]);

function errSqlState(err: unknown): string | undefined {
	if (typeof err !== "object" || err === null) return undefined;
	const code = (err as { code?: unknown }).code;
	if (typeof code === "string") return code;
	const cause = (err as { cause?: unknown }).cause;
	if (typeof cause === "object" && cause !== null) {
		const causeCode = (cause as { code?: unknown }).code;
		if (typeof causeCode === "string") return causeCode;
	}
	return undefined;
}

export function mapSerializationFailure(err: unknown): unknown {
	const sqlState = errSqlState(err);
	if (sqlState !== undefined && SERIALIZATION_SQLSTATES.has(sqlState)) {
		return new StorageSerializationError(
			"Storage write must be retried. Restart the transaction before retrying when using an explicit transaction.",
			{ cause: err, sqlState },
		);
	}
	return err;
}

/**
 * Interleave a `?`-placeholder SQL string with its params into a single
 * boolean raw expression. Used as a WHERE predicate directly — wrapping it
 * in `(...) = 1` breaks on Postgres, which has a strict boolean type (#920).
 */
function rawWhereExpr(sqlText: string, params: unknown[]): RawBuilder<boolean> {
	const parts: ReturnType<typeof sql>[] = [];
	let paramIndex = 0;
	const sqlParts = sqlText.split("?");
	for (let i = 0; i < sqlParts.length; i++) {
		if (i > 0) {
			parts.push(sql`${params[paramIndex++]}`);
		}
		if (sqlParts[i]) {
			parts.push(sql.raw(sqlParts[i]));
		}
	}
	return sql<boolean>`(${sql.join(parts, sql.raw(""))})`;
}

/**
 * Plugin Storage Repository
 *
 * Implements the StorageCollection interface for a specific plugin and collection.
 */
/**
 * Rank a sort expression so NULLs get a deterministic position.
 *
 * A missing key in a schemaless document extracts as NULL, which sorts
 * differently per dialect (SQLite first, Postgres last) and makes every
 * comparison against it UNKNOWN. Sorting on this rank ahead of the value puts
 * NULLs in the same place on both dialects and keeps the seek operands
 * non-NULL.
 */
function nullRank(expr: RawBuilder<unknown>): RawBuilder<number> {
	return sql`(case when ${expr} is null then 1 else 0 end)`;
}

/**
 * Comparison value for an orderBy cursor, matching the type of the ordered
 * JSON expression.
 *
 * On Postgres the order expression is jsonb, so non-missing cursor values are
 * cast to jsonb. This is important for explicit JSON `null`: the bound value
 * must be the jsonb `null` scalar, not SQL NULL, because Postgres
 * `data::jsonb->'field'` returns jsonb `null` for an explicit null and SQL NULL
 * for a missing key. SQLite extracts SQL NULL for both cases, so a missing
 * boundary and an explicit null both bind SQL NULL.
 */
function cursorFieldValue(db: Kysely<Database>, boundary: SortFieldBoundary): RawBuilder<unknown> {
	if (boundary.missing) {
		return sql`null`;
	}
	if (isPostgres(db)) {
		return sql`${sql.val(JSON.stringify(boundary.value))}::jsonb`;
	}
	return sql.val(boundary.value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sortBoundaries(data: unknown, orderFields: string[]): SortFieldBoundary[] {
	const record = isRecord(data) ? data : undefined;
	return orderFields.map((field) => {
		if (record !== undefined && Object.hasOwn(record, field)) {
			return { value: record[field], missing: false };
		}
		return { missing: true };
	});
}

function isScalarSortBoundary(boundary: SortFieldBoundary): boolean {
	if (boundary.missing) {
		return true;
	}
	const value = boundary.value;
	return (
		value === null ||
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	);
}

export class PluginStorageRepository<T = unknown> implements StorageCollection<T> {
	private indexedFields: Set<string>;

	constructor(
		private db: Kysely<Database>,
		private pluginId: string,
		private collection: string,
		indexes: Array<string | string[]>,
	) {
		this.indexedFields = getIndexedFields(indexes);
	}

	/**
	 * Get a document by ID
	 */
	async get(id: string): Promise<T | null> {
		const row = await this.db
			.selectFrom("_plugin_storage")
			.select("data")
			.where("plugin_id", "=", this.pluginId)
			.where("collection", "=", this.collection)
			.where("id", "=", id)
			.executeTakeFirst();

		if (!row) return null;
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse returns any; generic callers provide T
		return JSON.parse(row.data) as T;
	}

	/**
	 * Store a document
	 */
	async put(id: string, data: T): Promise<void> {
		await this.putQuery(id, data, new Date().toISOString()).execute();
	}

	/** The upsert each item of {@link putMany} runs, compiled for a caller that batches them. */
	compilePutMany(items: Array<{ id: string; data: T }>): CompiledQuery[] {
		const now = new Date().toISOString();
		return items.map((item) => this.putQuery(item.id, item.data, now).compile());
	}

	private putQuery(id: string, data: T, now: string) {
		const jsonData = JSON.stringify(data);
		const revision = crypto.randomUUID();
		return this.db
			.insertInto("_plugin_storage")
			.values({
				plugin_id: this.pluginId,
				collection: this.collection,
				id,
				data: jsonData,
				revision,
				created_at: now,
				updated_at: now,
			})
			.onConflict((oc) =>
				oc.columns(["plugin_id", "collection", "id"]).doUpdateSet({
					data: jsonData,
					revision,
					updated_at: now,
				}),
			);
	}

	async getVersioned(id: string): Promise<VersionedValue<T> | null> {
		assertStorageKey(id);
		const row = await this.db
			.selectFrom("_plugin_storage")
			.select(["data", "revision"])
			.where("plugin_id", "=", this.pluginId)
			.where("collection", "=", this.collection)
			.where("id", "=", id)
			.executeTakeFirst();
		if (!row) return null;
		return { value: JSON.parse(row.data), revision: row.revision };
	}

	async compareAndSet(
		id: string,
		expectedRevision: string | null,
		data: T,
	): Promise<ConditionalWriteResult> {
		assertStorageKey(id);
		if (expectedRevision !== null) assertStorageRevision(expectedRevision);
		const jsonData = serializeConditionalValue(data);
		const revision = crypto.randomUUID();
		const now = new Date().toISOString();
		const row =
			expectedRevision === null
				? await this.db
						.insertInto("_plugin_storage")
						.values({
							plugin_id: this.pluginId,
							collection: this.collection,
							id,
							data: jsonData,
							revision,
							created_at: now,
							updated_at: now,
						})
						.onConflict((oc) => oc.columns(["plugin_id", "collection", "id"]).doNothing())
						.returning("revision")
						.executeTakeFirst()
				: await this.db
						.updateTable("_plugin_storage")
						.set({ data: jsonData, revision, updated_at: now })
						.where("plugin_id", "=", this.pluginId)
						.where("collection", "=", this.collection)
						.where("id", "=", id)
						.where("revision", "=", expectedRevision)
						.returning("revision")
						.executeTakeFirst();
		return row ? { applied: true, revision: row.revision } : { applied: false };
	}

	async compareAndDelete(id: string, expectedRevision: string): Promise<ConditionalDeleteResult> {
		assertStorageKey(id);
		assertStorageRevision(expectedRevision);
		const row = await this.db
			.deleteFrom("_plugin_storage")
			.where("plugin_id", "=", this.pluginId)
			.where("collection", "=", this.collection)
			.where("id", "=", id)
			.where("revision", "=", expectedRevision)
			.returning("id")
			.executeTakeFirst();
		return { applied: row !== undefined };
	}

	/**
	 * Delete a document
	 */
	async delete(id: string): Promise<boolean> {
		const result = await this.db
			.deleteFrom("_plugin_storage")
			.where("plugin_id", "=", this.pluginId)
			.where("collection", "=", this.collection)
			.where("id", "=", id)
			.executeTakeFirst();

		return (result.numDeletedRows ?? 0) > 0;
	}

	/**
	 * Check if a document exists
	 */
	async exists(id: string): Promise<boolean> {
		const row = await this.db
			.selectFrom("_plugin_storage")
			.select("id")
			.where("plugin_id", "=", this.pluginId)
			.where("collection", "=", this.collection)
			.where("id", "=", id)
			.executeTakeFirst();

		return !!row;
	}

	/**
	 * Get multiple documents by ID
	 */
	async getMany(ids: string[]): Promise<Map<string, T>> {
		if (ids.length === 0) return new Map();

		const result = new Map<string, T>();
		for (const batch of chunks(ids, SQL_BATCH_SIZE)) {
			const rows = await this.db
				.selectFrom("_plugin_storage")
				.select(["id", "data"])
				.where("plugin_id", "=", this.pluginId)
				.where("collection", "=", this.collection)
				.where("id", "in", batch)
				.execute();

			for (const row of rows) {
				// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse returns any; generic callers provide T
				result.set(row.id, JSON.parse(row.data) as T);
			}
		}
		return result;
	}

	/**
	 * Store multiple documents
	 */
	async putMany(items: Array<{ id: string; data: T }>): Promise<void> {
		if (items.length === 0) return;

		const now = new Date().toISOString();

		// SQLite doesn't support batch upserts well, so we do them one at a time
		// In a transaction for atomicity
		await withTransaction(this.db, async (trx) => {
			const repo = new PluginStorageRepository<T>(trx, this.pluginId, this.collection, []);
			for (const item of items) {
				await repo.putQuery(item.id, item.data, now).execute();
			}
		});
	}

	/**
	 * Delete multiple documents
	 */
	async deleteMany(ids: string[]): Promise<number> {
		if (ids.length === 0) return 0;

		return withTransaction(this.db, async (trx) => {
			let deleted = 0;
			for (const batch of chunks(ids, SQL_BATCH_SIZE)) {
				const result = await trx
					.deleteFrom("_plugin_storage")
					.where("plugin_id", "=", this.pluginId)
					.where("collection", "=", this.collection)
					.where("id", "in", batch)
					.executeTakeFirst();

				deleted += Number(result.numDeletedRows ?? 0);
			}
			return deleted;
		});
	}

	/**
	 * Query documents with filters
	 */
	async query(options: QueryOptions = {}): Promise<PaginatedResult<{ id: string; data: T }>> {
		const { where = {}, orderBy = {}, cursor } = options;
		const limit = Math.max(1, Math.min(options.limit ?? 50, 100));

		// Validate that all queried fields are indexed
		validateWhereClause(where, this.indexedFields, this.pluginId, this.collection);
		if (Object.keys(orderBy).length > 0) {
			validateOrderByClause(orderBy, this.indexedFields, this.pluginId, this.collection);
		}

		// Build base query
		let query = this.db
			.selectFrom("_plugin_storage")
			.select(["id", "data", "created_at"])
			.where("plugin_id", "=", this.pluginId)
			.where("collection", "=", this.collection);

		// Add JSON extraction WHERE conditions
		const whereResult = buildWhereClause(this.db, where);
		if (whereResult.sql) {
			query = query.where(rawWhereExpr(whereResult.sql, whereResult.params));
		}

		const orderEntries = Object.entries(orderBy);
		const orderDirections = new Set(orderEntries.map(([, direction]) => direction));
		const descending = orderEntries.length > 0 && orderEntries[0][1] === "desc";

		// A missing key in a schemaless document extracts as NULL, and NULL sorts
		// differently per dialect (SQLite first, Postgres last) and makes any
		// comparison against it UNKNOWN. Rank nulls explicitly so both the sort and
		// the seek agree on where they sit, on either dialect, and so no comparison
		// operand is ever NULL.
		const sortExpr = (field: string): RawBuilder<unknown> =>
			sql`${sql.raw(jsonOrderExtract(this.db, field))}`;

		// Handle cursor-based pagination — throws on invalid cursor.
		if (cursor) {
			const decoded = decodeCursor(cursor);
			if (orderEntries.length === 0) {
				query = query.where(({ eb }) =>
					eb(sql`(created_at, id)`, ">", sql`(${decoded.orderValue}, ${decoded.id})`),
				);
			} else {
				if (orderDirections.size > 1) {
					throw new StorageQueryError(
						"Cursor pagination requires every orderBy field to share one direction.",
						Object.keys(orderBy).join(", "),
						"Sort every field the same way, or page without a cursor.",
					);
				}
				const op = descending ? sql`<` : sql`>`;
				const cursorSortValues = decoded.sortValues;

				// New cursors carry the ordered field values so paging survives deletion
				// of the anchor row. Legacy cursors fall back to re-reading the anchor;
				// if it has been deleted we can no longer compute the seek boundary, so
				// we surface a clear error instead of returning a wrong page.
				//
				// SQLite's json_extract returns scalar values, so cursors that encode
				// objects or arrays cannot be bound as query parameters there. On any
				// dialect we also skip cursor-bound values when they would make the
				// cursor exceed the length cap, and fall back to the anchor lookup.
				const useCursorValues =
					cursorSortValues !== undefined &&
					cursorSortValues.length === orderEntries.length &&
					(isPostgres(this.db) || cursorSortValues.every(isScalarSortBoundary));

				const cursorExpr = (field: string): RawBuilder<unknown> =>
					sql`(select ${sql.raw(jsonOrderExtract(this.db, field))} from _plugin_storage where plugin_id = ${this.pluginId} and collection = ${this.collection} and id = ${decoded.id})`;

				if (!useCursorValues) {
					const anchorExists = await this.db
						.selectFrom("_plugin_storage")
						.select(sql`1`.as("one"))
						.where("plugin_id", "=", this.pluginId)
						.where("collection", "=", this.collection)
						.where("id", "=", decoded.id)
						.executeTakeFirst();
					if (!anchorExists) {
						throw new InvalidCursorError(cursor);
					}
				}

				const fields = orderEntries.map(([field], index) => {
					const own = sortExpr(field);
					const theirs = useCursorValues
						? cursorFieldValue(this.db, cursorSortValues[index])
						: cursorExpr(field);
					return {
						equal: sql`(${nullRank(own)} = ${nullRank(theirs)} and (${nullRank(own)} = 1 or ${own} = ${theirs}))`,
						after: sql`(${nullRank(own)} ${op} ${nullRank(theirs)} or (${nullRank(own)} = ${nullRank(theirs)} and ${nullRank(own)} = 0 and ${own} ${op} ${theirs}))`,
					};
				});

				// Lexicographic seek: ties on every earlier field, then strictly after
				// on this one; finally all fields tied and strictly after on id.
				const terms = fields.map(
					(_, k) =>
						sql`(${sql.join([...fields.slice(0, k).map((f) => f.equal), fields[k].after], sql` and `)})`,
				);
				terms.push(
					sql`(${sql.join([...fields.map((f) => f.equal), sql`id ${op} ${decoded.id}`], sql` and `)})`,
				);
				query = query.where(sql<boolean>`(${sql.join(terms, sql` or `)})`);
			}
		}

		// Build ORDER BY using sql template
		if (orderEntries.length > 0) {
			for (const [field, direction] of orderEntries) {
				const dir = direction === "desc" ? sql`desc` : sql`asc`;
				const expr = sortExpr(field);
				// Null rank first so NULL placement is identical on both dialects.
				query = query.orderBy(sql`${nullRank(expr)} ${dir}`);
				// Order over the jsonb-native value on Postgres so numeric fields sort
				// numerically, not lexically. See pluginDataOrderExpr.
				query = query.orderBy(sql`${expr} ${dir}`);
			}
			// Total order, so a page boundary can never fall inside a group of ties.
			query = query.orderBy("id", descending ? "desc" : "asc");
		} else {
			// Default ordering for consistent pagination
			query = query.orderBy("created_at", "asc").orderBy("id", "asc");
		}

		// Apply limit (fetch one extra to detect if there's more)
		query = query.limit(limit + 1);

		const rows = await query.execute();

		const hasMore = rows.length > limit;
		const items = rows.slice(0, limit).map((row) => ({
			id: row.id,
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse returns any; generic callers provide T
			data: JSON.parse(row.data) as T,
		}));

		// Generate cursor for next page if there are more results
		let nextCursor: string | undefined;
		if (hasMore) {
			const lastItem = rows[limit - 1];
			if (lastItem) {
				let sortValues: SortFieldBoundary[] | undefined;
				if (orderEntries.length > 0) {
					const parsed: unknown = JSON.parse(lastItem.data);
					const candidate = sortBoundaries(
						parsed,
						orderEntries.map(([field]) => field),
					);
					// Only encode scalar boundaries. Non-scalar values cannot be bound
					// on SQLite, and large values can blow past the cursor length cap.
					// In both cases we fall back to the legacy anchor-row lookup.
					if (candidate.every(isScalarSortBoundary)) {
						sortValues = candidate;
					}
				}
				nextCursor = encodeCursor(lastItem.created_at, lastItem.id, sortValues);
				// If the scalar values still produced an oversized cursor, drop them
				// and rely on the anchor row instead.
				if (nextCursor.length > MAX_CURSOR_LENGTH) {
					nextCursor = encodeCursor(lastItem.created_at, lastItem.id, undefined);
				}
			}
		}

		return { items, cursor: nextCursor, hasMore };
	}

	/**
	 * Count documents matching a filter
	 */
	async count(where?: WhereClause): Promise<number> {
		if (where && Object.keys(where).length > 0) {
			validateWhereClause(where, this.indexedFields, this.pluginId, this.collection);
		}

		let query = this.db
			.selectFrom("_plugin_storage")
			.select(sql<number>`COUNT(*)`.as("count"))
			.where("plugin_id", "=", this.pluginId)
			.where("collection", "=", this.collection);

		// Add JSON extraction WHERE conditions
		if (where && Object.keys(where).length > 0) {
			const whereResult = buildWhereClause(this.db, where);
			if (whereResult.sql) {
				query = query.where(rawWhereExpr(whereResult.sql, whereResult.params));
			}
		}

		const result = await query.executeTakeFirst();
		// Number() because the pg driver returns COUNT(*) (bigint) as a string.
		return Number(result?.count ?? 0);
	}

	async updateIf(id: string, args: unknown): Promise<UpdateIfResult<T>> {
		if (typeof id !== "string") throw new TypeError("Storage ID must be a string");
		const { where, setEntries, deltaEntries } = parseStorageUpdate(args);

		// Defensive empty-`in` guard: an empty `in: []` matches nothing. The shared
		// where-translation would emit invalid `IN ()`; short-circuit to a no-op
		// (matches nothing → applied:false) BEFORE building any SQL.
		for (const value of Object.values(where)) {
			if (isInFilter(value) && value.in.length === 0) {
				return { applied: false };
			}
		}

		const now = new Date().toISOString();
		const dataExpr = pluginDataWriteExpr(this.db, setEntries, deltaEntries);

		let query = this.db
			.updateTable("_plugin_storage")
			.set({ data: dataExpr, updated_at: now })
			.where("plugin_id", "=", this.pluginId)
			.where("collection", "=", this.collection)
			.where("id", "=", id)
			.where(pluginDataUpdateGuard(this.db, deltaEntries));

		const whereResult = buildWhereClause(this.db, where);
		if (whereResult.sql) {
			query = query.where(rawWhereExpr(whereResult.sql, whereResult.params));
		}

		let row: { data: string } | undefined;
		try {
			row = await query.returning("data").executeTakeFirst();
		} catch (err) {
			throw mapSerializationFailure(err);
		}
		if (!row) return { applied: false };
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse returns any; generic callers provide T
		const data = JSON.parse(row.data) as T;
		return { applied: true, data };
	}
}

/**
 * Create a scoped storage accessor for a plugin
 */
export function createPluginStorageAccessor(
	db: Kysely<Database>,
	pluginId: string,
	storageConfig: Record<
		string,
		{ indexes: Array<string | string[]>; uniqueIndexes?: Array<string | string[]> }
	>,
): Record<string, StorageCollection> {
	const accessor: Record<string, StorageCollection> = {};

	for (const [collectionName, config] of Object.entries(storageConfig)) {
		const allIndexes = [...config.indexes, ...(config.uniqueIndexes ?? [])];
		accessor[collectionName] = new PluginStorageRepository(
			db,
			pluginId,
			collectionName,
			allIndexes,
		);
	}

	return accessor;
}

/**
 * Delete all storage data for a plugin
 */
export async function deleteAllPluginStorage(
	db: Kysely<Database>,
	pluginId: string,
): Promise<number> {
	const result = await db
		.deleteFrom("_plugin_storage")
		.where("plugin_id", "=", pluginId)
		.executeTakeFirst();

	return Number(result.numDeletedRows ?? 0);
}

/**
 * Delete all storage data for a plugin collection
 */
export async function deletePluginCollection(
	db: Kysely<Database>,
	pluginId: string,
	collection: string,
): Promise<number> {
	const result = await db
		.deleteFrom("_plugin_storage")
		.where("plugin_id", "=", pluginId)
		.where("collection", "=", collection)
		.executeTakeFirst();

	return Number(result.numDeletedRows ?? 0);
}
