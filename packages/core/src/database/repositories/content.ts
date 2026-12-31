import { sql, type Kysely, type RawBuilder } from "kysely";
import { ulid } from "ulidx";

import type { ContentFieldFilterValue, ContentFieldFilters } from "../../content-list-query.js";
import { keepKnownFields, staleStoredKeys } from "../../content/known-fields.js";
import { readStagedSlug } from "../../content/staged-slug.js";
import { normalizeExplicitDatetime } from "../../datetime-normalization.js";
import { getLocaleCandidates } from "../../i18n/config.js";
import {
	canonicalLocaleColumn,
	defaultLocaleFirst,
	localeMatches,
	localeOrder,
} from "../../i18n/query.js";
import { invalidateCollectionCache } from "../../object-cache/index.js";
import { notifyRoom } from "../../rooms/notifications.js";
import type { OutsideValue } from "../../rooms/types.js";
import { isIndexableFieldType, isStoragelessFieldRow, type FieldType } from "../../schema/types.js";
import { buildFtsPrefixMatch, buildSlugGlobPrefix } from "../../search/match.js";
import { chunks, SQL_BATCH_SIZE } from "../../utils/chunks.js";
import { isMissingTableError } from "../../utils/db-errors.js";
import { slugify } from "../../utils/slugify.js";
import { ContentDatetimeNormalizer, type DatetimeContextCache } from "../content-datetime.js";
import { executeAtomicBatchIfSupported, isPostgres, textPosition } from "../dialect-helpers.js";
import { jsonTextValues } from "../json-recordset.js";
import { withTransaction } from "../transaction.js";
import type { Database } from "../types.js";
import { validateIdentifier } from "../validate.js";
import {
	createRevisionId,
	prepareRevisionData,
	RevisionRepository,
	startingRevisionId,
} from "./revision.js";
import type {
	CreateContentInput,
	UpdateContentInput,
	FindManyOptions,
	FindManyResult,
	ContentItem,
	ContentDateField,
	ContentBylineFilter,
} from "./types.js";
import {
	ContentCollectionNotFoundError,
	ContentMutationConflictError,
	ContentSlugConflictError,
	EmDashValidationError,
	InvalidCursorError,
	ScheduledNotDueError,
	encodeCursor,
	decodeCursor,
} from "./types.js";

// Regex pattern for ULID validation
const ULID_PATTERN = /^[0-9A-Z]{26}$/;
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
const MAX_DRAFT_STAGE_ATTEMPTS = 32;
const D1_PATTERN_MAX_BYTES = 50;

const MAX_INDEXED_FIELD_FILTERS = 20;
const MAX_IN_FILTER_VALUES = SQL_BATCH_SIZE;
const MAX_FILTER_STRING_LENGTH = 2048;

function readyToPublishCondition(now: string): RawBuilder<unknown> {
	return sql`scheduled_at IS NOT NULL AND scheduled_at <= ${now} AND deleted_at IS NULL`;
}

type NormalizedFilterScalar = string | number;
export type ContentRevisionPrecondition = Pick<ContentItem, "version" | "updatedAt">;

function assertRevisionPrecondition(
	item: ContentItem,
	expected: ContentRevisionPrecondition | undefined,
): void {
	if (expected && (item.version !== expected.version || item.updatedAt !== expected.updatedAt)) {
		throw new ContentMutationConflictError();
	}
}

type ResolvedFieldFilter =
	| { column: string; kind: "null" }
	| { column: string; kind: "exact"; value: NormalizedFilterScalar }
	| { column: string; kind: "in"; values: NormalizedFilterScalar[] }
	| {
			column: string;
			kind: "range";
			bounds: Partial<Record<"gt" | "gte" | "lt" | "lte", NormalizedFilterScalar>>;
	  };

/** The values outside a room's document that an update writes. */
function outsideValuesWritten(input: UpdateContentInput): OutsideValue[] {
	const outside: OutsideValue[] = [];
	if (input.authorId !== undefined) outside.push("author");
	if (input.publishedAt !== undefined) outside.push("publishedAt");
	return outside;
}

type DraftStagePrecondition = Pick<ContentItem, "version" | "liveRevisionId" | "draftRevisionId"> &
	Partial<Pick<ContentItem, "updatedAt">>;

function nullableColumnMatch(column: string, value: string | null): ReturnType<typeof sql> {
	validateIdentifier(column, "content column");
	return value === null ? sql`${sql.ref(column)} IS NULL` : sql`${sql.ref(column)} = ${value}`;
}

function sameStoredValue(left: unknown, right: unknown): boolean {
	return Object.is(serializeValue(left), serializeValue(right));
}

function matchesPublication(
	observed: ContentItem,
	existing: ContentItem,
	revisionData: Record<string, unknown>,
	revisionId: string,
	slug: string | null,
	publishedAt: string,
	updatedAt: string,
): boolean {
	if (
		observed.version !== existing.version + 1 ||
		observed.status !== "published" ||
		observed.slug !== slug ||
		observed.liveRevisionId !== revisionId ||
		observed.draftRevisionId !== null ||
		observed.scheduledAt !== null ||
		observed.publishedAt !== publishedAt ||
		observed.updatedAt !== updatedAt
	) {
		return false;
	}

	return Object.entries(revisionData).every(
		([key, value]) =>
			SYSTEM_COLUMNS.has(key) || key.startsWith("_") || sameStoredValue(observed.data[key], value),
	);
}

function matchesLifecyclePublication(
	observed: ContentItem,
	existing: ContentItem,
	liveRevisionId: string,
	publishedAt: string,
	updatedAt: string,
): boolean {
	if (
		observed.version !== existing.version + 1 ||
		observed.status !== "published" ||
		observed.slug !== existing.slug ||
		observed.liveRevisionId !== liveRevisionId ||
		observed.draftRevisionId !== null ||
		observed.scheduledAt !== null ||
		observed.publishedAt !== publishedAt ||
		observed.updatedAt !== updatedAt
	) {
		return false;
	}

	return Object.entries(existing.data).every(([key, value]) =>
		sameStoredValue(observed.data[key], value),
	);
}

function matchesPublicationFence(observed: ContentItem, existing: ContentItem): boolean {
	return (
		observed.version === existing.version &&
		observed.status === existing.status &&
		observed.liveRevisionId === existing.liveRevisionId &&
		observed.draftRevisionId === existing.draftRevisionId &&
		observed.scheduledAt === existing.scheduledAt
	);
}

export function isConfirmedStatementFailure(error: unknown): boolean {
	if (typeof error !== "object" || error === null || !("code" in error)) return false;
	const code = (error as { code?: unknown }).code;
	return (
		typeof code === "string" &&
		(code === "ERR_SQLITE_ERROR" || code.startsWith("SQLITE_") || SQLSTATE_PATTERN.test(code))
	);
}

interface ResolvedOrderField {
	column: string;
	indexedCustomField: boolean;
}

type NullableOrderValue = string | number | null;

interface NullableOrderCursorPayload {
	version: 1;
	field: string;
	value: NullableOrderValue;
}

function encodeNullableOrderCursor(field: string, value: NullableOrderValue, id: string): string {
	const payload: NullableOrderCursorPayload = { version: 1, field, value };
	return encodeCursor(JSON.stringify(payload), id);
}

/**
 * `acceptPlain` also accepts the plain `{ orderValue, id }` cursor that
 * built-in and collection sort fields were paged with before, which wrote a
 * NULL as "".
 */
function decodeNullableOrderCursor(
	cursor: string,
	field: string,
	{ acceptPlain = false } = {},
): { value: NullableOrderValue; id: string } {
	const { orderValue, id } = decodeCursor(cursor);
	let payload: unknown;
	try {
		payload = JSON.parse(orderValue);
	} catch {
		payload = undefined;
	}

	if (payload === null || typeof payload !== "object") {
		if (acceptPlain) return { value: orderValue === "" ? null : orderValue, id };
		throw new InvalidCursorError(cursor);
	}
	const candidate = payload as Partial<NullableOrderCursorPayload>;
	const validValue =
		candidate.value === null ||
		typeof candidate.value === "string" ||
		typeof candidate.value === "number";
	if (candidate.version !== 1 || candidate.field !== field || !validValue) {
		throw new InvalidCursorError(cursor);
	}

	return { value: candidate.value as NullableOrderValue, id };
}

/**
 * Keyset condition for the rows after (`value`, `cursorId`) in a sort by the
 * nullable `column`, then `id`, with the same NULL position as the ORDER BY.
 */
function nullableOrderCondition(
	db: Kysely<Database>,
	column: string,
	direction: "ASC" | "DESC",
	value: NullableOrderValue,
	cursorId: string,
	nullsFirst = (direction === "ASC") !== isPostgres(db),
): RawBuilder<boolean> {
	const sort = sql.ref(column);
	const id = sql.ref("id");
	const cmp = direction === "ASC" ? sql.raw(">") : sql.raw("<");
	if (value === null) {
		return nullsFirst
			? sql<boolean>`(${sort} IS NOT NULL OR ${id} ${cmp} ${cursorId})`
			: sql<boolean>`(${sort} IS NULL AND ${id} ${cmp} ${cursorId})`;
	}
	// The row value, unlike the equivalent OR, lets SQLite keep reading the index in order.
	const past = sql<boolean>`(${sort}, ${id}) ${cmp} (${value}, ${cursorId})`;
	return nullsFirst ? past : sql<boolean>`(${past} OR ${sort} IS NULL)`;
}

/**
 * Whitelist mapping a public date-filter field to its physical column. Keeping
 * this separate from `mapOrderField` makes the filterable set explicit and
 * prevents filtering on arbitrary columns.
 */
const DATE_FILTER_COLUMNS: Record<ContentDateField, "created_at" | "updated_at" | "published_at"> =
	{
		createdAt: "created_at",
		updatedAt: "updated_at",
		publishedAt: "published_at",
	};

/**
 * Built-in sort fields → their physical columns. A closed set that blocks
 * sorting by arbitrary columns; per-collection fields are allowed
 * separately via `mapOrderField`'s `sortableExtras`.
 */
const ORDER_FIELD_COLUMNS: Record<string, string> = {
	createdAt: "created_at",
	updatedAt: "updated_at",
	publishedAt: "published_at",
	scheduledAt: "scheduled_at",
	deletedAt: "deleted_at",
	title: "title",
	name: "name",
	slug: "slug",
	status: "status",
	locale: "locale",
};

/**
 * Order columns every row has a value for. Their cursors keep the plain
 * `{ orderValue, id }` shape; a cursor for any other order column records a
 * NULL explicitly.
 */
const NON_NULL_ORDER_COLUMNS = new Set(["created_at", "updated_at", "status", "locale"]);

/** True when `field` maps to a system column and needs no per-collection resolution. */
export function isSystemOrderField(field: string): boolean {
	return field in ORDER_FIELD_COLUMNS;
}

/**
 * System columns that exist in every ec_* table
 */
const SYSTEM_COLUMNS = new Set([
	"id",
	"slug",
	"status",
	"author_id",
	"primary_byline_id",
	"created_at",
	"updated_at",
	"published_at",
	"scheduled_at",
	"deleted_at",
	"version",
	"live_revision_id",
	"draft_revision_id",
	"locale",
	"translation_group",
]);

/**
 * Get the table name for a collection type
 */
function getTableName(type: string): string {
	validateIdentifier(type, "collection type");
	return `ec_${type}`;
}

/**
 * Which of `types` have at least one entry `findReadyToPublish` would return
 * at `currentTime`, ignoring its cursor and limit.
 *
 * One statement per `SQL_BATCH_SIZE` collections, one column each: every column
 * binds `now` once, and D1 caps both bound parameters and result columns at 100.
 */
export async function findTypesWithDueContent(
	db: Kysely<Database>,
	types: string[],
	currentTime: Date,
): Promise<Set<string>> {
	const now = currentTime.toISOString();
	const due = new Set<string>();

	for (const chunk of chunks(types, SQL_BATCH_SIZE)) {
		const columns = chunk.map(
			(type, index) => sql`CASE WHEN EXISTS (
				SELECT 1 FROM ${sql.ref(getTableName(type))}
				WHERE ${readyToPublishCondition(now)}
			) THEN 1 ELSE 0 END AS ${sql.ref(`due_${index}`)}`,
		);
		const result = await sql<Record<string, unknown>>`SELECT ${sql.join(columns)}`.execute(db);
		const row = result.rows[0];
		if (!row) throw new Error("Due-content check returned no row");
		for (const [index, type] of chunk.entries()) {
			if (Number(row[`due_${index}`]) === 1) due.add(type);
		}
	}

	return due;
}

/**
 * Earliest `scheduled_at` across `types` that is after `after` and no later
 * than `until`, or `null` when nothing is scheduled in that window.
 */
export async function findNextScheduledAt(
	db: Kysely<Database>,
	types: string[],
	after: Date,
	until: Date,
): Promise<Date | null> {
	const from = after.toISOString();
	const to = until.toISOString();
	let next: Date | null = null;

	// Each subquery binds two values, so halve the chunk to stay within D1's bind limit.
	for (const chunk of chunks(types, Math.floor(SQL_BATCH_SIZE / 2))) {
		const columns = chunk.map(
			(type, index) => sql`(
				SELECT MIN(scheduled_at) FROM ${sql.ref(getTableName(type))}
				WHERE scheduled_at > ${from} AND scheduled_at <= ${to} AND deleted_at IS NULL
			) AS ${sql.ref(`next_${index}`)}`,
		);
		const result = await sql<Record<string, unknown>>`SELECT ${sql.join(columns)}`.execute(db);
		const row = result.rows[0];
		if (!row) throw new Error("Upcoming-content check returned no row");
		for (const index of chunk.keys()) {
			const value = row[`next_${index}`];
			const scheduledAt =
				value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
			if (!scheduledAt || Number.isNaN(scheduledAt.getTime())) continue;
			if (!next || scheduledAt < next) next = scheduledAt;
		}
	}

	return next;
}

function assertPageOffset(offset: number | undefined, cursor: string | undefined): void {
	if (offset === undefined) return;
	if (cursor !== undefined) {
		throw new EmDashValidationError("cursor and offset cannot be used together");
	}
	if (!Number.isSafeInteger(offset) || offset < 0) {
		throw new EmDashValidationError("offset must be a non-negative integer");
	}
}

/**
 * Serialize a value for database storage
 * Objects/arrays are JSON-stringified
 * Booleans are converted to 0/1 for SQLite
 */
function serializeValue(value: unknown): unknown {
	if (value === null || value === undefined) {
		return null;
	}
	if (typeof value === "boolean") {
		return value ? 1 : 0;
	}
	if (typeof value === "object") {
		return JSON.stringify(value);
	}
	return value;
}

function writableContentData(data: Record<string, unknown>): Record<string, unknown> {
	const writable: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(data)) {
		if (SYSTEM_COLUMNS.has(key)) continue;
		validateIdentifier(key, "content field name");
		writable[key] = value;
	}
	return writable;
}

/**
 * Deserialize a value from database storage
 * Attempts to parse JSON strings that look like objects/arrays
 */
function deserializeValue(value: unknown): unknown {
	if (typeof value === "string") {
		// Try to parse if it looks like JSON
		if (value.startsWith("{") || value.startsWith("[")) {
			try {
				return JSON.parse(value);
			} catch {
				return value;
			}
		}
	}
	return value;
}

/** Pattern for escaping special regex characters */
const REGEX_ESCAPE_PATTERN = /[.*+?^${}()|[\]\\]/g;

/**
 * Escape special regex characters in a string for use in `new RegExp()`
 */
function escapeRegExp(s: string): string {
	return s.replace(REGEX_ESCAPE_PATTERN, "\\$&");
}

/**
 * Repository for content CRUD operations
 *
 * Content is stored in per-collection tables (ec_posts, ec_pages, etc.)
 * Each field becomes a real column in the table.
 */
export class ContentRepository {
	private readonly datetimes: ContentDatetimeNormalizer;

	constructor(
		private db: Kysely<Database>,
		private readonly datetimeContexts?: DatetimeContextCache,
	) {
		this.datetimes = new ContentDatetimeNormalizer(db, datetimeContexts);
	}

