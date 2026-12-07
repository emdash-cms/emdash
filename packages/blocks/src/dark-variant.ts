/** Value key that holds a `media_picker`'s dark mode variant. */
export function darkVariantActionId(actionId: string): string {
	return `${actionId}_dark`;
}

export interface DarkVariantCollision {
	/** Index of the `media_picker` whose dark variant key is taken. */
	index: number;
	key: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Find `media_picker` elements with `dark_variant` whose `${action_id}_dark`
 * key is another element's `action_id` in the same list. Both would read and
 * write the same value. Does not descend into repeaters.
 */
export function findDarkVariantCollisions(elements: readonly unknown[]): DarkVariantCollision[] {
	const ids = new Set<string>();
	for (const el of elements) {
		if (isRecord(el) && typeof el.action_id === "string") ids.add(el.action_id);
	}
	const collisions: DarkVariantCollision[] = [];
	for (const [index, el] of elements.entries()) {
		if (!isRecord(el) || el.type !== "media_picker" || el.dark_variant !== true) continue;
		if (typeof el.action_id !== "string") continue;
		const key = darkVariantActionId(el.action_id);
		if (ids.has(key)) collisions.push({ index, key });
	}
	return collisions;
}
