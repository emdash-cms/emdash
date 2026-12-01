import { normalizeDatetime } from "../datetime-normalization.js";
import {
	validateContentFields,
	type ContentFieldDefinition,
} from "../schema/content-validation.js";
import type { SeedField } from "./types.js";

/** Field definitions as they will exist after the seed schema phase. */
export function seedContentFields(fields: readonly SeedField[]): ContentFieldDefinition[] {
	return fields.map((field) => ({
		...field,
		required: field.required ?? false,
		validation:
			field.type === "reference" && typeof field.validation?.targetCollection === "string"
				? { ...field.validation, relation: field.validation.relation ?? "seed_reference" }
				: field.validation,
	}));
}

class SeedValueNormalizationError extends Error {
	constructor(
		readonly fieldPath: string,
		error: unknown,
	) {
		super(error instanceof Error ? error.message : "invalid field value");
		this.name = "SeedValueNormalizationError";
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeMediaValue(value: unknown, fieldType: string): unknown {
	if (!isRecord(value)) return value;
	if (!isRecord(value.$media)) {
		if (fieldType === "image" && Object.hasOwn(value, "darkVariant")) {
			return { ...value, darkVariant: normalizeMediaValue(value.darkVariant, "image") };
		}
		return value;
	}

	const media = value.$media;
	const hasUrl = typeof media.url === "string" && media.url.length > 0;
	const hasFile = typeof media.file === "string" && media.file.length > 0;
	if (!hasUrl && !hasFile) return value;

	const normalized: Record<string, unknown> = { id: "seed_media" };
	if (fieldType === "image") {
		if (media.alt !== null && Object.hasOwn(media, "alt")) normalized.alt = media.alt;
		if (media.caption !== null && Object.hasOwn(media, "caption"))
			normalized.caption = media.caption;
	}
	return normalized;
}

function normalizeFieldValue(
	field: Pick<ContentFieldDefinition, "type" | "validation">,
	value: unknown,
	fieldPath: string,
	timezone: string,
): unknown {
	if (value === undefined || value === null) return value;

	if (field.type === "datetime") {
		try {
			return normalizeDatetime(value, timezone).value;
		} catch (error) {
			throw new SeedValueNormalizationError(fieldPath, error);
		}
	}

	if (field.type === "image" || field.type === "file") {
		return normalizeMediaValue(value, field.type);
	}

	if (field.type !== "repeater" || !Array.isArray(value)) return value;
	const subFields = field.validation?.subFields;
	if (!subFields) return value;

	return value.map((row, index) => {
		if (!isRecord(row)) return row;
		const normalizedRow = { ...row };
		for (const subField of subFields) {
			if (!Object.hasOwn(row, subField.slug)) continue;
			normalizedRow[subField.slug] = normalizeFieldValue(
				subField,
				row[subField.slug],
				`${fieldPath}.${index}.${subField.slug}`,
				timezone,
			);
		}
		return normalizedRow;
	});
}

export function validateSeedContentData(
	collection: string,
	fields: readonly ContentFieldDefinition[],
	data: Record<string, unknown>,
	prefix: string,
	timezone = "UTC",
	partial = false,
): string[] {
	// Media descriptors are resolved later, which can download files and write media rows.
	const values = { ...data };
	try {
		for (const field of fields) {
			if (!Object.hasOwn(data, field.slug)) continue;
			values[field.slug] = normalizeFieldValue(field, data[field.slug], field.slug, timezone);
		}

		const result = validateContentFields(collection, fields, values, { partial });
		if (result.ok) return [];
		if (result.error.details) {
			return result.error.details.issues.map(
				(issue) => `${prefix}.${issue.path}: ${issue.message}`,
			);
		}
		return [`${prefix}: ${result.error.message}`];
	} catch (error) {
		if (error instanceof SeedValueNormalizationError) {
			return [`${prefix}.${error.fieldPath}: ${error.message}`];
		}
		return [`${prefix}: ${error instanceof Error ? error.message : "invalid field validation"}`];
	}
}
