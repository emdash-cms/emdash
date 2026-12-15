import type { LayoutDocument } from "@emdash-cms/visual-builder/document";
import { renderLayout } from "@emdash-cms/visual-builder/render";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MediaPickerModalProps } from "../../src/components/MediaPickerModal";
import { Canvas } from "../../src/visual-builder/Canvas";
import { render } from "../utils/render";
import { createMockFetch } from "../utils/test-helpers";

const picker = vi.hoisted(() => ({ props: null as MediaPickerModalProps | null }));

// Stands in for the media library: one file with an ID, one from a URL without one.
vi.mock("../../src/components/MediaPickerModal", () => ({
	MediaPickerModal: (props: MediaPickerModalProps) => {
		picker.props = props;
		return props.open ? (
			<div role="dialog" aria-label="Media library">
				<button
					type="button"
					onClick={() =>
						props.onSelect({
							id: "media_1",
							filename: "hero.png",
							mimeType: "image/png",
							url: "/_emdash/api/media/file/hero.png",
							storageKey: "hero.png",
							alt: "A hero",
							size: 1,
							createdAt: "2026-12-15T00:00:00Z",
						})
					}
				>
					pick-library
				</button>
				<button
					type="button"
					onClick={() =>
						props.onSelect({
							id: "",
							filename: "remote.jpg",
							mimeType: "image/jpeg",
							url: "https://cdn.example/remote.jpg",
							size: 1,
							createdAt: "2026-12-15T00:00:00Z",
						})
					}
				>
					pick-url
				</button>
			</div>
		) : null;
	},
}));

const DOCUMENT: LayoutDocument = {
	sections: [
		{
			style: { base: { padding: { top: 10 } } },
			columns: [
				{
					share: 12,
					blocks: [
						{ type: "heading", text: "Hello", level: 1, style: { base: {} } },
						{ type: "text", text: "Body copy", style: { base: {} } },
					],
				},
			],
		},
	],
};

const LAYOUT_URL = "/_emdash/api/visual-builder/layout";
const PUBLISH_URL = "/_emdash/api/visual-builder/publish";
const FONTS_URL = "/_emdash/api/visual-builder/fonts";
const SITE_FONTS = ["inter", "sans-serif", "serif"];

