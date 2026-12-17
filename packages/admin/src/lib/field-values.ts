/**
 * Checks a content field's value against its definition, as the server does on save, so the
 * editor can stop a save on a field wherever it shows, mounted or not.
 */

import { boundReference } from "./content-editor-draft.js";

const URL_PROTOCOL_PATTERN = /^https?:\/\//;
const SITE_RELATIVE_URL_PATTERN = /^(\/(?![/\\])|#)[^\t\n\r]*$/;
const CONTACT_URL_PATTERN = /^(mailto|tel):\S/i;

export function isValidUrl(val: string): boolean {
	if (SITE_RELATIVE_URL_PATTERN.test(val) || CONTACT_URL_PATTERN.test(val)) return true;
	if (!URL_PROTOCOL_PATTERN.test(val)) return false;
	try {
		const url = new URL(val);
		if (url.protocol !== "http:" && url.protocol !== "https:") return false;
		if (url.hostname.includes("..")) return false;
		return url.hostname.includes(".") || url.hostname === "localhost";
	} catch {
		return false;
	}
}

export interface Bounds {
	min?: number;
	max?: number;
}

function constraintNumber(validation: Record<string, unknown> | undefined, key: string) {
	const value = validation?.[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function lengthConstraints(validation: Record<string, unknown> | undefined): Bounds {
	return {
		min: constraintNumber(validation, "minLength"),
		max: constraintNumber(validation, "maxLength"),
	};
}

export function rangeConstraints(validation: Record<string, unknown> | undefined): Bounds {
	return { min: constraintNumber(validation, "min"), max: constraintNumber(validation, "max") };
}

export function hasBounds({ min, max }: Bounds) {
	return min !== undefined || max !== undefined;
}

export function isOutOfBounds(value: number, { min, max }: Bounds, hasValue: boolean) {
	if (max !== undefined && value > max) return true;
	return hasValue && min !== undefined && value < min;
}

export interface CheckedField {
	kind: string;
	required?: boolean;
	validation?: Record<string, unknown>;
	integer?: boolean;
	unsupportedType?: unknown;
}

export type FieldValueIssue = "required" | "length" | "range" | "integer" | "url";

/**
 * Kinds whose value lives outside the field data or that check their own value: a switch always
 * holds one, and blocks check each block.
 */
function checksOwnValue(field: CheckedField): boolean {
	return (
		field.kind === "boolean" ||
		field.kind === "blocks" ||
		field.kind === "unsupported" ||
		Boolean(field.unsupportedType) ||
		boundReference(field) !== null
	);
}

/**
 * Kinds whose control can be left without ever holding a value. The server skips a field missing
 * from an update, so an entry saved before such a field became required can still be saved.
 */
const VALUELESS_WHEN_UNSET = new Set([
	"portableText",
	"richText",
	"select",
	"multiSelect",
	"image",
	"file",
	"repeater",
]);

function isMissing(field: CheckedField, value: unknown, creating: boolean): boolean {
	if (value === null || value === "") return true;
	return value === undefined && (creating || !VALUELESS_WHEN_UNSET.has(field.kind));
}

/** Why `value` can't be saved in `field`, or null when it can. An empty list is a value. */
export function fieldValueIssue(
	field: CheckedField,
	value: unknown,
	{ creating }: { creating: boolean },
): FieldValueIssue | null {
	if (checksOwnValue(field)) return null;
	if (field.required && isMissing(field, value, creating)) return "required";
	switch (field.kind) {
		case "string":
		case "richText":
			return typeof value === "string" &&
				isOutOfBounds(value.length, lengthConstraints(field.validation), true)
				? "length"
				: null;
		case "number":
			if (typeof value !== "number") return null;
			if (isOutOfBounds(value, rangeConstraints(field.validation), true)) return "range";
			return field.integer && !Number.isInteger(value) ? "integer" : null;
		case "url": {
			const trimmed = typeof value === "string" ? value.trim() : "";
			return trimmed && !isValidUrl(trimmed) ? "url" : null;
		}
		default:
			return null;
	}
}
