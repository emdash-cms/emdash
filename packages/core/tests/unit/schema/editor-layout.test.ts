import { describe, expect, it } from "vitest";

import {
	applyEditorLayoutUpdate,
	exportableEditorLayout,
	parseStoredEditorLayout,
	pruneEditorLayout,
	resolveEditorLayout,
	type EditorLayoutField,
	type ResolvedEditorLayout,
	type StoredEditorLayout,
} from "../../../src/schema/editor-layout.js";
import type { FieldType } from "../../../src/schema/types.js";

function field(slug: string, type: FieldType, widget?: string): EditorLayoutField {
	return widget ? { slug, type, widget } : { slug, type };
}

const blogPosts = [
	field("title", "string"),
	field("featured_image", "image"),
	field("content", "portableText"),
	field("excerpt", "text"),
];
const blogTaxonomies = ["category", "tag"];

const pages = [field("title", "string"), field("content", "portableText")];

const marketingPages = [field("title", "string"), field("content", "blocks")];

const projects = [
	field("title", "string"),
	field("featured_image", "image"),
	field("summary", "text"),
	field("client", "string"),
	field("year", "string"),
	field("url", "url"),
	field("featured", "boolean"),
	field("content", "portableText"),
	field("gallery", "repeater"),
];

const defaults = { header: "default", page: "default", panel: "default", body: "default" } as const;

interface ResolverCase {
	name: string;
	fields: EditorLayoutField[];
	taxonomies?: string[];
	otherTaxonomies?: string[];
	titleField?: string;
	editorLayout?: StoredEditorLayout;
	expected: ResolvedEditorLayout;
}

