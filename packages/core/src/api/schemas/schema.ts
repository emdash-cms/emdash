import { z } from "zod";

import {
	MAX_COLLECTION_GROUP_LENGTH,
	MAX_COLLECTION_ICON_LENGTH,
	MAX_COLLECTION_LIST_COLUMNS,
} from "../../schema/types.js";
import { compileUrlPattern } from "../../schema/url-pattern.js";
import { slugPattern } from "./common.js";

// ---------------------------------------------------------------------------
// Schema (collections & fields): Input schemas
// ---------------------------------------------------------------------------

const collectionSupportValues = z.enum([
	"drafts",
	"revisions",
	"preview",
	"scheduling",
	"no-scheduling",
	"search",
	"seo",
]);

const collectionSourcePattern = /^(template:.+|import:.+|manual|discovered|seed)$/;

const collectionListColumns = z.array(
	z.string().min(1).max(63).regex(slugPattern, "Invalid field slug format"),
);

const systemDateField = z.enum(["publishedAt", "createdAt", "updatedAt"]);
const collectionDateField = z.union([
	systemDateField,
	z.string().min(1).max(63).regex(slugPattern, "Invalid field slug format"),
]);

const collectionAdminInputConfig = z.object({
	listColumns: collectionListColumns
		.max(
			MAX_COLLECTION_LIST_COLUMNS,
			`At most ${MAX_COLLECTION_LIST_COLUMNS} list columns are allowed`,
		)
		.optional(),
	quickCreate: z.boolean().optional(),
});

const collectionAdminResponseConfig = z.object({
	listColumns: collectionListColumns.optional(),
	quickCreate: z.boolean().optional(),
});

const fieldTypeValues = z.enum([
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
]);

