import { describe, expect, it } from "vitest";

import type { FieldType, ResolvedEditorLayout } from "../../src/lib/api/schema.js";
import {
	addGroup,
	addHeaderPart,
	addableHeaderParts,
	arrangementFromLayout,
	currentSlot,
	editorLayoutUpdate,
	groupField,
	groupIdForLabel,
	keepEmptyGroups,
	layoutRowId,
	layoutSlots,
	moveFieldToGroup,
	moveFieldToPlace,
	moveToSlot,
	removeGroup,
	removeHeaderPart,
	renameGroup,
	slotAnchor,
	slotAtPoint,
	slotPosition,
	type LayoutArrangement,
	type LayoutSlot,
	type RowBounds,
} from "../../src/lib/content-type-layout.js";

const TYPES: Record<string, FieldType> = {
	title: "string",
	excerpt: "text",
	cover: "image",
	content: "portableText",
	gallery: "repeater",
	sku: "string",
	stock: "integer",
	featured: "boolean",
};

const inventory = { id: "inventory", label: "Inventory", fields: ["sku", "stock"] };

const LAYOUT: LayoutArrangement = {
	title: "title",
	body: "content",
	header: ["terms", "title", "excerpt", "bylines", "cover"],
	page: ["content", inventory, "gallery"],
	panel: ["featured"],
};

const field = (slug: string) => ({ kind: "field", slug }) as const;

describe("arrangementFromLayout", () => {
	const resolved: ResolvedEditorLayout = {
		title: "title",
		body: null,
		header: ["title", "excerpt", "bylines"],
		page: ["sku"],
		panel: [],
		source: { header: "explicit", page: "default", panel: "default", body: "default" },
		notShown: [
			{ item: "terms:genre", reason: "test reason" },
			{ item: "readingTime", reason: "test reason" },
		],
	};

	it("keeps the header parts that don't show where the setting lists them", () => {
		const stored = ["terms:genre", "title", "excerpt", "readingTime", "bylines"];
		expect(arrangementFromLayout(resolved, stored).header).toEqual(stored);
	});

	it("puts a title the setting leaves out first, and skips the names the server ignores", () => {
		const stored = ["removed_field", "excerpt", "readingTime", "excerpt", "bylines"];
		expect(arrangementFromLayout(resolved, stored).header).toEqual([
			"title",
			"excerpt",
			"readingTime",
			"bylines",
		]);
	});
});

describe("layoutSlots", () => {
	it("offers every place to a field each accepts, including inside groups", () => {
		expect(layoutSlots(LAYOUT, TYPES, field("excerpt"))).toEqual([
			{ place: "header", group: null, index: 0 },
			{ place: "header", group: null, index: 1 },
			{ place: "header", group: null, index: 2 },
			{ place: "header", group: null, index: 3 },
			{ place: "header", group: null, index: 4 },
			{ place: "page", group: null, index: 0 },
			{ place: "page", group: null, index: 1 },
			{ place: "page", group: "inventory", index: 0 },
			{ place: "page", group: "inventory", index: 1 },
			{ place: "page", group: "inventory", index: 2 },
			{ place: "page", group: null, index: 2 },
			{ place: "page", group: null, index: 3 },
			{ place: "panel", group: null, index: 0 },
			{ place: "panel", group: null, index: 1 },
		]);
	});

	it("keeps rich text, blocks and repeater fields on the page", () => {
		const places = new Set(layoutSlots(LAYOUT, TYPES, field("gallery")).map((slot) => slot.place));
		expect([...places]).toEqual(["page"]);
	});

	it("keeps the title in the header and the body on the page, outside groups", () => {
		expect(
			layoutSlots(LAYOUT, TYPES, field("title")).every(
				(slot) => slot.place === "header" && slot.group === null,
			),
		).toBe(true);
		expect(
			layoutSlots(LAYOUT, TYPES, field("content")).every(
				(slot) => slot.place === "page" && slot.group === null,
			),
		).toBe(true);
	});

	it("keeps header parts in the header", () => {
		const slots = layoutSlots(LAYOUT, TYPES, { kind: "part", part: "bylines" });
		expect(slots).toHaveLength(5);
		expect(slots.every((slot) => slot.place === "header")).toBe(true);
	});

	it("moves a group between the page and the settings panel only when the panel accepts its fields", () => {
		const group = { kind: "group", id: "inventory" } as const;
		expect(layoutSlots(LAYOUT, TYPES, group)).toEqual([
			{ place: "page", group: null, index: 0 },
			{ place: "page", group: null, index: 1 },
			{ place: "page", group: null, index: 2 },
			{ place: "panel", group: null, index: 0 },
			{ place: "panel", group: null, index: 1 },
		]);

		const withGallery = moveFieldToGroup(LAYOUT, "gallery", "inventory");
		expect(layoutSlots(withGallery, TYPES, group).map((slot) => slot.place)).toEqual([
			"page",
			"page",
		]);
	});
});

