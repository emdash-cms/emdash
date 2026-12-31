import * as React from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent, type Locator } from "vitest/browser";

import {
	ContentTypeEditor,
	type ContentTypeEditorProps,
} from "../../src/components/ContentTypeEditor.js";
import type {
	CollectionEditorLayout,
	ResolvedEditorLayout,
	SchemaCollectionWithFields,
	SchemaField,
} from "../../src/lib/api.js";
import { render } from "../utils/render.js";

vi.mock("../../src/lib/api.js", async () => {
	const actual =
		await vi.importActual<typeof import("../../src/lib/api.js")>("../../src/lib/api.js");
	return {
		...actual,
		fetchRelations: vi.fn(async () => []),
		fetchCollections: vi.fn(async () => []),
	};
});

vi.mock("../../src/lib/taxonomy-queries.js", async () => {
	const actual = await vi.importActual<typeof import("../../src/lib/taxonomy-queries.js")>(
		"../../src/lib/taxonomy-queries.js",
	);
	const taxonomy = (name: string, label: string) => ({
		id: name,
		name,
		label,
		hierarchical: false,
		collections: ["posts"],
	});
	return {
		...actual,
		useApplicableTaxonomies: () => [taxonomy("tag", "Tags"), taxonomy("category", "Categories")],
	};
});

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual("@tanstack/react-router");
	return { ...actual, useNavigate: () => vi.fn() };
});

function field(
	slug: string,
	label: string,
	type: SchemaField["type"],
	sortOrder: number,
): SchemaField {
	return {
		id: `field-${slug}`,
		collectionId: "col-1",
		slug,
		label,
		type,
		columnType: "TEXT",
		required: false,
		unique: false,
		searchable: false,
		indexed: false,
		sortOrder,
		createdAt: "2025-01-01T00:00:00Z",
	};
}

const FIELDS: SchemaField[] = [
	field("title", "Title", "string", 0),
	field("excerpt", "Excerpt", "text", 1),
	field("featured_image", "Featured image", "image", 2),
	field("content", "Content", "portableText", 3),
	field("gallery", "Gallery", "repeater", 4),
	field("sku", "SKU", "string", 5),
	field("featured", "Featured", "boolean", 6),
];

const LAYOUT: ResolvedEditorLayout = {
	title: "title",
	body: "content",
	header: ["terms", "title", "excerpt", "bylines", "publishedAt", "readingTime", "featured_image"],
	page: ["content", "gallery", "sku"],
	panel: ["featured"],
	source: { header: "default", page: "default", panel: "default", body: "default" },
};

function collection(
	layout: Partial<ResolvedEditorLayout> = {},
	stored?: CollectionEditorLayout,
): SchemaCollectionWithFields {
	return {
		id: "col-1",
		slug: "posts",
		label: "Posts",
		labelSingular: "Post",
		supports: ["drafts"],
		fields: FIELDS,
		hasSeo: false,
		hidden: false,
		routable: true,
		editLocking: true,
		commentsEnabled: false,
		commentsModeration: "first_time",
		commentsClosedAfterDays: 90,
		commentsAutoApproveUsers: true,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		editorLayout: stored,
		resolvedEditorLayout: { ...LAYOUT, ...layout },
	};
}

/** An update the server hasn't answered yet. */
interface HeldUpdate {
	resolve: () => void;
	reject: (message: string) => void;
}

/**
 * The Content Types screen for Posts. Each layout update resolves like the server: the areas it
 * sends replace the resolved ones, which the screen then renders, and a header part that doesn't
 * show still doesn't. `reject` fails every update with that message instead. With `hold`, each
 * update waits until the test answers it through `held`.
 */