	private async assertAliasAwareSlugAvailable(
		type: string,
		slug: string | null | undefined,
		locale: string | undefined,
		excludeId?: string,
	): Promise<void> {
		if (!slug || !locale || getLocaleCandidates(locale).length <= 1) return;

		const tableName = getTableName(type);
		const result = await sql<{ id: string }>`
			SELECT id FROM ${sql.ref(tableName)}
			WHERE slug = ${slug}
			AND ${localeMatches("locale", locale)}
			${
				excludeId === undefined
					? sql``
					: sql`AND id <> ${excludeId}
				AND coalesce((SELECT existing_row.slug FROM ${sql.ref(tableName)} AS existing_row WHERE existing_row.id = ${excludeId}), '') <> ${slug}`
			}
			LIMIT 1
		`.execute(this.db);
		if (result.rows.length > 0) throw new ContentSlugConflictError();
	}

	/**
	 * Create a new content item
	 */
	async create(input: CreateContentInput): Promise<ContentItem> {
		const id = input.id ?? ulid();
		const now = new Date().toISOString();

		const {
			type,
			slug,
			data: inputData,
			status = "draft",
			authorId,
			primaryBylineId,
			locale,
			translationOf,
			inheritFields = [],
			publishedAt,
			createdAt,
		} = input;
		const data = await this.datetimes.normalizeInput(type, inputData);
		const normalizedCreatedAt = createdAt
			? await this.datetimes.normalizeValue(type, createdAt)
			: now;
		const normalizedPublishedAt = publishedAt
			? await this.datetimes.normalizeValue(type, publishedAt)
			: null;

		// Validate required fields
		if (!type) {
			throw new EmDashValidationError("Content type is required");
		}

		const tableName = getTableName(type);
		if (translationOf && getLocaleCandidates(locale ?? "en").length > 1) {
			const existing = await sql<{ id: string }>`
				SELECT sibling.id FROM ${sql.ref(tableName)} AS sibling
				INNER JOIN ${sql.ref(tableName)} AS source
					ON coalesce(source.translation_group, source.id) = sibling.translation_group
				WHERE source.id = ${translationOf} AND source.deleted_at IS NULL
					AND sibling.deleted_at IS NULL AND ${localeMatches("sibling.locale", locale ?? "en")}
				LIMIT 1
			`.execute(this.db);
			if (existing.rows.length > 0) {
				throw new ContentMutationConflictError(
					`Translation already exists in locale "${locale ?? "en"}" for this content item`,
				);
			}
		}
		await this.assertAliasAwareSlugAvailable(type, slug, locale);

		// Build column names and values
		const columns: string[] = [
			"id",
			"slug",
			"status",
			"author_id",
			"primary_byline_id",
			"created_at",
			"updated_at",
			"published_at",
			"version",
			"locale",
			"translation_group",
		];
		const values: unknown[] = [
			id,
			slug || null,
			status,
			authorId || null,
			primaryBylineId ?? null,
			normalizedCreatedAt,
			now,
			normalizedPublishedAt,
			1,
			locale || "en",
			id,
		];
		const inherited = new Set(inheritFields);
		for (const field of inherited) {
			validateIdentifier(field, "inherited content field name");
			if (!SYSTEM_COLUMNS.has(field) && !Object.hasOwn(data, field)) {
				columns.push(field);
				values.push(null);
			}
		}

		// Add data fields as columns (skip system columns to prevent injection via data)
		if (data && typeof data === "object") {
			for (const [key, value] of Object.entries(data)) {
				if (!SYSTEM_COLUMNS.has(key)) {
					validateIdentifier(key, "content field name");
					columns.push(key);
					values.push(serializeValue(value));
				}
			}
		}

		// Build dynamic INSERT using raw SQL
		const columnRefs = columns.map((c) => sql.ref(c));
		const valuePlaceholders = values.map((value, index) => {
			const column = columns[index];
			if (translationOf && column === "translation_group") {
				return sql`COALESCE(${sql.ref("translation_source.translation_group")}, ${sql.ref("translation_source.id")})`;
			}
			if (translationOf && inherited.has(column)) {
				return sql.ref(`translation_source.${column}`);
			}
			return value === null ? sql`NULL` : sql`${value}`;
		});

		if (translationOf) {
			await sql`
				INSERT INTO ${sql.ref(tableName)} (${sql.join(columnRefs, sql`, `)})
				SELECT ${sql.join(valuePlaceholders, sql`, `)}
				FROM ${sql.ref(tableName)} AS translation_source
				WHERE translation_source.id = ${translationOf}
					AND translation_source.deleted_at IS NULL
			`.execute(this.db);
		} else {
			await sql`
				INSERT INTO ${sql.ref(tableName)} (${sql.join(columnRefs, sql`, `)})
				VALUES (${sql.join(valuePlaceholders, sql`, `)})
			`.execute(this.db);
		}

		invalidateCollectionCache(type);

		// Fetch and return the created item
		const item = await this.findById(type, id);
		if (!item) {
			if (translationOf) {
				throw new EmDashValidationError("Translation source content not found");
			}
			throw new Error("Failed to create content");
		}
		return item;
	}

	/**
	 * Generate a unique slug for a content item within a collection.
	 *
	 * Checks the collection table for existing slugs that match `baseSlug`
	 * (optionally scoped to a locale) and appends a numeric suffix (`-1`,
	 * `-2`, etc.) on collision to guarantee uniqueness.
	 *
	 * Returns null when slug normalization cannot produce a value.
	 */
	async generateUniqueSlug(type: string, text: string, locale?: string): Promise<string | null> {
		const baseSlug = slugify(text);
		if (!baseSlug) return null;

		const tableName = getTableName(type);

		// Check if the base slug is available
		const existing = locale
			? await sql<{ slug: string }>`
					SELECT slug FROM ${sql.ref(tableName)}
					WHERE slug = ${baseSlug}
					AND ${localeMatches("locale", locale)}
					LIMIT 1
				`.execute(this.db)
			: await sql<{ slug: string }>`
					SELECT slug FROM ${sql.ref(tableName)}
					WHERE slug = ${baseSlug}
					LIMIT 1
				`.execute(this.db);

		if (existing.rows.length === 0) {
			return baseSlug;
		}

		// D1 caps LIKE patterns at 50 bytes; compare the literal prefix instead.
		const prefix = `${baseSlug}-`;
		const candidates = locale
			? await sql<{ slug: string }>`
					SELECT slug FROM ${sql.ref(tableName)}
					WHERE (slug = ${baseSlug} OR substr(slug, 1, length(${prefix})) = ${prefix})
					AND ${localeMatches("locale", locale)}
				`.execute(this.db)
			: await sql<{ slug: string }>`
					SELECT slug FROM ${sql.ref(tableName)}
					WHERE slug = ${baseSlug} OR substr(slug, 1, length(${prefix})) = ${prefix}
				`.execute(this.db);

		// Find the highest numeric suffix in use
		let maxSuffix = 0;
		const suffixPattern = new RegExp(`^${escapeRegExp(baseSlug)}-(\\d+)$`);
		for (const row of candidates.rows) {
			const match = suffixPattern.exec(row.slug);
			if (match) {
				const n = parseInt(match[1], 10);
				if (n > maxSuffix) maxSuffix = n;
			}
		}

		return `${baseSlug}-${maxSuffix + 1}`;
	}

	/**
	 * Duplicate a content item
	 * Creates a new draft copy with "(Copy)" appended to the title.
	 * A slug is auto-generated from the new title by the handler layer.
	 */
	async duplicate(type: string, id: string, authorId?: string): Promise<ContentItem> {
		// Fetch the original item
		const original = await this.findById(type, id);
		if (!original) {
			throw new EmDashValidationError("Content item not found");
		}

		// Prepare the new data
		const newData = { ...original.data };

		// Append "(Copy)" to title if present
		if (typeof newData.title === "string") {
			newData.title = `${newData.title} (Copy)`;
		} else if (typeof newData.name === "string") {
			newData.name = `${newData.name} (Copy)`;
		}

		// Auto-generate a unique slug from the new title/name
		const slugSource =
			typeof newData.title === "string"
				? newData.title
				: typeof newData.name === "string"
					? newData.name
					: null;

		const slug = slugSource
			? await this.generateUniqueSlug(type, slugSource, original.locale ?? undefined)
			: null;

		// Create the duplicate as a draft — use override authorId if provided (caller owns the copy)
		return this.create({
			type,
			slug,
			data: newData,
			status: "draft",
			authorId: authorId || original.authorId || undefined,
			locale: original.locale ?? undefined,
		});
	}

	/**
	 * Find content by ID
	 */
	async findById(type: string, id: string): Promise<ContentItem | null> {
		const tableName = getTableName(type);

		const result = await sql<Record<string, unknown>>`
			SELECT * FROM ${sql.ref(tableName)}
			WHERE id = ${id}
			AND deleted_at IS NULL
		`.execute(this.db);

		const row = result.rows[0];
		if (!row) {
			return null;
		}

		return this.mapRow(type, row);
	}

	async findManyByIds(
		type: string,
		ids: string[],
		options: { includeTrashed?: boolean } = {},
	): Promise<Map<string, ContentItem>> {
		const items = new Map<string, ContentItem>();
		if (ids.length === 0) return items;
		const tableName = getTableName(type);
		const deletedFilter = options.includeTrashed ? sql`` : sql`AND deleted_at IS NULL`;
		for (const batch of chunks([...new Set(ids)], SQL_BATCH_SIZE)) {
			const result = await sql<Record<string, unknown>>`
				SELECT * FROM ${sql.ref(tableName)}
				WHERE id IN (${sql.join(batch)}) ${deletedFilter}
			`.execute(this.db);
			for (const row of result.rows) {
				const item = this.mapRow(type, row);
				items.set(item.id, item);
			}
		}
		return items;
	}

	async findManyBySlugsInLocale(
		type: string,
		slugs: string[],
		locale: string,
		options: { includeTrashed?: boolean; publishedOnly?: boolean } = {},
	): Promise<Map<string, ContentItem>> {
		const items = new Map<string, ContentItem>();
		if (slugs.length === 0) return items;
		const tableName = getTableName(type);
		const deletedFilter = options.includeTrashed ? sql`` : sql`AND deleted_at IS NULL`;
		const statusFilter = options.publishedOnly ? sql`AND status = ${"published"}` : sql``;
		for (const batch of chunks([...new Set(slugs)], SQL_BATCH_SIZE)) {
			const result = await sql<Record<string, unknown>>`
				SELECT * FROM ${sql.ref(tableName)}
				WHERE slug IN (${sql.join(batch)}) AND ${localeMatches("locale", locale)} ${deletedFilter} ${statusFilter}
				ORDER BY ${localeOrder("locale", locale)}, id ASC
			`.execute(this.db);
			for (const row of result.rows) {
				const item = this.mapRow(type, row);
				if (item.slug !== null && !items.has(item.slug)) items.set(item.slug, item);
			}
		}
		return items;
	}

	/**
	 * Find content by id, including trashed (soft-deleted) items.
	 * Used by restore endpoint for ownership checks.
	 *
	 * `deletedAt` rides along because the row is already in hand: a caller that
	 * has to know whether the row is trashed before touching anything else would
	 * otherwise pay a second read for a column this row already carries.
	 */
	async findByIdIncludingTrashed(
		type: string,
		id: string,
	): Promise<(ContentItem & { deletedAt: string | null }) | null> {
		const tableName = getTableName(type);

		const result = await sql<Record<string, unknown>>`
			SELECT * FROM ${sql.ref(tableName)}
			WHERE id = ${id}
		`.execute(this.db);

		const row = result.rows[0];
		if (!row) {
			return null;
		}

		return {
			...this.mapRow(type, row),
			deletedAt: typeof row.deleted_at === "string" ? row.deleted_at : null,
		};
	}

	/**
	 * Find content by ID or slug. Tries ID first if it looks like a ULID,
	 * otherwise tries slug. Falls back to the other if the first lookup misses.
	 */
	async findByIdOrSlug(
		type: string,
		identifier: string,
		locale?: string,
	): Promise<ContentItem | null> {
		return this._findByIdOrSlug(type, identifier, false, locale);
	}

	/**
	 * Find content by ID or slug, including trashed (soft-deleted) items.
	 * Used by restore/permanent-delete endpoints.
	 */
	async findByIdOrSlugIncludingTrashed(
		type: string,
		identifier: string,
		locale?: string,
	): Promise<ContentItem | null> {
		return this._findByIdOrSlug(type, identifier, true, locale);
	}

	async isTrashed(type: string, id: string): Promise<boolean> {
		const tableName = getTableName(type);
		const row = await this.db
			.selectFrom(tableName as keyof Database)
			.select("id" as never)
			.where("id" as never, "=", id as never)
			.where("deleted_at" as never, "is not", null)
			.executeTakeFirst();
		return row !== undefined;
	}

	private async _findByIdOrSlug(
		type: string,
		identifier: string,
		includeTrashed: boolean,
		locale?: string,
	): Promise<ContentItem | null> {
		// ULIDs are 26 uppercase alphanumeric chars
		const looksLikeUlid = ULID_PATTERN.test(identifier);

		const findById = includeTrashed
			? (t: string, id: string) => this.findByIdIncludingTrashed(t, id)
			: (t: string, id: string) => this.findById(t, id);
		const findBySlug = includeTrashed
			? (t: string, s: string) => this.findBySlugIncludingTrashed(t, s, locale)
			: (t: string, s: string) => this.findBySlug(t, s, locale);

		try {
			if (looksLikeUlid) {
				// Try ID first, fall back to slug
				const byId = await findById(type, identifier);
				if (byId) return byId;
				return await findBySlug(type, identifier);
			}
			// Try slug first, fall back to ID
			const bySlug = await findBySlug(type, identifier);
			if (bySlug) return bySlug;
			return await findById(type, identifier);
		} catch (error) {
			// A collection dropped out from under a still-referencing caller (e.g. a
			// relation whose collection was deleted without cascading) leaves the
			// ec_* table missing. Treat that as "not found", matching
			// findManyByIdOrSlug and findTranslationsForGroups, so callers surface a
			// structured NOT_FOUND instead of a 500.
			if (isMissingTableError(error)) return null;
			throw error;
		}
	}

	/**
	 * Find content by slug. Without a locale, a slug stored in several locales
	 * resolves to the default locale's row, then the lowest locale code.
	 */
	async findBySlug(type: string, slug: string, locale?: string): Promise<ContentItem | null> {
		const tableName = getTableName(type);

		const result = locale
			? await sql<Record<string, unknown>>`
					SELECT * FROM ${sql.ref(tableName)}
					WHERE slug = ${slug}
					AND ${localeMatches("locale", locale)}
					AND deleted_at IS NULL
					ORDER BY ${localeOrder("locale", locale)}, id ASC
				`.execute(this.db)
			: await sql<Record<string, unknown>>`
					SELECT * FROM ${sql.ref(tableName)}
					WHERE slug = ${slug}
					AND deleted_at IS NULL
					ORDER BY ${defaultLocaleFirst("locale")}, locale ASC, id ASC
					LIMIT 1
				`.execute(this.db);

		const row = result.rows[0];
		if (!row) {
			return null;
		}

		return this.mapRow(type, row);
	}

	/** Locales of every row with `slug`, and whether each row is trashed. */
	async findSlugLocales(
		type: string,
		slug: string,
	): Promise<Array<{ locale: string; trashed: boolean }>> {
		const tableName = getTableName(type);
		const result = await sql<{ locale: string; deleted_at: string | null }>`
			SELECT locale, deleted_at FROM ${sql.ref(tableName)}
			WHERE slug = ${slug}
		`.execute(this.db);
		return result.rows.map((row) => ({ locale: row.locale, trashed: row.deleted_at !== null }));
	}

	/**
	 * Find content by slug, including trashed (soft-deleted) items.
	 * Used by restore/permanent-delete endpoints, so without a locale a trashed
	 * row is preferred over a live one.
	 */
	async findBySlugIncludingTrashed(
		type: string,
		slug: string,
		locale?: string,
	): Promise<ContentItem | null> {
		const tableName = getTableName(type);

		const result = locale
			? await sql<Record<string, unknown>>`
					SELECT * FROM ${sql.ref(tableName)}
					WHERE slug = ${slug}
					AND ${localeMatches("locale", locale)}
					ORDER BY ${localeOrder("locale", locale)}, id ASC
				`.execute(this.db)
			: await sql<Record<string, unknown>>`
					SELECT * FROM ${sql.ref(tableName)}
					WHERE slug = ${slug}
					ORDER BY CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END,
						${defaultLocaleFirst("locale")}, locale ASC, id ASC
					LIMIT 1
				`.execute(this.db);

		const row = result.rows[0];
		if (!row) {
			return null;
		}

		return this.mapRow(type, row);
	}