describe("moves", () => {
	it("moves a field from the header into the settings panel", () => {
		const moved = moveToSlot(LAYOUT, field("excerpt"), { place: "panel", group: null, index: 0 });
		expect(moved.header).toEqual(["terms", "title", "bylines", "cover"]);
		expect(moved.panel).toEqual(["excerpt", "featured"]);
	});

	it("moves a field into a group and out of it", () => {
		const into = moveToSlot(LAYOUT, field("featured"), {
			place: "page",
			group: "inventory",
			index: 1,
		});
		expect(into.page).toEqual([
			"content",
			{ ...inventory, fields: ["sku", "featured", "stock"] },
			"gallery",
		]);
		expect(into.panel).toEqual([]);

		const out = moveToSlot(into, field("sku"), { place: "page", group: null, index: 2 });
		expect(out.page).toEqual([
			"content",
			{ ...inventory, fields: ["featured", "stock"] },
			"sku",
			"gallery",
		]);
	});

	it("removes a group when a move takes its last field, keeping the slot's position", () => {
		const single: LayoutArrangement = {
			...LAYOUT,
			page: ["content", { id: "seo", label: "SEO", fields: ["excerpt"] }, "gallery"],
			header: ["title"],
		};
		const moved = moveToSlot(single, field("excerpt"), { place: "page", group: null, index: 2 });
		expect(moved.page).toEqual(["content", "excerpt", "gallery"]);
	});

	it("leaves the layout unchanged when the slot's group is gone", () => {
		const moved = moveToSlot(LAYOUT, field("featured"), {
			place: "page",
			group: "removed",
			index: 0,
		});
		expect(moved).toBe(LAYOUT);
	});

	it("counts positions in the layout the drop leaves", () => {
		const single: LayoutArrangement = {
			...LAYOUT,
			page: ["content", { id: "seo", label: "SEO", fields: ["excerpt"] }, "gallery"],
			header: ["title"],
		};
		const out = (index: number) =>
			slotPosition(single, field("excerpt"), { place: "page", group: null, index });
		expect(out(1)).toEqual({ position: 2, count: 3 });
		expect(out(2)).toEqual({ position: 2, count: 3 });
		expect(
			slotPosition(LAYOUT, field("featured"), { place: "page", group: "inventory", index: 2 }),
		).toEqual({ position: 3, count: 3 });
		expect(
			slotPosition(LAYOUT, field("featured"), { place: "header", group: null, index: 0 }),
		).toEqual({ position: 1, count: 6 });
	});

	it("moves a group to the settings panel with its fields", () => {
		const moved = moveToSlot(
			LAYOUT,
			{ kind: "group", id: "inventory" },
			{ place: "panel", group: null, index: 1 },
		);
		expect(moved.page).toEqual(["content", "gallery"]);
		expect(moved.panel).toEqual(["featured", inventory]);
	});

	it("reports the slot a row is in", () => {
		expect(currentSlot(LAYOUT, field("stock"))).toEqual({
			place: "page",
			group: "inventory",
			index: 1,
		});
		expect(currentSlot(LAYOUT, { kind: "part", part: "bylines" })).toEqual({
			place: "header",
			group: null,
			index: 3,
		});
	});

	it("moves a field to the end of a place, out of its group", () => {
		const moved = moveFieldToPlace(LAYOUT, "sku", "panel");
		expect(moved.page).toEqual(["content", { ...inventory, fields: ["stock"] }, "gallery"]);
		expect(moved.panel).toEqual(["featured", "sku"]);
	});

	it("puts a field in a new group where the field was", () => {
		expect(groupField(LAYOUT, "gallery", { id: "media", label: "Media" }).page).toEqual([
			"content",
			inventory,
			{ id: "media", label: "Media", fields: ["gallery"] },
		]);
		expect(groupField(LAYOUT, "stock", { id: "counts", label: "Counts" }).page).toEqual([
			"content",
			{ ...inventory, fields: ["sku"] },
			{ id: "counts", label: "Counts", fields: ["stock"] },
			"gallery",
		]);
	});
});