function renderScreen({
	layout,
	stored,
	reject,
	hold = false,
	...props
}: Partial<ContentTypeEditorProps> & {
	layout?: Partial<ResolvedEditorLayout>;
	stored?: CollectionEditorLayout;
	reject?: string;
	hold?: boolean;
} = {}) {
	const updates: CollectionEditorLayout[] = [];
	const held: HeldUpdate[] = [];
	function Screen() {
		const [current, setCurrent] = React.useState(() => collection(layout, stored));
		return (
			<ContentTypeEditor
				collection={current}
				onSave={vi.fn()}
				onAddField={vi.fn()}
				onUpdateField={vi.fn()}
				onDeleteField={vi.fn()}
				{...props}
				onUpdateLayout={async (update) => {
					updates.push(update);
					if (hold) {
						await new Promise<void>((resolve, fail) => {
							held.push({ resolve, reject: (message) => fail(new Error(message)) });
						});
					}
					if (reject) throw new Error(reject);
					setCurrent((previous) => {
						const { notShown = [], ...resolved } = previous.resolvedEditorLayout!;
						const header = update.header ?? previous.editorLayout?.header ?? resolved.header;
						return {
							...previous,
							editorLayout: { ...previous.editorLayout, ...update },
							resolvedEditorLayout: {
								...resolved,
								...(update.page && { page: update.page }),
								...(update.panel && { panel: update.panel }),
								header: header.filter((name) => !notShown.some(({ item }) => item === name)),
								notShown: notShown.filter(({ item }) => header.includes(item)),
							},
						};
					});
				}}
			/>
		);
	}
	return { screen: render(<Screen />), updates, held };
}

/** The rows an area shows, in order: field slugs, header parts, and groups as `group:<id>`. */
function areaRows(place: "header" | "page" | "panel"): string[] {
	const area = document.querySelector(`[data-layout-row="area:${place}"]`);
	return Array.from(area?.querySelectorAll(":scope > ul > li") ?? [], (row) => {
		const id = row.getAttribute("data-layout-row") ?? "";
		return id.replace(/^(field|part):/, "");
	});
}

function groupRows(id: string): string[] {
	const box = document.querySelector(`[data-layout-row="group:${id}"]`);
	return Array.from(box?.querySelectorAll("ul > li") ?? [], (row) =>
		(row.getAttribute("data-layout-row") ?? "").replace(/^field:/, ""),
	);
}

/** Picks the row up by its handle with the keyboard, moves it `by` slots down (or up) and drops it. */
async function moveWithKeyboard(label: string, by: number) {
	const handle = page.getByRole("button", { name: `Move ${label}`, exact: true });
	(handle.element() as HTMLElement).focus();
	await userEvent.keyboard(" ");
	// The keyboard sensor starts listening for arrow keys a task after the pickup.
	await new Promise((resolve) => setTimeout(resolve));
	for (let press = 0; press < Math.abs(by); press++) {
		await userEvent.keyboard(by > 0 ? "{ArrowDown}" : "{ArrowUp}");
	}
	await userEvent.keyboard(" ");
}

async function openShowIn(label: string) {
	await page.getByRole("button", { name: `Show ${label} in` }).click();
}

async function chooseInGroupMenu(label: string, option: string) {
	await openShowIn(label);
	await page.getByRole("menuitem", { name: "Group" }).click();
	await page
		.getByRole(option === "New group…" ? "menuitem" : "menuitemradio", { name: option })
		.click();
}

/** Types the label and submits with Enter; the dialog's overlay intercepts test clicks. */
async function nameGroup(label: string) {
	const dialog = page.getByRole("dialog");
	await dialog.getByLabelText("Label").fill(label);
	await userEvent.keyboard("{Enter}");
	await expect.element(dialog).not.toBeInTheDocument();
}

async function expectFocus(locator: Locator) {
	await vi.waitFor(() => expect(document.activeElement).toBe(locator.element()));
}

function pointer(type: string, x: number, y: number) {
	return new PointerEvent(type, {
		bubbles: true,
		cancelable: true,
		isPrimary: true,
		pointerId: 1,
		button: 0,
		buttons: type === "pointerup" ? 0 : 1,
		clientX: x,
		clientY: y,
	});
}

function frame() {
	return new Promise((resolve) => requestAnimationFrame(resolve));
}

