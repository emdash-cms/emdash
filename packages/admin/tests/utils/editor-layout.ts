import type { AdminManifest } from "../../src/lib/api/client.js";
import type { EditorLayoutItem, ResolvedEditorLayout } from "../../src/lib/api/schema.js";

type ManifestCollection = AdminManifest["collections"][string];

/** A resolved layout as the server returns it: anything not given is empty, and every key is a default. */
export function resolvedLayout(layout: {
	title?: string | null;
	body?: string | null;
	header?: string[];
	page?: EditorLayoutItem[];
	panel?: EditorLayoutItem[];
}): ResolvedEditorLayout {
	return {
		title: layout.title ?? null,
		body: layout.body ?? null,
		header: layout.header ?? (layout.title ? [layout.title] : []),
		page: layout.page ?? (layout.body ? [layout.body] : []),
		panel: layout.panel ?? [],
		source: { header: "default", page: "default", panel: "default", body: "default" },
	};
}

/** An admin manifest whose one collection has `layout`. */
export function layoutManifest(
	layout: ResolvedEditorLayout,
	options: {
		collection?: string;
		taxonomies?: AdminManifest["taxonomies"];
		extra?: Partial<ManifestCollection>;
	} = {},
): AdminManifest {
	const collection = options.collection ?? "posts";
	return {
		version: "1.0.0",
		hash: "hash",
		authMode: "passkey",
		collections: {
			[collection]: {
				label: "Posts",
				labelSingular: "Post",
				supports: [],
				hasSeo: false,
				fields: {},
				resolvedEditorLayout: layout,
				...options.extra,
			},
		},
		plugins: {},
		taxonomies: options.taxonomies ?? [],
	};
}
