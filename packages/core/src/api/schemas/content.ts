import { z } from "zod";

import { SQL_BATCH_SIZE } from "../../utils/chunks.js";
import { bylineSummarySchema, bylineCreditSchema, contentBylineInputSchema } from "./bylines.js";
import { cursorPaginationQuery, httpUrl, localeCode } from "./common.js";
import { referenceChildrenResponseSchema } from "./relations.js";

// ---------------------------------------------------------------------------
// Content: Input schemas
// ---------------------------------------------------------------------------

const contentDateTime = z.iso
	.datetime({ offset: true, message: "must be an ISO 8601 datetime" })
	.or(
		z.iso.datetime({
			offset: true,
			precision: -1,
			message: "must be an ISO 8601 datetime",
		}),
	);

/** SEO input — per-content meta fields */
export const contentSeoInput = z
	.object({
		title: z.string().max(200).nullish(),
		description: z.string().max(500).nullish(),
		image: z
			.string()
			.nullish()
			.describe(
				"Sharing image URL: an absolute URL or /_emdash/api/media/file/<storageKey>, not a media ID. Use null to clear.",
			),
		canonical: httpUrl.nullish(),
		noIndex: z.boolean().optional(),
	})
	.meta({ id: "ContentSeoInput" });

/** ISO 8601 date or datetime bound for the content-list date range filter. */
const contentDateBound = z
	.union([contentDateTime, z.iso.date({ message: "must be an ISO 8601 date" })])
	.optional();

/**
 * Byline ids for the content-list filter: either the literal `none` or a
 * comma-separated list, parsed into an array.
 *
 * The 25-id cap keeps the `IN (...)` clause clear of D1's bound-parameter
 * ceiling once the rest of the list query's placeholders are counted
 * (`SQL_BATCH_SIZE` is 50 for a query binding nothing else).
 */
const bylineFilterParam = z
	.string()
	.trim()
	.min(1)
	.max(2000)
	.optional()
	.transform((value) =>
		value === undefined
			? undefined
			: value === "none"
				? ("none" as const)
				: [...new Set(value.split(",").map((id) => id.trim()))].filter((id) => id.length > 0),
	)
	.refine((value) => value === undefined || value === "none" || value.length <= 25, {
		message: "at most 25 bylines may be selected",
	})
	.refine((value) => value === undefined || value === "none" || value.length > 0, {
		message: "must contain at least one byline id",
	});

/** Query-string boolean. Explicit values only — `z.coerce.boolean()` reads "false" as true. */
const booleanParam = z
	.enum(["1", "0", "true", "false"])
	.optional()
	.transform((value) => value === "1" || value === "true");

const contentFieldComparable = z.union([z.string().max(2048), z.number()]);
const contentFieldFilterScalar = z.union([contentFieldComparable, z.boolean(), z.null()]);
const contentFieldFilterValue = z.union([
	contentFieldFilterScalar,
	z
		.object({
			in: z
				.array(z.union([contentFieldComparable, z.boolean()]))
				.min(1)
				.max(SQL_BATCH_SIZE),
		})
		.strict(),
	z
		.object({
			gt: contentFieldComparable.optional(),
			gte: contentFieldComparable.optional(),
			lt: contentFieldComparable.optional(),
			lte: contentFieldComparable.optional(),
		})
		.strict()
		.refine((value) => Object.values(value).some((bound) => bound !== undefined), {
			message: "Range filter must include at least one bound",
		}),
]);

function contentFieldFilterOperandCount(value: unknown): number {
	if (value === null) return 0;
	if (!value || typeof value !== "object" || Array.isArray(value)) return 1;
	if ("in" in value && Array.isArray(value.in)) return value.in.length;
	return Object.values(value).filter((bound) => bound !== undefined).length;
}

/** AND-combined filters over custom fields explicitly marked as indexed. */
export const contentFieldFiltersSchema = z
	.record(
		z
			.string()
			.max(128)
			.regex(/^[a-z][a-z0-9_]*$/, "must be a safe field identifier"),
		contentFieldFilterValue,
	)
	.refine((filters) => Object.keys(filters).length <= 20, {
		message: "At most 20 indexed field filters are allowed",
	})
	.refine(
		(filters) =>
			Object.values(filters).reduce<number>(
				(total, value) => total + contentFieldFilterOperandCount(value),
				0,
			) <= SQL_BATCH_SIZE,
		{
			message: `Indexed field filters have a total operand budget of ${SQL_BATCH_SIZE}`,
		},
	);