const repeaterSubFieldValidation = z.object({
	allowedMimeTypes: z
		.array(
			z.string().regex(/^[a-z0-9][a-z0-9!#$&^_+\-.]*\/[a-z0-9!#$&^_+\-.]*$/i, "Invalid MIME type"),
		)
		.min(1, "allowedMimeTypes must not be empty — omit the field to allow all types")
		.max(64, "allowedMimeTypes may contain at most 64 entries")
		.optional(),
});

const repeaterSubFieldSchema = z
	.object({
		slug: z.string().min(1).max(63).regex(slugPattern, "Invalid slug format"),
		// Keep in sync with REPEATER_SUB_FIELD_TYPES in schema/types.ts.
		// ("url" was already a documented sub-field type but missing here.)
		type: z.enum([
			"string",
			"text",
			"url",
			"number",
			"integer",
			"boolean",
			"datetime",
			"select",
			"image",
		]),
		label: z.string().min(1),
		required: z.boolean().optional(),
		options: z.array(z.string()).optional(),
		validation: repeaterSubFieldValidation
			.nullish()
			.transform((value) => value ?? undefined)
			.pipe(repeaterSubFieldValidation.optional()),
		darkVariant: z.boolean().optional(),
	})
	.superRefine((subField, ctx) => {
		if (subField.darkVariant !== undefined && subField.type !== "image") {
			ctx.addIssue({
				code: "custom",
				path: ["darkVariant"],
				message: `darkVariant is not supported for type "${subField.type}"`,
			});
		}
	});

const urlPatternValue = z.string().superRefine((pattern, ctx) => {
	try {
		compileUrlPattern(pattern);
	} catch (error) {
		ctx.addIssue({
			code: "custom",
			message: error instanceof Error ? error.message : "Invalid URL pattern",
		});
	}
});

const fieldValidation = z
	.object({
		required: z.boolean().optional(),
		min: z.number().optional(),
		max: z.number().optional(),
		minLength: z.number().int().min(0).optional(),
		maxLength: z.number().int().min(0).optional(),
		pattern: z.string().optional(),
		options: z.array(z.string()).optional(),
		subFields: z.array(repeaterSubFieldSchema).min(1).optional(),
		minItems: z.number().int().min(0).optional(),
		maxItems: z.number().int().min(1).optional(),
		allowedMimeTypes: z
			.array(
				z
					.string()
					.regex(/^[a-z0-9][a-z0-9!#$&^_+\-.]*\/[a-z0-9!#$&^_+\-.]*$/i, "Invalid MIME type"),
			)
			.min(1, "allowedMimeTypes must not be empty — omit the field to allow all types")
			.max(64, "allowedMimeTypes may contain at most 64 entries")
			.optional(),
		// Reference fields: the picker targets a collection and may allow more
		// than one entry. Without these keys Zod strips them and the create
		// handler rejects the field for a missing target collection.
		targetCollection: z.string().min(1).optional(),
		multiple: z.boolean().optional(),
		// Reference fields: bind to an existing relation instead of creating one,
		// and say which of its ends this collection sits on.
		relation: z
			.string()
			.min(1)
			.max(63)
			.regex(slugPattern, "Invalid relation slug format")
			.optional(),
		relationSide: z.enum(["parent", "child"]).optional(),
		allowedTypes: z.array(z.string().min(1).max(63).regex(slugPattern)).optional(),
		retiredTypes: z.array(z.string().min(1).max(63).regex(slugPattern)).optional(),
	})
	.superRefine((validation, ctx) => {
		for (const [minimum, maximum] of [
			["min", "max"],
			["minLength", "maxLength"],
			["minItems", "maxItems"],
		] as const) {
			const minimumValue = validation[minimum];
			const maximumValue = validation[maximum];
			if (minimumValue !== undefined && maximumValue !== undefined && minimumValue > maximumValue) {
				ctx.addIssue({
					code: "custom",
					path: [maximum],
					message: `${maximum} must be greater than or equal to ${minimum}`,
				});
			}
		}

		if (validation.pattern !== undefined) {
			try {
				RegExp(validation.pattern);
			} catch {
				ctx.addIssue({
					code: "custom",
					path: ["pattern"],
					message: "Invalid validation pattern",
				});
			}
		}
	})
	.optional();

const fieldWidgetOptions = z.record(z.string(), z.unknown()).optional();

/** Admin sidebar folder label; an empty string clears it like `null`. */
const navGroupValue = z.string().trim().max(MAX_COLLECTION_GROUP_LENGTH);

/**
 * Passed through as sent: `applyEditorLayoutUpdate` rejects anything but an
 * object or null with INVALID_EDITOR_LAYOUT, naming the field and the fix.
 */
const editorLayoutInput = z.unknown().meta({
	description:
		"An object or null: where each field shows in the content editor, as `header`, `page` and `panel` lists and the `body` field. Each key sent replaces that key; a key set to null returns to its default; null removes the whole setting. Any other value fails with INVALID_EDITOR_LAYOUT.",
});

const readOnlyResolvedEditorLayout = z.unknown().meta({
	description: "Read-only. Sending it fails with INVALID_EDITOR_LAYOUT; set editorLayout instead.",
});

export const createCollectionBody = z
	.object({
		slug: z.string().min(1).max(63).regex(slugPattern, "Invalid slug format"),
		label: z.string().min(1),
		labelSingular: z.string().optional(),
		description: z.string().optional(),
		icon: z.string().trim().max(MAX_COLLECTION_ICON_LENGTH).optional(),
		admin: collectionAdminInputConfig.optional(),
		supports: z.array(collectionSupportValues).optional(),
		source: z.string().regex(collectionSourcePattern).optional(),
		urlPattern: urlPatternValue.optional(),
		routable: z.boolean().optional(),
		hasSeo: z.boolean().optional(),
		hidden: z.boolean().optional(),
		sortOrder: z.number().int().nullish(),
		editLocking: z.boolean().optional(),
		group: navGroupValue.nullish(),
		editorLayout: editorLayoutInput.optional().meta({
			description:
				"Not accepted on create, because the fields don't exist yet. Set it with an update.",
		}),
		resolvedEditorLayout: readOnlyResolvedEditorLayout.optional(),
	})
	.meta({ id: "CreateCollectionBody" });

export const updateCollectionBody = z
	.object({
		label: z.string().min(1).optional(),
		labelSingular: z.string().optional(),
		description: z.string().optional(),
		icon: z.string().trim().max(MAX_COLLECTION_ICON_LENGTH).optional(),
		admin: collectionAdminInputConfig.optional(),
		supports: z.array(collectionSupportValues).optional(),
		urlPattern: z.string().nullish(),
		routable: z.boolean().optional(),
		hasSeo: z.boolean().optional(),
		hidden: z.boolean().optional(),
		sortOrder: z.number().int().nullish(),
		group: navGroupValue.nullish(),
		commentsEnabled: z.boolean().optional(),
		commentsModeration: z.enum(["all", "first_time", "none"]).optional(),
		commentsClosedAfterDays: z.number().int().min(0).optional(),
		commentsAutoApproveUsers: z.boolean().optional(),
		editLocking: z.boolean().optional(),
		titleField: z.string().min(1).max(63).regex(slugPattern, "Invalid field slug format").nullish(),
		/** Datetime field slug or a system timestamp for the admin list Date column. */
		dateField: collectionDateField.nullish(),
		editorLayout: editorLayoutInput.optional(),
		resolvedEditorLayout: readOnlyResolvedEditorLayout.optional(),
	})
	.meta({ id: "UpdateCollectionBody" });

export const createFieldBody = z
	.object({
		slug: z.string().min(1).max(63).regex(slugPattern, "Invalid slug format"),
		label: z.string().min(1),
		type: fieldTypeValues,
		required: z.boolean().optional(),
		unique: z.boolean().optional(),
		defaultValue: z.unknown().optional(),
		validation: fieldValidation.nullable(),
		widget: z.string().optional(),
		options: fieldWidgetOptions,
		sortOrder: z.number().int().min(0).optional(),
		searchable: z.boolean().optional(),
		indexed: z.boolean().optional(),
		translatable: z.boolean().optional(),
	})
	.meta({ id: "CreateFieldBody" });

export const updateFieldBody = z
	.object({
		label: z.string().min(1).optional(),
		type: fieldTypeValues.optional(),
		required: z.boolean().optional(),
		unique: z.boolean().optional(),
		defaultValue: z.unknown().optional(),
		validation: fieldValidation.nullable(),
		widget: z.string().optional(),
		options: fieldWidgetOptions,
		sortOrder: z.number().int().min(0).optional(),
		searchable: z.boolean().optional(),
		indexed: z.boolean().optional(),
		translatable: z.boolean().optional(),
	})
	.meta({ id: "UpdateFieldBody" });

export const fieldReorderBody = z
	.object({
		fieldSlugs: z.array(z.string().min(1)),
	})
	.meta({ id: "FieldReorderBody" });

export const collectionReorderBody = z
	.object({
		/** Full desired sidebar order. Collections left out fall back to alphabetical. */
		slugs: z.array(z.string().min(1)),
	})
	.meta({ id: "CollectionReorderBody" });

export const orphanRegisterBody = z
	.object({
		label: z.string().optional(),
		labelSingular: z.string().optional(),
		description: z.string().optional(),
	})
	.meta({ id: "OrphanRegisterBody" });

export const schemaExportQuery = z.object({
	format: z.string().optional(),
});

const blockFieldTypeValues = z.enum([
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
	"repeater",
]);

const blockFieldValidation = z
	.object({
		min: z.number().optional(),
		max: z.number().optional(),
		minLength: z.number().int().min(0).optional(),
		maxLength: z.number().int().min(0).optional(),
		pattern: z.string().optional(),
		options: z.array(z.string()).optional(),
		subFields: z.array(repeaterSubFieldSchema).min(1).optional(),
		minItems: z.number().int().min(0).optional(),
		maxItems: z.number().int().min(1).optional(),
		allowedMimeTypes: z.array(z.string()).min(1).max(64).optional(),
	})
	.strict()
	.optional();

export const blockFieldDefinitionSchema = z
	.object({
		slug: z.string().min(1).max(63).regex(slugPattern, "Invalid field slug format"),
		label: z.string().min(1).max(200),
		type: blockFieldTypeValues,
		required: z.boolean().optional(),
		defaultValue: z.unknown().optional(),
		validation: blockFieldValidation,
		options: z.object({ darkVariant: z.boolean().optional() }).strict().optional(),
	})
	.strict();

export const createBlockTypeBody = z
	.object({
		slug: z.string().min(1).max(63).regex(slugPattern, "Invalid block type slug format"),
		label: z.string().min(1).max(200),
		description: z.string().optional(),
		icon: z.string().optional(),
		category: z.string().optional(),
		fields: z.array(blockFieldDefinitionSchema),
	})
	.strict()
	.meta({ id: "CreateBlockTypeBody" });

export const updateBlockTypeBody = z
	.object({
		expectedFingerprint: z.string().min(1),
		label: z.string().min(1).max(200).optional(),
		description: z.string().nullish(),
		icon: z.string().nullish(),
		category: z.string().nullish(),
		fields: z.array(blockFieldDefinitionSchema).optional(),
		breaking: z.boolean().optional(),
	})
	.strict()
	.meta({ id: "UpdateBlockTypeBody" });

export const activateBlockTypeVersionBody = z
	.object({ expectedFingerprint: z.string().min(1) })
	.strict()
	.meta({ id: "ActivateBlockTypeVersionBody" });

export const collectionGetQuery = z.object({
	includeFields: z
		.string()
		.transform((v) => v === "true")
		.optional(),
});

// ---------------------------------------------------------------------------
// Schema: Response schemas
// ---------------------------------------------------------------------------

export const collectionSchema = z
	.object({
		id: z.string(),
		slug: z.string(),
		label: z.string(),
		labelSingular: z.string().nullable(),
		description: z.string().nullable(),
		icon: z.string().nullable(),
		admin: collectionAdminResponseConfig.optional(),
		supports: z.array(z.string()),
		source: z.string().nullable(),
		urlPattern: z.string().nullable(),
		routable: z.boolean(),
		hasSeo: z.boolean(),
		hidden: z.boolean(),
		sortOrder: z.number().int().nullable(),
		editLocking: z.boolean(),
		group: z.string().nullish(),
		createdAt: z.string(),
		updatedAt: z.string(),
		titleField: z.string().nullish(),
		dateField: z.string().nullish(),
		editorLayout: z.record(z.string(), z.unknown()).optional(),
	})
	.meta({ id: "Collection" });

const editorLayoutItemSchema = z.union([
	z.string(),
	z
		.object({ id: z.string(), label: z.string(), fields: z.array(z.string()) })
		.meta({ id: "EditorLayoutGroup" }),
]);
const editorLayoutSourceSchema = z.enum(["explicit", "default"]);

export const resolvedEditorLayoutSchema = z
	.object({
		title: z.string().nullable(),
		body: z.string().nullable(),
		header: z.array(z.string()),
		page: z.array(editorLayoutItemSchema),
		panel: z.array(editorLayoutItemSchema),
		source: z.object({
			header: editorLayoutSourceSchema,
			page: editorLayoutSourceSchema,
			panel: editorLayoutSourceSchema,
			body: editorLayoutSourceSchema,
		}),
		notShown: z
			.array(z.object({ item: z.string(), reason: z.string() }))
			.optional()
			.meta({
				description:
					"Header parts that editorLayout lists but that don't show, with the reason. Absent when they all show.",
			}),
	})
	.meta({ id: "ResolvedEditorLayout" });

const collectionWithLayoutSchema = collectionSchema.extend({
	resolvedEditorLayout: resolvedEditorLayoutSchema,
});

export const fieldSchema = z
	.object({
		id: z.string(),
		collectionId: z.string(),
		slug: z.string(),
		label: z.string(),
		type: fieldTypeValues,
		required: z.boolean(),
		unique: z.boolean(),
		defaultValue: z.unknown().nullable(),
		validation: z.record(z.string(), z.unknown()).nullable(),
		widget: z.string().nullable(),
		options: z.record(z.string(), z.unknown()).nullable(),
		blockTypes: z.array(z.lazy(() => blockTypeSchema)).optional(),
		blockTypeFingerprint: z.string().optional(),
		sortOrder: z.number().int(),
		searchable: z.boolean(),
		indexed: z.boolean(),
		translatable: z.boolean(),
		createdAt: z.string(),
		updatedAt: z.string(),
	})
	.meta({ id: "Field" });

export const collectionResponseSchema = z
	.object({ item: collectionSchema })
	.meta({ id: "CollectionResponse" });

export const collectionWithFieldsResponseSchema = z
	.object({
		item: collectionWithLayoutSchema.extend({ fields: z.array(fieldSchema) }),
	})
	.meta({ id: "CollectionWithFieldsResponse" });

export const collectionWithLayoutResponseSchema = z
	.object({ item: collectionWithLayoutSchema })
	.meta({ id: "CollectionWithLayoutResponse" });

export const collectionListResponseSchema = z
	.object({ items: z.array(collectionSchema) })
	.meta({ id: "CollectionListResponse" });

export const fieldResponseSchema = z.object({ item: fieldSchema }).meta({ id: "FieldResponse" });

export const fieldListResponseSchema = z
	.object({ items: z.array(fieldSchema) })
	.meta({ id: "FieldListResponse" });

export const blockTypeVersionSchema = z
	.object({
		id: z.string(),
		blockTypeId: z.string(),
		version: z.number().int().positive(),
		fields: z.array(blockFieldDefinitionSchema),
		fingerprint: z.string(),
		active: z.boolean(),
		unsupportedTypes: z.array(z.object({ type: z.string(), path: z.string() }).strict()).optional(),
		createdAt: z.string(),
		updatedAt: z.string(),
	})
	.meta({ id: "BlockTypeVersion" });

export const blockTypeSchema = z
	.object({
		id: z.string(),
		slug: z.string(),
		label: z.string(),
		description: z.string().optional(),
		icon: z.string().optional(),
		category: z.string().optional(),
		currentVersion: z.number().int().positive(),
		source: z.enum(["user", "seed"]),
		versions: z.array(blockTypeVersionSchema),
		createdAt: z.string(),
		updatedAt: z.string(),
	})
	.meta({ id: "BlockType" });

export const blockTypeResponseSchema = z
	.object({ item: blockTypeSchema })
	.meta({ id: "BlockTypeResponse" });

export const blockTypeListResponseSchema = z
	.object({ items: z.array(blockTypeSchema) })
	.meta({ id: "BlockTypeListResponse" });

export const orphanedTableSchema = z
	.object({
		slug: z.string(),
		tableName: z.string(),
		rowCount: z.number().int(),
	})
	.meta({ id: "OrphanedTable" });

export const orphanedTableListResponseSchema = z
	.object({ items: z.array(orphanedTableSchema) })
	.meta({ id: "OrphanedTableListResponse" });
