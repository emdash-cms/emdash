export type DarkVariantErrorKind =
	| "invalid"
	| "reserved"
	| "self_collision"
	| "sibling_action_id"
	| "duplicate_dark_action_id";

const RESERVED_DARK_ACTION_IDS = new Set(["url", "id"]);

export interface DarkVariantError {
	/** Index of the `media_picker` element with an invalid or colliding `dark_action_id`. */
	index: number;
	kind: DarkVariantErrorKind;
	message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Find `media_picker` elements whose `dark_action_id` is empty/non-string,
 * uses a reserved editor key (`url`, `id`, or `_`-prefixed), equals its own
 * `action_id`, equals another element's `action_id`, or is shared with another
 * `media_picker`'s `dark_action_id` in the same list.
 * Does not descend into repeaters.
 */
export function findDarkVariantErrors(elements: readonly unknown[]): DarkVariantError[] {
	const actionIds = new Set<string>();
	for (const el of elements) {
		if (isRecord(el) && typeof el.action_id === "string" && el.action_id.length > 0) {
			actionIds.add(el.action_id);
		}
	}

	const seenDarkIds = new Set<string>();
	const issues: DarkVariantError[] = [];
	for (const [index, el] of elements.entries()) {
		if (!isRecord(el) || el.type !== "media_picker" || el.dark_action_id === undefined) continue;
		if (typeof el.dark_action_id !== "string" || el.dark_action_id.length === 0) {
			issues.push({
				index,
				kind: "invalid",
				message: "Field 'dark_action_id' must be a non-empty string",
			});
			continue;
		}
		if (RESERVED_DARK_ACTION_IDS.has(el.dark_action_id) || el.dark_action_id.startsWith("_")) {
			issues.push({
				index,
				kind: "reserved",
				message: `Field 'dark_action_id' ('${el.dark_action_id}') cannot be 'url', 'id', or start with '_'`,
			});
			continue;
		}
		if (el.dark_action_id === el.action_id) {
			issues.push({
				index,
				kind: "self_collision",
				message: "Field 'dark_action_id' must differ from 'action_id'",
			});
			continue;
		}
		if (actionIds.has(el.dark_action_id)) {
			issues.push({
				index,
				kind: "sibling_action_id",
				message: `Field 'dark_action_id' ('${el.dark_action_id}') collides with another field's 'action_id'`,
			});
			continue;
		}
		if (seenDarkIds.has(el.dark_action_id)) {
			issues.push({
				index,
				kind: "duplicate_dark_action_id",
				message: `Field 'dark_action_id' ('${el.dark_action_id}') is already used by another media picker`,
			});
			continue;
		}
		seenDarkIds.add(el.dark_action_id);
	}
	return issues;
}