describe("groups", () => {
	it("renames a group and keeps its ID", () => {
		const renamed = renameGroup(LAYOUT, "inventory", "Stock levels");
		expect(renamed.page[1]).toEqual({
			id: "inventory",
			label: "Stock levels",
			fields: inventory.fields,
		});
	});

	it("removes a group and keeps its fields where it was", () => {
		expect(removeGroup(LAYOUT, "inventory").page).toEqual(["content", "sku", "stock", "gallery"]);
	});

	it("adds an empty group that no update carries until it holds a field", () => {
		const added = addGroup(LAYOUT, "panel", { id: "notes", label: "Notes" });
		expect(added.panel).toEqual(["featured", { id: "notes", label: "Notes", fields: [] }]);
		expect(editorLayoutUpdate(LAYOUT, added)).toBeNull();

		const filled = moveFieldToGroup(added, "featured", "notes");
		expect(editorLayoutUpdate(added, filled)).toEqual({
			panel: [{ id: "notes", label: "Notes", fields: ["featured"] }],
		});
	});

	it("builds the ID from the label, falling back to group_1 and appending _2 when taken", () => {
		expect(groupIdForLabel("Project info", new Set())).toBe("project_info");
		expect(groupIdForLabel("Project info", new Set(["project_info"]))).toBe("project_info_2");
		expect(groupIdForLabel("Project info", new Set(["project_info", "project_info_2"]))).toBe(
			"project_info_3",
		);
		expect(groupIdForLabel("معلومات", new Set())).toBe("group_1");
		expect(groupIdForLabel("معلومات", new Set(["group_1"]))).toBe("group_2");
		expect(groupIdForLabel("2024", new Set())).toBe("group_1");
	});

	it("puts an empty group back where it was after the server's layout replaces the arrangement", () => {
		const added = addGroup(LAYOUT, "page", { id: "notes", label: "Notes" });
		const fromServer = { ...LAYOUT, page: ["content", inventory] };
		expect(keepEmptyGroups(added, fromServer).page).toEqual([
			"content",
			inventory,
			{ id: "notes", label: "Notes", fields: [] },
		]);
	});
});

describe("header parts", () => {
	it("adds and removes a part", () => {
		const added = addHeaderPart(LAYOUT, "publishedAt");
		expect(added.header.at(-1)).toBe("publishedAt");
		expect(removeHeaderPart(added, "bylines").header).toEqual([
			"terms",
			"title",
			"excerpt",
			"cover",
			"publishedAt",
		]);
	});

	it("offers single taxonomies only without terms, and terms only without a single taxonomy", () => {
		expect(addableHeaderParts(LAYOUT, ["tag", "category"])).toEqual(["publishedAt", "readingTime"]);

		const withoutTerms = removeHeaderPart(LAYOUT, "terms");
		expect(addableHeaderParts(withoutTerms, ["tag", "category"])).toEqual([
			"terms:tag",
			"terms:category",
			"terms",
			"publishedAt",
			"readingTime",
		]);

		const withTag = addHeaderPart(withoutTerms, "terms:tag");
		expect(addableHeaderParts(withTag, ["tag", "category"])).toEqual([
			"terms:category",
			"publishedAt",
			"readingTime",
		]);
	});

	it("offers no taxonomy parts without taxonomies and no reading time without a body", () => {
		const bare: LayoutArrangement = { ...LAYOUT, body: null, header: ["title"] };
		expect(addableHeaderParts(bare, [])).toEqual(["bylines", "publishedAt"]);
	});

	it("offers only terms for a taxonomy whose name a single-taxonomy part can't use", () => {
		const withoutTerms = removeHeaderPart(LAYOUT, "terms");
		expect(addableHeaderParts(withoutTerms, ["event-category"])).toEqual([
			"terms",
			"publishedAt",
			"readingTime",
		]);
	});
});

