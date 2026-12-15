/**
 * Which collections hold visual builder page layouts, and where.
 *
 * Kept apart from the store so content validation can use it without loading
 * the store's dependencies.
 */

import type { CollectionWithFields } from "../schema/types.js";

/** The entry field that holds a page's layout document. */
export const PAGE_LAYOUT_FIELD = "layout";

/**
 * Whether a collection can hold page layouts: it keeps revisions, so a draft
 * save stays off the live row, and it has a JSON field for the layout.
 */
export function holdsPageLayouts(
	collection: Pick<CollectionWithFields, "supports" | "fields">,
): boolean {
	return (
		collection.supports.includes("revisions") &&
		collection.fields.some((field) => field.slug === PAGE_LAYOUT_FIELD && field.type === "json")
	);
}
