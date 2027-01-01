/**
 * Schema Registry Types
 *
 * These types represent the schema definitions stored in D1.
 * They are the source of truth for all collections and fields.
 */

import type { BlockType } from "./block-types.js";

/**
 * Supported field types
 */
export type FieldType =
	| "string"
	| "text"
	| "url"
	| "number"
	| "integer"
	| "boolean"
	| "datetime"
	| "select"
	| "multiSelect"
	| "portableText"
	| "image"
	| "file"
	| "reference"
	| "json"
	| "slug"
	| "repeater"
	| "blocks";

/**
 * Array of all field types for validation
 */
export const FIELD_TYPES: readonly FieldType[] = [
	"string",
	"text",
	"url",
	"number",
	"integer",
	"boolean",
	"datetime",
	"select",
	"multiSelect",
	"portableText",
	"image",
	"file",
	"reference",
	"json",
	"slug",
	"repeater",
	"blocks",
] as const;

/** Scalar field types that can be backed by a content-list query index. */
export const INDEXABLE_FIELD_TYPES: ReadonlySet<FieldType> = new Set([
	"string",
	"url",
	"number",
	"integer",
	"boolean",
	"datetime",
	"select",
	"reference",
	"slug",
]);

export function isIndexableFieldType(type: FieldType): boolean {
	return INDEXABLE_FIELD_TYPES.has(type);
}

/**
 * SQLite column types that map from field types
 */
export type ColumnType = "TEXT" | "REAL" | "INTEGER" | "JSON";

/**
 * Map field types to their SQLite column types
 */
export const FIELD_TYPE_TO_COLUMN: Record<FieldType, ColumnType> = {
	string: "TEXT",
	text: "TEXT",
	number: "REAL",
	integer: "INTEGER",
	boolean: "INTEGER",
	datetime: "TEXT",
	select: "TEXT",
	multiSelect: "JSON",
	portableText: "JSON",
	image: "TEXT",
	file: "TEXT",
	reference: "TEXT",
	json: "JSON",
	slug: "TEXT",
	url: "TEXT",
	repeater: "JSON",
	blocks: "JSON",
};

export const MAX_BLOCKS_ITEMS = 100;

/**
 * Field types that *can* persist no `ec_*` column — see `isStoragelessField`
 * for whether a given row actually does. The `FIELD_TYPE_TO_COLUMN` entry above
 * is retained deliberately: it doubles as the `isFieldType` guard.
 */
export const STORAGELESS_FIELD_TYPES: ReadonlySet<string> = new Set<FieldType>(["reference"]);

/**
 * Whether a field row keeps its values outside the content table.
 *
 * Storage-less is a property of the row, not of the type. A `reference` field
 * is storage-less once it is bound to a relation: the selection lives as edges
 * in `_emdash_content_references`. A reference field created before relations
 * existed — or one whose target collection could not be resolved — still owns a
 * TEXT column holding an entry id, and behaves like a string field until
 * something wires it.
 */
export function isStoragelessField(field: {
	type: string;
	validation?: FieldValidation | null;
}): boolean {
	if (!STORAGELESS_FIELD_TYPES.has(field.type)) return false;
	return typeof field.validation?.relation === "string" && field.validation.relation.length > 0;
}

/**
 * `isStoragelessField` for a raw `_emdash_fields` row, whose `validation` is
 * unparsed JSON. Malformed JSON reads as unwired: a field nothing can resolve a
 * relation for keeps its column.
 */
export function isStoragelessFieldRow(row: { type: string; validation: string | null }): boolean {
	if (!STORAGELESS_FIELD_TYPES.has(row.type) || !row.validation) return false;
	let parsed: unknown;
	try {
		parsed = JSON.parse(row.validation);
	} catch {
		return false;
	}
	if (typeof parsed !== "object" || parsed === null) return false;
	return isStoragelessField({ type: row.type, validation: parsed });
}

/**
 * Features a collection can support
 */