const cases: ResolverCase[] = [
	{
		name: "blog posts with the header their seed declares",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: {
			header: [
				"terms:tag",
				"title",
				"excerpt",
				"bylines",
				"publishedAt",
				"readingTime",
				"featured_image",
			],
		},
		expected: {
			title: "title",
			body: "content",
			header: [
				"terms:tag",
				"title",
				"excerpt",
				"bylines",
				"publishedAt",
				"readingTime",
				"featured_image",
			],
			page: ["content"],
			panel: [],
			source: { ...defaults, header: "explicit" },
		},
	},
	{
		name: "starter posts with the header and panel their seed declares",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: {
			header: ["featured_image", "title", "publishedAt", "terms:category"],
			panel: ["excerpt"],
		},
		expected: {
			title: "title",
			body: "content",
			header: ["featured_image", "title", "publishedAt", "terms:category"],
			page: ["content"],
			panel: ["excerpt"],
			source: { ...defaults, header: "explicit", panel: "explicit" },
		},
	},
	{
		name: "portfolio projects with the header and panel their seed declares",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: {
			header: ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
			panel: ["featured"],
		},
		expected: {
			title: "title",
			body: "content",
			header: ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
			page: ["content", "gallery"],
			panel: ["featured"],
			source: { header: "explicit", page: "default", panel: "explicit", body: "default" },
		},
	},
	{
		name: "default-seed posts without a layout",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		expected: {
			title: "title",
			body: "content",
			header: [
				"terms",
				"title",
				"excerpt",
				"bylines",
				"publishedAt",
				"readingTime",
				"featured_image",
			],
			page: ["content"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "default-seed pages without a layout or taxonomies",
		fields: pages,
		expected: {
			title: "title",
			body: "content",
			header: ["title"],
			page: ["content"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "marketing pages, whose blocks field is not a body",
		fields: marketingPages,
		expected: {
			title: "title",
			body: null,
			header: ["title"],
			page: ["content"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "a Portable Text body named body",
		fields: [field("title", "string"), field("body", "portableText")],
		expected: {
			title: "title",
			body: "body",
			header: ["title"],
			page: ["body"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "a collection with no title or body",
		fields: [field("name", "text"), field("price", "number")],
		expected: {
			title: null,
			body: null,
			header: [],
			page: ["name", "price"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "a titleField naming a text field, which stays an ordinary field",
		fields: [field("headline", "text"), field("title", "string"), field("content", "portableText")],
		titleField: "headline",
		expected: {
			title: null,
			body: "content",
			header: [],
			page: ["headline", "title", "content"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "a titleField naming a slug field",
		fields: [field("handle", "slug"), field("title", "string")],
		titleField: "handle",
		expected: {
			title: "handle",
			body: null,
			header: ["handle"],
			page: ["title"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "a header without the title",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: { header: ["excerpt", "featured_image"] },
		expected: {
			title: "title",
			body: "content",
			header: ["title", "excerpt", "featured_image"],
			page: ["content"],
			panel: [],
			source: { ...defaults, header: "explicit" },
		},
	},
	{
		name: "terms together with terms:tag",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: { header: ["terms:tag", "title", "terms"] },
		expected: {
			title: "title",
			body: "content",
			header: ["title", "terms"],
			page: ["featured_image", "content", "excerpt"],
			panel: [],
			source: { ...defaults, header: "explicit" },
			notShown: [{ item: "terms:tag", reason: '"terms" already shows every taxonomy.' }],
		},
	},
	{
		name: "terms:<taxonomy> for a taxonomy the collection doesn't have",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: { header: ["title", "terms:genre", "bylines"] },
		expected: {
			title: "title",
			body: "content",
			header: ["title", "bylines"],
			page: ["featured_image", "content", "excerpt"],
			panel: [],
			source: { ...defaults, header: "explicit" },
			notShown: [
				{
					item: "terms:genre",
					reason: 'There is no taxonomy named "genre". This collection has: category, tag.',
				},
			],
		},
	},
	{
		name: "terms in a collection without taxonomies",
		fields: pages,
		editorLayout: { header: ["terms", "title"] },
		expected: {
			title: "title",
			body: "content",
			header: ["title"],
			page: ["content"],
			panel: [],
			source: { ...defaults, header: "explicit" },
			notShown: [
				{
					item: "terms",
					reason:
						"This collection has no taxonomies. Add it to a taxonomy's collections to show its terms.",
				},
			],
		},
	},
	{
		name: "readingTime without a body",
		fields: marketingPages,
		editorLayout: { header: ["title", "readingTime", "bylines"] },
		expected: {
			title: "title",
			body: null,
			header: ["title", "bylines"],
			page: ["content"],
			panel: [],
			source: { ...defaults, header: "explicit" },
			notShown: [
				{
					item: "readingTime",
					reason:
						"This collection has no body to measure. Add a Portable Text field and set editorLayout.body to it.",
				},
			],
		},
	},
	{
		name: "readingTime without a body or a field named content",
		fields: [field("title", "string")],
		editorLayout: { header: ["title", "readingTime"] },
		expected: {
			title: "title",
			body: null,
			header: ["title"],
			page: [],
			panel: [],
			source: { ...defaults, header: "explicit" },
			notShown: [
				{
					item: "readingTime",
					reason:
						'This collection has no body to measure. Add a Portable Text field named "content".',
				},
			],
		},
	},
	{
		name: "body set to false",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: { body: false },
		expected: {
			title: "title",
			body: null,
			header: ["terms", "title", "excerpt", "bylines", "publishedAt", "featured_image"],
			page: ["content"],
			panel: [],
			source: { ...defaults, body: "explicit" },
		},
	},
	{
		name: "body naming another Portable Text field",
		fields: [
			field("title", "string"),
			field("intro", "portableText"),
			field("content", "portableText"),
		],
		editorLayout: { body: "intro" },
		expected: {
			title: "title",
			body: "intro",
			header: ["title"],
			page: ["intro", "content"],
			panel: [],
			source: { ...defaults, body: "explicit" },
		},
	},
	{
		name: "a Portable Text field with a custom widget, which is not a body",
		fields: [
			field("title", "string"),
			field("content", "portableText", "markdown"),
			field("body", "portableText"),
		],
		expected: {
			title: "title",
			body: "body",
			header: ["title"],
			page: ["content", "body"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "a default header field listed in the panel",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: { panel: ["excerpt"] },
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			page: ["content"],
			panel: ["excerpt"],
			source: { ...defaults, panel: "explicit" },
		},
	},
	{
		name: "a default header field listed in a page group",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: { page: [{ id: "media", label: "Media", fields: ["featured_image"] }] },
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title", "excerpt", "bylines", "publishedAt", "readingTime"],
			page: ["content", { id: "media", label: "Media", fields: ["featured_image"] }],
			panel: [],
			source: { ...defaults, page: "explicit" },
		},
	},
	{
		name: "a group holding the body",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: { page: [{ id: "main", label: "Main", fields: ["content", "excerpt"] }] },
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			page: ["content", { id: "main", label: "Main", fields: ["excerpt"] }],
			panel: [],
			source: { ...defaults, page: "explicit" },
		},
	},
	{
		name: "an empty group",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: {
			panel: [
				{ id: "notes", label: "Notes", fields: [] },
				{ id: "inventory", label: "Inventory", fields: ["sku"] },
				"featured",
			],
		},
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			page: ["summary", "client", "year", "url", "content", "gallery"],
			panel: ["featured"],
			source: { ...defaults, panel: "explicit" },
		},
	},
	{
		name: "a repeated group ID",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: {
			panel: [
				{ id: "info", label: "Info", fields: ["featured"] },
				{ id: "info", label: "Again", fields: ["client"] },
			],
		},
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			page: ["summary", "client", "year", "url", "content", "gallery"],
			panel: [{ id: "info", label: "Info", fields: ["featured"] }],
			source: { ...defaults, panel: "explicit" },
		},
	},
	{
		name: "a group ID repeated between the panel and the page",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: {
			panel: [{ id: "info", label: "Info", fields: ["featured"] }],
			page: [{ id: "info", label: "Info", fields: ["client"] }],
		},
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			page: ["content", "summary", "client", "year", "url", "gallery"],
			panel: [{ id: "info", label: "Info", fields: ["featured"] }],
			source: { ...defaults, page: "explicit", panel: "explicit" },
		},
	},
	{
		name: "stale names of deleted fields",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: {
			header: ["title", "subtitle", "client"],
			panel: ["old_flag", "featured"],
			body: "old_body",
		},
		expected: {
			title: "title",
			body: "content",
			header: ["title", "client"],
			page: ["featured_image", "summary", "year", "url", "content", "gallery"],
			panel: ["featured"],
			source: { header: "explicit", page: "default", panel: "explicit", body: "explicit" },
		},
	},
	{
		name: "fields of a type their place doesn't accept",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: {
			header: ["title", "gallery"],
			panel: ["content", "featured", "title"],
			body: "gallery",
		},
		expected: {
			title: "title",
			body: "content",
			header: ["title"],
			page: ["featured_image", "summary", "client", "year", "url", "content", "gallery"],
			panel: ["featured"],
			source: { header: "explicit", page: "default", panel: "explicit", body: "explicit" },
		},
	},
	{
		name: "a field repeated across the panel and the page",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: { panel: ["featured", "featured"], page: ["featured", "gallery"] },
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			page: ["content", "gallery", "summary", "client", "year", "url"],
			panel: ["featured"],
			source: { ...defaults, page: "explicit", panel: "explicit" },
		},
	},
	{
		name: "fields that no list places, after an unplaced body",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: { header: ["title", "summary"], page: ["gallery"], panel: ["featured"] },
		expected: {
			title: "title",
			body: "content",
			header: ["title", "summary"],
			page: ["content", "gallery", "featured_image", "client", "year", "url"],
			panel: ["featured"],
			source: { header: "explicit", page: "explicit", panel: "explicit", body: "default" },
		},
	},
	{
		name: "a body listed on the page, which keeps its position",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: { page: ["gallery", "content"] },
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			page: ["gallery", "content", "summary", "client", "year", "url", "featured"],
			panel: [],
			source: { ...defaults, page: "explicit" },
		},
	},
	{
		name: "an unknown key",
		fields: blogPosts,
		taxonomies: blogTaxonomies,
		editorLayout: { columns: 2 },
		expected: {
			title: "title",
			body: "content",
			header: [
				"terms",
				"title",
				"excerpt",
				"bylines",
				"publishedAt",
				"readingTime",
				"featured_image",
			],
			page: ["content"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "an item shape from a later version, whose field shows on the page",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: {
			header: ["title", { field: "summary", width: "full" }],
			panel: [{ field: "year", width: "half" }, "featured"],
		},
		expected: {
			title: "title",
			body: "content",
			header: ["title"],
			page: ["featured_image", "summary", "client", "year", "url", "content", "gallery"],
			panel: ["featured"],
			source: { header: "explicit", page: "default", panel: "explicit", body: "default" },
		},
	},
	{
		name: "a group carrying a key from a later version",
		fields: projects,
		taxonomies: ["tag"],
		editorLayout: {
			panel: [{ id: "flags", label: "Flags", fields: ["featured"], roles: ["admin"] }],
		},
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			page: ["summary", "client", "year", "url", "content", "gallery"],
			panel: [{ id: "flags", label: "Flags", fields: ["featured"] }],
			source: { ...defaults, panel: "explicit" },
		},
	},
	{
		name: "lists that aren't arrays",
		fields: pages,
		editorLayout: { header: "title", page: { content: true }, body: 3 },
		expected: {
			title: "title",
			body: "content",
			header: ["title"],
			page: ["content"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "a post with only an excerpt, which the setting puts below the body",
		fields: [field("title", "string"), field("excerpt", "text"), field("content", "portableText")],
		editorLayout: { page: ["content", "excerpt"] },
		expected: {
			title: "title",
			body: "content",
			header: ["title", "bylines", "publishedAt", "readingTime"],
			page: ["content", "excerpt"],
			panel: [],
			source: { ...defaults, page: "explicit" },
		},
	},
	{
		name: "a post with only a featured image and no body",
		fields: [field("title", "string"), field("featured_image", "image")],
		expected: {
			title: "title",
			body: null,
			header: ["title", "bylines", "publishedAt", "featured_image"],
			page: [],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "fields named like a post's with other types",
		fields: [
			field("title", "string"),
			field("excerpt", "string"),
			field("featured_image", "file"),
			field("content", "portableText"),
		],
		taxonomies: ["tag"],
		expected: {
			title: "title",
			body: "content",
			header: ["terms", "title"],
			page: ["excerpt", "featured_image", "content"],
			panel: [],
			source: defaults,
		},
	},
	{
		name: "header parts for a taxonomy assigned elsewhere and a body named something else",
		fields: [
			field("title", "string"),
			field("description", "portableText"),
			field("notes", "portableText", "markdown"),
		],
		otherTaxonomies: ["tag"],
		editorLayout: { header: ["terms:tag", "title", "readingTime", "terms:tags", "terms:tag"] },
		expected: {
			title: "title",
			body: null,
			header: ["title"],
			page: ["description", "notes"],
			panel: [],
			source: { ...defaults, header: "explicit" },
			notShown: [
				{
					item: "terms:tag",
					reason:
						"The taxonomy \"tag\" isn't assigned to this collection. Add the collection to that taxonomy's collections to show its terms.",
				},
				{
					item: "readingTime",
					reason:
						"This collection has no body to measure. Set editorLayout.body to its Portable Text field: description.",
				},
				{
					item: "terms:tags",
					reason: 'There is no taxonomy named "tags", and this collection has none.',
				},
			],
		},
	},
	{
		name: "readingTime with body set to false",
		fields: pages,
		editorLayout: { header: ["title", "readingTime"], body: false },
		expected: {
			title: "title",
			body: null,
			header: ["title"],
			page: ["content"],
			panel: [],
			source: { ...defaults, header: "explicit", body: "explicit" },
			notShown: [
				{
					item: "readingTime",
					reason: "This collection has no body, because editorLayout.body is false.",
				},
			],
		},
	},
];

describe("resolveEditorLayout", () => {
	it.each(cases)("resolves $name", (testCase) => {
		expect(
			resolveEditorLayout({
				titleField: testCase.titleField,
				editorLayout: testCase.editorLayout,
				fields: testCase.fields,
				taxonomies: testCase.taxonomies ?? [],
				otherTaxonomies: testCase.otherTaxonomies,
			}),
		).toEqual(testCase.expected);
	});
});

describe("parseStoredEditorLayout", () => {
	it.each([
		["null", null],
		["an empty string", ""],
		["invalid JSON", "{header"],
		["a JSON array", '["title"]'],
		["a JSON string", '"header"'],
		["JSON null", "null"],
	])("treats %s as no setting", (_name, raw) => {
		expect(parseStoredEditorLayout(raw)).toBeUndefined();
	});

	it("keeps unknown keys from a later version", () => {
		expect(parseStoredEditorLayout('{"panel":["featured"],"footer":["terms"]}')).toEqual({
			panel: ["featured"],
			footer: ["terms"],
		});
	});
});

describe("applyEditorLayoutUpdate", () => {
	const fields = [...projects, field("notes", "portableText")];

	function update(stored: StoredEditorLayout | undefined, editorLayout: unknown) {
		return applyEditorLayoutUpdate({
			collection: "projects",
			stored,
			update: editorLayout,
			titleField: undefined,
			fields,
		});
	}

	function resolve(editorLayout: StoredEditorLayout | undefined) {
		return resolveEditorLayout({ titleField: undefined, editorLayout, fields, taxonomies: [] });
	}

	it("gives a stored group's ID to a new group when none of the stored group's fields remain", () => {
		const credits = { id: "credits", label: "Credits", fields: ["client"] };
		const result = update(
			{ panel: [{ id: "credits", label: "Credits", fields: ["deleted_client"] }] },
			{ page: [credits] },
		);
		if (!result.ok) throw new Error(result.message);
		const stored = result.value ?? undefined;

		expect(resolve(stored).page).toContainEqual(credits);
		expect(exportableEditorLayout(stored, fields, undefined)?.page).toEqual([credits]);
	});

	it.each([
		{
			change: "a new body",
			stored: { page: [{ id: "extra", label: "Extra", fields: ["notes", "year"] }] },
			editorLayout: { body: "notes" },
			message:
				'editorLayout.page group "extra" cannot include "notes": the body can\'t be in a group',
		},
		{
			change: "a body reset to its default",
			stored: { body: "notes", page: [{ id: "main", label: "Main", fields: ["content"] }] },
			editorLayout: { body: null },
			message:
				'editorLayout.page group "main" cannot include "content": the body can\'t be in a group',
		},
	])("rejects $change that a stored group holds", ({ stored, editorLayout, message }) => {
		expect(update(stored, editorLayout)).toEqual({ ok: false, message });
	});

	it("saves the body a collection already has while a stored group still lists it", () => {
		const page = [{ id: "main", label: "Main", fields: ["content", "year"] }];
		expect(update({ page }, { body: "content" })).toEqual({
			ok: true,
			value: { page, body: "content" },
		});
		expect(resolve({ page, body: "content" }).page).toEqual(resolve({ page }).page);
	});

	it("counts a group label's characters, not its UTF-16 code units", () => {
		const label = "🚩".repeat(100);
		const flags = { id: "flags", label, fields: ["featured"] };
		const result = update(undefined, { panel: [flags] });
		if (!result.ok) throw new Error(result.message);

		expect(resolve(result.value ?? undefined).panel).toEqual([flags]);
		expect(exportableEditorLayout(result.value ?? undefined, fields, undefined)).toEqual({
			panel: [flags],
		});
		expect(update(undefined, { panel: [{ ...flags, label: `${label}🚩` }] })).toEqual({
			ok: false,
			message: 'editorLayout.panel group "flags" label must be 1 to 100 characters',
		});
	});
});

describe("stored groups with an unusable label", () => {
	it.each([
		["a blank label", "   "],
		["a label over 100 characters", "x".repeat(101)],
	])("a group with %s leaves its fields on the page in the resolver and export", (_name, label) => {
		const stored = { panel: [{ id: "flags", label, fields: ["featured"] }, "client"] };
		const resolved = resolveEditorLayout({
			titleField: undefined,
			editorLayout: stored,
			fields: projects,
			taxonomies: [],
		});

		expect(resolved.panel).toEqual(["client"]);
		expect(resolved.page).toContain("featured");
		expect(exportableEditorLayout(stored, projects, undefined)).toEqual({ panel: ["client"] });
	});
});

describe("pruneEditorLayout", () => {
	const stored: StoredEditorLayout = {
		header: ["title", "summary", "terms:tag"],
		page: ["gallery", { id: "credits", label: "Credits", fields: ["client", "year"] }],
		panel: [{ id: "inventory", label: "Inventory", fields: ["sku"] }, "featured"],
		body: "content",
		footer: ["terms"],
	};

	it("removes a deleted field from every list and group, keeping unknown keys", () => {
		expect(pruneEditorLayout(stored, { kind: "fieldDeleted", slug: "client" })).toEqual({
			...stored,
			page: ["gallery", { id: "credits", label: "Credits", fields: ["year"] }],
		});
	});

	it("drops a group whose last field was deleted", () => {
		expect(pruneEditorLayout(stored, { kind: "fieldDeleted", slug: "sku" })).toEqual({
			...stored,
			panel: ["featured"],
		});
	});

	it("drops a body setting naming a deleted field", () => {
		expect(
			pruneEditorLayout({ body: "content" }, { kind: "fieldDeleted", slug: "content" }),
		).toBeNull();
	});

	it("removes a field from the header and panel when its new type needs the page", () => {
		expect(
			pruneEditorLayout(
				{ header: ["title", "notes"], panel: ["notes", "featured"], page: ["notes"] },
				{ kind: "fieldTypeChanged", slug: "notes", type: "portableText" },
			),
		).toEqual({ header: ["title"], panel: ["featured"], page: ["notes"] });
	});

	it("keeps a field whose new type its place accepts", () => {
		expect(
			pruneEditorLayout(stored, { kind: "fieldTypeChanged", slug: "summary", type: "string" }),
		).toEqual(stored);
	});

	it("removes a new title field from the page and panel", () => {
		expect(
			pruneEditorLayout(
				{
					header: ["client"],
					page: ["client"],
					panel: [{ id: "a", label: "A", fields: ["client"] }],
				},
				{ kind: "titleFieldSet", slug: "client", type: "string" },
			),
		).toEqual({ header: ["client"], page: [], panel: [] });
	});

	it("leaves the layout alone when titleField names a text field", () => {
		expect(
			pruneEditorLayout(stored, { kind: "titleFieldSet", slug: "summary", type: "text" }),
		).toEqual(stored);
	});
});

describe("exportableEditorLayout", () => {
	it("drops what the resolver would ignore, and the result validates as a seed", () => {
		const exported = exportableEditorLayout(
			{
				header: ["title", "subtitle", "terms", "terms:tag", "gallery", "summary", "summary"],
				page: [
					{ id: "main", label: "Main", fields: ["content", "url"] },
					{ id: "credits", label: "Again", fields: ["year"] },
					{ id: "empty", label: "Empty", fields: ["gone"] },
					{ field: "year", width: "half" },
				],
				panel: [
					"featured",
					"summary",
					"title",
					{ id: "credits", label: "Credits", fields: ["client"] },
				],
				body: "gallery",
				columns: 2,
			},
			projects,
			undefined,
		);

		expect(exported).toEqual({
			header: ["title", "terms", "summary"],
			page: [{ id: "main", label: "Main", fields: ["url"] }],
			panel: ["featured", { id: "credits", label: "Credits", fields: ["client"] }],
		});
		expect(
			applyEditorLayoutUpdate({
				collection: "projects",
				stored: undefined,
				update: exported,
				titleField: undefined,
				fields: projects,
			}).ok,
		).toBe(true);
	});

	it("returns undefined when nothing usable is stored", () => {
		expect(exportableEditorLayout(undefined, projects, undefined)).toBeUndefined();
		expect(exportableEditorLayout({ columns: 2 }, projects, undefined)).toBeUndefined();
	});
});
