import type { z } from "zod";

import type { Field } from "./types.js";
import { generateZodSchema } from "./zod-generator.js";

export type ContentFieldDefinition = Pick<
	Field,
	"slug" | "type" | "required" | "defaultValue" | "validation" | "unsupportedType"
>;

export interface ContentValidationIssue {
	path: string;
	code: string;
	message: string;
	origin?: string;
	minimum?: number;
	maximum?: number;
	format?: string;
}

/**
 * Format a Zod issue path into a human-readable field reference, e.g.
 * `tags`, `tags.1`, `image.alt`.
 */
function formatIssuePath(path: ReadonlyArray<PropertyKey>): string {
	if (path.length === 0) return "(root)";
	return path.map((seg) => String(seg)).join(".");
}

function isSubFieldPath(
	path: ReadonlyArray<PropertyKey>,
	fieldTypes: ReadonlyMap<string, string>,
): boolean {
	return path.length === 3 && fieldTypes.get(String(path[0])) === "repeater";
}

function isFieldOrSubFieldPath(
	path: ReadonlyArray<PropertyKey>,
	fieldTypes: ReadonlyMap<string, string>,
): boolean {
	return path.length === 1 || isSubFieldPath(path, fieldTypes);
}

function fromZodIssue(
	issue: z.core.$ZodIssue,
	fieldTypes: ReadonlyMap<string, string>,
): ContentValidationIssue {
	const result: ContentValidationIssue = {
		path: formatIssuePath(issue.path),
		code: issue.code,
		message: issue.message,
	};
	switch (issue.code) {
		case "invalid_type":
		case "invalid_union":
		case "invalid_value":
			// Zod reports a missing or null value as a type, union or option
			// mismatch. A key missing inside a value, such as a Portable Text
			// block's `_type`, leaves the value malformed rather than the field empty.
			if (issue.input == null && isFieldOrSubFieldPath(issue.path, fieldTypes)) {
				result.code = "required";
			}
			break;
		case "too_small":
			result.origin = issue.origin;
			if (typeof issue.minimum === "number") result.minimum = issue.minimum;
			// A required repeater sub-field rejects "" as a one-character minimum.
			if (issue.input === "" && isSubFieldPath(issue.path, fieldTypes)) {
				result.code = "required";
			}
			break;
		case "too_big":
			result.origin = issue.origin;
			if (typeof issue.maximum === "number") result.maximum = issue.maximum;
			break;
		case "invalid_format":
			result.format = issue.format;
			break;
	}
	return result;
}

/** Validate field values without querying reference targets. */
export function validateContentFields(
	collection: string,
	fields: readonly ContentFieldDefinition[],
	data: Record<string, unknown>,
	options: { partial?: boolean } = {},
) {
	const issues: ContentValidationIssue[] = [];
	const unsupportedField = fields.find((field) => field.unsupportedType);
	if (unsupportedField?.unsupportedType) {
		const { type, path } = unsupportedField.unsupportedType;
		return {
			ok: false as const,
			error: {
				code: "UNSUPPORTED_FIELD_TYPE" as const,
				message: `Collection '${collection}' field '${unsupportedField.slug}' uses unsupported field type '${type}' at '${path}'`,
			},
		};
	}

	// Detect unknown keys explicitly so callers get a useful error rather
	// than silently dropped data. Leading-underscore keys (e.g. `_slug`,
	// `_rev`) are reserved for internal handler/runtime use and aren't real
	// fields; skip them.
	const knownFields = new Set(fields.map((f) => f.slug));
	for (const key of Object.keys(data)) {
		if (key.startsWith("_")) continue;
		if (!knownFields.has(key)) {
			issues.push({
				path: key,
				code: "unknown_field",
				message: `unknown field on collection '${collection}'`,
			});
		}
	}

	// Zod handles type, enum, length and missing-required (in non-partial
	// mode) checks. Empty-string handling for required string fields is
	// done as a separate pass below since Zod's `z.string()` accepts "".
	const baseSchema = generateZodSchema({ fields });
	const schema = options.partial ? baseSchema.partial() : baseSchema;
	const parsed = schema.safeParse(data, { reportInput: true });
	if (!parsed.success) {
		const fieldTypes = new Map(fields.map((f) => [f.slug, f.type]));
		for (const issue of parsed.error.issues) {
			issues.push(fromZodIssue(issue, fieldTypes));
		}
	}

	// Empty-string-on-required check. In create mode (partial=false) Zod
	// already catches missing/null for required fields, but `z.string()`
	// happily accepts "". In update mode (partial=true) the field is only
	// checked if it's present in `data`.
	for (const field of fields) {
		if (!field.required) continue;
		const present = Object.hasOwn(data, field.slug);
		if (options.partial && !present) continue;
		if (data[field.slug] === "") {
			issues.push({
				path: field.slug,
				code: "required",
				message: "required (empty value not allowed)",
			});
		}
	}

	if (issues.length === 0) return { ok: true as const };
	return {
		ok: false as const,
		error: {
			code: "VALIDATION_ERROR" as const,
			message: issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "),
			details: { issues },
		},
	};
}