export type CollectionSupport =
	| "drafts"
	| "revisions"
	| "preview"
	/** @deprecated Scheduling is enabled by default. Use "no-scheduling" to disable it. */
	| "scheduling"
	| "no-scheduling"
	| "search"
	| "seo";

/**
 * Sources for how a collection was created
 */
export type CollectionSource =
	| `template:${string}`
	| `import:${string}`
	| "manual"
	| "discovered"
	| "seed";

/**
 * Validation rules for a field
 */
/** Sub-field definition for repeater fields */
export interface RepeaterSubField {
	slug: string;
	type:
		| "string"
		| "text"
		| "url"
		| "number"
		| "integer"
		| "boolean"
		| "datetime"
		| "select"
		| "image";
	label: string;
	required?: boolean;
	options?: string[]; // For select sub-fields
	validation?: {
		allowedMimeTypes?: string[];
	}; // For image sub-fields
	/** Image sub-fields only: editors can add a second image that the site shows in dark mode. */
	darkVariant?: boolean;
}

/** Allowed types for repeater sub-fields (no nesting, no complex types) */
export const REPEATER_SUB_FIELD_TYPES = [
	"string",
	"text",
	"url",
	"number",
	"integer",
	"boolean",
	"datetime",
	"select",
	"image",
] as const;

export interface FieldValidation {
	required?: boolean;
	min?: number;
	max?: number;
	minLength?: number;
	maxLength?: number;
	pattern?: string;
	options?: string[]; // For select/multiSelect
	subFields?: RepeaterSubField[]; // For repeater fields
	minItems?: number; // For repeater fields
	maxItems?: number; // For repeater fields
	allowedMimeTypes?: string[];
	/** Reference fields: the relation's slug. */
	relation?: string;
	/**
	 * Reference fields: which end of the relation this collection sits on.
	 * `parent` picks children and controls their order; `child` picks parents
	 * and is unordered, since `sort_order` is scoped to a parent.
	 */
	relationSide?: "parent" | "child";
	/** Reference fields: the collection on the *other* end (derived from the
	 * relation and the side, denormalized here). */
	targetCollection?: string;
	/** Reference fields: allow selecting more than one entry (UI constraint). */
	multiple?: boolean;
	allowedTypes?: string[]; // For blocks fields
	retiredTypes?: string[]; // Server-owned retained types for blocks fields
}

/**
 * Widget options for field rendering
 */
export interface FieldWidgetOptions {
	rows?: number; // For textarea
	showPreview?: boolean; // For image/file
	darkVariant?: boolean; // For image and portableText images: offer a second slot for a dark-color-scheme counterpart
	collection?: string; // For reference - which collection to reference
	allowMultiple?: boolean; // For reference
	[key: string]: unknown;
}

export interface UnsupportedFieldType {
	type: string;
	path: string;
}

export const MAX_COLLECTION_LIST_COLUMNS = 4;

/** Longest admin sidebar folder label a collection may declare. */
export const MAX_COLLECTION_GROUP_LENGTH = 100;

/** Longest Phosphor icon name a collection may declare. */
export const MAX_COLLECTION_ICON_LENGTH = 64;

/** Schema.org types a collection can declare for its content entries. */
export const COLLECTION_SEO_SCHEMA_TYPES = [
	"BlogPosting",
	"Article",
	"NewsArticle",
	"WebPage",
] as const;

export type CollectionSeoSchemaType = (typeof COLLECTION_SEO_SCHEMA_TYPES)[number];

export function isCollectionSeoSchemaType(value: unknown): value is CollectionSeoSchemaType {
	return (
		typeof value === "string" && (COLLECTION_SEO_SCHEMA_TYPES as readonly string[]).includes(value)
	);
}

/** Collection-level admin presentation options. */
export interface CollectionAdminConfig {
	/** Custom field slugs to show in the content list. */
	listColumns?: string[];
	/** Show a "new entry" quick action on the dashboard. Defaults to true. */
	quickCreate?: boolean;
	/** Collection-level SEO settings (e.g. Schema.org type for entries). */
	seo?: {
		schemaType?: CollectionSeoSchemaType;
	};
}

/**
 * A collection definition
 */