	/**
	 * Find many content items with filtering and pagination
	 */
	async findMany(
		type: string,
		options: FindManyOptions = {},
	): Promise<FindManyResult<ContentItem>> {
		const tableName = getTableName(type);
		const limit = Math.max(1, Math.min(options.limit || 50, 100));
		assertPageOffset(options.offset, options.cursor);

		// Determine ordering
		const orderField = options.orderBy?.field || "createdAt";
		const orderDirection = options.orderBy?.direction || "desc";
		const resolvedOrderField = await this.resolveOrderField(
			type,
			orderField,
			options.sortableExtras,
		);
		const dbField = resolvedOrderField.column;
		const nullableOrder =
			resolvedOrderField.indexedCustomField || !NON_NULL_ORDER_COLUMNS.has(dbField);
		const resolvedFieldFilters = await this.resolveFieldFilters(type, options.where?.fieldFilters);
		const termGroups = await this.resolveTermFilters(options.where);
		if (termGroups?.some((groups) => groups.length === 0)) return { items: [], total: 0 };

		// Validate order direction to prevent injection
		const safeOrderDirection = orderDirection.toLowerCase() === "asc" ? "ASC" : "DESC";

		// Build query with parameterized values (no string interpolation)
		// Note: Dynamic content tables have deleted_at column, cast needed for Kysely
		// With term filters the page query starts from the matching entries'
		// pivot rows; see termEntries.
		let query = this.selectLiveRows(tableName);
		if (termGroups) {
			query = this.db
				.selectFrom(this.termEntries(termGroups, type).as("_term_entries"))
				.crossJoin(tableName as "_term_entries")
				.selectAll(tableName as "_term_entries")
				.where(
					sql<boolean>`${sql.ref(`${tableName}.translation_group`)} = ${sql.ref("_term_entries._term_entry")}`,
				)
				.where(
					sql<boolean>`${sql.ref(`${tableName}.deleted_at`)} IS NULL`,
				) as unknown as typeof query;
		}

		// Apply filters with parameterized queries
		if (options.where?.status) {
			query = query.where("status", "=", options.where.status);
		}

		if (options.where?.authorId) {
			query = query.where("author_id", "=", options.where.authorId);
		}

		if (options.where?.locale) {
			query = query.where(localeMatches("locale", options.where.locale));
		}

		query = this.applySearchFilter(query, options.where, type);
		query = this.applyDateFilter(query, options.where);
		query = this.applyBylineFilter(query, options.where, type);
		query = this.applyFieldFilters(query, resolvedFieldFilters);

		// Handle cursor pagination — decodeCursor throws InvalidCursorError
		// on malformed input; let it propagate so handlers surface a
		// structured INVALID_CURSOR rather than silently returning page 1.
		if (options.cursor) {
			if (resolvedOrderField.indexedCustomField) {
				const { value, id: cursorId } = decodeNullableOrderCursor(options.cursor, orderField);
				const isPresent = sql<boolean>`${sql.ref(dbField)} IS NOT NULL`;
				const falseLiteral = sql<boolean>`FALSE`;
				const trueLiteral = sql<boolean>`TRUE`;
				if (safeOrderDirection === "ASC" && value === null) {
					// Kysely joins a raw condition to the others with a bare AND, so the
					// OR must carry its own parentheses to stay under every filter.
					query = query.where(sql<boolean>`(
						(${isPresent}) > ${falseLiteral}
						OR ((${isPresent}) = ${falseLiteral} AND ${sql.ref("id")} > ${cursorId})
					)`);
				} else if (safeOrderDirection === "DESC" && value === null) {
					query = query.where(sql<boolean>`
						(${isPresent}) = ${falseLiteral} AND ${sql.ref("id")} < ${cursorId}
					`);
				} else if (safeOrderDirection === "ASC") {
					query = query.where(sql<boolean>`
						(${isPresent}, ${sql.ref(dbField)}, ${sql.ref("id")})
							> (${trueLiteral}, ${value}, ${cursorId})
					`);
				} else {
					query = query.where(sql<boolean>`
						(${isPresent}, ${sql.ref(dbField)}, ${sql.ref("id")})
							< (${trueLiteral}, ${value}, ${cursorId})
					`);
				}
			} else if (nullableOrder) {
				const { value, id: cursorId } = decodeNullableOrderCursor(options.cursor, orderField, {
					acceptPlain: true,
				});
				query = query.where(
					nullableOrderCondition(
						this.db,
						dbField,
						safeOrderDirection,
						value,
						cursorId,
						dbField === "published_at" ? safeOrderDirection === "DESC" : undefined,
					),
				);
			} else {
				const { orderValue, id: cursorId } = decodeCursor(options.cursor);

				if (safeOrderDirection === "DESC") {
					query = query.where((eb) =>
						eb.or([
							eb(dbField as any, "<", orderValue),
							eb.and([eb(dbField as any, "=", orderValue), eb("id", "<", cursorId)]),
						]),
					);
				} else {
					query = query.where((eb) =>
						eb.or([
							eb(dbField as any, ">", orderValue),
							eb.and([eb(dbField as any, "=", orderValue), eb("id", ">", cursorId)]),
						]),
					);
				}
			}
		}

		// Apply ordering and limit
		const indexedOrderFilter = resolvedOrderField.indexedCustomField
			? resolvedFieldFilters.find((filter) => filter.column === dbField)
			: undefined;
		if (resolvedOrderField.indexedCustomField && !indexedOrderFilter) {
			query = query.orderBy(
				sql<boolean>`${sql.ref(dbField)} IS NOT NULL`,
				safeOrderDirection === "ASC" ? "asc" : "desc",
			);
		}
		if (dbField === "published_at") {
			// Unpublished drafts first in newest-first lists on every dialect.
			query = query.orderBy(dbField as any, (ob) =>
				safeOrderDirection === "ASC" ? ob.asc().nullsLast() : ob.desc().nullsFirst(),
			);
		} else if (indexedOrderFilter?.kind !== "null") {
			query = query.orderBy(dbField as any, safeOrderDirection === "ASC" ? "asc" : "desc");
		}
		query = query.orderBy("id", safeOrderDirection === "ASC" ? "asc" : "desc");
		query =
			options.offset === undefined
				? query.limit(limit + 1)
				: query.limit(limit).offset(options.offset);

		// Run the page fetch and the unbounded count together — the UI needs
		// both to render a stable denominator (kept on every page intentionally),
		// and issuing them in parallel on SQLite is essentially free.
		//
		// Settled rather than raced: a collection whose table is missing rejects
		// both, and `Promise.all` returns on the first. The loser stays in flight
		// holding a pooled connection, so a Postgres pool destroyed in that window
		// never finishes closing.
		const [rowsResult, countResult] = await Promise.allSettled([
			query.execute(),
			this.countWithResolvedFilters(type, options.where, resolvedFieldFilters, termGroups),
		]);
		if (rowsResult.status === "rejected") throw rowsResult.reason;
		if (countResult.status === "rejected") throw countResult.reason;
		const rows = rowsResult.value;
		const total = countResult.value;
		const hasMore = rows.length > limit;
		const items = rows.slice(0, limit);

		const mappedResult: FindManyResult<ContentItem> = {
			items: items.map((row) => this.mapRow(type, row as Record<string, unknown>)),
			total,
		};

		if (hasMore && items.length > 0) {
			const lastRow = items.at(-1) as Record<string, unknown>;
			const lastOrderValue = lastRow[dbField];
			if (nullableOrder) {
				if (
					lastOrderValue !== null &&
					typeof lastOrderValue !== "string" &&
					typeof lastOrderValue !== "number"
				) {
					throw new EmDashValidationError(`Invalid value for order field: ${orderField}`);
				}
				mappedResult.nextCursor = encodeNullableOrderCursor(
					orderField,
					lastOrderValue,
					String(lastRow.id),
				);
			} else {
				const orderStr =
					typeof lastOrderValue === "string" || typeof lastOrderValue === "number"
						? String(lastOrderValue)
						: "";
				mappedResult.nextCursor = encodeCursor(orderStr, String(lastRow.id));
			}
		}

		return mappedResult;
	}

	/**
	 * Update content
	 */
	async update(
		type: string,
		id: string,
		input: UpdateContentInput,
		expectedRevision?: ContentRevisionPrecondition,
	): Promise<ContentItem> {
		const tableName = getTableName(type);
		const now = new Date().toISOString();

		await this.assertAliasAwareSlugAvailable(type, input.slug, input.locale, id);

		// Every update advances the optimistic-concurrency version. updated_at
		// advances only when a content-row column actually changes.
		const updates: Record<string, unknown> = {};

		if (input.status !== undefined) {
			updates.status = input.status;
		}

		if (input.slug !== undefined) {
			updates.slug = input.slug;
		}

		if (input.publishedAt !== undefined) {
			updates.published_at =
				input.publishedAt === null
					? null
					: await this.datetimes.normalizeValue(type, input.publishedAt);
		}

		if (input.scheduledAt !== undefined) {
			updates.scheduled_at =
				input.scheduledAt === null
					? null
					: await this.datetimes.normalizeValue(type, input.scheduledAt);
		}

		if (input.authorId !== undefined) {
			updates.author_id = input.authorId;
		}

		if (input.primaryBylineId !== undefined) {
			updates.primary_byline_id = input.primaryBylineId;
		}

		// Update data fields (skip system columns to prevent injection via data)
		if (input.data !== undefined && typeof input.data === "object") {
			const data = await this.datetimes.normalizeInput(type, writableContentData(input.data));
			for (const [key, value] of Object.entries(data)) {
				updates[key] = serializeValue(value);
			}
		}

		const hasColumnWrites = Object.keys(updates).length > 0;
		if (hasColumnWrites) {
			updates.updated_at = now;
		}
		if (input.draftRevisionId === null) {
			updates.draft_revision_id = null;
		}
		updates.version = sql`version + 1`;

		let query = this.db
			.updateTable(tableName as keyof Database)
			.set(updates)
			.where("id", "=", id)
			.where("deleted_at" as never, "is", null);
		if (expectedRevision) {
			query = query
				.where(sql<boolean>`version = ${expectedRevision.version}`)
				.where(sql<boolean>`updated_at = ${expectedRevision.updatedAt}`);
		}
		const result = await query.executeTakeFirst();
		if (expectedRevision && result.numUpdatedRows === 0n) {
			throw new ContentMutationConflictError();
		}

		if (hasColumnWrites) invalidateCollectionCache(type);
		if (result.numUpdatedRows > 0n) {
			notifyRoom({ collection: type, id }, outsideValuesWritten(input));
		}

		const updated = await this.findById(type, id);
		if (!updated) {
			throw new Error("Content not found");
		}

		return updated;
	}

	async restoreRevision(
		type: string,
		id: string,
		revisionData: Record<string, unknown>,
		authorId: string,
	): Promise<{ item: ContentItem; revisionId: string }> {
		const tableName = getTableName(type);
		const existing = await this.findById(type, id);
		if (!existing) throw new EmDashValidationError("Content item not found");

		const normalizedSnapshot = await prepareRevisionData(this.datetimes, {
			collection: type,
			data: revisionData,
			liveData: existing.data,
		});
		const { _slug } = normalizedSnapshot;
		// Leading-underscore keys are staged metadata (`_slug`, `_references`), not columns.
		const snapshotFields: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(normalizedSnapshot)) {
			if (!key.startsWith("_")) snapshotFields[key] = value;
		}
		const fieldData = writableContentData(snapshotFields);
		const revisionId = createRevisionId();
		const now = new Date().toISOString();
		const assignments: ReturnType<typeof sql>[] = [];

		if (typeof _slug === "string") assignments.push(sql`slug = ${_slug}`);
		for (const [field, value] of Object.entries(fieldData)) {
			validateIdentifier(field, "content field name");
			assignments.push(sql`${sql.ref(field)} = ${serializeValue(value)}`);
		}
		// The audit row is inserted first, then its ID acts as a transaction-local
		// marker so a losing concurrent restore can remove only its own audit.
		assignments.push(
			sql`draft_revision_id = ${revisionId}`,
			sql`updated_at = ${now}`,
			sql`version = version + 1`,
		);

		const buildQueries = () => {
			const audit = sql`
				INSERT INTO revisions (id, collection, entry_id, data, author_id)
				VALUES (${revisionId}, ${type}, ${id}, ${JSON.stringify(normalizedSnapshot)}, ${authorId})
				RETURNING id
			`;
			const update = sql`
				UPDATE ${sql.ref(tableName)}
				SET ${sql.join(assignments, sql`, `)}
				WHERE id = ${id}
				AND deleted_at IS NULL
				AND version = ${existing.version}
				AND updated_at = ${existing.updatedAt}
				AND status = ${existing.status}
				AND ${nullableColumnMatch("live_revision_id", existing.liveRevisionId)}
				AND ${nullableColumnMatch("draft_revision_id", existing.draftRevisionId)}
				AND ${nullableColumnMatch("scheduled_at", existing.scheduledAt)}
				RETURNING id
			`;
			const removeUnappliedAudit = sql`
				DELETE FROM revisions
				WHERE id = ${revisionId}
				AND NOT EXISTS (
					SELECT 1 FROM ${sql.ref(tableName)}
					WHERE id = ${id}
					AND draft_revision_id = ${revisionId}
					AND version = ${existing.version + 1}
				)
			`;
			const releaseMarker = sql`
				UPDATE ${sql.ref(tableName)}
				SET draft_revision_id = ${existing.draftRevisionId}
				WHERE id = ${id}
				AND draft_revision_id = ${revisionId}
				AND version = ${existing.version + 1}
				RETURNING id
			`;
			return [audit, update, removeUnappliedAudit, releaseMarker] as const;
		};

		const batched = await executeAtomicBatchIfSupported(this.db, buildQueries());
		if (batched) {
			if (
				batched[0]?.rows.length !== 1 ||
				batched[1]?.rows.length !== 1 ||
				batched[3]?.rows.length !== 1
			) {
				throw new ContentMutationConflictError();
			}
		} else {
			await withTransaction(this.db, async (trx) => {
				const [audit, update, removeUnappliedAudit, releaseMarker] = buildQueries();
				const auditResult = await audit.execute(trx);
				if (auditResult.rows.length !== 1) {
					throw new ContentMutationConflictError();
				}
				const updateResult = await update.execute(trx);
				await removeUnappliedAudit.execute(trx);
				const releaseResult = await releaseMarker.execute(trx);
				if (updateResult.rows.length !== 1 || releaseResult.rows.length !== 1) {
					throw new ContentMutationConflictError();
				}
			});
		}

		invalidateCollectionCache(type);
		notifyRoom({ collection: type, id });
		const item = await this.findById(type, id);
		if (!item) throw new Error("Content not found");