describe("editorLayoutUpdate", () => {
	it("sends both areas, with all their items, when a field moves between them", () => {
		const moved = moveToSlot(LAYOUT, field("excerpt"), { place: "panel", group: null, index: 1 });
		expect(editorLayoutUpdate(LAYOUT, moved)).toEqual({
			header: ["terms", "title", "bylines", "cover"],
			panel: ["featured", "excerpt"],
		});
	});

	it("sends one area for a move within it, and nothing for a move back to the same slot", () => {
		const moved = moveToSlot(LAYOUT, field("gallery"), { place: "page", group: null, index: 0 });
		expect(editorLayoutUpdate(LAYOUT, moved)).toEqual({
			page: ["gallery", "content", inventory],
		});
		const unchanged = moveToSlot(LAYOUT, field("gallery"), {
			place: "page",
			group: null,
			index: 2,
		});
		expect(editorLayoutUpdate(LAYOUT, unchanged)).toBeNull();
	});
});

describe("drop slots on screen", () => {
	/** Rows 40px tall from y=0: header area, then page area with the Inventory box, then panel. */
	function bounds(): Map<string, RowBounds> {
		const rows = new Map<string, RowBounds>();
		let y = 0;
		const row = (id: string, height = 40) => {
			rows.set(id, { top: y, bottom: y + height });
			y += height;
		};
		const area = (place: "header" | "page" | "panel", body: () => void) => {
			const top = y;
			y += 32;
			body();
			rows.set(layoutRowId.area(place), { top, bottom: y });
		};
		area("header", () => {
			for (const part of ["terms"]) row(layoutRowId.part(part));
			row(layoutRowId.field("title"));
			row(layoutRowId.field("excerpt"));
			row(layoutRowId.part("bylines"));
			row(layoutRowId.field("cover"));
		});
		area("page", () => {
			row(layoutRowId.field("content"));
			const top = y;
			row(layoutRowId.groupHeading("inventory"));
			row(layoutRowId.field("sku"));
			row(layoutRowId.field("stock"));
			y += 8;
			rows.set(layoutRowId.group("inventory"), { top, bottom: y });
			row(layoutRowId.field("gallery"));
		});
		area("panel", () => row(layoutRowId.field("featured")));
		return rows;
	}

	const rows = bounds();
	const at = (y: number, item = field("featured")): LayoutSlot | null =>
		slotAtPoint(LAYOUT, TYPES, item, y, (id) => rows.get(id));
	const top = (id: string) => rows.get(id)!.top;

	it("lands before the first item whose middle is below the point", () => {
		expect(at(top(layoutRowId.field("title")) + 10)).toEqual({
			place: "header",
			group: null,
			index: 1,
		});
		expect(at(top(layoutRowId.field("title")) + 30)).toEqual({
			place: "header",
			group: null,
			index: 2,
		});
	});

	it("joins a group inside its box, except over the top half of its heading", () => {
		const heading = top(layoutRowId.groupHeading("inventory"));
		expect(at(heading + 5)).toEqual({ place: "page", group: null, index: 1 });
		expect(at(heading + 30)).toEqual({ place: "page", group: "inventory", index: 0 });
		expect(at(top(layoutRowId.field("stock")) + 30)).toEqual({
			place: "page",
			group: "inventory",
			index: 2,
		});
		expect(at(rows.get(layoutRowId.group("inventory"))!.bottom - 2)).toEqual({
			place: "page",
			group: "inventory",
			index: 2,
		});
	});

	it("treats a group's box as one row for a field that can't join it", () => {
		expect(at(top(layoutRowId.field("sku")) + 10, field("content"))).toEqual({
			place: "page",
			group: null,
			index: 0,
		});
		expect(at(top(layoutRowId.field("stock")) + 30, field("content"))).toEqual({
			place: "page",
			group: null,
			index: 1,
		});
	});

	it("finds no slot where the row can't go", () => {
		expect(at(top(layoutRowId.field("excerpt")) + 10, field("gallery"))).toBeNull();
	});

	it("anchors the line to the row after the slot, or the last row's bottom at the end", () => {
		expect(slotAnchor(LAYOUT, field("featured"), { place: "page", group: null, index: 1 })).toEqual(
			{
				id: layoutRowId.group("inventory"),
				edge: "top",
			},
		);
		expect(
			slotAnchor(LAYOUT, field("featured"), { place: "page", group: "inventory", index: 2 }),
		).toEqual({ id: layoutRowId.field("stock"), edge: "bottom" });
		expect(
			slotAnchor(LAYOUT, field("featured"), { place: "panel", group: null, index: 0 }),
		).toEqual({
			id: layoutRowId.areaHint("panel"),
			edge: "fill",
		});
	});
});