export interface Collection {
	id: string;
	slug: string;
	label: string;
	labelSingular?: string;
	description?: string;
	icon?: string;
	admin?: CollectionAdminConfig;
	supports: CollectionSupport[];
	source?: CollectionSource;
	/** Whether this collection has SEO metadata fields enabled */
	hasSeo: boolean;
	/** Field slug powering the admin list Title column. Defaults to the standard title display. */
	titleField?: string;
	/**
	 * Field slug powering the admin list Date column, or a system timestamp
	 * (`publishedAt`, `createdAt`, or `updatedAt`). Defaults to last-updated.
	 */
	dateField?: string;
	/** URL pattern with {slug} placeholder (e.g. "/{slug}", "/blog/{slug}") */
	urlPattern?: string;
	/** Whether published entries require a public slug. Defaults to true. */
	routable?: boolean;
	/**
	 * Omit this collection's auto-generated sidebar entry, dashboard quick
	 * action, and dashboard Content card row. The collection stays fully
	 * functional everywhere else (API, MCP, hooks, direct `/content/:collection`
	 * URLs), so a plugin that owns the collection can point editors at its own
	 * admin UI.
	 */
	hidden: boolean;
	/**
	 * Explicit position in the admin sidebar. Collections with a `sortOrder`
	 * come first, in ascending order; the rest keep the alphabetical-by-slug
	 * order and follow. `undefined` means "no explicit position".
	 */
	sortOrder?: number;
	/**
	 * Admin sidebar folder. Collections sharing a group render under one
	 * collapsible entry labelled with the group; `undefined` keeps the
	 * collection inline.
	 */
	group?: string;
	/** Whether comments are enabled for this collection */
	commentsEnabled: boolean;
	/** Moderation strategy: "all" | "first_time" | "none" */
	commentsModeration: "all" | "first_time" | "none";
	/** Auto-close comments after N days. 0 = never close. */
	commentsClosedAfterDays: number;
	/** Auto-approve comments from authenticated CMS users */
	commentsAutoApproveUsers: boolean;
	/** Whether opening an entry takes an edit lock. Defaults to true. */
	editLocking: boolean;
	createdAt: string;
	updatedAt: string;
}

/**
 * A field definition
 */
export interface Field {
	id: string;
	collectionId: string;
	slug: string;
	label: string;
	type: FieldType;
	/** Raw stored type metadata that this runtime cannot safely interpret. */
	unsupportedType?: UnsupportedFieldType;
	blockTypes?: BlockType[];
	blockTypeFingerprint?: string;
	columnType: ColumnType;
	required: boolean;
	unique: boolean;
	defaultValue?: unknown;
	validation?: FieldValidation;
	widget?: string;
	options?: FieldWidgetOptions;
	sortOrder: number;
	searchable: boolean;
	/** Whether this field has a physical index for structured list queries. */
	indexed: boolean;
	/** Whether this field is translatable (default true). Non-translatable fields are synced across locales. */
	translatable: boolean;
	createdAt: string;
}

/**
 * Input for creating a collection
 */
export interface CreateCollectionInput {
	slug: string;
	label: string;
	labelSingular?: string;
	description?: string;
	icon?: string;
	admin?: CollectionAdminConfig;
	supports?: CollectionSupport[];
	source?: CollectionSource;
	urlPattern?: string;
	routable?: boolean;
	hasSeo?: boolean;
	/** Omit the auto-generated sidebar entry, dashboard quick action, and dashboard Content card row (defaults to false) */
	hidden?: boolean;
	/** Explicit admin sidebar position (omit for the alphabetical fallback) */
	sortOrder?: number | null;
	/** Admin sidebar folder shared with other collections of the same group */
	group?: string | null;
	commentsEnabled?: boolean;
	/** Take an edit lock when an entry is opened (defaults to true) */
	editLocking?: boolean;
}

/**
 * Input for updating a collection
 */