/**
 * Taxonomy-term filters: OR within a taxonomy, AND across taxonomies.
 *
 * Each taxonomy's slugs are bound as one JSON value, so the number of slugs
 * has no parameter budget; the number of taxonomies is capped instead.
 */
export const contentTermFiltersSchema = z
	.record(
		z
			.string()
			.max(63)
			.regex(/^[a-z][a-z0-9_]*$/, "must be a safe taxonomy name"),
		z.array(z.string().min(1).max(200)).min(1, "a taxonomy filter needs at least one term slug"),
	)
	.refine((filters) => Object.keys(filters).length <= 10, {
		message: "At most 10 taxonomy filters are allowed",
	});

const contentTermFiltersQuery = z
	.string()
	.max(8192)
	.transform((value, ctx): unknown => {
		try {
			return JSON.parse(value);
		} catch {
			ctx.addIssue({ code: "custom", message: "must be valid JSON" });
			return z.NEVER;
		}
	})
	.pipe(contentTermFiltersSchema);

const contentFieldFiltersQuery = z
	.string()
	.max(8192)
	.transform((value, ctx): unknown => {
		try {
			return JSON.parse(value);
		} catch {
			ctx.addIssue({ code: "custom", message: "must be valid JSON" });
			return z.NEVER;
		}
	})
	.pipe(contentFieldFiltersSchema);

/** Statuses the content list can filter by. */
const CONTENT_STATUSES = [
	"draft",
	"published",
	"scheduled",
	"archived",
	"pending",
	"private",
	"future",
] as const;

const pageParam = z.coerce
	.number()
	.int()
	.min(1)
	.max(Number.MAX_SAFE_INTEGER)
	.optional()
	.meta({ description: "1-based page number, for numbered pages instead of a cursor" });

export const contentListQuery = cursorPaginationQuery
	.extend({
		page: pageParam,
		/** Filter by status; `all` (like omitting it) lists every status. */
		status: z
			.enum([...CONTENT_STATUSES, "all"])
			.optional()
			.transform((status) => (status === "all" ? undefined : status)),
		orderBy: z.string().optional(),
		order: z.enum(["asc", "desc"]).optional(),
		locale: localeCode.optional(),
		/** Search across the collection's display fields, slug, and searchable custom fields. */
		q: z.string().trim().min(1).max(200).optional(),
		/** Filter to entries authored by this user (the `author_id` column). */
		authorId: z.string().min(1).max(64).optional(),
		/** Which timestamp column the `dateFrom`/`dateTo` range applies to. */
		dateField: z.enum(["createdAt", "updatedAt", "publishedAt"]).optional(),
		/** Inclusive lower bound for the date range. Requires `dateField`. */
		dateFrom: contentDateBound,
		/** Inclusive upper bound for the date range. Requires `dateField`. */
		dateTo: contentDateBound,
		/**
		 * Comma-separated byline ids; an entry matches if it is credited to any
		 * of them. The literal `none` (alone) matches entries with no byline.
		 */
		bylines: bylineFilterParam,
		/**
		 * Also match the byline inferred from an entry's author when it has no
		 * explicit credit — i.e. filter on the byline the list renders rather
		 * than on the credits stored against the entry. Off by default.
		 */
		includeInferredBylines: booleanParam,
		/** JSON-encoded indexed custom-field filters, combined with AND semantics. */
		fieldFilters: contentFieldFiltersQuery.optional(),
		/**
		 * JSON-encoded taxonomy-term filters keyed by taxonomy name, e.g.
		 * `{"topics":["rodeo","polo"],"places":["kentucky"]}`. An entry matches
		 * any slug within a taxonomy and every taxonomy named.
		 */
		termFilters: contentTermFiltersQuery.optional(),
	})
	.refine(({ cursor, page }) => cursor === undefined || page === undefined, {
		message: "cursor and page cannot be used together",
		path: ["page"],
	})
	.transform(({ bylines, ...rest }) => ({
		...rest,
		bylinesNone: bylines === "none",
		bylines: bylines === "none" ? undefined : bylines,
	}))
	.meta({ id: "ContentListQuery" });