describe("Canvas", () => {
	let mockFetch: ReturnType<typeof createMockFetch>;
	let spy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		picker.props = null;
		mockFetch = createMockFetch()
			.on("GET", LAYOUT_URL, { data: { document: DOCUMENT, rev: "r1" } })
			.on("PUT", LAYOUT_URL, { data: { id: "rev_1", rev: "r2" } })
			.on("POST", PUBLISH_URL, { data: { id: "rev_1", rev: "r3" } })
			.on("GET", FONTS_URL, {
				data: { fonts: SITE_FONTS, defaults: SITE_FONTS, custom: false },
			});
		spy = vi.fn(globalThis.fetch);
		globalThis.fetch = spy as typeof fetch;
	});

	afterEach(() => {
		mockFetch.restore();
	});

	function requests(): Array<{ method: string; url: string; body: unknown }> {
		return spy.mock.calls.map(([input, init]) => ({
			method: init?.method ?? "GET",
			url: String(input),
			body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
		}));
	}

	function writes() {
		return requests().filter((r) => r.method !== "GET");
	}

	async function renderCanvas(target: React.ComponentProps<typeof Canvas>["target"] = { kind: "header" }) {
		const screen = await render(<Canvas target={target} locale="en" />);
		await expect.element(screen.getByRole("textbox", { name: "Heading text" })).toBeInTheDocument();
		return screen;
	}

	it("shows layout, spacing, typography, background and border for a selected section", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("button", { name: "Select section 1" }).click();

		for (const name of ["Layout", "Spacing", "Typography", "Background", "Border"]) {
			await expect.element(screen.getByRole("group", { name, exact: true })).toBeInTheDocument();
		}
		// The section's own padding is the value, not a placeholder.
		await expect
			.element(screen.getByRole("spinbutton", { name: "Padding top", exact: true }))
			.toHaveValue(10);
	});

	it("offers no CSS text field", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("button", { name: "Select section 1" }).click();
		await expect.element(screen.getByRole("group", { name: "Border", exact: true })).toBeInTheDocument();

		const labels = [...document.querySelectorAll("label, [aria-label]")].map(
			(el) => `${el.textContent} ${el.getAttribute("aria-label") ?? ""}`,
		);
		expect(labels.some((label) => /css|stylesheet|custom style/i.test(label))).toBe(false);
		// The only free text on the page is the content itself.
		const texts = [...document.querySelectorAll("textarea, input[type=text]")].map((el) =>
			el.getAttribute("aria-label"),
		);
		expect(texts.toSorted()).toEqual(["Heading text", "Text"]);
	});

	it("edits text on the canvas and saves it as a draft without publishing", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("textbox", { name: "Heading text" }).fill("Welcome");
		await screen.getByRole("button", { name: "Save draft" }).click();

		await vi.waitFor(() => expect(writes()).toHaveLength(1));
		const [save] = writes();
		expect(save).toMatchObject({ method: "PUT", url: LAYOUT_URL });
		const welcomed = structuredClone(DOCUMENT);
		const heading = welcomed.sections[0]!.columns[0]!.blocks[0]!;
		if (heading.type === "heading") heading.text = "Welcome";
		expect(save!.body).toEqual({
			target: { kind: "header" },
			locale: "en",
			rev: "r1",
			document: welcomed,
		});
		await expect.element(screen.getByText("Draft saved")).toBeInTheDocument();
		expect(requests().some((r) => r.url === PUBLISH_URL)).toBe(false);
	});

	it("publishes what is on the canvas: the draft first, then the publish request", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("textbox", { name: "Heading text" }).fill("Live");
		await screen.getByRole("button", { name: "Publish", exact: true }).click();

		await vi.waitFor(() => expect(writes()).toHaveLength(2));
		const [save, publish] = writes();
		expect(save).toMatchObject({ method: "PUT", url: LAYOUT_URL });
		expect(publish).toMatchObject({
			method: "POST",
			url: PUBLISH_URL,
			// The revision token the save returned, so a page publish is not stale.
			body: { target: { kind: "header" }, locale: "en", rev: "r2" },
		});
		await expect.element(screen.getByText("Published")).toBeInTheDocument();
	});

	it("writes a tablet edit to the tablet override and leaves desktop alone", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("button", { name: "Tablet" }).click();
		await screen.getByRole("button", { name: "Select section 1" }).click();

		const padding = screen.getByRole("spinbutton", { name: "Padding top", exact: true });
		// Tablet has no value of its own, so the desktop value only shows as a placeholder.
		await expect.element(padding).toHaveValue(null);
		await expect.element(padding).toHaveAttribute("placeholder", "10");
		await padding.fill("24");
		await screen.getByRole("button", { name: "Save draft" }).click();

		await vi.waitFor(() => expect(writes()).toHaveLength(1));
		expect(writes()[0]!.body).toMatchObject({
			document: {
				sections: [{ style: { base: { padding: { top: 10 } }, tablet: { padding: { top: 24 } } } }],
			},
		});
	});

	it("offers the site's font list in typography and saves the chosen font as an identifier", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("button", { name: "Select section 1" }).click();

		await screen.getByRole("combobox", { name: "Font", exact: true }).click();
		for (const id of SITE_FONTS) {
			await expect.element(screen.getByRole("option", { name: id, exact: true })).toBeInTheDocument();
		}
		await screen.getByRole("option", { name: "inter", exact: true }).click();
		await screen.getByRole("button", { name: "Save draft" }).click();

		await vi.waitFor(() => expect(writes()).toHaveLength(1));
		expect(writes()[0]!.body).toMatchObject({
			document: { sections: [{ style: { base: { fontFamily: "inter" } } }] },
		});
	});

	it("keeps a font that left the list selectable, so the document is not silently changed", async () => {
		mockFetch.on("GET", LAYOUT_URL, {
			data: {
				document: {
					sections: [
						{
							style: { base: { fontFamily: "retired" } },
							columns: [{ share: 12, blocks: [{ type: "heading", text: "Hello", level: 1, style: { base: {} } }] }],
						},
					],
				},
				rev: "r1",
			},
		});
		const screen = await renderCanvas();
		await screen.getByRole("button", { name: "Select section 1" }).click();
		await expect
			.element(screen.getByRole("combobox", { name: "Font", exact: true }))
			.toHaveTextContent("retired");
	});

	it("previews the same markup the public renderer produces", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("button", { name: "Preview", exact: true }).click();

		const frame = document.querySelector("iframe[title='Preview']");
		expect(frame).toBeInstanceOf(HTMLIFrameElement);
		const expected = renderLayout(DOCUMENT, "header", () => null);
		expect((frame as HTMLIFrameElement).srcdoc).toContain(expected);
		// Scripts never run in the preview.
		expect((frame as HTMLIFrameElement).sandbox.length).toBe(0);
		expect(requests().some((r) => r.method !== "GET")).toBe(false);
	});

	it("chooses images from the media library, without a URL field, and rejects a file with no ID", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("button", { name: "Add image" }).click();

		expect(picker.props?.hideUrlInput).toBe(true);

		await screen.getByRole("button", { name: "pick-url" }).click();
		await expect.element(screen.getByRole("alert")).toHaveTextContent(/no media ID/);
		expect(document.querySelector("img")).toBeNull();

		await screen.getByRole("button", { name: "Add image" }).click();
		await screen.getByRole("button", { name: "pick-library" }).click();
		await vi.waitFor(() => expect(document.querySelector("img")).not.toBeNull());

		await screen.getByRole("button", { name: "Save draft" }).click();
		await vi.waitFor(() => expect(writes()).toHaveLength(1));
		expect(writes()[0]!.body).toMatchObject({
			document: {
				sections: [
					{
						columns: [
							{
								blocks: [
									{ type: "heading" },
									{ type: "text" },
									{
										type: "image",
										image: { id: "media_1", src: "/_emdash/api/media/file/hero.png", alt: "A hero" },
									},
								],
							},
						],
					},
				],
			},
		});
	});

	it("saves a page layout against its entry and sends the entry's revision token", async () => {
		const screen = await renderCanvas({ kind: "page", collection: "pages", id: "page_1" });
		await screen.getByRole("textbox", { name: "Heading text" }).fill("About");
		await screen.getByRole("button", { name: "Save draft" }).click();

		await vi.waitFor(() => expect(writes()).toHaveLength(1));
		expect(requests().some((r) => r.url.includes("kind=page&collection=pages&id=page_1&locale=en"))).toBe(
			true,
		);
		expect(writes()[0]!.body).toMatchObject({
			target: { kind: "page", collection: "pages", id: "page_1" },
			rev: "r1",
		});
	});

	it("keeps what was saved on screen, and the next save sends both changes", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("textbox", { name: "Heading text" }).fill("Welcome");
		await screen.getByRole("button", { name: "Save draft" }).click();
		await expect.element(screen.getByText("Draft saved")).toBeInTheDocument();
		// Not the document the page loaded with.
		await expect.element(screen.getByRole("textbox", { name: "Heading text" })).toHaveValue("Welcome");

		await screen.getByRole("textbox", { name: "Text", exact: true }).fill("Second");
		await screen.getByRole("button", { name: "Save draft" }).click();
		await vi.waitFor(() => expect(writes()).toHaveLength(2));
		expect(writes()[1]!.body).toMatchObject({
			rev: "r2",
			document: {
				sections: [
					{
						columns: [
							{
								blocks: [
									{ type: "heading", text: "Welcome" },
									{ type: "text", text: "Second" },
								],
							},
						],
					},
				],
			},
		});
	});

	it("carries the saved revision into the next save when the publish after it fails", async () => {
		mockFetch.on(
			"POST",
			PUBLISH_URL,
			{ success: false, error: { code: "FORBIDDEN", message: "Missing permission" } },
			403,
		);
		const screen = await renderCanvas();
		await screen.getByRole("textbox", { name: "Heading text" }).fill("Live");
		await screen.getByRole("button", { name: "Publish", exact: true }).click();
		await expect.element(screen.getByRole("alert")).toHaveTextContent("Missing permission");

		await screen.getByRole("textbox", { name: "Heading text" }).fill("Live again");
		await screen.getByRole("button", { name: "Save draft" }).click();
		await vi.waitFor(() => expect(writes().filter((w) => w.method === "PUT")).toHaveLength(2));
		const saves = writes().filter((w) => w.method === "PUT");
		expect(saves[0]!.body).toMatchObject({ rev: "r1" });
		expect(saves[1]!.body).toMatchObject({ rev: "r2" });
	});

	it("shows the error and disables editing, saving and publishing when the draft fails to load", async () => {
		mockFetch.on(
			"GET",
			LAYOUT_URL,
			{ success: false, error: { code: "LAYOUT_READ_ERROR", message: "Could not read" } },
			500,
		);
		const screen = await render(<Canvas target={{ kind: "header" }} locale="en" />);
		await expect.element(screen.getByRole("alert")).toHaveTextContent("Could not read");
		await expect.element(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
		await expect.element(screen.getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
		expect(document.querySelector("textarea, input[type=text]")).toBeNull();

		mockFetch.on("GET", LAYOUT_URL, { data: { document: DOCUMENT, rev: "r1" } });
		await screen.getByRole("button", { name: "Retry" }).click();
		await expect.element(screen.getByRole("textbox", { name: "Heading text" })).toBeInTheDocument();
	});

	it("keeps the moved block selected", async () => {
		const screen = await renderCanvas();
		await screen.getByRole("textbox", { name: "Heading text" }).click();
		await screen.getByRole("button", { name: "Move down" }).click();
		// Selection followed the heading to index 1, so it can move up again but not down.
		await expect.element(screen.getByRole("button", { name: "Move down" })).toBeDisabled();
		await expect.element(screen.getByRole("button", { name: "Move up" })).toBeEnabled();
	});

	it("keeps the document and shows the server's message when a save is rejected", async () => {
		mockFetch.on(
			"PUT",
			LAYOUT_URL,
			{ success: false, error: { code: "INVALID_LAYOUT", message: "button URL is not allowed" } },
			400,
		);
		const screen = await renderCanvas();
		await screen.getByRole("textbox", { name: "Heading text" }).fill("Changed");
		await screen.getByRole("button", { name: "Save draft" }).click();

		await expect.element(screen.getByRole("alert")).toHaveTextContent("button URL is not allowed");
		await expect.element(screen.getByRole("textbox", { name: "Heading text" })).toHaveValue("Changed");
	});
});