export interface UpdateCollectionInput {
	label?: string;
	labelSingular?: string;
	description?: string;
	icon?: string;
	admin?: CollectionAdminConfig;
	supports?: CollectionSupport[];
	urlPattern?: string | null;
	routable?: boolean;
	hasSeo?: boolean;
	/** Omit the auto-generated sidebar entry, dashboard quick action, and dashboard Content card row */
	hidden?: boolean;
	/** Explicit admin sidebar position; `null` clears it back to alphabetical */
	sortOrder?: number | null;
	/** Admin sidebar folder; `null` moves the collection back inline */
	group?: string | null;
	commentsEnabled?: boolean;
	commentsModeration?: "all" | "first_time" | "none";
	commentsClosedAfterDays?: number;
	commentsAutoApproveUsers?: boolean;
	/** Take an edit lock when an entry is opened */
	editLocking?: boolean;
	/** Field slug for the Title column; `null`/`""` clears back to the default. */
	titleField?: string | null;
	/**
	 * Datetime field slug or system timestamp (`publishedAt`, `createdAt`, or
	 * `updatedAt`) for the Date column; `null`/`""` clears back to the default.
	 */
	dateField?: string | null;
}

/**
 * Input for creating a field
 */
export interface CreateFieldInput {
	slug: string;
	label: string;
	type: FieldType;
	required?: boolean;
	unique?: boolean;
	defaultValue?: unknown;
	validation?: FieldValidation | null;
	widget?: string;
	options?: FieldWidgetOptions;
	sortOrder?: number;
	/** Whether this field should be indexed for search */
	searchable?: boolean;
	/** Create a physical index for structured sorting. */
	indexed?: boolean;
	/** Whether this field is translatable (default true). Non-translatable fields are synced across locales. */
	translatable?: boolean;
}

/**
 * Input for updating a field
 */
export interface UpdateFieldInput {
	label?: string;
	/**
	 * Change the field's type. Only storage-compatible text aliases (`string`,
	 * `text`, and `slug`) can be changed in place. Other changes require an
	 * explicit content migration. Omit to keep the current type.
	 */
	type?: FieldType;
	required?: boolean;
	unique?: boolean;
	defaultValue?: unknown;
	validation?: FieldValidation | null;
	widget?: string;
	options?: FieldWidgetOptions;
	sortOrder?: number;
	/** Whether this field should be indexed for search */
	searchable?: boolean;
	/** Create or remove the physical index used by structured sorting. */
	indexed?: boolean;
	/** Whether this field is translatable (default true). Non-translatable fields are synced across locales. */
	translatable?: boolean;
}

/**
 * A collection with its fields
 */
export interface CollectionWithFields extends Collection {
	fields: Field[];
}

/**
 * Reserved field slugs that cannot be used.
 *
 * Includes names reserved for runtime hydration (`terms`, `bylines`, `byline`)
 * so user-defined fields never shadow the auto-hydrated values on entry.data.
 */
export const RESERVED_FIELD_SLUGS = [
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
	// Runtime-hydrated fields
	"terms",
	"bylines",
	"byline",
];

/**
 * Reserved collection slugs that cannot be used
 */
export const RESERVED_COLLECTION_SLUGS = [
	"content",
	"media",
	"users",
	"revisions",
	"taxonomies",
	"options",
	"audit_logs",
	// Shadowed by the static POST /schema/collections/reorder route: a
	// collection with this slug could never be addressed at its own URL.
	"reorder",
	// Shadowed by the static /content-types/relations admin route, for the same
	// reason: a collection with this slug would be unreachable in the admin.
	"relations",
];

/**
 * Byline custom fields (Discussion #1174).
 *
 * Sites declare site-specific byline metadata (`job_title`, `pronouns`,
 * `twitter_handle`, `company`, …) without touching emdash core. Definitions
 * live in `_emdash_byline_fields`; values in either
 * `_emdash_byline_field_values` (translatable, keyed by `byline_id`) or
 * `_emdash_byline_field_group_values` (non-translatable, keyed by
 * `translation_group`). The per-field `translatable` flag decides which
 * value table is used. See migration 041.
 */