		await new RevisionRepository(this.db, this.datetimeContexts).queuePruning(type, id, revisionId);
		return { item, revisionId };
	}

	async restoreDraftRevision(
		type: string,
		id: string,
		revisionData: Record<string, unknown>,
		authorId: string,
	): Promise<string | null> {
		const tableName = getTableName(type);
		const existing = await this.findById(type, id);
		if (!existing) return null;

		const normalizedSnapshot = await prepareRevisionData(this.datetimes, {
			collection: type,
			data: revisionData,
			liveData: existing.data,
		});
		const revisionId = createRevisionId();
		const buildQueries = () => {
			const audit = sql`
				INSERT INTO revisions (id, collection, entry_id, data, author_id)
				VALUES (${revisionId}, ${type}, ${id}, ${JSON.stringify(normalizedSnapshot)}, ${authorId})
				RETURNING id
			`;
			const stage = sql`
				UPDATE ${sql.ref(tableName)}
				SET draft_revision_id = ${revisionId},
					version = version + 1
				WHERE id = ${id}
				AND deleted_at IS NULL
				AND version = ${existing.version}
				AND updated_at = ${existing.updatedAt}
				AND status = ${existing.status}
				AND ${nullableColumnMatch("live_revision_id", existing.liveRevisionId)}
				AND ${nullableColumnMatch("draft_revision_id", existing.draftRevisionId)}
				AND ${nullableColumnMatch("scheduled_at", existing.scheduledAt)}
				RETURNING id
			`;
			const removeUnstagedAudit = sql`
				DELETE FROM revisions
				WHERE id = ${revisionId}
				AND NOT EXISTS (
					SELECT 1 FROM ${sql.ref(tableName)}
					WHERE id = ${id}
					AND draft_revision_id = ${revisionId}
					AND version = ${existing.version + 1}
				)
			`;
			return [audit, stage, removeUnstagedAudit] as const;
		};

		const batched = await executeAtomicBatchIfSupported(this.db, buildQueries());
		if (batched) {
			if (batched[0]?.rows.length !== 1 || batched[1]?.rows.length !== 1) {
				throw new ContentMutationConflictError();
			}
		} else {
			await withTransaction(this.db, async (trx) => {
				const [audit, stage, removeUnstagedAudit] = buildQueries();
				const auditResult = await audit.execute(trx);
				if (auditResult.rows.length !== 1) {
					throw new ContentMutationConflictError();
				}
				const stageResult = await stage.execute(trx);
				await removeUnstagedAudit.execute(trx);
				if (stageResult.rows.length !== 1) {
					throw new ContentMutationConflictError();
				}
			});
		}

		invalidateCollectionCache(type);
		notifyRoom({ collection: type, id });
		await new RevisionRepository(this.db, this.datetimeContexts).queuePruning(type, id, revisionId);
		return revisionId;
	}

	/**
	 * Update plugin-authored fields without letting content columns diverge
	 * from the revision pointers that publication promotes.
	 */
	async updateDraftAware(
		type: string,
		id: string,
		input: UpdateContentInput,
	): Promise<ContentItem> {
		const data = input.data
			? await this.datetimes.normalizeInput(type, writableContentData(input.data))
			: {};
		const stagedSlug = typeof input.slug === "string" ? input.slug : undefined;
		const hasDraftUpdate = Object.keys(data).length > 0 || stagedSlug !== undefined;

		if (!hasDraftUpdate) {
			return this.update(type, id, { ...input, data });
		}

		const collectionRows = await this.db
			.selectFrom("_emdash_collections as collection")
			.leftJoin("_emdash_fields as field", "field.collection_id", "collection.id")
			.select(["collection.supports", "field.slug as fieldSlug"])
			.where("collection.slug", "=", type)
			.execute();
		const supportsRaw = collectionRows[0]?.supports;
		const supports: unknown = supportsRaw ? JSON.parse(supportsRaw) : [];
		if (!Array.isArray(supports) || !supports.includes("revisions")) {
			// Reads show any draft revision over the columns this writes.
			return this.update(type, id, { ...input, data, draftRevisionId: null });
		}

		const fieldSlugs = new Set(
			collectionRows.map((row) => row.fieldSlug).filter((slug): slug is string => Boolean(slug)),
		);

		const revisionRepo = new RevisionRepository(this.db, this.datetimeContexts);
		let existing = await this.findById(type, id);

		// A key with no field is rejected unless the entry already stores it: deleting a field
		// leaves its value in the draft revision, which holds the whole `data`, so a caller that
		// reads an entry and writes it back would otherwise be refused for a key it never chose
		// to send. Those keys are dropped here and shed from the merge below.
		let incoming = data;
		if (existing) {
			let stored: Record<string, unknown> = existing.data ?? {};
			if (existing.draftRevisionId) {
				const draft = await revisionRepo.findById(existing.draftRevisionId);
				// A retired key may survive in the published row while the draft
				// revision has already shed it, so the baseline has to cover both.
				if (draft?.data) stored = { ...stored, ...draft.data };
			}
			const stale = staleStoredKeys(data, stored, fieldSlugs);
			if (stale.length > 0) {
				incoming = { ...data };
				for (const key of stale) delete incoming[key];
			}
		}
		for (const field of Object.keys(incoming)) {
			if (!fieldSlugs.has(field)) {
				throw new EmDashValidationError(`Unknown field '${field}' in collection '${type}'`);
			}
		}

		for (let attempt = 0; existing && attempt < MAX_DRAFT_STAGE_ATTEMPTS; attempt++) {
			let baseData = existing.data;
			if (existing.draftRevisionId) {
				const draft = await revisionRepo.findById(existing.draftRevisionId);
				if (draft) baseData = draft.data;
			}

			const mergedData = keepKnownFields({ ...baseData, ...incoming }, fieldSlugs);
			if (stagedSlug !== undefined) mergedData._slug = stagedSlug;
			await this.keepStartingRevision(revisionRepo, type, existing);
			const revision = await revisionRepo.create({
				collection: type,
				entryId: id,
				data: mergedData,
				liveData: existing.data,
				...(input.revisionAuthorId ? { authorId: input.revisionAuthorId } : {}),
			});

			let staged: boolean;
			try {
				staged = await this.replaceDraftRevisionForUpdate(type, id, revision.id, existing, input);
			} catch (error) {
				await this.deleteUnstagedRevision(revisionRepo, type, id, revision.id);
				throw error;
			}

			if (staged) {
				const updated = await this.findById(type, id);
				if (!updated) throw new Error("Content not found");
				const draftData: Record<string, unknown> = {};
				for (const [key, value] of Object.entries(mergedData)) {
					if (!key.startsWith("_")) draftData[key] = value;
				}
				return { ...updated, data: { ...updated.data, ...draftData } };
			}

			await this.deleteUnstagedRevision(revisionRepo, type, id, revision.id);
			existing = await this.findById(type, id);
		}

		if (!existing) throw new Error("Content not found");
		throw new ContentMutationConflictError();
	}

	/**
	 * Keep an entry's starting content as a revision before any other revision of it is written.
	 * Until then only the columns hold it, and publishing a later draft overwrites them. A save
	 * writes it ahead of its own draft, and publishing an entry with no live or draft revision
	 * publishes it. Neither removes it, so a save that finds any revision already there can skip
	 * writing it. Returns its id while it is the entry's newest revision and holds the stored
	 * content, otherwise null.
	 */
	async keepStartingRevision(
		revisionRepo: RevisionRepository,
		type: string,
		existing: ContentItem,
		extraData?: () => Promise<Record<string, unknown>>,
	): Promise<string | null> {
		if (existing.draftRevisionId || existing.liveRevisionId) return null;
		const id = startingRevisionId(type, existing.id, existing.createdAt);
		const latest = await revisionRepo.findLatest(type, existing.id);
		if (latest) {
			const holdsStoredContent =
				latest.id === id &&
				Object.entries(existing.data).every(([key, value]) =>
					sameStoredValue(latest.data[key], value),
				);
			return holdsStoredContent ? id : null;
		}
		await revisionRepo.createIfMissing({
			id,
			collection: type,
			entryId: existing.id,
			data: { ...existing.data, ...(await extraData?.()) },
			liveData: existing.data,
			authorId: existing.authorId ?? undefined,
		});
		return id;
	}

	private async deleteUnstagedRevision(
		revisionRepo: RevisionRepository,
		type: string,
		id: string,
		revisionId: string,
	): Promise<void> {
		try {
			await revisionRepo.deleteIfUnreferenced(type, id, revisionId);
		} catch (error) {
			console.error(`[content] Failed to clean up unstaged revision ${revisionId}:`, error);
		}
	}

	private async replaceDraftRevisionForUpdate(
		type: string,
		id: string,
		revisionId: string,
		expected: ContentItem,
		input: UpdateContentInput,
	): Promise<boolean> {
		const tableName = getTableName(type);
		const assignments = [sql`draft_revision_id = ${revisionId}`];
		let liveMetadataChanged = false;

		if (input.status !== undefined) {
			assignments.push(sql`status = ${input.status}`);
			liveMetadataChanged = true;
		}
		if (input.slug === null) {
			assignments.push(sql`slug = NULL`);
			liveMetadataChanged = true;
		}
		if (input.publishedAt !== undefined) {
			const publishedAt =
				input.publishedAt === null
					? null
					: await this.datetimes.normalizeValue(type, input.publishedAt);
			assignments.push(sql`published_at = ${publishedAt}`);
			liveMetadataChanged = true;
		}
		if (input.scheduledAt !== undefined) {
			const scheduledAt =
				input.scheduledAt === null
					? null
					: await this.datetimes.normalizeValue(type, input.scheduledAt);
			assignments.push(sql`scheduled_at = ${scheduledAt}`);
			liveMetadataChanged = true;
		}
		if (input.authorId !== undefined) {
			assignments.push(sql`author_id = ${input.authorId}`);
			liveMetadataChanged = true;
		}
		if (input.primaryBylineId !== undefined) {
			assignments.push(sql`primary_byline_id = ${input.primaryBylineId}`);
			liveMetadataChanged = true;
		}
		if (liveMetadataChanged) assignments.push(sql`updated_at = ${new Date().toISOString()}`);
		assignments.push(sql`version = version + 1`);

		const result = await sql`
			UPDATE ${sql.ref(tableName)}
			SET ${sql.join(assignments, sql`, `)}
			WHERE id = ${id}
			AND deleted_at IS NULL
			AND version = ${expected.version}
			AND ${nullableColumnMatch("live_revision_id", expected.liveRevisionId)}
			AND ${nullableColumnMatch("draft_revision_id", expected.draftRevisionId)}
			AND EXISTS (
				SELECT 1 FROM revisions
				WHERE revisions.id = ${revisionId}
				AND revisions.collection = ${type}
				AND revisions.entry_id = ${id}
			)
		`.execute(this.db);

		const changed = (result.numAffectedRows ?? 0n) > 0n;
		if (changed && liveMetadataChanged) invalidateCollectionCache(type);
		if (changed) notifyRoom({ collection: type, id }, outsideValuesWritten(input));
		return changed;
	}

	/**
	 * Copy non-translatable field values to every other entry in the
	 * translation group, trashed entries included.
	 *
	 * Only the fields present in `data` are copied. With `previous`, `data` is
	 * the entry's complete new state and only the fields whose value differs
	 * from `previous` are copied, an absent field as null. An entry that already
	 * holds every copied value is left untouched, so its `updated_at` does not
	 * move.
	 *
	 * On collections with revisions a changed entry also gets a new live
	 * revision, because republishing and unpublishing read that revision rather
	 * than the columns. A pending draft takes a value only where it still holds
	 * the entry's previous value, so an unpublished edit to the field survives.
	 */
	async syncNonTranslatableFields(
		type: string,
		sourceId: string,
		translationGroup: string,
		data: Record<string, unknown>,
		options: { previous?: Record<string, unknown> } = {},
	): Promise<void> {
		const tableName = getTableName(type);
		const collectionRows = await this.db
			.selectFrom("_emdash_collections as collection")
			.leftJoin("_emdash_fields as field", (join) =>
				join.onRef("field.collection_id", "=", "collection.id").on("field.translatable", "=", 0),
			)
			.select(["collection.supports", "field.slug as fieldSlug"])
			.where("collection.slug", "=", type)
			.execute();

		const { previous } = options;
		const values: Record<string, unknown> = {};
		for (const { fieldSlug } of collectionRows) {
			if (!fieldSlug) continue;
			if (previous) {
				if (!sameStoredValue(previous[fieldSlug], data[fieldSlug])) {
					values[fieldSlug] = data[fieldSlug] ?? null;
				}
			} else if (fieldSlug in data) {
				values[fieldSlug] = data[fieldSlug];
			}
		}
		if (Object.keys(values).length === 0) return;
		const normalizedValues = await this.datetimes.normalizeData(type, values);

		const supportsRaw = collectionRows[0]?.supports;
		const supports: unknown = supportsRaw ? JSON.parse(supportsRaw) : [];
		const usesRevisions = Array.isArray(supports) && supports.includes("revisions");

		const siblings = await sql<Record<string, unknown>>`
			SELECT * FROM ${sql.ref(tableName)}
			WHERE translation_group = ${translationGroup}
			AND id != ${sourceId}
		`.execute(this.db);

		let changed = false;
		for (const row of siblings.rows) {
			if (
				await this.syncSiblingValues(type, this.mapRow(type, row), normalizedValues, usesRevisions)
			) {
				changed = true;
			}
		}
		if (changed) invalidateCollectionCache(type);
	}

	private async syncSiblingValues(
		type: string,
		initial: ContentItem,
		values: Record<string, unknown>,
		usesRevisions: boolean,
	): Promise<boolean> {
		const tableName = getTableName(type);
		const revisionRepo = new RevisionRepository(this.db, this.datetimeContexts);
		let sibling: ContentItem | null = initial;

		for (let attempt = 0; sibling && attempt < MAX_DRAFT_STAGE_ATTEMPTS; attempt++) {
			const current: ContentItem = sibling;
			const changed: Record<string, unknown> = {};
			for (const [field, value] of Object.entries(values)) {
				if (!sameStoredValue(current.data[field], value)) changed[field] = value;
			}
			if (Object.keys(changed).length === 0) return false;

			const assignments: ReturnType<typeof sql>[] = [];
			for (const [field, value] of Object.entries(changed)) {
				validateIdentifier(field, "content field name");
				assignments.push(sql`${sql.ref(field)} = ${serializeValue(value)}`);
			}

			const createdRevisionIds: string[] = [];
			const cleanUp = async () => {
				for (const revisionId of createdRevisionIds) {
					await this.deleteUnstagedRevision(revisionRepo, type, current.id, revisionId);
				}
			};

			let synced: boolean;
			try {
				const live =
					usesRevisions && current.liveRevisionId
						? await revisionRepo.findById(current.liveRevisionId)
						: null;
				if (live) {
					const revision = await revisionRepo.create({
						collection: type,
						entryId: current.id,
						data: { ...live.data, ...changed },
						liveData: current.data,
					});
					createdRevisionIds.push(revision.id);
					assignments.push(sql`live_revision_id = ${revision.id}`);
				}

				const draft =
					usesRevisions && current.draftRevisionId
						? await revisionRepo.findById(current.draftRevisionId)
						: null;
				const carried: Record<string, unknown> = {};
				for (const [field, value] of Object.entries(changed)) {
					if (draft && sameStoredValue(draft.data[field], current.data[field])) {
						carried[field] = value;
					}
				}
				if (draft && Object.keys(carried).length > 0) {
					const revision = await revisionRepo.create({
						collection: type,
						entryId: current.id,
						data: { ...draft.data, ...carried },
						liveData: current.data,
					});
					createdRevisionIds.push(revision.id);
					assignments.push(sql`draft_revision_id = ${revision.id}`);
				}

				assignments.push(sql`updated_at = ${new Date().toISOString()}`, sql`version = version + 1`);
				const result = await sql`
					UPDATE ${sql.ref(tableName)}
					SET ${sql.join(assignments, sql`, `)}
					WHERE id = ${current.id}
					AND version = ${current.version}
					AND ${nullableColumnMatch("live_revision_id", current.liveRevisionId)}
					AND ${nullableColumnMatch("draft_revision_id", current.draftRevisionId)}
				`.execute(this.db);
				synced = (result.numAffectedRows ?? 0n) > 0n;
			} catch (error) {
				await cleanUp();
				throw error;
			}

			if (synced) {
				notifyRoom({ collection: type, id: current.id });
				return true;
			}
			await cleanUp();
			sibling = await this.findByIdIncludingTrashed(type, current.id);
		}

		if (!sibling) return false;
		throw new ContentMutationConflictError();
	}

	/**
	 * Delete content (soft delete - moves to trash)
	 */
	async delete(type: string, id: string): Promise<boolean> {
		const tableName = getTableName(type);
		const now = new Date().toISOString();

		const result = await sql`
			UPDATE ${sql.ref(tableName)}
			SET deleted_at = ${now}
			WHERE id = ${id}
			AND deleted_at IS NULL
		`.execute(this.db);

		const changed = (result.numAffectedRows ?? 0n) > 0n;
		if (changed) {
			invalidateCollectionCache(type);
			notifyRoom({ collection: type, id });
		}
		return changed;
	}

	/**
	 * Restore content from trash
	 *
	 * The entry comes back as a draft with no schedule. The live version is not
	 * copied into a draft revision: collections without revisions save to the
	 * columns, and a draft revision would hide those saves.
	 */
	async restore(
		type: string,
		id: string,
		expectedRevision?: ContentRevisionPrecondition,
	): Promise<ContentItem | null> {
		const tableName = getTableName(type);
		const existing = await this.findByIdOrSlugIncludingTrashed(type, id);
		if (!existing) return null;
		assertRevisionPrecondition(existing, expectedRevision);
		const now = new Date().toISOString();

		const result = await sql<Record<string, unknown>>`
			UPDATE ${sql.ref(tableName)}
			SET deleted_at = NULL,
				live_revision_id = NULL,
				status = 'draft',
				scheduled_at = NULL,
				updated_at = ${now},
				version = ${existing.version + 1}
			WHERE id = ${existing.id}
			AND deleted_at IS NOT NULL
			AND version = ${existing.version}
			AND updated_at = ${existing.updatedAt}
			RETURNING *
		`.execute(this.db);

		const restored = result.rows[0];
		if (!restored) throw new ContentMutationConflictError("Content changed while restoring");

		invalidateCollectionCache(type);
		notifyRoom({ collection: type, id: existing.id });
		return this.mapRow(type, restored);
	}

	/**
	 * Permanently delete content (cannot be undone)
	 */
	/**
	 * Permanently delete a soft-deleted content row.
	 *
	 * Returns `true` only when a soft-deleted (trashed) row was removed.
	 * Returns `false` when no row exists OR when the row exists but is live —
	 * the caller is responsible for distinguishing these cases (typically via
	 * a follow-up `findByIdOrSlugIncludingTrashed` to surface NOT_FOUND vs
	 * NOT_TRASHED). The `AND deleted_at IS NOT NULL` clause is the safety net
	 * that prevents permanent delete from bypassing the trash workflow.
	 */
	async permanentDelete(type: string, id: string): Promise<boolean> {
		const tableName = getTableName(type);

		const result = await sql`
			DELETE FROM ${sql.ref(tableName)}
			WHERE id = ${id}
			AND deleted_at IS NOT NULL
		`.execute(this.db);

		const changed = (result.numAffectedRows ?? 0n) > 0n;
		if (changed) {
			invalidateCollectionCache(type);
			notifyRoom({ collection: type, id });
		}
		return changed;
	}

	/**
	 * Find trashed content items
	 */
	async findTrashed(
		type: string,
		options: Omit<FindManyOptions, "where"> & { where?: { locale?: string } } = {},
	): Promise<FindManyResult<ContentItem & { deletedAt: string }>> {
		const tableName = getTableName(type);
		const limit = Math.max(1, Math.min(options.limit || 50, 100));
		assertPageOffset(options.offset, options.cursor);

		// Determine ordering - default to most recently deleted
		const orderField = options.orderBy?.field || "deletedAt";
		const orderDirection = options.orderBy?.direction || "desc";
		const dbField = this.mapOrderField(orderField);

		const safeOrderDirection = orderDirection.toLowerCase() === "asc" ? "ASC" : "DESC";

		let query = this.db
			.selectFrom(tableName as keyof Database)
			.selectAll()
			.where("deleted_at" as never, "is not", null);

		if (options.where?.locale) {
			query = query.where(localeMatches("locale", options.where.locale));
		}

		// Handle cursor pagination — decodeCursor throws on invalid input.
		if (options.cursor) {
			const { orderValue, id: cursorId } = decodeCursor(options.cursor);

			if (safeOrderDirection === "DESC") {
				query = query.where((eb) =>
					eb.or([
						eb(dbField as any, "<", orderValue),
						eb.and([eb(dbField as any, "=", orderValue), eb("id", "<", cursorId)]),
					]),
				);
			} else {
				query = query.where((eb) =>
					eb.or([
						eb(dbField as any, ">", orderValue),
						eb.and([eb(dbField as any, "=", orderValue), eb("id", ">", cursorId)]),
					]),
				);
			}
		}

		query = query
			.orderBy(dbField as any, safeOrderDirection === "ASC" ? "asc" : "desc")
			.orderBy("id", safeOrderDirection === "ASC" ? "asc" : "desc");
		query =
			options.offset === undefined
				? query.limit(limit + 1)
				: query.limit(limit).offset(options.offset);

		const rows = await query.execute();
		const hasMore = rows.length > limit;
		const items = rows.slice(0, limit);

		const mappedResult: FindManyResult<ContentItem & { deletedAt: string }> = {
			items: items.map((row) => {
				const record = row as Record<string, unknown>;
				return {
					...this.mapRow(type, record),
					deletedAt: typeof record.deleted_at === "string" ? record.deleted_at : "",
				};
			}),
		};

		if (hasMore && items.length > 0) {
			const lastRow = items.at(-1) as Record<string, unknown>;
			const lastOrderValue = lastRow[dbField];
			const orderStr =
				typeof lastOrderValue === "string" || typeof lastOrderValue === "number"
					? String(lastOrderValue)
					: "";
			mappedResult.nextCursor = encodeCursor(orderStr, String(lastRow.id));
		}

		return mappedResult;
	}

	/**
	 * Count trashed content items
	 */
	async countTrashed(type: string, options: { locale?: string } = {}): Promise<number> {
		const tableName = getTableName(type);

		let query = this.db
			.selectFrom(tableName as keyof Database)
			.select((eb) => eb.fn.count("id").as("count"))
			.where("deleted_at" as never, "is not", null);

		if (options.locale) {
			query = query.where(localeMatches("locale", options.locale));
		}

		const result = await query.executeTakeFirst();

		return Number(result?.count || 0);
	}

	/**
	 * Apply the optional `q` filter.
	 *
	 * When the handler sets `useFts` (collection has a healthy FTS5 index
	 * covering the display columns; SQLite only), the filter is served from
	 * the index: a token-prefix MATCH against `_emdash_fts_<slug>` OR'd with
	 * an index-served `slug GLOB 'term*'` prefix (the slug is not in the FTS
	 * index). Patterns exceeding D1's 50-byte limit use a literal slug prefix
	 * comparison instead. Short patterns keep both sides index-backed, avoiding
	 * a full-table scan. The trade-off is search semantics: token-prefix
	 * matching instead of arbitrary substring.
	 *
	 * Fallback (Postgres, search disabled, or no usable terms): literal case-
	 * insensitive substring matching across the handler-resolved `searchColumns`
	 * (OR'd). `lower()` is applied on both sides for SQLite/Postgres parity.
	 */
	private applySearchFilter<QB extends { where: (cb: (eb: any) => unknown) => QB }>(
		query: QB,
		where: { q?: string; searchColumns?: string[]; useFts?: boolean } | undefined,
		type: string,
	): QB {
		const term = where?.q?.trim();
		const columns = where?.searchColumns;
		if (!term || !columns || columns.length === 0) return query;

		if (where.useFts) {
			const match = buildFtsPrefixMatch(term);
			if (match) {
				validateIdentifier(type, "collection slug");
				const ftsTable = `_emdash_fts_${type}`;
				const slugPrefix = term.toLowerCase();
				const slugPattern = buildSlugGlobPrefix(term);
				const slugFilter =
					new TextEncoder().encode(slugPattern).byteLength <= D1_PATTERN_MAX_BYTES
						? sql<boolean>`slug GLOB ${slugPattern}`
						: sql<boolean>`substr(slug, 1, length(${slugPrefix})) = ${slugPrefix}`;
				return query.where((eb) =>
					eb.or([
						sql<boolean>`id IN (SELECT id FROM ${sql.ref(ftsTable)} WHERE ${sql.ref(ftsTable)} MATCH ${match})`,
						slugFilter,
					]),
				);
			}
			// No usable terms — fall through to substring matching.
		}

		return query.where((eb) =>
			eb.or(
				columns.map((col) => {
					validateIdentifier(col, "search column");
					return eb(
						textPosition(this.db, sql`lower(CAST(${sql.ref(col)} AS TEXT))`, sql`lower(${term})`),
						">",
						0,
					);
				}),
			),
		);
	}

	/**
	 * Apply the optional inclusive date-range filter. The field is mapped
	 * through `DATE_FILTER_COLUMNS` (a closed whitelist), and bounds compare
	 * lexicographically against the stored ISO 8601 timestamps. A `publishedAt`
	 * range naturally excludes never-published rows (their column is NULL).
	 */
	private applyDateFilter<QB extends { where: (cb: (eb: any) => unknown) => QB }>(
		query: QB,
		where?: { dateFilter?: { field: string; from?: string; to?: string } },
	): QB {
		const filter = where?.dateFilter;
		if (!filter) return query;
		const column = DATE_FILTER_COLUMNS[filter.field as ContentDateField];
		if (!column) {
			throw new EmDashValidationError(`Invalid date filter field: ${filter.field}`);
		}
		const { from, to } = filter;
		if (!from && !to) return query;

		let next = query;
		if (from) next = next.where((eb) => eb(column as any, ">=", from));
		if (to) next = next.where((eb) => eb(column as any, "<=", to));
		return next;
	}

	/**
	 * Apply the optional byline filter as a correlated (NOT) EXISTS against
	 * `_emdash_content_bylines`.
	 *
	 * Correlating from the content table preserves the outer sort index so
	 * `LIMIT` can short-circuit. `mode: "none"` tests the junction rather than
	 * `primary_byline_id` because the two are written in the same call but
	 * are not atomically consistent, so the junction is authoritative.
	 *
	 * Whether a credit *renders* is locale-scoped; whether one *exists* is
	 * not. Both are needed: the first decides what the filter matches, the
	 * second decides whether the author fallback applies at all.
	 */
	private applyBylineFilter<QB extends { where: (cb: (eb: any) => unknown) => QB }>(
		query: QB,
		where: { bylineFilter?: ContentBylineFilter } | undefined,
		type: string,
	): QB {
		const filter = where?.bylineFilter;
		if (!filter) return query;
		const tableName = getTableName(type);
		const idColumn = `${tableName}.id`;
		const authorColumn = `${tableName}.author_id`;
		const localeColumn = `${tableName}.locale`;

		// An explicit credit that actually renders — optionally within a given
		// set of translation groups. The junction stores a group, but a credit
		// resolves only where that group has a byline row at the locale the
		// list is scoped to, so this repeats the join `getContentBylinesMany`
		// makes. `locale` falls back to each entry's own when the list spans
		// locales.
		const creditRenders = (eb: any, bylineIds?: string[]) => {
			let sub = eb
				.selectFrom("_emdash_content_bylines as cb")
				.innerJoin("_emdash_bylines as b", "b.translation_group", "cb.byline_id")
				.select("cb.id")
				.where("cb.collection_slug", "=", type)
				.whereRef("cb.content_id", "=", idColumn);
			sub = filter.locale
				? sub.where(localeMatches("b.locale", filter.locale))
				: sub.where(
						sql<boolean>`${canonicalLocaleColumn("b.locale")} = ${canonicalLocaleColumn(localeColumn)}`,
					);
			if (bylineIds) sub = sub.where("cb.byline_id", "in", bylineIds);
			return eb.exists(sub);
		};

		// Whether the entry carries an explicit credit at all, at any locale.
		// Deliberately not locale-scoped: the author fallback is suppressed by
		// the presence of a junction row, even one that renders nothing here
		// (`hydrateBylinesMany` gates inference on `primaryBylineId`).
		const hasExplicitCredit = (eb: any) =>
			eb.exists(
				eb
					.selectFrom("_emdash_content_bylines as cb")
					.select("cb.id")
					.where("cb.collection_slug", "=", type)
					.whereRef("cb.content_id", "=", idColumn),
			);

		// The entry's author owns a byline row — optionally within a given set
		// of translation groups — at the locale the list is scoped to. Matching
		// the locale is what keeps the filter agreeing with the list: an
		// inferred credit renders only when the author's byline has a row at
		// that locale (`hydrateBylinesMany` -> `findByUserIds`), so a group
		// whose translation at the locale has no linked user resolves to no
		// credit. `locale` falls back to each entry's own when the list spans
		// locales.
		const authorHasByline = (eb: any, bylineIds?: string[]) => {
			let sub = eb
				.selectFrom("_emdash_bylines as b")
				.select("b.id")
				.whereRef("b.user_id", "=", authorColumn);
			sub = filter.locale
				? sub.where(localeMatches("b.locale", filter.locale))
				: sub.where(
						sql<boolean>`${canonicalLocaleColumn("b.locale")} = ${canonicalLocaleColumn(localeColumn)}`,
					);
			if (bylineIds) sub = sub.where("b.translation_group", "in", bylineIds);
			return eb.exists(sub);
		};

		if (filter.mode === "none") {
			return query.where((eb: any) => {
				const uncredited = eb.not(creditRenders(eb));
				// With inference on, "no byline" means none is rendered, so an
				// entry that falls through to an author byline is excluded too.
				return filter.includeInferred
					? eb.and([uncredited, eb.or([hasExplicitCredit(eb), eb.not(authorHasByline(eb))])])
					: uncredited;
			});
		}

		const bylineIds = filter.bylineIds ?? [];
		if (bylineIds.length === 0) {
			// A filter that resolved to no ids must match nothing rather than
			// silently degrade to "no filter" and return the whole collection.
			return query.where(() => sql<boolean>`1 = 0`);
		}

		return query.where((eb: any) => {
			if (!filter.includeInferred) return creditRenders(eb, bylineIds);
			// Inference applies only where no explicit credit exists, so an
			// entry credited to someone else never matches on its author.
			return eb.or([
				creditRenders(eb, bylineIds),
				eb.and([eb.not(hasExplicitCredit(eb)), authorHasByline(eb, bylineIds)]),
			]);
		});
	}

	/** The page query's shape without term filters, used to type the joined one. */
	private selectLiveRows(tableName: string) {
		return this.db
			.selectFrom(tableName as keyof Database)
			.selectAll()
			.where("deleted_at" as never, "is", null);
	}

	/**
	 * The translation groups of entries carrying every resolved term set, as a
	 * derived table for the page query to start from.
	 *
	 * Filtered with `IN` alone, the page query is free to walk its sort index
	 * and test every row, which reads the whole collection for a narrow term.
	 * Starting from the pivot instead (`CROSS JOIN` keeps SQLite from
	 * reordering) reads the terms' assignments and seeks each entry by
	 * `translation_group`.
	 *
	 * One taxonomy (OR within it) is a `DISTINCT` read of its terms' rows. With
	 * several, every picked term is bound in one JSON value as a `[set, group]`
	 * pair and an entry matches when its rows cover every set (AND across
	 * taxonomies). Either way it is one statement with two parameters, so it
	 * stays under D1's limits of five compound-SELECT terms and 100 bound
	 * parameters, which an `INTERSECT` per taxonomy did not. The grouped form
	 * reads about a fifth more rows than `DISTINCT` on D1, so it is kept for
	 * more than one taxonomy.
	 *
	 * The primary key is (collection, entry_id, taxonomy_id), so SQLite could
	 * answer `GROUP BY entry_id` by walking the collection's whole key range in
	 * order rather than looking up the picked terms by `taxonomy_id` and
	 * sorting the few rows found. A unary `+` keeps `collection` out of index
	 * selection without changing what it matches. SQLite only: Postgres has no
	 * unary `+` for text.
	 *
	 * The column is named `_term_entry` because the page query's field filters
	 * and ordering refer to content columns unqualified, and a field slug
	 * cannot start with an underscore.
	 */
	private termEntries(termGroups: string[][], type: string) {
		const entry = sql.ref("ct.entry_id");
		const term = sql.ref("ct.taxonomy_id");
		const collection = isPostgres(this.db)
			? sql.ref("ct.collection")
			: sql`+${sql.ref("ct.collection")}`;
		const [only] = termGroups;
		if (termGroups.length === 1 && only) {
			return sql<{ _term_entry: string }>`(SELECT DISTINCT ${entry} AS ${sql.ref("_term_entry")}
				FROM ${sql.table("content_taxonomies")} AS ${sql.ref("ct")}
				WHERE ${collection} = ${type}
					AND ${term} IN (${jsonTextValues(this.db, only)}))`;
		}
		const picked = JSON.stringify(
			termGroups.flatMap((groups, set) => Array.from(new Set(groups), (group) => [set, group])),
		);
		const sets = sql.lit(termGroups.length);
		if (isPostgres(this.db)) {
			return sql<{ _term_entry: string }>`(SELECT ${entry} AS ${sql.ref("_term_entry")}
				FROM jsonb_array_elements(${picked}::jsonb) AS ${sql.ref("picked")}
				CROSS JOIN ${sql.table("content_taxonomies")} AS ${sql.ref("ct")}
				WHERE ${collection} = ${type}
					AND ${term} = ${sql.ref("picked.value")} ->> 1
				GROUP BY ${entry}
				HAVING COUNT(DISTINCT ${sql.ref("picked.value")} ->> 0) = ${sets})`;
		}
		return sql<{ _term_entry: string }>`(SELECT ${entry} AS ${sql.ref("_term_entry")}
			FROM json_each(${picked}) AS ${sql.ref("picked")}
			CROSS JOIN ${sql.table("content_taxonomies")} AS ${sql.ref("ct")}
			WHERE ${collection} = ${type}
				AND ${term} = json_extract(${sql.ref("picked.value")}, '$[1]')
			GROUP BY ${entry}
			HAVING COUNT(DISTINCT json_extract(${sql.ref("picked.value")}, '$[0]')) = ${sets})`;
	}

	/**
	 * Resolve each taxonomy's term slugs to term translation groups, in one
	 * statement for every taxonomy, before the list query runs.
	 *
	 * `content_taxonomies.taxonomy_id` holds the term's `translation_group`, so
	 * the lookup does not restrict `taxonomies.locale`: a term offered from the
	 * default locale must still match an entry in a locale-scoped list.
	 *
	 * Returns one set per taxonomy, in key order. An empty set matches nothing.
	 */
	private async resolveTermFilters(
		where: FindManyOptions["where"],
	): Promise<string[][] | undefined> {
		const filters = where?.termFilters;
		if (!filters) return undefined;
		const visibleLocales = where.termFilterLocales;
		const entries = Object.entries(filters);
		if (entries.length === 0) return undefined;

		const lookups = entries.filter(([, slugs]) => slugs.length > 0);
		const groupsByTaxonomy = new Map<string, Set<string>>();
		if (lookups.length > 0) {
			const rows = await this.db
				.selectFrom("taxonomies")
				.select(["name", "translation_group"])
				.distinct()
				.where((eb) =>
					eb.or(
						lookups.map(([taxonomy, slugs]) =>
							eb.and([
								eb("name", "=", taxonomy),
								sql<boolean>`${sql.ref("slug")} IN (${jsonTextValues(this.db, slugs)})`,
							]),
						),
					),
				)
				.$if(visibleLocales !== undefined, (qb) =>
					qb.where("translation_group", "in", (eb) =>
						eb
							.selectFrom("taxonomies as visible")
							.select("visible.translation_group")
							.where("visible.locale", "in", visibleLocales ?? []),
					),
				)
				.execute();
			for (const row of rows) {
				if (!row.translation_group) continue;
				let groups = groupsByTaxonomy.get(row.name);
				if (!groups) {
					groups = new Set();
					groupsByTaxonomy.set(row.name, groups);
				}
				groups.add(row.translation_group);
			}
		}
		return entries.map(([taxonomy]) => [...(groupsByTaxonomy.get(taxonomy) ?? [])]);
	}

	/**
	 * Restrict to entries carrying resolved taxonomy terms: OR within a set, AND
	 * across sets.
	 *
	 * `content_taxonomies.entry_id` stores the entry's `translation_group`, not
	 * its id, unlike the byline junction, which stores the row id. Getting that
	 * wrong matches nothing rather than erroring.
	 *
	 * An uncorrelated `IN` over `termEntries` rather than an `EXISTS` per
	 * content row, so the planner can seek the content table's
	 * `translation_group` index from the terms' assignments instead of checking
	 * every row of the collection.
	 */
	private applyTermFilters<QB extends { where: (expression: RawBuilder<boolean>) => QB }>(
		query: QB,
		termGroups: string[][] | undefined,
		type: string,
	): QB {
		if (!termGroups) return query;
		if (termGroups.some((groups) => groups.length === 0)) return query.where(sql<boolean>`1 = 0`);
		const groupColumn = sql.ref(`${getTableName(type)}.translation_group`);
		return query.where(sql<boolean>`${groupColumn} IN ${this.termEntries(termGroups, type)}`);
	}

	/**
	 * Count content items
	 */
	async count(type: string, where?: FindManyOptions["where"]): Promise<number> {
		const resolvedFieldFilters = await this.resolveFieldFilters(type, where?.fieldFilters);
		const termGroups = await this.resolveTermFilters(where);
		if (termGroups?.some((groups) => groups.length === 0)) return 0;
		return this.countWithResolvedFilters(type, where, resolvedFieldFilters, termGroups);
	}

	private async countWithResolvedFilters(
		type: string,
		where: FindManyOptions["where"] | undefined,
		resolvedFieldFilters: ResolvedFieldFilter[],
		termGroups: string[][] | undefined,
	): Promise<number> {
		const tableName = getTableName(type);

		let query = this.db
			.selectFrom(tableName as keyof Database)
			.select((eb) => eb.fn.count("id").as("count"))
			.where("deleted_at" as never, "is", null);

		if (where?.status) {
			query = query.where("status", "=", where.status);
		}

		if (where?.authorId) {
			query = query.where("author_id", "=", where.authorId);
		}

		if (where?.locale) {
			query = query.where(localeMatches("locale", where.locale));
		}

		query = this.applySearchFilter(query, where, type);
		query = this.applyDateFilter(query, where);
		query = this.applyBylineFilter(query, where, type);
		query = this.applyTermFilters(query, termGroups, type);
		query = this.applyFieldFilters(query, resolvedFieldFilters);

		const result = await query.executeTakeFirst();
		return Number(result?.count || 0);
	}

	/**
	 * Distinct, non-null `author_id` values across the collection's live
	 * (non-trashed) content. Used to populate the admin author filter with
	 * only the users who have actually authored entries, rather than the
	 * full user directory (which requires admin privileges to read).
	 */
	async findDistinctAuthorIds(type: string): Promise<string[]> {
		const tableName = getTableName(type);

		const rows = await this.db
			.selectFrom(tableName as keyof Database)
			.select("author_id")
			.distinct()
			.where("deleted_at" as never, "is", null)
			.where("author_id" as never, "is not", null)
			.execute();

		return rows.map((row) => row.author_id).filter((id): id is string => id !== null);
	}

	// get overall statistics for a content type in a single query
	async getStats(
		type: string,
		now = new Date(),
	): Promise<{
		total: number;
		published: number;
		draft: number;
		scheduled: number;
		overdueScheduled: number;
	}> {
		const tableName = getTableName(type);
		const nowIso = now.toISOString();

		// Keep the status aggregate covered by (deleted_at, status). Reading IDs or
		// scheduled_at here forces a content-row lookup for every live entry on D1.
		// Schedule counts use the smaller partial (deleted_at, scheduled_at) index.
		const schedules = this.db
			.selectFrom(tableName as keyof Database)
			.select((eb) => eb.fn.countAll().as("count"))
			.where("deleted_at" as never, "is", null)
			.where("scheduled_at" as never, "is not", null);

		const result = await this.db
			.selectFrom(tableName as keyof Database)
			.select((eb) => [
				eb.fn.countAll().as("total"),
				eb.fn.sum(eb.case().when("status", "=", "published").then(1).else(0).end()).as("published"),
				eb.fn.sum(eb.case().when("status", "=", "draft").then(1).else(0).end()).as("draft"),
				schedules.as("scheduled"),
				schedules.where("scheduled_at" as never, "<=", nowIso as never).as("overdue_scheduled"),
			])
			.where("deleted_at" as never, "is", null)
			.executeTakeFirst();

		return {
			total: Number(result?.total || 0),
			published: Number(result?.published || 0),
			draft: Number(result?.draft || 0),
			scheduled: Number(result?.scheduled || 0),
			overdueScheduled: Number(result?.overdue_scheduled || 0),
		};
	}

	/**
	 * Schedule content for future publishing
	 *
	 * Sets status to 'scheduled' and stores the scheduled publish time.
	 * The content will be auto-published when the scheduled time is reached.
	 */
	async schedule(
		type: string,
		id: string,
		scheduledAt: string,
		currentTime: Date = new Date(),
		expectedRevision?: ContentRevisionPrecondition,
	): Promise<ContentItem> {
		const tableName = getTableName(type);
		const now = currentTime.toISOString();

		const normalizedScheduledAt = await this.datetimes.normalizeValue(type, scheduledAt);
		const scheduledDate = new Date(normalizedScheduledAt);
		if (scheduledDate <= currentTime) {
			throw new EmDashValidationError("Scheduled date must be in the future");
		}

		const existing = await this.findById(type, id);
		if (!existing) {
			throw new EmDashValidationError("Content item not found");
		}
		assertRevisionPrecondition(existing, expectedRevision);

		// Published posts keep their status — the schedule applies to the
		// pending draft, not the currently-live revision. Unpublished posts
		// transition to 'scheduled' so they aren't visible before the time.
		const newStatus = existing.status === "published" ? "published" : "scheduled";

		const result = await sql`
			UPDATE ${sql.ref(tableName)}
			SET status = ${newStatus},
				scheduled_at = ${normalizedScheduledAt},
				updated_at = ${now}
			WHERE id = ${id}
			AND deleted_at IS NULL
			AND version = ${existing.version}
			AND updated_at = ${existing.updatedAt}
			AND status = ${existing.status}
			AND ${nullableColumnMatch("scheduled_at", existing.scheduledAt)}
		`.execute(this.db);
		if ((result.numAffectedRows ?? 0n) === 0n) {
			throw new ContentMutationConflictError("Content changed while scheduling");
		}

		invalidateCollectionCache(type);
		notifyRoom({ collection: type, id });

		const updated = await this.findById(type, id);
		if (!updated) {
			throw new Error("Content not found");
		}

		return updated;
	}

	/**
	 * Unschedule content
	 *
	 * Clears the scheduled time. Published posts stay published;
	 * draft/scheduled posts revert to 'draft'.
	 */
	async unschedule(
		type: string,
		id: string,
		expectedRevision?: ContentRevisionPrecondition,
	): Promise<ContentItem> {
		const tableName = getTableName(type);
		const now = new Date().toISOString();

		const existing = await this.findById(type, id);
		if (!existing) {
			throw new EmDashValidationError("Content item not found");
		}
		assertRevisionPrecondition(existing, expectedRevision);

		// Published posts keep their status — just clear the pending schedule.
		// Draft/scheduled posts revert to 'draft'.
		const newStatus = existing.status === "published" ? "published" : "draft";

		const result = await sql`
			UPDATE ${sql.ref(tableName)}
			SET status = ${newStatus},
				scheduled_at = NULL,
				updated_at = ${now}
			WHERE id = ${id}
			AND scheduled_at IS NOT NULL
			AND deleted_at IS NULL
			AND version = ${existing.version}
			AND updated_at = ${existing.updatedAt}
			AND status = ${existing.status}
			AND ${nullableColumnMatch("scheduled_at", existing.scheduledAt)}
		`.execute(this.db);
		if (existing.scheduledAt !== null && (result.numAffectedRows ?? 0n) === 0n) {
			throw new ContentMutationConflictError("Content changed while unscheduling");
		}

		invalidateCollectionCache(type);
		if ((result.numAffectedRows ?? 0n) > 0n) notifyRoom({ collection: type, id });

		const updated = await this.findById(type, id);
		if (!updated) {
			throw new Error("Content not found");
		}

		return updated;
	}

	/**
	 * Find content that is ready to be published
	 *
	 * Returns all content where scheduled_at <= now, regardless of status.
	 * This covers both draft-scheduled posts (status='scheduled') and
	 * published posts with scheduled draft changes (status='published').
	 *
	 * `limit` (optional) caps how many due rows are returned, oldest-due first.
	 * The scheduled-publishing sweep passes a limit so a large backlog can't
	 * fan out unbounded publish/webhook work in a single tick (and blow a Worker
	 * invocation's CPU/subrequest budget); the remainder drains on later ticks.
	 */
	async findReadyToPublish(
		type: string,
		limit?: number,
		currentTime: Date = new Date(),
		after?: { scheduledAt: string; id: string },
	): Promise<ContentItem[]> {
		const tableName = getTableName(type);
		const now = currentTime.toISOString();

		// Embed an empty fragment when unbounded so callers that want every due
		// row (manual flows, tests) keep the original behaviour.
		const limitClause =
			typeof limit === "number" && Number.isInteger(limit) && limit > 0
				? sql`LIMIT ${limit}`
				: sql``;
		const afterClause = after
			? sql`AND (scheduled_at > ${after.scheduledAt} OR (scheduled_at = ${after.scheduledAt} AND id > ${after.id}))`
			: sql``;

		const result = await sql<Record<string, unknown>>`
			SELECT * FROM ${sql.ref(tableName)}
			WHERE ${readyToPublishCondition(now)}
			${afterClause}
			ORDER BY scheduled_at ASC, id ASC
			${limitClause}
		`.execute(this.db);

		return result.rows.map((row) => this.mapRow(type, row));
	}

	async findTranslationIds(type: string, translationGroup: string): Promise<string[]> {
		const tableName = getTableName(type);
		const result = await sql<{ id: string }>`
			SELECT id FROM ${sql.ref(tableName)}
			WHERE translation_group = ${translationGroup}
			AND deleted_at IS NULL
		`.execute(this.db);
		return result.rows.map((row) => row.id);
	}

	async findTranslationIdsForGroups(
		type: string,
		translationGroups: string[],
	): Promise<Map<string, string[]>> {
		const ids = new Map<string, string[]>();
		if (translationGroups.length === 0) return ids;
		const tableName = getTableName(type);
		for (const batch of chunks([...new Set(translationGroups)], SQL_BATCH_SIZE)) {
			const result = await sql<{ id: string; translation_group: string }>`
				SELECT id, translation_group FROM ${sql.ref(tableName)}
				WHERE translation_group IN (${sql.join(batch)}) AND deleted_at IS NULL
			`.execute(this.db);
			for (const row of result.rows) {
				const group = ids.get(row.translation_group) ?? [];
				group.push(row.id);
				ids.set(row.translation_group, group);
			}
		}
		return ids;
	}

	/**
	 * Find all translations in a translation group
	 */
	async findTranslations(type: string, translationGroup: string): Promise<ContentItem[]> {
		const tableName = getTableName(type);

		const result = await sql<Record<string, unknown>>`
			SELECT * FROM ${sql.ref(tableName)}
			WHERE translation_group = ${translationGroup}
			AND deleted_at IS NULL
			ORDER BY locale ASC
		`.execute(this.db);

		return result.rows.map((row) => this.mapRow(type, row));
	}

	/**
	 * Whether any row still shares `translationGroup`, trashed rows included.
	 * Group-keyed satellite data (term assignments, reference edges) is owned by
	 * the group, not by a single locale row, so a purge may only cascade to it
	 * once nothing is left to own it — and a trashed sibling is still restorable.
	 */
	async hasTranslationsIncludingTrashed(
		type: string,
		translationGroup: string,
		options: { excludeId?: string } = {},
	): Promise<boolean> {
		const tableName = getTableName(type);
		// Asked before a row is deleted, "does anything else hold this group?"
		// has to leave that row out of the answer.
		const exclusion = options.excludeId ? sql`AND id != ${options.excludeId}` : sql``;

		const result = await sql<Record<string, unknown>>`
			SELECT id FROM ${sql.ref(tableName)}
			WHERE translation_group = ${translationGroup}
			${exclusion}
			LIMIT 1
		`.execute(this.db);

		return result.rows.length > 0;
	}

	/**
	 * Batch variant of {@link findTranslations}: every (non-deleted) locale
	 * variant for any of `translationGroups`, in one `WHERE translation_group IN
	 * (...)` query chunked at `SQL_BATCH_SIZE` for D1's bind-parameter limit.
	 * Lets callers resolve many edge groups without an N+1 per group. The caller
	 * groups the flat result by `translationGroup` itself.
	 *
	 * `translation_group` leads the sort so the ordering follows
	 * `idx_{table}_del_tg_locale` past its `deleted_at` equality; callers group by
	 * `translationGroup`, so the per-group locale order they rely on is preserved.
	 *
	 * `publishedOnly` restricts the result to `status = 'published'` — reference
	 * reads pass this for callers without `content:read_drafts` so draft/scheduled
	 * entries never leak through an edge traversal.
	 *
	 * A reference edge stores only a collection slug (no SQL FK), so the table may
	 * have been dropped since the edge was written. That is a tolerated dangling
	 * state, not an error: a missing table resolves to no rows, mirroring how the
	 * content read handlers treat `isMissingTableError`.
	 */
	async findTranslationsForGroups(
		type: string,
		translationGroups: string[],
		options: { publishedOnly?: boolean } = {},
	): Promise<ContentItem[]> {
		if (translationGroups.length === 0) return [];
		const tableName = getTableName(type);
		const publishedFilter = options.publishedOnly ? sql`AND status = 'published'` : sql``;

		const items: ContentItem[] = [];
		try {
			for (const chunk of chunks(translationGroups, SQL_BATCH_SIZE)) {
				const result = await sql<Record<string, unknown>>`
					SELECT * FROM ${sql.ref(tableName)}
					WHERE translation_group IN (${sql.join(chunk)})
					AND deleted_at IS NULL
					${publishedFilter}
					ORDER BY translation_group ASC, locale ASC
				`.execute(this.db);
				for (const row of result.rows) items.push(this.mapRow(type, row));
			}
		} catch (error) {
			if (isMissingTableError(error)) return [];
			throw error;
		}
		return items;
	}

	/**
	 * Batch variant of {@link findByIdOrSlug}: resolve many identifiers (each an
	 * id OR a slug) within `type` in a constant number of queries — one `WHERE id
	 * IN (...)` and one `WHERE slug IN (...)`, each chunked at `SQL_BATCH_SIZE`.
	 * Returns a map from the input identifier to its resolved item; identifiers
	 * that match nothing are absent. Used on write paths that accept a list of
	 * references, so a single request doesn't fan out to an N+1 of point lookups.
	 *
	 * Resolution mirrors {@link findByIdOrSlug}: a ULID-shaped identifier prefers
	 * the id match and falls back to slug; anything else prefers the slug match
	 * and falls back to id. Slug matches collapse to one variant the same way
	 * {@link findBySlug} does without a locale.
	 */
	async findManyByIdOrSlug(type: string, identifiers: string[]): Promise<Map<string, ContentItem>> {
		const resolved = new Map<string, ContentItem>();
		const unique = [...new Set(identifiers)];
		if (unique.length === 0) return resolved;

		const tableName = getTableName(type);
		const byId = new Map<string, ContentItem>();
		const bySlug = new Map<string, ContentItem>();

		try {
			for (const chunk of chunks(unique, SQL_BATCH_SIZE)) {
				const idRows = await sql<Record<string, unknown>>`
					SELECT * FROM ${sql.ref(tableName)}
					WHERE id IN (${sql.join(chunk)})
					AND deleted_at IS NULL
				`.execute(this.db);
				for (const row of idRows.rows) {
					const item = this.mapRow(type, row);
					byId.set(item.id, item);
				}

				const slugRows = await sql<Record<string, unknown>>`
					SELECT * FROM ${sql.ref(tableName)}
					WHERE slug IN (${sql.join(chunk)})
					AND deleted_at IS NULL
					ORDER BY ${defaultLocaleFirst("locale")}, locale ASC, id ASC
				`.execute(this.db);
				for (const row of slugRows.rows) {
					const item = this.mapRow(type, row);
					// First write wins, matching findBySlug without a locale.
					if (item.slug != null && !bySlug.has(item.slug)) bySlug.set(item.slug, item);
				}
			}
		} catch (error) {
			// A collection dropped after a relation was created leaves the relation
			// pointing at a missing table. Treat it like an empty collection (no
			// matches) so callers surface a structured NOT_FOUND, not a 500 —
			// mirroring findTranslationsForGroups.
			if (isMissingTableError(error)) return resolved;
			throw error;
		}

		for (const identifier of unique) {
			const looksLikeUlid = ULID_PATTERN.test(identifier);
			const item = looksLikeUlid
				? (byId.get(identifier) ?? bySlug.get(identifier))
				: (bySlug.get(identifier) ?? byId.get(identifier));
			if (item) resolved.set(identifier, item);
		}
		return resolved;
	}

	/**
	 * Publish the current draft
	 *
	 * Promotes draft_revision_id to live_revision_id and clears draft pointer.
	 * Syncs the draft revision's data into the content table columns so the
	 * content table always reflects the published version.
	 * If no draft revision exists, creates one from current data and publishes it.
	 * When `promoteRevision` is false, publishes the current content-table data
	 * by changing lifecycle metadata only.
	 *
	 * `publishedAt` (optional) overrides the publication timestamp. If omitted,
	 * the existing `published_at` is preserved (idempotent re-publish keeps the
	 * original date) and falls back to the current time on first publish. Pass
	 * an explicit value to backdate a publish (e.g. when migrating content from
	 * another CMS).
	 *
	 * `requireDue` gates the final update on the row still being due.
	 * `expectedScheduledAt` additionally fences changes made after a sweep
	 * selected the row but before publication preparation began.
	 */
	async publish(
		type: string,
		id: string,
		publishedAt?: string,
		requireDue = false,
		expectedScheduledAt?: string,
		promoteRevision = true,
		requireSlug = true,
		expectedRevision?: ContentRevisionPrecondition,
		currentTime: Date = new Date(),
	): Promise<ContentItem> {
		const tableName = getTableName(type);
		const now = currentTime.toISOString();

		const existing = await this.findById(type, id);
		if (!existing) {
			throw new EmDashValidationError("Content item not found");
		}
		assertRevisionPrecondition(existing, expectedRevision);
		const requestedPublishedAt = publishedAt
			? await this.datetimes.normalizeValue(type, publishedAt)
			: undefined;
		const currentPublishedAt = existing.publishedAt
			? await this.datetimes.normalizeValue(type, existing.publishedAt)
			: null;
		if (
			requireDue &&
			expectedScheduledAt !== undefined &&
			existing.scheduledAt !== expectedScheduledAt
		) {
			throw new ScheduledNotDueError();
		}
		if (!promoteRevision && requireSlug && !existing.slug?.trim()) {
			throw new EmDashValidationError("Cannot publish routable content without a slug");
		}

		if (!promoteRevision) {
			const revisionRepo = new RevisionRepository(this.db, this.datetimeContexts);
			let provisionalRevisionId: string | null = null;
			try {
				let liveRevisionId = existing.liveRevisionId;
				if (!liveRevisionId) {
					const revision = await revisionRepo.create({
						collection: type,
						entryId: id,
						data: existing.data,
						liveData: existing.data,
					});
					liveRevisionId = revision.id;
					provisionalRevisionId = revision.id;
				}

				const intendedPublishedAt = requestedPublishedAt ?? currentPublishedAt ?? now;
				const duePredicate = requireDue
					? sql`AND scheduled_at IS NOT NULL AND scheduled_at <= ${now}`
					: sql``;
				let published = false;
				try {
					const result = await sql`
						UPDATE ${sql.ref(tableName)}
						SET live_revision_id = ${liveRevisionId},
							draft_revision_id = NULL,
							status = 'published',
							scheduled_at = NULL,
							published_at = ${intendedPublishedAt},
							updated_at = ${now},
							version = version + 1
						WHERE id = ${id}
						AND deleted_at IS NULL
						AND version = ${existing.version}
						AND updated_at = ${existing.updatedAt}
						AND status = ${existing.status}
						AND ${nullableColumnMatch("live_revision_id", existing.liveRevisionId)}
						AND ${nullableColumnMatch("draft_revision_id", existing.draftRevisionId)}
						AND ${nullableColumnMatch("scheduled_at", existing.scheduledAt)}
						${duePredicate}
					`.execute(this.db);
					published = (result.numAffectedRows ?? 0n) > 0n;
				} catch (error) {
					if (isConfirmedStatementFailure(error)) throw error;
					let observed: ContentItem | null;
					try {
						observed = await this.findById(type, id);
					} catch (reconciliationError) {
						throw new Error("Unable to confirm whether content publication completed", {
							cause: reconciliationError,
						});
					}
					if (!observed) {
						throw new Error("Unable to confirm whether content publication completed", {
							cause: error,
						});
					}
					published = matchesLifecyclePublication(
						observed,
						existing,
						liveRevisionId,
						intendedPublishedAt,
						now,
					);
					if (!published && matchesPublicationFence(observed, existing)) throw error;
					if (!published) {
						throw new Error("Unable to confirm whether content publication completed", {
							cause: error,
						});
					}
				}

				if (!published) {
					throw requireDue ? new ScheduledNotDueError() : new ContentMutationConflictError();
				}

				invalidateCollectionCache(type);
				notifyRoom({ collection: type, id }, ["publishedAt"]);
				const updated = await this.findById(type, id);
				if (!updated) throw new Error("Content not found");
				return updated;
			} catch (error) {
				if (provisionalRevisionId) {
					try {
						await revisionRepo.deleteIfUnreferenced(type, id, provisionalRevisionId);
					} catch (cleanupError) {
						console.error(
							`[content] Failed to clean up provisional revision ${provisionalRevisionId}:`,
							cleanupError,
						);
					}
				}
				throw error;
			}
		}

		const revisionRepo = new RevisionRepository(this.db, this.datetimeContexts);
		let provisionalRevisionId: string | null = null;
		try {
			let revisionToPublish =
				existing.draftRevisionId ||
				existing.liveRevisionId ||
				(await this.keepStartingRevision(revisionRepo, type, existing));

			if (!revisionToPublish) {
				const revision = await revisionRepo.create({
					collection: type,
					entryId: id,
					data: existing.data,
					liveData: existing.data,
				});
				revisionToPublish = revision.id;
				provisionalRevisionId = revision.id;
			}

			const revision = await revisionRepo.findById(revisionToPublish);
			if (!revision || revision.collection !== type || revision.entryId !== id) {
				throw new EmDashValidationError("Revision does not belong to the specified content item");
			}

			const writableFieldSlugs = await this.datetimes.writableFieldSlugs(type);
			const revisionData = keepKnownFields(revision.data, writableFieldSlugs);

			const stagedSlug = readStagedSlug(revision.data);
			const intendedSlug = stagedSlug !== undefined ? stagedSlug : existing.slug;
			if (requireSlug && !intendedSlug?.trim()) {
				throw new EmDashValidationError("Cannot publish routable content without a slug");
			}
			const intendedPublishedAt = requestedPublishedAt ?? currentPublishedAt ?? now;
			if (
				typeof stagedSlug === "string" &&
				stagedSlug !== existing.slug &&
				existing.locale !== null
			) {
				const conflict = await this.findBySlugIncludingTrashed(type, stagedSlug, existing.locale);
				if (conflict && conflict.id !== id) {
					throw new EmDashValidationError(
						`Cannot publish: slug '${stagedSlug}' is already used by another entry` +
							` in this collection (id: ${conflict.id}). Choose a different slug.`,
						{ code: "SLUG_CONFLICT" },
					);
				}
			}

			const assignments: ReturnType<typeof sql>[] = [];
			if (stagedSlug !== undefined) assignments.push(sql`slug = ${stagedSlug}`);
			for (const [key, value] of Object.entries(revisionData)) {
				if (SYSTEM_COLUMNS.has(key) || key.startsWith("_")) continue;
				validateIdentifier(key, "content field name");
				assignments.push(sql`${sql.ref(key)} = ${serializeValue(value)}`);
			}
			assignments.push(
				sql`live_revision_id = ${revisionToPublish}`,
				sql`draft_revision_id = NULL`,
				sql`status = 'published'`,
				sql`scheduled_at = NULL`,
				sql`published_at = ${intendedPublishedAt}`,
				sql`updated_at = ${now}`,
				sql`version = version + 1`,
			);

			const duePredicate = requireDue
				? sql`AND scheduled_at IS NOT NULL AND scheduled_at <= ${now}`
				: sql``;
			let promoted = false;
			try {
				const result = await sql`
					UPDATE ${sql.ref(tableName)}
					SET ${sql.join(assignments, sql`, `)}
					WHERE id = ${id}
					AND deleted_at IS NULL
					AND version = ${existing.version}
					AND updated_at = ${existing.updatedAt}
					AND status = ${existing.status}
					AND ${nullableColumnMatch("live_revision_id", existing.liveRevisionId)}
					AND ${nullableColumnMatch("draft_revision_id", existing.draftRevisionId)}
					AND ${nullableColumnMatch("scheduled_at", existing.scheduledAt)}
					${duePredicate}
					AND EXISTS (
						SELECT 1 FROM revisions
						WHERE revisions.id = ${revisionToPublish}
						AND revisions.collection = ${type}
						AND revisions.entry_id = ${id}
					)
				`.execute(this.db);
				promoted = (result.numAffectedRows ?? 0n) > 0n;
			} catch (error) {
				if (isConfirmedStatementFailure(error)) throw error;
				let observed: ContentItem | null;
				try {
					observed = await this.findById(type, id);
				} catch (reconciliationError) {
					throw new Error("Unable to confirm whether content publication completed", {
						cause: reconciliationError,
					});
				}
				if (!observed) {
					throw new Error("Unable to confirm whether content publication completed", {
						cause: error,
					});
				}
				promoted = matchesPublication(
					observed,
					existing,
					revisionData,
					revisionToPublish,
					intendedSlug,
					intendedPublishedAt,
					now,
				);
				if (!promoted && matchesPublicationFence(observed, existing)) throw error;
				if (!promoted) {
					throw new Error("Unable to confirm whether content publication completed", {
						cause: error,
					});
				}
			}

			if (!promoted) {
				throw requireDue ? new ScheduledNotDueError() : new ContentMutationConflictError();
			}

			invalidateCollectionCache(type);
			notifyRoom({ collection: type, id }, ["publishedAt"]);
			const updated = await this.findById(type, id);
			if (!updated) {
				throw new Error("Content not found");
			}

			return updated;
		} catch (error) {
			if (provisionalRevisionId) {
				try {
					await revisionRepo.deleteIfUnreferenced(type, id, provisionalRevisionId);
				} catch (cleanupError) {
					console.error(
						`[content] Failed to clean up provisional revision ${provisionalRevisionId}:`,
						cleanupError,
					);
				}
			}
			throw error;
		}
	}

	/**
	 * Unpublish content
	 *
	 * Removes live pointer and cancels any pending schedule, but preserves the
	 * draft and publication date. If no draft exists and `draftFromLive` is set,
	 * creates one from the live version so the content isn't lost. Collections
	 * without revisions save to the columns, and a draft revision would hide
	 * those saves.
	 */
	async unpublish(
		type: string,
		id: string,
		expectedRevision?: ContentRevisionPrecondition,
		draftFromLive = true,
	): Promise<ContentItem> {
		const tableName = getTableName(type);
		const now = new Date().toISOString();

		const existing = await this.findById(type, id);
		if (!existing) {
			throw new EmDashValidationError("Content item not found");
		}
		assertRevisionPrecondition(existing, expectedRevision);
		if (existing.status === "draft" && !existing.liveRevisionId && !existing.scheduledAt) {
			return existing;
		}

		const revisionRepo = new RevisionRepository(this.db, this.datetimeContexts);
		let provisionalRevisionId: string | null = null;
		try {
			let draftRevisionId = existing.draftRevisionId;
			if (draftFromLive && !draftRevisionId && existing.liveRevisionId) {
				const liveRevision = await revisionRepo.findById(existing.liveRevisionId);
				if (liveRevision) {
					const draft = await revisionRepo.create({
						collection: type,
						entryId: id,
						data: liveRevision.data,
						liveData: existing.data,
					});
					draftRevisionId = draft.id;
					provisionalRevisionId = draft.id;
				}
			}

			const result = await sql`
				UPDATE ${sql.ref(tableName)}
				SET live_revision_id = NULL,
					draft_revision_id = ${draftRevisionId},
					status = 'draft',
					scheduled_at = NULL,
					updated_at = ${now},
					version = version + 1
				WHERE id = ${id}
				AND deleted_at IS NULL
				AND version = ${existing.version}
				AND updated_at = ${existing.updatedAt}
				AND status = ${existing.status}
				AND ${nullableColumnMatch("live_revision_id", existing.liveRevisionId)}
				AND ${nullableColumnMatch("draft_revision_id", existing.draftRevisionId)}
				AND ${nullableColumnMatch("scheduled_at", existing.scheduledAt)}
			`.execute(this.db);
			if ((result.numAffectedRows ?? 0n) === 0n) throw new ContentMutationConflictError();

			invalidateCollectionCache(type);
			notifyRoom({ collection: type, id });
			const updated = await this.findById(type, id);
			if (!updated) throw new Error("Content not found");
			return updated;
		} catch (error) {
			if (provisionalRevisionId) {
				try {
					await revisionRepo.deleteIfUnreferenced(type, id, provisionalRevisionId);
				} catch (cleanupError) {
					console.error(
						`[content] Failed to clean up provisional revision ${provisionalRevisionId}:`,
						cleanupError,
					);
				}
			}
			throw error;
		}
	}

	/**
	 * Set the draft revision pointer for a content item.
	 *
	 * Used by seed/import paths that stage a new revision's data before
	 * promoting it to live via `publish()`.
	 *
	 * Validates that the content item exists and is not soft-deleted, that
	 * the revision exists, and that the revision belongs to the same
	 * collection and entry. Without these checks, a caller could leave the
	 * content row pointing at a missing or unrelated revision.
	 */
	async setDraftRevision(type: string, id: string, revisionId: string): Promise<void> {
		const existing = await this.findById(type, id);
		if (!existing) {
			throw new EmDashValidationError("Content item not found");
		}

		const revisionRepo = new RevisionRepository(this.db, this.datetimeContexts);
		const revision = await revisionRepo.findById(revisionId);
		if (!revision) {
			throw new EmDashValidationError("Revision not found");
		}

		if (revision.collection !== type || revision.entryId !== id) {
			throw new EmDashValidationError("Revision does not belong to the specified content item");
		}

		if (!(await this.replaceDraftRevision(type, id, revisionId, existing))) {
			throw new ContentMutationConflictError();
		}
	}

	async replaceDraftRevision(
		type: string,
		id: string,
		revisionId: string,
		expected: DraftStagePrecondition,
	): Promise<boolean> {
		return (await this.stageDraftRevision(type, id, revisionId, expected)) !== null;
	}

	/**
	 * `replaceDraftRevision`, returning the `version` and `updatedAt` the entry has after the
	 * update, or null when the entry no longer matches `expected`. Scheduling moves `updatedAt`
	 * without bumping `version`, so pass `expected.updatedAt` to also reject a schedule or
	 * unschedule since the entry was read.
	 */
	async stageDraftRevision(
		type: string,
		id: string,
		revisionId: string,
		expected: DraftStagePrecondition,
	): Promise<Pick<ContentItem, "version" | "updatedAt"> | null> {
		const tableName = getTableName(type);
		const updatedAtMatch =
			expected.updatedAt === undefined
				? sql``
				: sql`AND ${nullableColumnMatch("updated_at", expected.updatedAt)}`;
		const result = await sql<{ version: number; updated_at: string }>`
			UPDATE ${sql.ref(tableName)}
			SET draft_revision_id = ${revisionId},
				version = version + 1
			WHERE id = ${id}
			AND deleted_at IS NULL
			AND version = ${expected.version}
			${updatedAtMatch}
			AND ${nullableColumnMatch("live_revision_id", expected.liveRevisionId)}
			AND ${nullableColumnMatch("draft_revision_id", expected.draftRevisionId)}
			AND EXISTS (
				SELECT 1 FROM revisions
				WHERE revisions.id = ${revisionId}
				AND revisions.collection = ${type}
				AND revisions.entry_id = ${id}
			)
			RETURNING version, updated_at
		`.execute(this.db);
		const row = result.rows[0];
		if (!row) return null;
		notifyRoom({ collection: type, id });
		return { version: row.version, updatedAt: row.updated_at };
	}

	/**
	 * Marks the entry's draft revision kept if it is an autosave and the entry still has
	 * `expected`'s `version` and `updatedAt`, in one statement. Changes neither. Resolves to
	 * whether a revision was marked.
	 */
	async markDraftRevisionKept(
		type: string,
		id: string,
		expected: Pick<ContentItem, "version" | "updatedAt">,
	): Promise<boolean> {
		const tableName = getTableName(type);
		const result = await sql<{ id: string }>`
			UPDATE revisions
			SET kind = NULL
			WHERE kind = 'autosave'
			AND id = (
				SELECT draft_revision_id FROM ${sql.ref(tableName)}
				WHERE id = ${id}
				AND deleted_at IS NULL
				AND version = ${expected.version}
				AND updated_at = ${expected.updatedAt}
			)
			RETURNING id
		`.execute(this.db);
		return result.rows.length > 0;
	}

	/**
	 * Discard pending draft changes
	 *
	 * Clears draft_revision_id. The content table columns already hold the
	 * published version, so no data sync is needed.
	 */
	async discardDraft(
		type: string,
		id: string,
		expectedRevision?: ContentRevisionPrecondition,
	): Promise<ContentItem> {
		const tableName = getTableName(type);

		const existing = await this.findById(type, id);
		if (!existing) {
			throw new EmDashValidationError("Content item not found");
		}
		assertRevisionPrecondition(existing, expectedRevision);

		if (!existing.draftRevisionId) {
			// No draft to discard
			return existing;
		}

		// Discarding a draft restores the state from before the draft was
		// staged — nothing about the live entry changed in between, so
		// updated_at stays at its pre-draft value (#2143).
		const result = await sql`
			UPDATE ${sql.ref(tableName)}
			SET draft_revision_id = NULL,
				version = version + 1
			WHERE id = ${id}
			AND deleted_at IS NULL
			AND version = ${existing.version}
			AND updated_at = ${existing.updatedAt}
			AND status = ${existing.status}
			AND ${nullableColumnMatch("live_revision_id", existing.liveRevisionId)}
			AND ${nullableColumnMatch("draft_revision_id", existing.draftRevisionId)}
			AND ${nullableColumnMatch("scheduled_at", existing.scheduledAt)}
		`.execute(this.db);
		if ((result.numAffectedRows ?? 0n) === 0n) throw new ContentMutationConflictError();
		notifyRoom({ collection: type, id });

		const updated = await this.findById(type, id);
		if (!updated) {
			throw new Error("Content not found");
		}

		return updated;
	}

	/**
	 * Count content items with a pending schedule.
	 * Includes both draft-scheduled (status='scheduled') and published
	 * posts with scheduled draft changes (status='published', scheduled_at set).
	 */
	async countScheduled(type: string): Promise<number> {
		const tableName = getTableName(type);

		const result = await sql<{ count: number }>`
			SELECT COUNT(id) as count FROM ${sql.ref(tableName)}
			WHERE scheduled_at IS NOT NULL
			AND deleted_at IS NULL
		`.execute(this.db);

		return Number(result.rows[0]?.count || 0);
	}

	/**
	 * Map database row to ContentItem
	 * Extracts system columns and puts content fields in data
	 * Excludes null values from data to match input semantics
	 */
	private mapRow(type: string, row: Record<string, unknown>): ContentItem {
		const data: Record<string, unknown> = {};

		for (const [key, value] of Object.entries(row)) {
			if (!SYSTEM_COLUMNS.has(key) && value !== null) {
				data[key] = deserializeValue(value);
			}
		}

		return {
			id: row.id as string,
			type,
			slug: row.slug as string | null,
			status: row.status as string,
			data,
			authorId: row.author_id as string | null,
			primaryBylineId: (row.primary_byline_id as string | null) ?? null,
			createdAt: row.created_at as string,
			updatedAt: row.updated_at as string,
			publishedAt: row.published_at as string | null,
			scheduledAt: row.scheduled_at as string | null,
			liveRevisionId: (row.live_revision_id as string | null) ?? null,
			draftRevisionId: (row.draft_revision_id as string | null) ?? null,
			version: typeof row.version === "number" ? row.version : 1,
			locale: (row.locale as string) ?? null,
			translationGroup: (row.translation_group as string) ?? null,
		};
	}

	private normalizeFilterScalar(
		field: string,
		type: FieldType,
		value: unknown,
	): NormalizedFilterScalar {
		if (type === "number" || type === "integer") {
			if (typeof value !== "number" || !Number.isFinite(value)) {
				throw new EmDashValidationError(`Filter for field "${field}" must use a finite number`);
			}
			if (type === "integer" && !Number.isInteger(value)) {
				throw new EmDashValidationError(`Filter for field "${field}" must use an integer`);
			}
			return value;
		}

		if (type === "boolean") {
			if (typeof value !== "boolean") {
				throw new EmDashValidationError(`Filter for field "${field}" must use a boolean`);
			}
			return value ? 1 : 0;
		}

		if (typeof value !== "string") {
			throw new EmDashValidationError(`Filter for field "${field}" must use a string`);
		}
		if (value.length > MAX_FILTER_STRING_LENGTH) {
			throw new EmDashValidationError(
				`Filter value for field "${field}" exceeds ${MAX_FILTER_STRING_LENGTH} characters`,
			);
		}
		if (type === "datetime") {
			try {
				return normalizeExplicitDatetime(value);
			} catch {
				throw new EmDashValidationError(
					`Filter for datetime field "${field}" must use an ISO 8601 datetime with Z or an explicit offset`,
				);
			}
		}
		return value;
	}

	private normalizeFieldFilter(
		field: string,
		type: FieldType,
		value: ContentFieldFilterValue,
	): ResolvedFieldFilter {
		if (value === null) return { column: field, kind: "null" };
		if (typeof value !== "object") {
			return {
				column: field,
				kind: "exact",
				value: this.normalizeFilterScalar(field, type, value),
			};
		}
		if (Array.isArray(value)) {
			throw new EmDashValidationError(`Invalid filter for field "${field}"`);
		}

		const record = value as Record<string, unknown>;
		const keys = Object.keys(record);
		if (keys.length === 1 && keys[0] === "in") {
			if (!Array.isArray(record.in) || record.in.length === 0) {
				throw new EmDashValidationError(`IN filter for field "${field}" must not be empty`);
			}
			if (record.in.length > MAX_IN_FILTER_VALUES) {
				throw new EmDashValidationError(
					`IN filter for field "${field}" exceeds ${MAX_IN_FILTER_VALUES} values`,
				);
			}
			return {
				column: field,
				kind: "in",
				values: record.in.map((entry) => this.normalizeFilterScalar(field, type, entry)),
			};
		}

		const rangeKeys = new Set(["gt", "gte", "lt", "lte"]);
		if (keys.length === 0 || keys.some((key) => !rangeKeys.has(key))) {
			throw new EmDashValidationError(`Invalid filter operator for field "${field}"`);
		}
		if (type === "boolean") {
			throw new EmDashValidationError(`Boolean field "${field}" does not support range filters`);
		}

		const bounds: Partial<Record<"gt" | "gte" | "lt" | "lte", NormalizedFilterScalar>> = {};
		for (const key of keys as Array<"gt" | "gte" | "lt" | "lte">) {
			if (record[key] === undefined) continue;
			bounds[key] = this.normalizeFilterScalar(field, type, record[key]);
		}
		if (Object.keys(bounds).length === 0) {
			throw new EmDashValidationError(`Range filter for field "${field}" has no bounds`);
		}
		return { column: field, kind: "range", bounds };
	}

	private async collectionExists(type: string): Promise<boolean> {
		const collection = await this.db
			.selectFrom("_emdash_collections")
			.where("slug", "=", type)
			.select("id")
			.executeTakeFirst();
		return collection !== undefined;
	}

	private async resolveFieldFilters(
		type: string,
		filters: ContentFieldFilters | undefined,
	): Promise<ResolvedFieldFilter[]> {
		const resolvedFilters = filters ?? {};
		const fields = Object.keys(resolvedFilters);
		if (fields.length === 0) return [];
		if (fields.length > MAX_INDEXED_FIELD_FILTERS) {
			if (!(await this.collectionExists(type))) return [];
			throw new EmDashValidationError(
				`Content list queries support at most ${MAX_INDEXED_FIELD_FILTERS} indexed field filters`,
			);
		}
		const rows = await this.db
			.selectFrom("_emdash_fields as field")
			.innerJoin("_emdash_collections as collection", "collection.id", "field.collection_id")
			.where("collection.slug", "=", type)
			.where("field.slug", "in", fields)
			.where("field.indexed", "=", 1)
			.select(["field.slug", "field.type", "field.validation"])
			.execute();
		// `indexed` alone is not enough: a storage-less field has no column to
		// filter on. A reference field bound to a relation after it was indexed can
		// still carry the flag, and its column no longer receives writes.
		const metadata = new Map(
			rows
				.filter((row) => !isStoragelessFieldRow(row))
				.map((row) => [row.slug, row.type as FieldType]),
		);

		if (metadata.size === 0 && !(await this.collectionExists(type))) return [];

		for (const field of fields) {
			try {
				validateIdentifier(field, "content filter field");
			} catch {
				throw new EmDashValidationError(`Invalid content filter field: ${field}`);
			}
		}

		const normalized = fields.map((field) => {
			const fieldType = metadata.get(field);
			if (!fieldType || !isIndexableFieldType(fieldType)) {
				throw new EmDashValidationError(
					`Cannot filter by field "${field}". Custom fields must be indexed before filtering.`,
				);
			}
			return this.normalizeFieldFilter(field, fieldType, resolvedFilters[field]);
		});
		const operandCount = normalized.reduce((total, filter) => {
			if (filter.kind === "null") return total;
			if (filter.kind === "exact") return total + 1;
			if (filter.kind === "in") return total + filter.values.length;
			return total + Object.keys(filter.bounds).length;
		}, 0);
		if (operandCount > SQL_BATCH_SIZE) {
			throw new EmDashValidationError(
				`Indexed field filters have a total operand budget of ${SQL_BATCH_SIZE}`,
			);
		}
		return normalized;
	}

	private applyFieldFilters<QB extends { where: (cb: (eb: any) => unknown) => QB }>(
		query: QB,
		filters: ResolvedFieldFilter[],
	): QB {
		let next = query;
		for (const filter of filters) {
			const column = sql.ref(filter.column);
			const isPresent = sql<boolean>`${column} IS NOT NULL`;
			if (filter.kind === "null") {
				next = next.where(() => sql<boolean>`(${isPresent}) = FALSE AND ${column} IS NULL`);
				continue;
			}
			if (filter.kind === "exact") {
				next = next.where(
					() => sql<boolean>`(${isPresent}) = TRUE AND ${column} = ${filter.value}`,
				);
				continue;
			}
			if (filter.kind === "in") {
				const values = sql.join(
					filter.values.map((value) => sql`${value}`),
					sql`, `,
				);
				next = next.where(() => sql<boolean>`(${isPresent}) = TRUE AND ${column} IN (${values})`);
				continue;
			}

			next = next.where(() => sql<boolean>`(${isPresent}) = TRUE`);
			if (filter.bounds.gt !== undefined) {
				next = next.where(() => sql<boolean>`${column} > ${filter.bounds.gt}`);
			}
			if (filter.bounds.gte !== undefined) {
				next = next.where(() => sql<boolean>`${column} >= ${filter.bounds.gte}`);
			}
			if (filter.bounds.lt !== undefined) {
				next = next.where(() => sql<boolean>`${column} < ${filter.bounds.lt}`);
			}
			if (filter.bounds.lte !== undefined) {
				next = next.where(() => sql<boolean>`${column} <= ${filter.bounds.lte}`);
			}
		}
		return next;
	}

	/**
	 * Map order field names to database columns.
	 * Only allows known fields to prevent column enumeration via crafted orderBy values.
	 */
	private mapOrderField(field: string, sortableExtras: readonly string[] = []): string {
		const mapped = ORDER_FIELD_COLUMNS[field];
		if (mapped) return mapped;

		// A collection's configured titleField/dateField are allowed as
		// sort columns. The caller passes the collection's *actual* values (resolved
		// server-side, never client-supplied), so this stays a closed set per
		// request and doesn't reopen the column-enumeration hole. The slug is a
		// validated identifier that maps directly to the column.
		if (sortableExtras.includes(field)) {
			validateIdentifier(field, "order field");
			return field;
		}

		throw new EmDashValidationError(`Invalid order field: ${field}`);
	}

	private async resolveOrderField(
		type: string,
		field: string,
		sortableExtras: readonly string[] = [],
	): Promise<ResolvedOrderField> {
		try {
			return { column: this.mapOrderField(field, sortableExtras), indexedCustomField: false };
		} catch (error) {
			if (!(error instanceof EmDashValidationError)) throw error;
		}

		const customField = await this.db
			.selectFrom("_emdash_collections as collection")
			.leftJoin("_emdash_fields as field", (join) =>
				join
					.onRef("field.collection_id", "=", "collection.id")
					.on("field.slug", "=", field)
					.on("field.indexed", "=", 1),
			)
			.where("collection.slug", "=", type)
			.select(["collection.id as collectionId", "field.slug as fieldSlug"])
			.executeTakeFirst();

		if (!customField) {
			throw new ContentCollectionNotFoundError(type);
		}

		if (!customField.fieldSlug) {
			throw new EmDashValidationError(
				`Invalid order field: ${field}. Custom fields must be indexed before sorting.`,
			);
		}

		validateIdentifier(customField.fieldSlug, "content order field");
		return { column: customField.fieldSlug, indexedCustomField: true };
	}
}
