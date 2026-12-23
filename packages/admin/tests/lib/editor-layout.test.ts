import { describe, expect, it } from "vitest";

import {
	buildHeaderBlocks,
	completeEditorLayout,
	editorFieldOrder,
	panelSections,
	resolveRevealTarget,
} from "../../src/lib/editor-layout";
import { resolvedLayout } from "../utils/editor-layout";

const FIELDS = {
	title: { kind: "string" },
	summary: { kind: "richText" },
	client: { kind: "string" },
	year: { kind: "string" },
	url: { kind: "url" },
	cover: { kind: "image" },
	content: { kind: "portableText" },
	featured: { kind: "boolean" },
	sku: { kind: "string" },
	price: { kind: "number" },
	seo: { kind: "string" },
};

describe("buildHeaderBlocks", () => {
	it("keeps the header's order and draws the title, text and image fields as themselves", () => {
		const layout = resolvedLayout({ title: "title", header: ["cover", "title", "summary"] });
		expect(buildHeaderBlocks(layout, FIELDS, [])).toEqual([
			{ kind: "image", field: "cover" },
			{ kind: "title", field: "title" },
			{ kind: "lead", field: "summary" },
		]);
	});

	it("combines consecutive property rows into one block, with a terms part as a row per taxonomy", () => {
		const layout = resolvedLayout({
			title: "title",
			header: ["title", "client", "terms", "year", "url", "cover", "terms:tag"],
		});
		expect(buildHeaderBlocks(layout, FIELDS, ["tag", "category"])).toEqual([
			{ kind: "title", field: "title" },
			{
				kind: "properties",
				rows: [
					{ kind: "field", field: "client" },
					{ kind: "terms", taxonomy: "tag" },
					{ kind: "terms", taxonomy: "category" },
					{ kind: "field", field: "year" },
					{ kind: "field", field: "url" },
				],
			},
			{ kind: "image", field: "cover" },
			{ kind: "terms", taxonomy: "tag" },
		]);
	});

	it("puts consecutive bylines, date and reading time on one line, and terms alone on a chip line", () => {
		const layout = resolvedLayout({
			title: "title",
			header: ["terms", "title", "bylines", "summary", "publishedAt", "readingTime"],
		});
		expect(buildHeaderBlocks(layout, FIELDS, ["tag"])).toEqual([
			{ kind: "terms", taxonomy: null },
			{ kind: "title", field: "title" },
			{ kind: "meta", parts: ["bylines"] },
			{ kind: "lead", field: "summary" },
			{ kind: "meta", parts: ["publishedAt", "readingTime"] },
		]);
	});

	it("draws a field with a plugin widget as a property row, even the title", () => {
		const layout = resolvedLayout({ title: "title", header: ["title", "summary"] });
		expect(buildHeaderBlocks(layout, FIELDS, [], (field) => field === "title")).toEqual([
			{ kind: "properties", rows: [{ kind: "field", field: "title" }] },
			{ kind: "lead", field: "summary" },
		]);
	});

	it("skips a header field the collection no longer has", () => {
		const layout = resolvedLayout({ title: "title", header: ["title", "gone"] });
		expect(buildHeaderBlocks(layout, FIELDS, [])).toEqual([{ kind: "title", field: "title" }]);
	});
});

describe("panelSections", () => {
	it("gathers ungrouped fields under Details first, wherever they appear, then each group", () => {
		const layout = resolvedLayout({
			panel: [
				{ id: "inventory", label: "Inventory", fields: ["sku", "price"] },
				"featured",
				{ id: "empty", label: "Empty", fields: [] },
				"seo",
			],
		});
		expect(panelSections(layout)).toEqual([
			{ id: "details", label: null, fields: ["featured", "seo"] },
			{ id: "group:inventory", label: "Inventory", fields: ["sku", "price"] },
		]);
	});

	it("has no Details section when every panel field is in a group", () => {
		const layout = resolvedLayout({
			panel: [{ id: "inventory", label: "Inventory", fields: ["sku"] }],
		});
		expect(panelSections(layout).map((section) => section.id)).toEqual(["group:inventory"]);
	});
});

describe("editorFieldOrder", () => {
	it("lists the header's fields, the page's, then the panel's in the user's section order", () => {
		const layout = resolvedLayout({
			title: "title",
			body: "content",
			header: ["title", "bylines", "summary"],
			page: ["content", { id: "about", label: "About", fields: ["client", "year"] }],
			panel: ["featured", { id: "inventory", label: "Inventory", fields: ["sku", "price"] }],
		});
		expect(editorFieldOrder(layout, ["group:inventory", "publish", "details"])).toEqual([
			"title",
			"summary",
			"content",
			"client",
			"year",
			"sku",
			"price",
			"featured",
		]);
	});
});

describe("completeEditorLayout", () => {
	it("appends fields the layout doesn't place to the page, in field order", () => {
		const layout = resolvedLayout({ title: "title", page: ["content"], panel: ["featured"] });
		expect(
			completeEditorLayout(layout, ["title", "client", "content", "featured", "year"]).page,
		).toEqual(["content", "client", "year"]);
	});
});

describe("resolveRevealTarget", () => {
	const layout = resolvedLayout({
		title: "title",
		page: ["content"],
		panel: ["featured", { id: "inventory", label: "Inventory", fields: ["sku"] }],
	});

	it("finds a panel field's section", () => {
		expect(resolveRevealTarget("sku", layout, FIELDS)).toEqual({
			kind: "field",
			path: "sku",
			field: "sku",
			place: { place: "panel", section: "group:inventory" },
		});
	});

	it("names a settings control by its alias, taxonomies included", () => {
		expect(resolveRevealTarget("taxonomies", layout, FIELDS)).toEqual({
			kind: "setting",
			alias: "taxonomies",
			section: "taxonomies",
		});
	});

	it("prefers a field whose slug matches an alias", () => {
		expect(resolveRevealTarget("seo", layout, FIELDS)).toMatchObject({
			kind: "field",
			field: "seo",
		});
		expect(resolveRevealTarget("seo", layout, {})).toMatchObject({ kind: "setting", alias: "seo" });
	});

	it("reads a path by its field and returns null for an unknown name", () => {
		expect(resolveRevealTarget("content.0.text", layout, FIELDS)).toMatchObject({
			field: "content",
			path: "content.0.text",
			place: { place: "page" },
		});
		expect(resolveRevealTarget("nothing", layout, FIELDS)).toBeNull();
	});
});