/**
 * The five v1 field types supported on byline custom fields. Deliberately
 * narrower than the content `FieldType` union — bylines don't need
 * `portableText`, `reference`, `image`, etc. v2 may extend this; v1 keeps
 * the storage and UI surfaces small.
 */
export type BylineFieldType = "string" | "text" | "url" | "boolean" | "select";

export const BYLINE_FIELD_TYPES: readonly BylineFieldType[] = [
	"string",
	"text",
	"url",
	"boolean",
	"select",
] as const;

/**
 * Validation rules for a byline custom field. v1 only exposes `options`
 * (the choice list for `select` fields). The shape mirrors the content-
 * field convention so the admin UI patterns transfer.
 */
export interface BylineFieldValidation {
	/** Choices for `select`-type fields. Ignored for other types. */
	options?: string[];
}

/**
 * Runtime shape of a registered byline custom field. Stored in
 * `_emdash_byline_fields` (see migration 041).
 */
export interface BylineFieldDefinition {
	id: string;
	slug: string;
	label: string;
	type: BylineFieldType;
	required: boolean;
	/**
	 * Whether values are stored per-locale (`true`, in
	 * `_emdash_byline_field_values` keyed by `byline_id`) or shared across
	 * every locale variant of the same byline identity (`false`, in
	 * `_emdash_byline_field_group_values` keyed by `translation_group`).
	 * Defaults to `true` at the DB level.
	 */
	translatable: boolean;
	validation: BylineFieldValidation | null;
	sortOrder: number;
	createdAt: string;
	updatedAt: string;
}

/**
 * Input for creating a byline custom field. `slug` and `type` are not
 * updatable post-create — changing either would invalidate stored values.
 */
export interface CreateBylineFieldInput {
	slug: string;
	label: string;
	type: BylineFieldType;
	required?: boolean;
	translatable?: boolean;
	validation?: BylineFieldValidation | null;
	sortOrder?: number;
}

/**
 * Input for updating a byline custom field. `slug` and `type` are
 * intentionally not present — see `CreateBylineFieldInput`.
 */
export interface UpdateBylineFieldInput {
	label?: string;
	required?: boolean;
	translatable?: boolean;
	validation?: BylineFieldValidation | null;
	sortOrder?: number;
}

/**
 * Runtime value type for a byline custom field. The narrow union mirrors
 * what the five v1 field types can produce: `string`/`text`/`url`/`select`
 * → string, `boolean` → boolean, plus `null` for cleared values.
 */
export type CustomFieldValue = string | boolean | null;

/**
 * Reserved byline-field slugs. Two reasons a slug ends up here:
 *
 * 1. **Column collision.** Slugs that match a fixed column on
 *    `_emdash_bylines` (migrations 031 + 040) would shadow that column
 *    on hydration. The first 12 entries cover this.
 * 2. **Route collision.** Static file routes under
 *    `/_emdash/api/admin/byline-fields/` take precedence over the
 *    `[slug].ts` dynamic route in Astro, so a custom field whose slug
 *    matches a sibling static file (e.g. `reorder.ts`) is unreachable
 *    via single-field CRUD — the static route handles only its own
 *    method (POST for `reorder`) and 405s everything else.
 *    `reorder` is the only such sibling today; new sibling routes
 *    (e.g. a hypothetical `import.ts`) must be added here.
 *    `[slug]/usage.ts` lives a level deeper so a slug of `usage` does
 *    not collide — it resolves cleanly to `[slug].ts`.
 *
 * Enforced at the registry layer (Phase 2) and the admin API zod layer
 * (Phase 4) so non-HTTP callers (seeds, scripts) get the same guarantee.
 */
export const RESERVED_BYLINE_FIELD_SLUGS = [
	// 1. Column-collision slugs (matches `_emdash_bylines` fixed columns).
	"id",
	"slug",
	"display_name",
	"bio",
	"avatar_media_id",
	"website_url",
	"user_id",
	"is_guest",
	"locale",
	"translation_group",
	"created_at",
	"updated_at",
	// 2. Route-collision slugs (matches static sibling files of `[slug].ts`).
	"reorder",
] as const;