describe("Content Types editor layout", () => {
	it("shows each field in its area, with header parts and the title and body badges", async () => {
		renderScreen();
		await expect.element(page.getByRole("heading", { name: "Header" })).toBeInTheDocument();
		expect(areaRows("header")).toEqual(LAYOUT.header);
		expect(areaRows("page")).toEqual(LAYOUT.page);
		expect(areaRows("panel")).toEqual(LAYOUT.panel);
		await expect.element(page.getByText("Taxonomies")).toBeInTheDocument();
		await expect.element(page.getByText("Publication date")).toBeInTheDocument();
		const badge = (row: string, name: string) =>
			page
				.elementLocator(document.querySelector(`[data-layout-row="field:${row}"]`)!)
				.getByText(name, {
					exact: true,
				});
		// The label and the badge.
		await expect.poll(() => badge("title", "Title").elements()).toHaveLength(2);
		await expect.element(badge("content", "Body")).toBeInTheDocument();
	});

	it("drags a field from the header into the settings panel with the keyboard, in one update with both areas", async () => {
		const { updates } = renderScreen();
		await expect.element(page.getByRole("button", { name: "Move Excerpt" })).toBeInTheDocument();

		// Header has 7 slots for Excerpt, the page 4 and the settings panel 2: 10 moves reach the end.
		await moveWithKeyboard("Excerpt", 10);

		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0]).toEqual({
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			panel: ["featured", "excerpt"],
		});
		await vi.waitFor(() => expect(areaRows("panel")).toEqual(["featured", "excerpt"]));
		await expect
			.element(page.getByText("Moved Excerpt to Settings panel, position 2 of 2."))
			.toBeInTheDocument();
		await vi.waitFor(() =>
			expect(document.activeElement?.getAttribute("aria-label")).toBe("Move Excerpt"),
		);
	});

	it("drags a field from the settings panel into the header with the pointer", async () => {
		// Tall enough that the drag never comes near the viewport's edges, where dnd-kit scrolls.
		await page.viewport(1280, 2400);
		onTestFinished(() => page.viewport(1280, 800));
		const { updates } = renderScreen();
		const handle = page.getByRole("button", { name: "Move Featured", exact: true });
		await expect.element(handle).toBeInTheDocument();

		window.scrollTo(0, 0);
		await frame();
		const from = handle.element().getBoundingClientRect();
		const x = from.left + from.width / 2;
		const y = from.top + from.height / 2;
		// Excerpt's top edge, the middle of the slot between Title and Excerpt.
		const end = document
			.querySelector('[data-layout-row="field:excerpt"]')!
			.getBoundingClientRect().top;
		handle.element().dispatchEvent(pointer("pointerdown", x, y));
		for (let step = 1; step <= 12; step++) {
			document.dispatchEvent(pointer("pointermove", x, y + ((end - y) * step) / 12));
			await frame();
		}
		// The drop takes the slot from the last drag-move event, which can trail the pointer by a render.
		for (let settle = 0; settle < 3; settle++) {
			document.dispatchEvent(pointer("pointermove", x, end));
			await frame();
		}
		document.dispatchEvent(pointer("pointerup", x, end));

		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0]).toEqual({
			header: [
				"terms",
				"title",
				"featured",
				"excerpt",
				"bylines",
				"publishedAt",
				"readingTime",
				"featured_image",
			],
			panel: [],
		});
	});

	it("moves a field in and out of a group with the keyboard", async () => {
		const inventory = { id: "inventory", label: "Inventory", fields: ["sku"] };
		const { updates } = renderScreen({ layout: { page: ["content", inventory, "gallery"] } });
		await expect.element(page.getByRole("button", { name: "Move Gallery" })).toBeInTheDocument();

		// Gallery is last on the page: up once lands after SKU in Inventory.
		await moveWithKeyboard("Gallery", -1);

		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0]).toEqual({
			page: ["content", { ...inventory, fields: ["sku", "gallery"] }],
		});
		await vi.waitFor(() => expect(groupRows("inventory")).toEqual(["sku", "gallery"]));

		await chooseInGroupMenu("Gallery", "No group");
		await vi.waitFor(() => expect(updates).toHaveLength(2));
		expect(updates[1]).toEqual({ page: ["content", inventory, "gallery"] });
	});

	it("offers only the places that accept a field, and no menu for the title and the body", async () => {
		renderScreen();
		await openShowIn("Gallery");
		await expect
			.element(page.getByRole("menuitemradio", { name: "Page" }))
			.toHaveAttribute("aria-checked", "true");
		expect(page.getByRole("menuitemradio").all()).toHaveLength(1);
		await userEvent.keyboard("{Escape}");

		await openShowIn("SKU");
		expect(
			page
				.getByRole("menuitemradio")
				.all()
				.map((item) => item.element().textContent),
		).toEqual(["Header", "Page", "Settings panel"]);
		await userEvent.keyboard("{Escape}");

		expect(page.getByRole("button", { name: "Show Title in" }).query()).toBeNull();
		expect(page.getByRole("button", { name: "Show Content in" }).query()).toBeNull();
	});

	it("moves a field to another area from its Show in menu", async () => {
		const { updates } = renderScreen();
		await openShowIn("SKU");
		await page.getByRole("menuitemradio", { name: "Settings panel" }).click();

		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0]).toEqual({ page: ["content", "gallery"], panel: ["featured", "sku"] });
		await vi.waitFor(() => expect(areaRows("panel")).toEqual(["featured", "sku"]));
	});

	it("adds and removes each kind of header part", async () => {
		const { updates } = renderScreen({ layout: { header: ["title"] } });
		const addToHeader = page.getByRole("button", { name: "Add to header" });
		const add = async (part: string) => {
			await addToHeader.click();
			await page.getByRole("menuitem", { name: part }).click();
		};
		const remove = async (part: string) => {
			await page.getByRole("button", { name: `Actions for ${part}` }).click();
			await page.getByRole("menuitem", { name: "Remove from header" }).click();
		};

		await addToHeader.click();
		expect(
			page
				.getByRole("menuitem")
				.all()
				.map((item) => item.element().textContent),
		).toEqual(["Tags", "Categories", "Taxonomies", "Bylines", "Publication date", "Reading time"]);
		await userEvent.keyboard("{Escape}");

		await add("Tags");
		await vi.waitFor(() => expect(updates.at(-1)).toEqual({ header: ["title", "terms:tag"] }));
		await addToHeader.click();
		expect(page.getByRole("menuitem", { name: "Taxonomies" }).query()).toBeNull();
		await userEvent.keyboard("{Escape}");
		await remove("Tags");
		await vi.waitFor(() => expect(updates.at(-1)).toEqual({ header: ["title"] }));

		await add("Taxonomies");
		await vi.waitFor(() => expect(updates.at(-1)).toEqual({ header: ["title", "terms"] }));
		await addToHeader.click();
		expect(page.getByRole("menuitem", { name: "Tags" }).query()).toBeNull();
		await userEvent.keyboard("{Escape}");

		await add("Bylines");
		await add("Publication date");
		await add("Reading time");
		await vi.waitFor(() =>
			expect(updates.at(-1)).toEqual({
				header: ["title", "terms", "bylines", "publishedAt", "readingTime"],
			}),
		);
		await expect.element(addToHeader).toBeDisabled();

		for (const part of ["Taxonomies", "Bylines", "Publication date", "Reading time"]) {
			await remove(part);
		}
		await vi.waitFor(() => expect(updates.at(-1)).toEqual({ header: ["title"] }));
		expect(areaRows("header")).toEqual(["title"]);
	});

	it("gives the reason a header part doesn't show, and keeps the part when the header changes", async () => {
		const reason = 'There is no taxonomy named "tags". test reason';
		const { updates } = renderScreen({
			stored: { header: ["title", "terms:tags", "bylines"] },
			layout: { header: ["title", "bylines"], notShown: [{ item: "terms:tags", reason }] },
		});
		const row = page.getByRole("listitem").filter({ hasText: "terms:tags" });
		await expect.element(row).toHaveTextContent("Not shown");
		await expect.element(row).toHaveTextContent(reason);
		expect(areaRows("header")).toEqual(["title", "terms:tags", "bylines"]);

		await openShowIn("Featured");
		await page.getByRole("menuitemradio", { name: "Header" }).click();
		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0]).toEqual({
			header: ["title", "terms:tags", "bylines", "featured"],
			panel: [],
		});
		await expect.element(row).toHaveTextContent(reason);

		await page.getByRole("button", { name: "Actions for tags" }).click();
		await page.getByRole("menuitem", { name: "Remove from header" }).click();
		await vi.waitFor(() => expect(updates).toHaveLength(2));
		expect(updates[1]).toEqual({ header: ["title", "bylines", "featured"] });
		await expect.element(row).not.toBeInTheDocument();
	});

	it("creates a group from a field's Show in menu, renames it keeping its ID, and removes it keeping its fields", async () => {
		const { updates } = renderScreen();

		await chooseInGroupMenu("SKU", "New group…");
		await nameGroup("Stock levels");
		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0]).toEqual({
			page: ["content", "gallery", { id: "stock_levels", label: "Stock levels", fields: ["sku"] }],
		});
		await expect.element(page.getByRole("heading", { name: "Stock levels" })).toBeInTheDocument();
		await expectFocus(page.getByRole("button", { name: "Show SKU in" }));

		await page.getByRole("button", { name: "Actions for the Stock levels group" }).click();
		await page.getByRole("menuitem", { name: "Rename group…" }).click();
		await nameGroup("Inventory");
		await vi.waitFor(() => expect(updates).toHaveLength(2));
		expect(updates[1]).toEqual({
			page: ["content", "gallery", { id: "stock_levels", label: "Inventory", fields: ["sku"] }],
		});
		await expectFocus(page.getByRole("button", { name: "Actions for the Inventory group" }));

		await page.getByRole("button", { name: "Actions for the Inventory group" }).click();
		await page.getByRole("menuitem", { name: "Remove group" }).click();
		await vi.waitFor(() => expect(updates).toHaveLength(3));
		expect(updates[2]).toEqual({ page: ["content", "gallery", "sku"] });
		expect(areaRows("page")).toEqual(["content", "gallery", "sku"]);
		await expectFocus(page.getByRole("button", { name: "Show SKU in" }));
	});

	it("gives a group with an Arabic label the ID group_1", async () => {
		const { updates } = renderScreen();
		await chooseInGroupMenu("Featured", "New group…");
		await nameGroup("معلومات المنتج");
		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0]).toEqual({
			panel: [{ id: "group_1", label: "معلومات المنتج", fields: ["featured"] }],
		});
	});

	it("keeps a new group on the screen until a field joins it, then sends it", async () => {
		const { updates } = renderScreen();
		await page.getByRole("button", { name: "Add group to Settings panel" }).click();
		await nameGroup("Flags");
		await expect.element(page.getByRole("heading", { name: "Flags" })).toBeInTheDocument();
		await expectFocus(page.getByRole("button", { name: "Actions for the Flags group" }));
		await expect
			.element(
				page.getByText(
					"Drag fields here, or choose this group in a field's menu. The group is saved once it holds a field.",
				),
			)
			.toBeInTheDocument();
		expect(updates).toEqual([]);

		await chooseInGroupMenu("Featured", "Flags");
		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0]).toEqual({ panel: [{ id: "flags", label: "Flags", fields: ["featured"] }] });
	});

	it("returns focus to Add group when its dialog is cancelled, and to it when the empty group is removed", async () => {
		renderScreen();
		const addGroup = page.getByRole("button", { name: "Add group to Settings panel" });
		await expect.element(addGroup).toBeInTheDocument();
		(addGroup.element() as HTMLElement).focus();
		await userEvent.keyboard("{Enter}");
		await expect.element(page.getByRole("dialog").getByLabelText("Label")).toHaveFocus();
		await userEvent.keyboard("{Escape}");
		await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
		await expectFocus(addGroup);

		await addGroup.click();
		await nameGroup("Flags");
		await page.getByRole("button", { name: "Actions for the Flags group" }).click();
		await page.getByRole("menuitem", { name: "Remove group" }).click();
		await expectFocus(addGroup);
		await expect
			.element(page.getByText("Removed the Flags group.", { exact: true }))
			.toBeInTheDocument();
	});

	it("leaves a menu open that was opened while the group dialog was still closing", async () => {
		const style = document.createElement("style");
		style.textContent = `
			[role="dialog"] { transition: opacity 400ms linear; }
			[role="dialog"][data-ending-style] { opacity: 0; }
		`;
		document.head.append(style);
		onTestFinished(() => style.remove());
		renderScreen();

		await chooseInGroupMenu("SKU", "New group…");
		const dialog = page.getByRole("dialog", { name: "New group" });
		await dialog.getByLabelText("Label").fill("Inventory");
		await userEvent.keyboard("{Enter}");
		await expect.element(page.getByRole("heading", { name: "Inventory" })).toBeInTheDocument();
		const showFeatured = page.getByRole("button", { name: "Show Featured in" });
		(showFeatured.element() as HTMLElement).focus();
		await userEvent.keyboard("{Enter}");
		await expect.element(page.getByRole("menu")).toBeInTheDocument();
		expect(dialog.query()).not.toBeNull();

		await expect.element(dialog).not.toBeInTheDocument();
		await frame();
		await frame();
		expect(page.getByRole("menu").query()).not.toBeNull();
		await userEvent.keyboard("{Escape}");
		await expectFocus(showFeatured);
	});

	it("keeps a new group when the update that adds its first field fails", async () => {
		const { updates } = renderScreen({ reject: "test rejection" });
		await page.getByRole("button", { name: "Add group to Settings panel" }).click();
		await nameGroup("Flags");
		await chooseInGroupMenu("Featured", "Flags");

		await vi.waitFor(() => expect(updates).toHaveLength(1));
		await expect.element(page.getByRole("alert")).toHaveTextContent("test rejection");
		await vi.waitFor(() => expect(areaRows("panel")).toEqual(["featured", "group:flags"]));
		expect(groupRows("flags")).toEqual([]);
	});

	it("shows the server's message and keeps the previous layout when an update fails", async () => {
		const message = 'editorLayout.panel cannot include "sku": test rejection';
		const { updates } = renderScreen({ reject: message });
		await openShowIn("SKU");
		await page.getByRole("menuitemradio", { name: "Settings panel" }).click();

		await vi.waitFor(() => expect(updates).toHaveLength(1));
		await expect.element(page.getByRole("alert")).toHaveTextContent(message);
		await vi.waitFor(() => expect(areaRows("page")).toEqual(["content", "gallery", "sku"]));
		expect(areaRows("panel")).toEqual(["featured"]);
	});

	it("sends a change made while an earlier update is on its way once that update succeeds", async () => {
		const { updates, held } = renderScreen({ hold: true });
		await openShowIn("SKU");
		await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
		await openShowIn("Excerpt");
		await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
		await vi.waitFor(() => expect(areaRows("panel")).toEqual(["featured", "sku", "excerpt"]));
		expect(updates).toEqual([{ page: ["content", "gallery"], panel: ["featured", "sku"] }]);

		held[0]!.resolve();
		await vi.waitFor(() => expect(updates).toHaveLength(2));
		expect(updates[1]).toEqual({
			header: ["terms", "title", "bylines", "publishedAt", "readingTime", "featured_image"],
			panel: ["featured", "sku", "excerpt"],
		});
		await frame();
		await frame();
		// The server's layout from the first update doesn't replace the second change yet.
		expect(areaRows("panel")).toEqual(["featured", "sku", "excerpt"]);

		held[1]!.resolve();
		await frame();
		await frame();
		expect(areaRows("panel")).toEqual(["featured", "sku", "excerpt"]);
		expect(areaRows("page")).toEqual(["content", "gallery"]);
		expect(page.getByRole("alert").query()).toBeNull();
	});

	it("skips the changes queued behind a failed update, then shows the server's layout and keeps focus", async () => {
		const { updates, held } = renderScreen({ hold: true });
		await openShowIn("SKU");
		await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
		await openShowIn("Excerpt");
		await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
		await expectFocus(page.getByRole("button", { name: "Show Excerpt in" }));
		expect(areaRows("panel")).toEqual(["featured", "sku", "excerpt"]);

		held[0]!.reject("test rejection");
		await expect.element(page.getByRole("alert")).toHaveTextContent("test rejection");
		await vi.waitFor(() => expect(areaRows("panel")).toEqual(["featured"]));
		expect(areaRows("page")).toEqual(["content", "gallery", "sku"]);
		expect(areaRows("header")).toContain("excerpt");
		expect(updates).toHaveLength(1);
		await expectFocus(page.getByRole("button", { name: "Show Excerpt in" }));
	});

	it("keeps a group added while a failing update was on its way", async () => {
		const { held } = renderScreen({ hold: true });
		await openShowIn("SKU");
		await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
		await page.getByRole("button", { name: "Add group to Page" }).click();
		await nameGroup("Notes");
		await expect.element(page.getByRole("heading", { name: "Notes" })).toBeInTheDocument();

		held[0]!.reject("test rejection");
		await expect.element(page.getByRole("alert")).toHaveTextContent("test rejection");
		await vi.waitFor(() => expect(areaRows("panel")).toEqual(["featured"]));
		expect(areaRows("page")).toContain("group:notes");
	});

	it("leaves focus alone when a failed update puts back rows after focus has left the list", async () => {
		const { held } = renderScreen({ hold: true });
		await openShowIn("SKU");
		await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
		await expectFocus(page.getByRole("button", { name: "Show SKU in" }));
		(document.activeElement as HTMLElement).blur();

		held[0]!.reject("test rejection");
		await vi.waitFor(() => expect(areaRows("panel")).toEqual(["featured"]));
		await frame();
		await frame();
		expect(document.activeElement).toBe(document.body);
	});

	it("shows the layout without controls for a collection defined in code", async () => {
		await render(
			<ContentTypeEditor collection={{ ...collection(), source: "code" }} onSave={vi.fn()} />,
		);
		await expect.element(page.getByRole("heading", { name: "Settings panel" })).toBeInTheDocument();
		expect(page.getByRole("button", { name: /^Move / }).query()).toBeNull();
		expect(page.getByRole("button", { name: /^Show .* in$/ }).query()).toBeNull();
		expect(page.getByRole("button", { name: "Add to header" }).query()).toBeNull();
	});
});