const MAX_CALENDAR_RANGE_MS = 62 * 24 * 60 * 60 * 1000;

/** Canonical UTC form, so bounds compare as text against stored timestamps. */
const calendarBound = z.iso
	.datetime({ offset: true, message: "must be an ISO 8601 datetime" })
	.transform((value) => new Date(value).toISOString());

/** Calendar range: `from` inclusive, `to` exclusive, at most 62 days apart. */
export const calendarQuery = cursorPaginationQuery
	.extend({ from: calendarBound, to: calendarBound })
	.refine((query) => query.from < query.to, { message: "to must be after from", path: ["to"] })
	.refine((query) => Date.parse(query.to) - Date.parse(query.from) <= MAX_CALENDAR_RANGE_MS, {
		message: "the range can span at most 62 days",
		path: ["to"],
	});

/** ISO 8601 datetime for `publishedAt` / `createdAt`. Routes gate writes behind `content:publish_any`. */
const contentDateOverride = contentDateTime.nullish();

const overrideLockFlag = z.boolean().optional().meta({
	description:
		"Write even though another editor holds this entry's edit lock. Without it the write is refused with 409 ENTRY_LOCKED.",
});

export const contentCreateBody = z
	.object({
		data: z.record(z.string(), z.unknown()),
		slug: z.string().nullish(),
		status: z.enum(["draft"]).optional(),
		bylines: z.array(contentBylineInputSchema).optional(),
		locale: localeCode.optional(),
		translationOf: z.string().optional(),
		seo: contentSeoInput.optional(),
		taxonomies: z.record(z.string(), z.array(z.string())).optional().meta({
			description:
				"Taxonomy term assignments as { taxonomyName: [termSlug, ...] }, resolved in the entry's locale.",
		}),
		references: z.record(z.string(), z.array(z.string()).max(1000)).optional().meta({
			description:
				"Reference selections as { fieldSlug: [entryId, ...] }, in display order. Written as content-reference links in the same transaction as the entry. A field bound to the child end of its relation selects the entries pointing at this one, which carry no order.",
		}),
		publishedAt: contentDateOverride,
		createdAt: contentDateOverride,
		migrateBlocks: z.boolean().optional(),
		replaceBlocks: z.boolean().optional(),
	})
	.meta({ id: "ContentCreateBody" });

export const contentUpdateBody = z
	.object({
		data: z.record(z.string(), z.unknown()).optional(),
		slug: z.string().nullish(),
		status: z.enum(["draft"]).optional(),
		authorId: z.string().nullish(),
		bylines: z.array(contentBylineInputSchema).optional(),
		_rev: z
			.string()
			.optional()
			.meta({ description: "Opaque revision token for optimistic concurrency" }),
		skipRevision: z.boolean().optional(),
		overrideLock: overrideLockFlag,
		seo: contentSeoInput.optional(),
		taxonomies: z.record(z.string(), z.array(z.string())).optional().meta({
			description:
				"Replace taxonomy assignments as { taxonomyName: [termSlug, ...] }. Only named taxonomies are touched; pass an empty array to clear a taxonomy.",
		}),
		references: z.record(z.string(), z.array(z.string()).max(1000)).optional().meta({
			description:
				"Reference selections as { fieldSlug: [entryId, ...] }, in display order. Written as content-reference links in the same transaction as the entry. A field bound to the child end of its relation selects the entries pointing at this one, which carry no order.",
		}),
		expected: z
			.object({
				bylines: z.array(contentBylineInputSchema).optional(),
				references: z.record(z.string(), z.array(z.string()).max(1000)).optional(),
			})
			.optional()
			.meta({
				description:
					"The bylines and reference selections this save was based on, as a read of the entry returned them (every page of a reference field). When a stored list no longer matches, nothing is written and the save fails with 409 LIST_CONFLICT, so the client can read the entry again and rebase its change.",
			}),
		publishedAt: contentDateOverride,
		migrateBlocks: z.boolean().optional(),
		replaceBlocks: z.boolean().optional(),
	})
	.meta({ id: "ContentUpdateBody" });

export const contentScheduleBody = z
	.object({
		scheduledAt: contentDateTime.meta({
			description: "ISO 8601 datetime with Z or an explicit offset for scheduled publishing",
			examples: ["2025-06-15T09:00:00Z"],
		}),
		overrideLock: overrideLockFlag,
		_rev: z
			.string()
			.optional()
			.meta({ description: "Opaque revision token for optimistic concurrency" }),
	})
	.meta({ id: "ContentScheduleBody" });

export const contentRevisionConditionBody = z
	.object({
		_rev: z
			.string()
			.optional()
			.meta({ description: "Opaque revision token for optimistic concurrency" }),
		overrideLock: overrideLockFlag,
	})
	.meta({ id: "ContentRevisionConditionBody" });

export const revisionRestoreBody = z.object({
	overrideLock: overrideLockFlag,
});

export const contentPublishBody = contentRevisionConditionBody
	.extend({
		// .optional() rather than .nullish(): publishing has no semantic
		// meaning for `null` (you can't "clear" a publish timestamp by
		// publishing). Tightening the schema here means callers either
		// pass a valid datetime or omit the field, and the route doesn't
		// have to silently drop a null that snuck through.
		publishedAt: contentDateTime.optional().meta({
			description:
				"Optional ISO 8601 datetime to backdate the publish (e.g. when migrating content). Requires content:publish_any permission. Without this, existing published_at is preserved on re-publish.",
		}),
	})
	.meta({ id: "ContentPublishBody" });

export const contentPreviewUrlBody = z
	.object({
		expiresIn: z.union([z.string(), z.number()]).optional(),
		pathPattern: z.string().optional(),
	})
	.meta({ id: "ContentPreviewUrlBody" });

export const contentTermsBody = z
	.object({
		termIds: z.array(z.string()),
		expected: z.array(z.string()).optional().meta({
			description:
				"The term ids this change was based on, as a read of the entry's terms returned them. When the entry's terms no longer match, nothing is written and the request fails with 409 LIST_CONFLICT.",
		}),
	})
	.meta({ id: "ContentTermsBody" });

/** A single term variant returned as part of an entry's term assignments. */
const contentEntryTermSchema = z
	.object({
		id: z.string(),
		name: z.string().meta({ description: "Taxonomy name" }),
		slug: z.string(),
		label: z.string(),
		parentId: z.string().nullable(),
		locale: localeCode,
		translationGroup: z.string().nullable(),
	})
	.meta({ id: "ContentEntryTerm" });

/** Term assignments response for the content terms endpoint. */
export const contentTermsResponseSchema = z
	.object({
		terms: z.array(contentEntryTermSchema),
		unresolved: z.array(
			z.object({
				translationGroup: z.string(),
				availableLocales: z.array(localeCode),
				translations: z.array(
					z.object({
						id: z.string(),
						slug: z.string(),
						locale: localeCode,
					}),
				),
			}),
		),
		entryLocale: localeCode,
		defaultLocale: localeCode,
		implicitDefaultLocale: z.boolean(),
	})
	.meta({ id: "ContentTermsResponse" });

export const contentTrashQuery = cursorPaginationQuery
	.extend({
		page: pageParam,
		locale: localeCode.optional().meta({
			description: "Restrict the trash listing to entries in this locale",
		}),
	})
	.refine(({ cursor, page }) => cursor === undefined || page === undefined, {
		message: "cursor and page cannot be used together",
		path: ["page"],
	})
	.meta({ id: "ContentTrashQuery" });

// ---------------------------------------------------------------------------
// Content: Response schemas
// ---------------------------------------------------------------------------

/** SEO metadata on a content item */
export const contentSeoSchema = z
	.object({
		title: z.string().nullable(),
		description: z.string().nullable(),
		image: z.string().nullable(),
		canonical: z.string().nullable(),
		noIndex: z.boolean(),
	})
	.meta({ id: "ContentSeo" });

/** A single content item as returned by the API */
export const contentItemSchema = z
	.object({
		id: z.string(),
		type: z.string().meta({ description: "Collection slug this item belongs to" }),
		slug: z.string().nullable(),
		status: z.string().meta({ description: "draft, published, or scheduled" }),
		data: z.record(z.string(), z.unknown()).meta({
			description: "User-defined field values",
		}),
		authorId: z.string().nullable(),
		primaryBylineId: z.string().nullable(),
		byline: bylineSummarySchema.nullable().optional(),
		bylines: z.array(bylineCreditSchema).optional(),
		createdAt: z.string(),
		updatedAt: z.string(),
		publishedAt: z.string().nullable(),
		scheduledAt: z.string().nullable(),
		liveRevisionId: z.string().nullable(),
		draftRevisionId: z.string().nullable().optional().meta({
			description: "Omitted for callers without content:read_drafts",
		}),
		version: z.number().int().optional().meta({
			description: "Omitted for callers without content:read_drafts",
		}),
		locale: z.string().nullable(),
		translationGroup: z.string().nullable(),
		seo: contentSeoSchema.optional(),
		// First page of each reference field's selection, keyed by field slug. Only
		// present when the editor GET path opts into hydration
		// (`referenceOptions`); omitted otherwise, so it's optional here.
		references: z.record(z.string(), referenceChildrenResponseSchema).optional(),
	})
	.meta({ id: "ContentItem" });

/** Response for single content item endpoints (get, create, update) */
export const contentResponseSchema = z
	.object({
		item: contentItemSchema,
		_rev: z
			.string()
			.optional()
			.meta({ description: "Opaque revision token for optimistic concurrency" }),
	})
	.meta({ id: "ContentResponse" });

/** Response for restoring an item from trash */
export const contentRestoreResponseSchema = z
	.object({
		restored: z.literal(true),
		item: contentItemSchema,
		_rev: z.string().meta({ description: "Opaque revision token for optimistic concurrency" }),
	})
	.meta({ id: "ContentRestoreResponse" });

/** Response for content list endpoints */
export const contentListResponseSchema = z
	.object({
		items: z.array(contentItemSchema),
		nextCursor: z.string().optional(),
		total: z.number().int().nonnegative().optional(),
	})
	.meta({ id: "ContentListResponse" });

/** A distinct content author for the admin author filter */
export const contentAuthorSchema = z
	.object({
		id: z.string(),
		name: z.string().nullable(),
		/** Omitted for callers without `users:read`. */
		email: z.string().optional(),
		avatarUrl: z.string().nullable(),
	})
	.meta({ id: "ContentAuthor" });

/** Response for the content authors endpoint */
export const contentAuthorsResponseSchema = z
	.object({
		items: z.array(contentAuthorSchema),
	})
	.meta({ id: "ContentAuthorsResponse" });

/** Trashed content item */
export const trashedContentItemSchema = z
	.object({
		id: z.string(),
		type: z.string(),
		slug: z.string().nullable(),
		status: z.string(),
		locale: z.string().nullable(),
		translationGroup: z.string().nullable(),
		data: z.record(z.string(), z.unknown()),
		authorId: z.string().nullable(),
		createdAt: z.string(),
		updatedAt: z.string(),
		publishedAt: z.string().nullable(),
		deletedAt: z.string(),
	})
	.meta({ id: "TrashedContentItem" });

/** Response for trashed content list */
export const trashedContentListResponseSchema = z
	.object({
		items: z.array(trashedContentItemSchema),
		nextCursor: z.string().optional(),
		/** Every trashed entry matching the filters. Returned with numbered pages. */
		total: z.number().int().nonnegative().optional(),
	})
	.meta({ id: "TrashedContentListResponse" });

/** Response for content compare (live vs draft) */
export const contentCompareResponseSchema = z
	.object({
		hasChanges: z.boolean(),
		live: z.record(z.string(), z.unknown()).nullable(),
		draft: z.record(z.string(), z.unknown()).nullable(),
	})
	.meta({ id: "ContentCompareResponse" });

/** Translation summary for a content item */
export const contentTranslationSchema = z.object({
	id: z.string(),
	locale: z.string().nullable(),
	slug: z.string().nullable(),
	status: z.string(),
	updatedAt: z.string(),
});

/** Response for content translations endpoint */
export const contentTranslationsResponseSchema = z
	.object({
		translationGroup: z.string(),
		translations: z.array(contentTranslationSchema),
	})
	.meta({ id: "ContentTranslationsResponse" });
