/**
 * PortableTextEditor component tests.
 *
 * Tests the TipTap-based rich text editor in vitest browser mode,
 * covering Portable Text ↔ ProseMirror round-trip conversion,
 * toolbar behaviour, focus modes, and editor lifecycle.
 */

import { screen as domScreen } from "@testing-library/react";
import { TableMap } from "@tiptap/pm/tables";
import type { Editor } from "@tiptap/react";
import * as React from "react";
import { describe, it, expect, vi } from "vitest";
import { userEvent } from "vitest/browser";

import type { PluginBlockDef } from "../../src/components/PortableTextEditor";
import {
	_buildPluginBlockFormValues,
	_hasPluginBlockFormData,
	_portableTextToProsemirror,
	_prosemirrorToPortableText,
	PortableTextEditor,
} from "../../src/components/PortableTextEditor";

import "../../dist/styles.css";
import { render } from "../utils/render";

// ---------------------------------------------------------------------------
// Mocks — heavy components that need network / Astro context
// ---------------------------------------------------------------------------

vi.mock("../../src/components/MediaPickerModal", () => ({
	MediaPickerModal: () => null,
}));

const sectionPickerProps: { current: Record<string, any> | null } = { current: null };
vi.mock("../../src/components/SectionPickerModal", () => ({
	SectionPickerModal: (props: Record<string, any>) => {
		sectionPickerProps.current = props;
		return null;
	},
}));

vi.mock("../../src/components/editor/DragHandleWrapper", () => ({
	DragHandleWrapper: () => null,
}));

vi.mock("../../src/components/editor/ImageNode", async () => {
	const { Node } = await import("@tiptap/core");

	const ImageExtension = Node.create({
		name: "image",
		group: "block",
		atom: true,
		addAttributes() {
			return {
				src: { default: null },
				alt: { default: "" },
				title: { default: "" },
				caption: { default: "" },
				mediaId: { default: null },
				provider: { default: "local" },
				width: { default: null },
				height: { default: null },
				displayWidth: { default: null },
				displayHeight: { default: null },
			};
		},
		parseHTML() {
			return [{ tag: "img[src]" }];
		},
		renderHTML({ HTMLAttributes }) {
			return ["img", HTMLAttributes];
		},
	});

	return { ImageExtension };
});

vi.mock("../../src/components/editor/PluginBlockNode", async () => {
	const { Node } = await import("@tiptap/core");

	const PluginBlockExtension = Node.create({
		name: "pluginBlock",
		group: "block",
		atom: true,
		addAttributes() {
			return {
				blockType: { default: "embed" },
				id: { default: "" },
				data: { default: {} },
			};
		},
		parseHTML() {
			return [{ tag: "div[data-plugin-block]" }];
		},
		renderHTML({ HTMLAttributes }) {
			return ["div", { ...HTMLAttributes, "data-plugin-block": "" }];
		},
	});

	return {
		PluginBlockExtension,
		getEmbedMeta: () => ({ label: "Embed", Icon: () => null }),
		registerPluginBlocks: () => {},
		resolveIcon: () => () => null,
	};
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Wait for the ProseMirror editor to mount inside the container */
async function waitForEditor(): Promise<HTMLElement> {
	let pm: HTMLElement | null = null;
	await vi.waitFor(
		() => {
			pm = document.querySelector(".ProseMirror") as HTMLElement | null;
			expect(pm).toBeTruthy();
		},
		{ timeout: 3000 },
	);
	return pm!;
}

/** Focus the ProseMirror contenteditable and wait for it to be focused */
async function focusEditor(pm: HTMLElement) {
	pm.focus();
	await vi.waitFor(() => expect(document.activeElement).toBe(pm), { timeout: 1000 });
}

/**
 * Render the editor, wait for it to initialize, and return the Editor instance.
 * Useful for tests that need to type or manipulate content programmatically.
 */
async function renderAndGetEditor(props: Partial<Parameters<typeof PortableTextEditor>[0]> = {}) {
	let capturedEditor: Editor | null = null;
	const screen = await render(
		<PortableTextEditor
			onEditorReady={(editor) => {
				capturedEditor = editor;
			}}
			{...props}
		/>,
	);
	const pm = await waitForEditor();
	await vi.waitFor(() => expect(capturedEditor).toBeTruthy(), { timeout: 2000 });
	return { screen, editor: capturedEditor!, pm };
}

/**
 * Simulate typing text into the editor via TipTap's API.
 * This avoids browser keyboard API issues and is more reliable in tests.
 */
function typeIntoEditor(editor: Editor, text: string) {
	editor.chain().focus().insertContent(text).run();
}

function simulateTyping(editor: Editor, text: string) {
	editor.commands.focus();
	for (const char of text) {
		const { from, to } = editor.state.selection;
		const insertText = () => editor.state.tr.insertText(char, from, to);
		const handled = editor.view.someProp("handleTextInput", (handler) =>
			handler(editor.view, from, to, char, insertText),
		);
		if (!handled) editor.view.dispatch(insertText());
	}
}

function documentEnd(): Element {
	const element = document.querySelector("[data-emdash-document-end]");
	if (!element) throw new Error("No document end");
	return element;
}

// Shorthand block builders
function textBlock(
	text: string,
	opts: {
		style?: "normal" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote";
		marks?: string[];
		listItem?: "bullet" | "number";
		level?: number;
		markDefs?: Array<{ _type: string; _key: string; [k: string]: unknown }>;
	} = {},
) {
	return {
		_type: "block" as const,
		_key: Math.random().toString(36).slice(2, 9),
		style: opts.style ?? "normal",
		...(opts.listItem ? { listItem: opts.listItem, level: opts.level ?? 1 } : {}),
		children: [
			{
				_type: "span" as const,
				_key: Math.random().toString(36).slice(2, 9),
				text,
				marks: opts.marks,
			},
		],
		markDefs: opts.markDefs,
	};
}

// =============================================================================
// 1. Plugin block helpers
// =============================================================================

describe("plugin block helpers", () => {
	it("builds form state from field initial_value defaults", () => {
		const block: PluginBlockDef = {
			type: "readingTime",
			pluginId: "reading-time",
			label: "Reading Time",
			fields: [
				{
					type: "select",
					action_id: "variant",
					label: "Style",
					options: [
						{ label: "Inline", value: "inline" },
						{ label: "Compact", value: "compact" },
					],
					initial_value: "inline",
				},
				{
					type: "toggle",
					action_id: "includeHeadings",
					label: "Include headings",
					initial_value: true,
				},
			],
		};

		expect(_buildPluginBlockFormValues(block)).toEqual({
			variant: "inline",
			includeHeadings: true,
		});
		expect(_hasPluginBlockFormData(_buildPluginBlockFormValues(block))).toBe(true);
	});

	it("merges existing block data over defaults when editing", () => {
		const block: PluginBlockDef = {
			type: "readingTime",
			pluginId: "reading-time",
			label: "Reading Time",
			fields: [
				{
					type: "select",
					action_id: "variant",
					label: "Style",
					options: [
						{ label: "Inline", value: "inline" },
						{ label: "Compact", value: "compact" },
					],
					initial_value: "inline",
				},
				{
					type: "toggle",
					action_id: "includeHeadings",
					label: "Include headings",
					initial_value: true,
				},
			],
		};

		expect(
			_buildPluginBlockFormValues(block, {
				variant: "compact",
				customLabel: "Custom label",
				includeHeadings: false,
			}),
		).toEqual({
			variant: "compact",
			customLabel: "Custom label",
			includeHeadings: false,
		});
	});

	it("keeps explicit existing values over defaults", () => {
		const block: PluginBlockDef = {
			type: "readingTime",
			pluginId: "reading-time",
			label: "Reading Time",
			fields: [
				{
					type: "number_input",
					action_id: "minutes",
					label: "Minutes",
					initial_value: 5,
				},
				{
					type: "text_input",
					action_id: "label",
					label: "Label",
					initial_value: "Default label",
				},
				{
					type: "toggle",
					action_id: "includeHeadings",
					label: "Include headings",
					initial_value: true,
				},
			],
		};

		expect(
			_buildPluginBlockFormValues(block, {
				minutes: 0,
				label: "",
				includeHeadings: false,
			}),
		).toEqual({
			minutes: 0,
			label: "",
			includeHeadings: false,
		});
	});
});

// =============================================================================
// 2. Portable Text ↔ ProseMirror Conversion (via component)
// =============================================================================

describe("Portable Text ↔ ProseMirror conversion", () => {
	it("preserves existing keys and supported link mark definitions", () => {
		const blocks = [
			{
				_type: "block" as const,
				_key: "block-1",
				style: "normal" as const,
				children: [
					{
						_type: "span" as const,
						_key: "span-1",
						text: "Linked text",
						marks: ["strong", "link-1"],
					},
				],
				markDefs: [
					{
						_type: "link",
						_key: "link-1",
						href: "https://example.com",
						blank: true,
					},
				],
			},
		];

		const roundTripped = _prosemirrorToPortableText(_portableTextToProsemirror(blocks));

		expect(roundTripped).toEqual(blocks);
	});

	it("opens consecutive quote blocks as one quote and saves them unchanged", () => {
		const blocks = [
			textBlock("Before"),
			textBlock("First quoted line", { style: "blockquote" }),
			textBlock("Second quoted line", {
				style: "blockquote",
				marks: ["em", "link-1"],
				markDefs: [{ _type: "link", _key: "link-1", href: "https://example.com" }],
			}),
			textBlock("After"),
		];

		const doc = _portableTextToProsemirror(blocks);

		expect(doc.content.map((node) => (node as { type: string }).type)).toEqual([
			"paragraph",
			"blockquote",
			"paragraph",
		]);
		expect(_prosemirrorToPortableText(doc)).toEqual(blocks);
	});

	it("keeps a no-op editor update lossless", async () => {
		const onChange = vi.fn();
		const blocks = [
			{
				_type: "block" as const,
				_key: "block-1",
				style: "normal" as const,
				children: [
					{
						_type: "span" as const,
						_key: "span-1",
						text: "Linked text",
						marks: ["link-1"],
					},
				],
				markDefs: [
					{
						_type: "link",
						_key: "link-1",
						href: "https://example.com",
					},
				],
			},
			{ _type: "test.divider", _key: "divider-1" },
		];
		const { editor } = await renderAndGetEditor({
			value: blocks,
			onChange,
			pluginBlocks: [
				{
					type: "test.divider",
					pluginId: "test-blocks",
					label: "Divider",
					fields: [],
				},
			],
		});

		const roundTripped = _prosemirrorToPortableText(
			editor.getJSON() as Parameters<typeof _prosemirrorToPortableText>[0],
		);

		expect(roundTripped).toEqual(blocks);

		await React.act(async () => {
			editor.commands.setContent(editor.getJSON(), { emitUpdate: true });
		});
		expect(onChange).not.toHaveBeenCalled();
	});

	it("keeps span keys unique when an edit splits existing text", async () => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({
			value: [
				{
					_type: "block",
					_key: "block-1",
					style: "normal",
					children: [
						{
							_type: "span",
							_key: "span-1",
							text: "Hello world",
						},
					],
				},
			],
			onChange,
		});

		editor.chain().focus().setTextSelection({ from: 1, to: 6 }).toggleBold().run();
		await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 2000 });

		const block = onChange.mock.lastCall?.[0][0] as { children: Array<{ _key: string }> };
		const keys = block.children.map((span) => span._key);
		expect(keys).toContain("span-1");
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("keeps block keys unique when an edit splits a paragraph", async () => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({
			value: [
				{
					_type: "block",
					_key: "block-1",
					style: "normal",
					children: [
						{
							_type: "span",
							_key: "span-1",
							text: "Hello world",
						},
					],
				},
			],
			onChange,
		});

		editor.chain().focus().setTextSelection(6).splitBlock().run();
		await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 2000 });

		const blocks = onChange.mock.lastCall?.[0] ?? [];
		const keys = blocks.map((block) => block._key);
		expect(keys).toContain("block-1");
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("rejects mixed unsupported decorators across nested and spanning text", () => {
		const blocks = [
			{
				_type: "block" as const,
				_key: "quote",
				style: "blockquote" as const,
				children: [
					{ _type: "span" as const, _key: "s1", text: "Brand", marks: ["strong", "accent"] },
					{ _type: "span" as const, _key: "s2", text: " voice", marks: ["accent", "em"] },
				],
			},
			{
				_type: "block" as const,
				_key: "nested-list",
				style: "normal" as const,
				listItem: "bullet" as const,
				level: 2,
				children: [
					{ _type: "span" as const, _key: "s3", text: "Muted", marks: ["subtle", "code"] },
				],
			},
		];

		expect(() => _portableTextToProsemirror(blocks)).toThrow(/accent.*subtle/);
	});

	it("rejects unsupported markDefs annotations by type", () => {
		const annotationKey = "annotation-9f31";
		const blocks = [
			textBlock("Highlighted", {
				marks: ["strong", annotationKey],
				markDefs: [{ _type: "brandColor", _key: annotationKey, token: "accent" }],
			}),
		];

		let conversionError: Error | undefined;
		try {
			_portableTextToProsemirror(blocks);
		} catch (error) {
			conversionError = error as Error;
		}
		expect(conversionError?.message).toContain("brandColor");
		expect(conversionError?.message).not.toContain("annotation-9f31");
	});

	it("rejects unsupported marks in nested outbound ProseMirror content", () => {
		const document = {
			type: "doc",
			content: [
				{
					type: "blockquote",
					content: [
						{
							type: "paragraph",
							content: [
								{
									type: "text",
									text: "Mixed",
									marks: [{ type: "bold" }, { type: "accent" }],
								},
							],
						},
					],
				},
			],
		};

		expect(() => _prosemirrorToPortableText(document)).toThrow(/accent/);
	});

	it("blocks the editor with a localized mark-specific alert in RTL layouts", async () => {
		const onChange = vi.fn();
		const onEditorReady = vi.fn();
		const screen = await render(
			<div dir="rtl">
				<PortableTextEditor
					value={[textBlock("Unsafe", { marks: ["strong", "accent"] })]}
					onChange={onChange}
					onEditorReady={onEditorReady}
				/>
			</div>,
		);
		const alert = screen.getByRole("alert");

		await expect.element(alert).toBeInTheDocument();
		expect(alert.element()).toHaveTextContent("accent");
		expect(getComputedStyle(alert.element()).direction).toBe("rtl");
		expect(document.querySelector(".ProseMirror")).toBeNull();
		expect(onChange).not.toHaveBeenCalled();
		expect(onEditorReady).not.toHaveBeenCalledWith(expect.anything());
	});

	it("keeps safe content editable when an unsupported section is rejected", async () => {
		const onChange = vi.fn();
		const { screen, editor, pm } = await renderAndGetEditor({
			value: [textBlock("Safe content")],
			onChange,
		});
		const unsafeSection = {
			id: "section-1",
			slug: "unsafe-section",
			title: "Unsafe section",
			keywords: [],
			content: [textBlock("Unsafe insert", { marks: ["accent"] })],
			source: "user",
			createdAt: "2026-08-16T00:00:00.000Z",
			updatedAt: "2026-08-16T00:00:00.000Z",
		};

		await React.act(async () => {
			sectionPickerProps.current?.onSelect(unsafeSection);
		});

		const alert = screen.getByRole("alert");
		await expect.element(alert).toBeInTheDocument();
		expect(alert.element()).toHaveTextContent("accent");
		expect(document.querySelector(".ProseMirror")).toBe(pm);
		expect(editor.getText()).toBe("Safe content");

		typeIntoEditor(editor, " still editable");
		await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 2000 });
	});

	it("keeps safe content editable when a section contains an unsafe table", async () => {
		const onChange = vi.fn();
		const { screen, editor, pm } = await renderAndGetEditor({
			value: [textBlock("Safe content")],
			onChange,
		});
		const unsafeSection = {
			id: "section-table",
			slug: "unsafe-table-section",
			title: "Unsafe table section",
			keywords: [],
			content: [
				{
					_type: "table",
					_key: "unsafe-table",
					rows: [
						{
							_type: "tableRow",
							_key: "row",
							cells: [
								{
									_type: "tableCell",
									_key: "cell",
									content: [{ _type: "image", src: "/unsupported.png" }],
								},
							],
						},
					],
				},
			],
			source: "user",
			createdAt: "2026-09-07T00:00:00.000Z",
			updatedAt: "2026-09-07T00:00:00.000Z",
		};

		await React.act(async () => {
			sectionPickerProps.current?.onSelect(unsafeSection);
		});

		await expect.element(screen.getByRole("alert")).toHaveTextContent("Could not insert section");
		expect(document.querySelector(".ProseMirror")).toBe(pm);
		expect(editor.getText()).toBe("Safe content");

		typeIntoEditor(editor, " still editable");
		await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 2000 });
	});

	it("rejects unsupported table-cell paste with localized guidance and no mutation", async () => {
		const { screen, editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();
		const before = editor.getJSON();
		const clipboardData = {
			files: [],
			items: [],
			types: ["text/html", "text/plain"],
			getData: (type: string) => (type === "text/html" ? '<img src="/unsupported.png">' : ""),
		};
		const paste = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", { value: clipboardData });

		editor.view.dom.dispatchEvent(paste);

		const alert = screen.getByRole("alert");
		await expect
			.element(alert)
			.toHaveTextContent("Table cells accept text, links, and formatting only.");
		expect(editor.getJSON()).toEqual(before);
	});

	it("reports an image inside pasted table HTML as unsupported cell content", async () => {
		const { screen, editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();
		const before = editor.getJSON();
		const clipboardData = {
			files: [],
			items: [],
			types: ["text/html", "text/plain"],
			getData: (type: string) =>
				type === "text/html"
					? '<table><tbody><tr><td><img src="/unsupported.png"></td></tr></tbody></table>'
					: "",
		};
		const paste = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", { value: clipboardData });

		editor.view.dom.dispatchEvent(paste);

		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent("Table cells accept text, links, and formatting only.");
		expect(editor.getJSON()).toEqual(before);
	});

	it("distinguishes oversized table paste from unsupported cell content", async () => {
		const { screen, editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();
		const before = editor.getJSON();
		const html = `<table><tbody><tr>${"<td>Cell</td>".repeat(101)}</tr></tbody></table>`;
		const clipboardData = {
			files: [],
			items: [],
			types: ["text/html", "text/plain"],
			getData: (type: string) => (type === "text/html" ? html : ""),
		};
		const paste = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", { value: clipboardData });

		editor.view.dom.dispatchEvent(paste);

		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent("This paste is too large. Paste fewer cells or less text at a time.");
		expect(editor.getJSON()).toEqual(before);
	});

	it("announces bounded TSV paste dimensions through the stable status region", async () => {
		const { screen, editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();
		const paste = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", {
			value: {
				files: [],
				items: [],
				types: ["text/plain"],
				getData: (type: string) => (type === "text/plain" ? "A\tB" : ""),
			},
		});
		editor.view.dom.dispatchEvent(paste);
		await expect.element(screen.getByRole("status")).toHaveTextContent("1 × 2 table pasted");
		expect(TableMap.get(editor.state.doc.firstChild!)).toMatchObject({ width: 2, height: 1 });
	});

	it("reports malformed quoted TSV without mutating the selected table", async () => {
		const { screen, editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();
		const before = editor.getJSON();
		const paste = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", {
			value: {
				files: [],
				items: [],
				types: ["text/tab-separated-values"],
				getData: (type: string) =>
					type === "text/tab-separated-values" || type === "text/plain" ? '"unfinished' : "",
			},
		});
		editor.view.dom.dispatchEvent(paste);
		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent(
				"This spreadsheet data has invalid quoted cells. Fix the quotes or remove the tab separators and try again.",
			);
		expect(editor.getJSON()).toEqual(before);
	});

	it("gives distinct guidance for malformed table geometry", async () => {
		const { screen, editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();
		const before = editor.getJSON();
		const clipboardData = {
			files: [],
			items: [],
			types: ["text/html", "text/plain"],
			getData: (type: string) =>
				type === "text/html" ? '<table><tr><td colspan="101">Cell</td></tr></table>' : "",
		};
		const paste = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", { value: clipboardData });

		editor.view.dom.dispatchEvent(paste);

		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent(
				"This table has unsupported cell formatting, merged cells, or column widths. Paste it as plain text or simplify the table and try again.",
			);
		expect(editor.getJSON()).toEqual(before);
	});

	function pasteHtml(editor: Editor, html: string) {
		const clipboardData = {
			files: [],
			items: [],
			types: ["text/html", "text/plain"],
			getData: (type: string) => (type === "text/html" ? html : ""),
		};
		const paste = new Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", { value: clipboardData });
		editor.view.dom.dispatchEvent(paste);
	}

	it("explains that tables cannot be pasted inside lists or quotes", async () => {
		const { screen, editor } = await renderAndGetEditor({
			value: [
				{
					_type: "block",
					_key: "quote",
					style: "blockquote",
					children: [{ _type: "span", _key: "s1", text: "Quoted" }],
				},
			],
		});
		editor.commands.setTextSelection(3);
		const before = editor.getJSON();

		pasteHtml(editor, "<table><tbody><tr><td>Cell</td></tr></tbody></table>");

		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent(
				"Tables cannot be pasted inside lists or quotes. Paste the table into its own paragraph and try again.",
			);
		expect(editor.getJSON()).toEqual(before);
	});

	it("pastes content copied from inside a quote or list beside it instead of losing it", async () => {
		const { editor } = await renderAndGetEditor({ value: [textBlock("Intro"), textBlock("")] });
		editor.commands.setTextSelection(8);

		pasteHtml(
			editor,
			"<blockquote><h2>Heading</h2><table><tbody><tr><td>Cell</td></tr></tbody></table></blockquote><ul><li><p>Item</p><hr></li></ul>",
		);

		await vi.waitFor(() => expect(editor.getText()).toContain("Cell"));
		const topLevel: string[] = [];
		editor.state.doc.forEach((node) => topLevel.push(node.type.name));
		expect(topLevel).toEqual(expect.arrayContaining(["heading", "table", "horizontalRule"]));
		const values = _prosemirrorToPortableText(editor.getJSON() as never);
		expect(values.map((block) => block._type)).toEqual(expect.arrayContaining(["table", "break"]));
		expect(JSON.stringify(values)).toContain("Heading");
	});

	function blockRows(editor: Editor) {
		return _prosemirrorToPortableText(editor.getJSON() as never).map((block) => [
			block.listItem ?? block.style,
			(block.children as Array<{ text?: string }> | undefined)?.map((span) => span.text).join(""),
		]);
	}

	it("splits a pasted quote around a heading in it", async () => {
		const { editor } = await renderAndGetEditor({ value: [textBlock("Intro"), textBlock("")] });
		editor.commands.setTextSelection(8);

		pasteHtml(editor, "<blockquote><h3>Heading</h3><p>one</p><p>two</p></blockquote>");

		await vi.waitFor(() => expect(editor.getText()).toContain("two"));
		expect(blockRows(editor)).toEqual([
			["normal", "Intro"],
			["h3", "Heading"],
			["blockquote", "one"],
			["blockquote", "two"],
		]);
	});

	it("splits a pasted list around a heading in an item, and keeps counting", async () => {
		const { editor, pm } = await renderAndGetEditor({
			value: [textBlock("Intro"), textBlock("")],
		});
		editor.commands.setTextSelection(8);

		pasteHtml(
			editor,
			'<ol start="3"><li><p>a</p></li><li><h3>Heading</h3><p>b</p></li><li><p>c</p></li></ol>',
		);

		await vi.waitFor(() => expect(editor.getText()).toContain("c"));
		expect(blockRows(editor)).toEqual([
			["normal", "Intro"],
			["number", "a"],
			["h3", "Heading"],
			["number", "b"],
			["number", "c"],
		]);
		expect(Array.from(pm.querySelectorAll("ol"), (list) => list.start)).toEqual([3, 4]);
	});

	it("does not open block slash commands inside a table cell", async () => {
		const { editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();
		editor.commands.insertContent("/");

		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(document.querySelector("[data-slash-command-menu]")).toBeNull();
		expect(editor.isActive("table")).toBe(true);
		expect(editor.getText()).toContain("/");
	});

	it("renders a paragraph from PT value", async () => {
		await render(<PortableTextEditor value={[textBlock("Hello world")]} />);
		const pm = await waitForEditor();
		const p = pm.querySelector("p");
		expect(p).toBeTruthy();
		expect(p!.textContent).toBe("Hello world");
	});

	it("does not report a change when mounting a payload-less registered block", async () => {
		const onChange = vi.fn();
		await render(
			<PortableTextEditor
				value={[{ _type: "test.divider", _key: "divider-1" }]}
				onChange={onChange}
				pluginBlocks={[
					{
						type: "test.divider",
						pluginId: "test-blocks",
						label: "Divider",
						fields: [],
					},
				]}
			/>,
		);
		await waitForEditor();

		expect(onChange).not.toHaveBeenCalled();
	});

	describe("opening stored content that ends in a block", () => {
		type StoredValue = Parameters<typeof PortableTextEditor>[0]["value"];
		const code = { _type: "code", _key: "code-1", language: "js", code: "const a = 1;" };
		const span = (extra: Record<string, unknown> = {}) => ({
			_type: "span",
			_key: "s1",
			text: "Intro",
			...extra,
		});
		// The shape markdownToPortableText writes.
		const withEmptyArrays = [
			{
				_type: "block",
				_key: "p1",
				style: "normal",
				markDefs: [],
				children: [span({ marks: [] })],
			},
			code,
		];

		/** Opens the content and waits for TrailingNode to append its paragraph. */
		async function open(value: unknown[]) {
			const onChange = vi.fn();
			const { editor, pm } = await renderAndGetEditor({ value: value as StoredValue, onChange });
			await vi.waitFor(() => expect(pm.lastElementChild?.matches("p.is-empty")).toBe(true));
			return { editor, onChange };
		}

		it.each([
			["empty markDefs and marks", withEmptyArrays],
			["a block with no style", [{ _type: "block", _key: "p1", children: [span()] }, code]],
			[
				"a list item with no level",
				[
					{ _type: "block", _key: "l1", style: "normal", listItem: "bullet", children: [span()] },
					code,
				],
			],
			[
				"an unused markDefs entry",
				[
					{
						_type: "block",
						_key: "p1",
						style: "normal",
						markDefs: [{ _type: "link", _key: "u1", href: "https://example.com" }],
						children: [span()],
					},
					code,
				],
			],
			[
				"a code block field the editor doesn't map",
				[
					{ _type: "block", _key: "p1", style: "normal", children: [span()] },
					{ ...code, filename: "a.js" },
				],
			],
			["a block with no _key", [{ _type: "block", style: "normal", children: [span()] }, code]],
			[
				"a span with no _key",
				[
					{
						_type: "block",
						_key: "p1",
						style: "normal",
						children: [{ _type: "span", text: "Intro" }],
					},
					code,
				],
			],
		])("does not report a change when the content has %s", async (_shape, value) => {
			const { onChange } = await open(value);

			expect(onChange).not.toHaveBeenCalled();
		});

		it("reports typing", async () => {
			const { editor, onChange } = await open(withEmptyArrays);
			onChange.mockClear();

			editor.chain().focus().setTextSelection(6).insertContent(" text").run();

			expect(onChange).toHaveBeenCalledTimes(1);
			expect(JSON.stringify(onChange.mock.calls[0]![0])).toContain(" text");
		});

		it("reports undoing an edit back to the opened content", async () => {
			const { editor, onChange } = await open(withEmptyArrays);
			onChange.mockClear();

			editor.chain().focus().setTextSelection(6).insertContent(" text").run();
			editor.commands.undo();

			expect(onChange).toHaveBeenCalledTimes(2);
			expect(JSON.stringify(onChange.mock.calls[1]![0])).not.toContain(" text");
		});
	});

	it("renders an h1 heading", async () => {
		await render(<PortableTextEditor value={[textBlock("Title", { style: "h1" })]} />);
		const pm = await waitForEditor();
		const h1 = pm.querySelector("h1");
		expect(h1).toBeTruthy();
		expect(h1!.textContent).toBe("Title");
	});

	it("renders an h6 heading", async () => {
		await render(<PortableTextEditor value={[textBlock("Detail", { style: "h6" })]} />);
		const pm = await waitForEditor();
		const h6 = pm.querySelector("h6");
		expect(h6).toBeTruthy();
		expect(h6!.textContent).toBe("Detail");
	});

	it("renders bold text", async () => {
		await render(<PortableTextEditor value={[textBlock("Bold text", { marks: ["strong"] })]} />);
		const pm = await waitForEditor();
		const strong = pm.querySelector("strong");
		expect(strong).toBeTruthy();
		expect(strong!.textContent).toBe("Bold text");
	});

	it("renders a link from markDef", async () => {
		const linkKey = "lnk1";
		await render(
			<PortableTextEditor
				value={[
					textBlock("Click me", {
						marks: [linkKey],
						markDefs: [{ _type: "link", _key: linkKey, href: "https://example.com" }],
					}),
				]}
			/>,
		);
		const pm = await waitForEditor();
		const anchor = pm.querySelector("a");
		expect(anchor).toBeTruthy();
		expect(anchor!.textContent).toBe("Click me");
		expect(anchor!.getAttribute("href")).toBe("https://example.com");
	});

	it("renders linked inline code in body text", async () => {
		const linkKey = "lnk-code";
		await render(
			<PortableTextEditor
				value={[
					textBlock("fetch", {
						marks: ["code", linkKey],
						markDefs: [{ _type: "link", _key: linkKey, href: "https://example.com/fetch" }],
					}),
				]}
			/>,
		);
		const pm = await waitForEditor();
		const code = pm.querySelector("code");
		const anchor = pm.querySelector("a");
		expect(code).toBeTruthy();
		expect(anchor).toBeTruthy();
		expect(code!.textContent).toBe("fetch");
		expect(anchor!.getAttribute("href")).toBe("https://example.com/fetch");
		expect(anchor!.querySelector("code") || code!.closest("a")).toBeTruthy();
	});

	it("renders linked inline code in headings", async () => {
		const linkKey = "lnk-h-code";
		await render(
			<PortableTextEditor
				value={[
					textBlock("useState", {
						style: "h2",
						marks: ["code", linkKey],
						markDefs: [
							{ _type: "link", _key: linkKey, href: "https://react.dev/reference/react/useState" },
						],
					}),
				]}
			/>,
		);
		const pm = await waitForEditor();
		const heading = pm.querySelector("h2");
		expect(heading).toBeTruthy();
		expect(heading!.querySelector("code")).toBeTruthy();
		expect(heading!.querySelector("a")?.getAttribute("href")).toBe(
			"https://react.dev/reference/react/useState",
		);
	});

	it("keeps code and link marks together when both are toggled", async () => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({
			onChange,
			value: [textBlock("API")],
		});

		editor
			.chain()
			.focus()
			.selectAll()
			.toggleCode()
			.setLink({ href: "https://api.example.com" })
			.run();

		await vi.waitFor(() => {
			expect(editor.isActive("code")).toBe(true);
			expect(editor.isActive("link")).toBe(true);
		});

		await vi.waitFor(() => {
			expect(onChange).toHaveBeenCalled();
		});

		const blocks = onChange.mock.calls.at(-1)![0] as Array<{
			children?: Array<{ text?: string; marks?: string[] }>;
			markDefs?: Array<{ _type: string; _key: string; href?: string }>;
		}>;
		const span = blocks[0]?.children?.[0];
		expect(span?.text).toBe("API");
		expect(span?.marks).toContain("code");
		const linkDef = blocks[0]?.markDefs?.find((d) => d._type === "link");
		expect(linkDef).toMatchObject({ _type: "link", href: "https://api.example.com" });
		expect(linkDef).not.toMatchObject({ blank: true });
		expect(span?.marks).toContain(linkDef?._key);
	});

	it("saves typed dotted filenames as plain Portable Text", async () => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({ onChange });

		simulateTyping(editor, "open main.py and user.name now ");

		await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
		const blocks = onChange.mock.calls.at(-1)![0] as Array<{
			children?: Array<{ text?: string; marks?: string[] }>;
			markDefs?: Array<{ _type: string; href?: string }>;
		}>;
		expect(blocks[0]?.children?.map((span) => span.text).join("")).toBe(
			"open main.py and user.name now ",
		);
		expect(blocks[0]?.markDefs).toBeUndefined();
		expect(blocks[0]?.children?.every((span) => !span.marks?.length)).toBe(true);
	});

	it("saves pasted dotted filenames as plain Portable Text", async () => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({ onChange });

		editor.commands.focus();
		editor.view.pasteText("See README.md and setup.sh for details.");

		await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
		const blocks = onChange.mock.calls.at(-1)![0] as Array<{
			children?: Array<{ text?: string; marks?: string[] }>;
			markDefs?: Array<{ _type: string; href?: string }>;
		}>;
		expect(blocks[0]?.children?.map((span) => span.text).join("")).toBe(
			"See README.md and setup.sh for details.",
		);
		expect(blocks[0]?.markDefs).toBeUndefined();
		expect(blocks[0]?.children?.every((span) => !span.marks?.length)).toBe(true);
	});

	it("continues to save typed explicit URLs as links", async () => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({ onChange });

		simulateTyping(editor, "Visit https://example.com now ");

		await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
		const blocks = onChange.mock.calls.at(-1)![0] as Array<{
			children?: Array<{ text?: string; marks?: string[] }>;
			markDefs?: Array<{ _type: string; _key: string; href?: string }>;
		}>;
		const linkDef = blocks[0]?.markDefs?.find((markDef) => markDef._type === "link");
		expect(linkDef?.href).toBe("https://example.com");
		expect(
			blocks[0]?.children?.find((span) => span.text === "https://example.com")?.marks,
		).toContain(linkDef?._key);
	});

	it("continues link formatting when typing at the end of an autolinked URL", async () => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({ onChange });

		simulateTyping(editor, "https://example.com ");
		const end = editor.state.selection.from;
		editor.commands.deleteRange({ from: end - 1, to: end });
		simulateTyping(editor, "/docs");

		await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
		const blocks = onChange.mock.calls.at(-1)![0] as Array<{
			children?: Array<{ text?: string; marks?: string[] }>;
			markDefs?: Array<{ _type: string; _key: string }>;
		}>;
		const block = blocks[0];
		const linkDef = block?.markDefs?.find((markDef) => markDef._type === "link");
		const linkedText = block?.children
			?.filter((span) => span.marks?.includes(linkDef?._key ?? ""))
			.map((span) => span.text)
			.join("");

		expect(linkedText).toBe("https://example.com/docs");
	});

	it("types before a link that opens a block instead of extending it", async () => {
		const { editor } = await renderAndGetEditor({
			value: [
				{
					_type: "block",
					_key: "b1",
					style: "normal",
					children: [
						{ _type: "span", _key: "s1", text: "Docs", marks: ["l1"] },
						{ _type: "span", _key: "s2", text: " page", marks: [] },
					],
					markDefs: [{ _type: "link", _key: "l1", href: "https://example.com" }],
				},
			],
		});
		editor.commands.setTextSelection(1);

		simulateTyping(editor, "See ");

		const first = editor.state.doc.firstChild!.firstChild!;
		expect(first.text).toBe("See ");
		expect(first.marks.some((mark) => mark.type.name === "link")).toBe(false);
	});

	it("adds a divider typed in a list after the list, leaving no empty item", async () => {
		const { editor } = await renderAndGetEditor({
			value: [textBlock("one", { listItem: "bullet" })],
		});
		editor.chain().focus().setTextSelection(6).splitListItem("listItem").run();

		simulateTyping(editor, "---");

		const topLevel: string[] = [];
		editor.state.doc.forEach((node) => topLevel.push(node.type.name));
		expect(topLevel.slice(0, 2)).toEqual(["bulletList", "horizontalRule"]);
		expect(editor.state.doc.firstChild?.childCount).toBe(1);
	});

	it("adds a divider from a quote's last line at the end of the document, with the caret after it", async () => {
		const { editor } = await renderAndGetEditor({
			value: [textBlock("quoted", { style: "blockquote" })],
		});
		editor.chain().focus().setTextSelection(8).splitBlock().run();

		simulateTyping(editor, "---");

		const topLevel: string[] = [];
		editor.state.doc.forEach((node) => topLevel.push(node.type.name));
		expect(topLevel).toEqual(["blockquote", "horizontalRule", "paragraph"]);
		expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
	});

	it("keeps --- typed in a table cell as text", async () => {
		const { editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();

		simulateTyping(editor, "---");

		expect(editor.isActive("table")).toBe(true);
		expect(editor.state.selection.$from.parent.textContent).toMatch(/^[—-]+$/);
	});

	it("turns a list item into a quote with Mod+Shift+B, like the toolbar's Quote", async () => {
		const { editor } = await renderAndGetEditor({
			value: [textBlock("one", { listItem: "bullet" })],
		});
		editor.chain().focus().setTextSelection(4).run();
		await vi.waitFor(() => expect(editor.view.hasFocus()).toBe(true));
		const mod = navigator.platform.includes("Mac") ? "Meta" : "Control";

		await userEvent.keyboard(`{${mod}>}{Shift>}B{/Shift}{/${mod}}`);

		expect(editor.state.doc.firstChild?.type.name).toBe("blockquote");
		expect(editor.isActive("bold")).toBe(false);
	});

	it("keeps subscript and superscript apart", async () => {
		const { editor } = await renderAndGetEditor({ value: [textBlock("H2O")] });

		editor.chain().setTextSelection({ from: 2, to: 3 }).toggleSubscript().toggleSuperscript().run();

		expect(editor.isActive("superscript")).toBe(true);
		expect(editor.isActive("subscript")).toBe(false);
	});

	it("renders a bullet list", async () => {
		await render(
			<PortableTextEditor
				value={[
					textBlock("Item one", { listItem: "bullet" }),
					textBlock("Item two", { listItem: "bullet" }),
				]}
			/>,
		);
		const pm = await waitForEditor();
		const ul = pm.querySelector("ul");
		expect(ul).toBeTruthy();
		const items = ul!.querySelectorAll("li");
		expect(items.length).toBe(2);
		expect(items[0]!.textContent).toBe("Item one");
		expect(items[1]!.textContent).toBe("Item two");
	});

	it("renders an ordered list", async () => {
		await render(
			<PortableTextEditor
				value={[
					textBlock("First", { listItem: "number" }),
					textBlock("Second", { listItem: "number" }),
				]}
			/>,
		);
		const pm = await waitForEditor();
		const ol = pm.querySelector("ol");
		expect(ol).toBeTruthy();
		const items = ol!.querySelectorAll("li");
		expect(items.length).toBe(2);
	});

	it.each(["A wise quote", '"A wise quote." — An author', '"اقتباس حكيم." — الكاتب'])(
		"renders blockquote text without decorative quotation marks: %s",
		async (text) => {
			await render(<PortableTextEditor value={[textBlock(text, { style: "blockquote" })]} />);
			const pm = await waitForEditor();
			const bq = pm.querySelector("blockquote");
			expect(bq).toBeTruthy();
			expect(bq!.textContent).toBe(text);
			const paragraph = bq!.querySelector("p")!;
			for (const pseudo of ["::before", "::after"]) {
				expect(["none", "normal"]).toContain(getComputedStyle(paragraph, pseudo).content);
			}
		},
	);

	it.each([
		{ input: "- ", selector: "li p", hint: "List" },
		{ input: "> ", selector: "blockquote p", hint: "Quote" },
	])(
		"shows $hint after typing $input into an empty paragraph",
		async ({ input, selector, hint }) => {
			const { editor, pm } = await renderAndGetEditor();

			simulateTyping(editor, input);

			const paragraph = pm.querySelector(selector)!;
			expect(paragraph).toBeTruthy();
			expect(paragraph.getAttribute("data-placeholder")).toBe(hint);
			expect(getComputedStyle(paragraph, "::before").content).toContain(hint);
		},
	);

	it("keeps the quote placeholder visible in an empty blockquote", async () => {
		await render(<PortableTextEditor value={[textBlock("", { style: "blockquote" })]} />);
		const pm = await waitForEditor();
		const paragraph = pm.querySelector("blockquote p")!;
		expect(getComputedStyle(paragraph, "::before").content).toContain("Quote");
	});

	it("renders a code block", async () => {
		await render(
			<PortableTextEditor
				value={[{ _type: "code", _key: "c1", code: "const x = 1", language: "js" }]}
			/>,
		);
		const pm = await waitForEditor();
		const pre = pm.querySelector("pre");
		expect(pre).toBeTruthy();
		expect(pre!.textContent).toContain("const x = 1");
	});

	it("renders an image block", async () => {
		await render(
			<PortableTextEditor
				value={[
					{
						_type: "image",
						_key: "img1",
						asset: { _ref: "img-1", url: "/test.jpg" },
						alt: "Test image",
					},
				]}
			/>,
		);
		const pm = await waitForEditor();
		// The mock ImageExtension renders as <img>
		const img = pm.querySelector("img");
		expect(img).toBeTruthy();
		expect(img!.getAttribute("src")).toBe("/test.jpg");
	});

	it("renders a horizontal rule", async () => {
		await render(
			<PortableTextEditor
				value={[
					textBlock("Above"),
					{ _type: "break", _key: "hr1", style: "lineBreak" },
					textBlock("Below"),
				]}
			/>,
		);
		const pm = await waitForEditor();
		const hr = pm.querySelector("hr");
		expect(hr).toBeTruthy();
	});

	it("renders empty editor when value is empty array", async () => {
		await render(<PortableTextEditor value={[]} placeholder="Write here..." />);
		const pm = await waitForEditor();
		// Empty editor should have a single empty paragraph
		const paragraphs = pm.querySelectorAll("p");
		expect(paragraphs.length).toBeGreaterThanOrEqual(1);
		// Placeholder should appear
		expect(pm.textContent).toBe("");
	});

	it("renders empty editor when value is undefined", async () => {
		await render(<PortableTextEditor placeholder="Start..." />);
		const pm = await waitForEditor();
		expect(pm).toBeTruthy();
		// Empty editor — no meaningful text
		const textContent = pm.textContent ?? "";
		expect(textContent.trim()).toBe("");
	});

	it("reads in the given direction until the text has a letter, then in the text's own", async () => {
		const direction = (element: Element) => getComputedStyle(element).direction;
		await render(<PortableTextEditor value={[]} emptyDir="rtl" />);
		const pm = await waitForEditor();
		expect(direction(pm)).toBe("rtl");

		await userEvent.click(pm);
		await userEvent.keyboard("2026 ");
		await expect.poll(() => pm.textContent).toContain("2026");
		expect(direction(pm)).toBe("rtl");

		await userEvent.keyboard("Hello");
		await expect.poll(() => direction(pm)).toBe("ltr");

		await userEvent.keyboard("{Backspace>5/}");
		await expect.poll(() => direction(pm)).toBe("rtl");
	});

	it("reads in its surroundings' direction while empty, when not given one", async () => {
		await render(
			<div dir="rtl">
				<PortableTextEditor value={[]} />
			</div>,
		);
		const pm = await waitForEditor();
		expect(getComputedStyle(pm).direction).toBe("rtl");
	});

	it("teaches writing and slash commands in the default placeholder", async () => {
		await render(<PortableTextEditor value={[]} />);
		const pm = await waitForEditor();
		const placeholder = pm.querySelector("[data-placeholder]");
		expect(placeholder?.getAttribute("data-placeholder")).toBe(
			"Start writing, or type '/' for commands",
		);
	});

	it("centers the writing column with responsive space for block controls", async () => {
		await render(<PortableTextEditor value={[textBlock("Gutter spacing")]} />);
		const pm = await waitForEditor();
		expect(pm.className).toContain("w-full");
		expect(pm.className).toContain("max-w-[calc(75ch+8rem)]");
		expect(pm.className).toContain("mx-auto");
		expect(pm.className).toContain("ps-14");
		expect(pm.className).toContain("pe-14");
		expect(pm.className).toContain("sm:ps-16");
		expect(pm.className).toContain("sm:pe-16");
	});

	it("renders bold+italic text with multiple marks", async () => {
		await render(
			<PortableTextEditor value={[textBlock("Bold italic", { marks: ["strong", "em"] })]} />,
		);
		const pm = await waitForEditor();
		const strong = pm.querySelector("strong");
		const em = pm.querySelector("em");
		expect(strong).toBeTruthy();
		expect(em).toBeTruthy();
		// The text is wrapped in both marks
		expect(pm.textContent).toContain("Bold italic");
	});

	it("renders subscript and superscript Portable Text marks", async () => {
		await render(
			<PortableTextEditor
				value={[
					textBlock("Subscript", { marks: ["subscript"] }),
					textBlock("Superscript", { marks: ["superscript"] }),
				]}
			/>,
		);
		const pm = await waitForEditor();

		expect(pm.querySelector("sub")?.textContent).toBe("Subscript");
		expect(pm.querySelector("sup")?.textContent).toBe("Superscript");
	});

	it("fires onChange with valid PT blocks when typing", async () => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({ onChange });

		typeIntoEditor(editor, "Hello");

		await vi.waitFor(
			() => {
				expect(onChange).toHaveBeenCalled();
			},
			{ timeout: 2000 },
		);

		const lastCall = onChange.mock.calls.at(-1)!;
		const blocks = lastCall[0] as Array<{ _type: string }>;
		expect(blocks.length).toBeGreaterThan(0);
		expect(blocks[0]!._type).toBe("block");
	});
});

// =============================================================================
// 2. Editor Component Behaviour
// =============================================================================

describe("Editor component behaviour", () => {
	it("names the editable textbox when no field label is supplied", async () => {
		const screen = await render(<PortableTextEditor />);
		const textbox = screen.getByRole("textbox", { name: "Rich text editor", exact: true });
		await expect.element(textbox).toBeVisible();
		expect(textbox.element().isContentEditable).toBe(true);
	});

	it("names the editable textbox from its field label", async () => {
		const screen = await render(
			<>
				<span id="rich-text-label">Article body</span>
				<PortableTextEditor aria-labelledby="rich-text-label" />
			</>,
		);
		const textbox = screen.getByRole("textbox", { name: "Article body", exact: true });
		await expect.element(textbox).toBeVisible();
		expect(textbox.element().isContentEditable).toBe(true);
	});

	it("shows placeholder text in empty editor", async () => {
		await render(<PortableTextEditor placeholder="Write something..." />);
		const pm = await waitForEditor();
		// TipTap sets placeholder via data-placeholder or a .is-empty class
		// Check for the placeholder content in a before pseudo-element or attribute
		const placeholderEl = pm.querySelector("[data-placeholder]");
		if (placeholderEl) {
			expect(placeholderEl.getAttribute("data-placeholder")).toBe("Write something...");
		} else {
			// Fallback: check the class-based placeholder
			const emptyNode = pm.querySelector(".is-empty, .is-editor-empty");
			expect(emptyNode).toBeTruthy();
		}
	});

	it("continues writing at the end when the space below the page is clicked", async () => {
		const { editor, pm } = await renderAndGetEditor({
			variant: "document",
			value: [textBlock("Hello")],
		});
		const before = editor.getJSON();

		await userEvent.click(documentEnd());

		await vi.waitFor(() => expect(document.activeElement).toBe(pm));
		expect(editor.state.selection.empty).toBe(true);
		expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
		expect(editor.getJSON()).toEqual(before);
	});

	it("extends the selection to the end on a shift-click below the page", async () => {
		const { editor } = await renderAndGetEditor({
			variant: "document",
			value: [textBlock("Hello"), textBlock("world")],
		});
		editor.chain().focus().setTextSelection(2).run();

		await userEvent.keyboard("{Shift>}");
		await userEvent.click(documentEnd());
		await userEvent.keyboard("{/Shift}");

		expect(editor.state.selection).toMatchObject({
			from: 2,
			to: editor.state.doc.content.size - 1,
		});
	});

	it("keeps a selected image in the selection on a shift-click below the page", async () => {
		const { editor } = await renderAndGetEditor({
			variant: "document",
			value: [
				textBlock("Above"),
				{ _type: "image", _key: "img", asset: { _ref: "a", url: "/a.png" } },
				textBlock("Below"),
			],
		});
		editor.chain().focus().setNodeSelection(editor.state.doc.child(0).nodeSize).run();

		await userEvent.keyboard("{Shift>}");
		await userEvent.click(documentEnd());
		await userEvent.keyboard("{/Shift}");

		const { from, to } = editor.state.selection;
		expect(from).toBe(editor.state.doc.child(0).nodeSize - 1);
		expect(to).toBe(editor.state.doc.content.size - 1);
	});

	it("scrolls the caret out from under the stuck document toolbar", async () => {
		let editorInstance: Editor | null = null;
		await render(
			<div style={{ height: 400, overflowY: "auto" }} data-testid="scroller">
				<PortableTextEditor
					variant="document"
					value={Array.from({ length: 60 }, (_, index) => textBlock(`Line ${index}`))}
					onEditorReady={(editor) => (editorInstance = editor)}
				/>
			</div>,
		);
		await vi.waitFor(() => expect(editorInstance).toBeTruthy());
		const editor = editorInstance!;
		const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]')!;
		const toolbar = document.querySelector<HTMLElement>('[data-emdash-editor-toolbar="document"]')!;
		const lineStart = editor.state.doc.child(0).nodeSize * 40 + 1;
		await focusEditor(editor.view.dom);
		editor.commands.setTextSelection(lineStart);
		scroller.scrollTop = 200;
		await vi.waitFor(() => expect(toolbar.hasAttribute("data-stuck")).toBe(true));
		scroller.scrollTop +=
			editor.view.coordsAtPos(lineStart).top - toolbar.getBoundingClientRect().bottom - 30;

		await userEvent.keyboard("{ArrowUp}");

		await vi.waitFor(() =>
			expect(editor.view.coordsAtPos(editor.state.selection.from).top).toBeGreaterThanOrEqual(
				toolbar.getBoundingClientRect().bottom,
			),
		);
	});

	it.each([
		["heading", textBlock("Title", { style: "h2" })],
		["code block", { _type: "code" as const, _key: "c1", code: "let a = 1;", language: "js" }],
	])("turns a %s into text with Backspace at its start", async (_name, block) => {
		const { editor, pm } = await renderAndGetEditor({ value: [textBlock("Above"), block] });
		await focusEditor(pm);
		editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);

		await userEvent.keyboard("{Backspace}");

		expect(editor.state.doc.child(0).textContent).toBe("Above");
		expect(editor.state.doc.child(1).type.name).toBe("paragraph");
	});

	it("names an empty heading's level when the caret is elsewhere", async () => {
		const { editor, pm } = await renderAndGetEditor({
			variant: "document",
			value: [textBlock("Intro"), textBlock("", { style: "h2" })],
		});
		editor.commands.setTextSelection(1);

		const heading = pm.querySelector("h2")!;
		await vi.waitFor(() => expect(heading.getAttribute("data-placeholder")).toBe("Heading 2"));
		expect(getComputedStyle(heading, "::before").content).toBe('"Heading 2"');
	});

	it("updates the document toolbar fade to the latest batched intersection", async () => {
		const pending: IntersectionObserverEntry[] = [];
		let deliver = () => {};
		const NativeIntersectionObserver = window.IntersectionObserver;
		window.IntersectionObserver = class extends NativeIntersectionObserver {
			constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
				super((entries, observer) => {
					pending.push(...entries);
					deliver = () => callback(pending.splice(0), observer);
				}, options);
			}
		};

		try {
			await render(
				<div style={{ height: 300, overflowY: "auto" }} data-testid="scroller">
					<PortableTextEditor
						variant="document"
						value={Array.from({ length: 30 }, (_, index) => textBlock(`Line ${index}`))}
					/>
				</div>,
			);
			await waitForEditor();
			const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]')!;
			const toolbar = document.querySelector<HTMLElement>(
				'[data-emdash-editor-toolbar="document"]',
			)!;
			const fade = () => getComputedStyle(toolbar, "::after").opacity;
			await vi.waitFor(() => expect(pending.at(-1)?.isIntersecting).toBe(true));

			scroller.scrollTop = 200;
			await vi.waitFor(() => expect(pending.at(-1)?.isIntersecting).toBe(false));
			deliver();
			await vi.waitFor(() => expect(fade()).toBe("1"));

			scroller.scrollTop = 0;
			await vi.waitFor(() => expect(pending.at(-1)?.isIntersecting).toBe(true));
			scroller.scrollTop = 200;
			await vi.waitFor(() => expect(pending.at(-1)?.isIntersecting).toBe(false));
			scroller.scrollTop = 0;
			await vi.waitFor(() => expect(pending.at(-1)?.isIntersecting).toBe(true));
			deliver();
			await vi.waitFor(() => expect(fade()).toBe("0"));
		} finally {
			window.IntersectionObserver = NativeIntersectionObserver;
		}
	});

	it("fades text under the document toolbar only while it's stuck", async () => {
		await render(
			<div style={{ height: 300, overflowY: "auto" }} data-testid="scroller">
				<PortableTextEditor
					variant="document"
					value={Array.from({ length: 30 }, (_, index) => textBlock(`Line ${index}`))}
				/>
			</div>,
		);
		await waitForEditor();
		const toolbar = document.querySelector<HTMLElement>('[data-emdash-editor-toolbar="document"]')!;
		const fade = () => getComputedStyle(toolbar, "::after").opacity;
		expect(fade()).toBe("0");

		document.querySelector<HTMLElement>('[data-testid="scroller"]')!.scrollTop = 200;

		await vi.waitFor(() => expect(fade()).toBe("1"));
	});

	it("sets contenteditable=false when editable is false", async () => {
		await render(<PortableTextEditor editable={false} value={[textBlock("Read only")]} />);
		const pm = await waitForEditor();
		expect(pm.getAttribute("contenteditable")).toBe("false");
	});

	it("sets contenteditable=true by default", async () => {
		await render(<PortableTextEditor value={[textBlock("Editable")]} />);
		const pm = await waitForEditor();
		expect(pm.getAttribute("contenteditable")).toBe("true");
	});

	it("applies spotlight-mode class when focusMode is spotlight", async () => {
		await render(<PortableTextEditor focusMode="spotlight" value={[textBlock("Focused")]} />);
		await waitForEditor();
		const wrapper = document.querySelector(".spotlight-mode");
		expect(wrapper).toBeTruthy();
	});

	it("does not apply spotlight-mode class when focusMode is normal", async () => {
		await render(<PortableTextEditor focusMode="normal" value={[textBlock("Normal")]} />);
		await waitForEditor();
		const wrapper = document.querySelector(".spotlight-mode");
		expect(wrapper).toBeNull();
	});

	it("hides toolbar and footer in minimal mode", async () => {
		await render(<PortableTextEditor minimal={true} value={[textBlock("Minimal")]} />);
		await waitForEditor();
		const surface = document.querySelector("[data-emdash-editor-surface]");
		expect(surface).not.toHaveClass("bg-kumo-base");
		expect(surface).not.toHaveClass("-mx-4");
		// Toolbar has role="toolbar" — should not exist
		const toolbar = document.querySelector('[role="toolbar"]');
		expect(toolbar).toBeNull();
		// Footer shows word count — should not exist
		const footer = document.querySelector(".border-t");
		expect(footer).toBeNull();
	});

	it("raises the non-minimal writing surface above the editor canvas", async () => {
		await render(<PortableTextEditor value={[textBlock("Raised surface")]} />);
		await waitForEditor();
		const surface = document.querySelector("[data-emdash-editor-surface]");

		expect(surface).toHaveClass("bg-kumo-base");
	});

	it("shrinks the editor surface to fit a narrow grid column", async () => {
		const screen = await render(
			<div data-testid="editor-column" style={{ display: "grid", width: 320 }}>
				<PortableTextEditor value={[textBlock("Contained editor")]} />
			</div>,
		);
		await waitForEditor();
		const column = screen.getByTestId("editor-column").element();
		const floatingRoot = screen.container.querySelector<HTMLElement>(
			"[data-emdash-editor-floating-root]",
		);

		expect(floatingRoot).toBeTruthy();
		expect(floatingRoot).toHaveClass("min-w-0");
		expect(floatingRoot!.getBoundingClientRect().width).toBeLessThanOrEqual(
			column.getBoundingClientRect().width,
		);
	});

	it("calls onEditorReady with Editor instance", async () => {
		const onEditorReady = vi.fn();
		await render(<PortableTextEditor onEditorReady={onEditorReady} value={[textBlock("Ready")]} />);
		await waitForEditor();

		await vi.waitFor(() => expect(onEditorReady).toHaveBeenCalledTimes(1), { timeout: 2000 });

		const editorArg = onEditorReady.mock.calls[0]![0] as Editor;
		expect(editorArg).toBeTruthy();
		expect(typeof editorArg.getJSON).toBe("function");
		expect(typeof editorArg.chain).toBe("function");
	});

	it("calls onEditorReady with null on unmount so consumers can clear stale references", async () => {
		// Without this cleanup, ContentEditor's `portableTextEditor` slot keeps
		// pointing at a destroyed TipTap instance during the brief remount window
		// when switching translations (FieldRenderer is re-keyed by item.id),
		// causing DocumentOutline to render against a destroyed editor.
		const onEditorReady = vi.fn();
		const screen = await render(
			<PortableTextEditor onEditorReady={onEditorReady} value={[textBlock("Mount/unmount")]} />,
		);
		await waitForEditor();

		await vi.waitFor(() => expect(onEditorReady).toHaveBeenCalledTimes(1), { timeout: 2000 });
		expect(onEditorReady.mock.calls[0]![0]).toBeTruthy();

		// Unmount and verify the cleanup fires onEditorReady(null).
		await screen.unmount();

		await vi.waitFor(() => expect(onEditorReady).toHaveBeenCalledTimes(2), { timeout: 2000 });
		expect(onEditorReady.mock.calls[1]![0]).toBeNull();
	});

	it("shows word count and character count in footer", async () => {
		await render(<PortableTextEditor value={[textBlock("One two three")]} />);
		await waitForEditor();

		await vi.waitFor(
			() => {
				const text = document.body.textContent ?? "";
				expect(text).toContain("words");
				expect(text).toContain("characters");
				expect(text).toContain("min read");
			},
			{ timeout: 2000 },
		);
	});
});

// =============================================================================
// 3. Toolbar
// =============================================================================

describe("Toolbar", () => {
	async function renderWithToolbar() {
		const screen = await render(<PortableTextEditor value={[textBlock("Toolbar test")]} />);
		await waitForEditor();
		return screen;
	}

	it("renders a toolbar with text formatting aria-label", async () => {
		const screen = await renderWithToolbar();
		const toolbar = screen.getByRole("toolbar");
		await expect.element(toolbar).toHaveAttribute("aria-label", "Text formatting");
	});

	it("has inline formatting buttons", async () => {
		const screen = await renderWithToolbar();
		const toolbar = screen.getByRole("toolbar");
		await expect.element(toolbar.getByRole("button", { name: "Bold" })).toBeInTheDocument();
		await expect.element(toolbar.getByRole("button", { name: "Italic" })).toBeInTheDocument();
		await expect.element(toolbar.getByRole("button", { name: "Underline" })).toBeInTheDocument();
		await expect
			.element(toolbar.getByRole("button", { name: "Strikethrough" }))
			.toBeInTheDocument();
		await expect.element(toolbar.getByRole("button", { name: "Inline Code" })).toBeInTheDocument();
		expect(toolbar.element().querySelector('[aria-label="Subscript"]')).toBeNull();
		expect(toolbar.element().querySelector('[aria-label="Superscript"]')).toBeNull();
	});

	it.each([
		["Subscript", "subscript"],
		["Superscript", "superscript"],
	] as const)("persists %s formatting as a Portable Text mark", async (label, mark) => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({ onChange, value: [textBlock("2")] });
		editor.chain().focus().selectAll().run();

		let moreFormatting: HTMLButtonElement | null = null;
		await vi.waitFor(() => {
			moreFormatting = document.querySelector(
				'[data-emdash-inline-bubble-menu] [aria-label="More formatting"]',
			);
			expect(moreFormatting).toBeTruthy();
		});
		moreFormatting!.click();
		const item = await vi.waitFor(() => {
			const match = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(
				(candidate) => candidate.textContent?.includes(label),
			);
			expect(match).toBeTruthy();
			return match!;
		});
		item.click();

		await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 2000 });
		const blocks = onChange.mock.calls.at(-1)![0] as Array<{
			children?: Array<{ marks?: string[] }>;
		}>;
		expect(blocks[0]?.children?.[0]?.marks).toContain(mark);
	});

	it("has a heading menu", async () => {
		const screen = await renderWithToolbar();
		const trigger = screen.getByRole("button", { name: "Headings" });
		await trigger.click();
		await expect.element(screen.getByRole("menuitem", { name: "Heading 1" })).toBeInTheDocument();
		await expect.element(screen.getByRole("menuitem", { name: "Heading 2" })).toBeInTheDocument();
		await expect.element(screen.getByRole("menuitem", { name: "Heading 3" })).toBeInTheDocument();
		await expect.element(screen.getByRole("menuitem", { name: "Heading 4" })).toBeInTheDocument();
		await expect.element(screen.getByRole("menuitem", { name: "Heading 5" })).toBeInTheDocument();
		await expect.element(screen.getByRole("menuitem", { name: "Heading 6" })).toBeInTheDocument();
	});

	it("has list buttons", async () => {
		const screen = await renderWithToolbar();
		await expect.element(screen.getByRole("button", { name: "Bullet List" })).toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Numbered List" })).toBeInTheDocument();
	});

	it("has block buttons", async () => {
		const screen = await renderWithToolbar();
		await expect.element(screen.getByRole("button", { name: "Quote" })).toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Code Block" })).toBeInTheDocument();
	});

	it("has alignment buttons", async () => {
		const screen = await renderWithToolbar();
		await expect.element(screen.getByRole("button", { name: "Align left" })).toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Align center" })).toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Align right" })).toBeInTheDocument();
	});

	it("keeps extended insertion actions out of the formatting toolbar", async () => {
		const screen = await renderWithToolbar();
		const toolbar = screen.getByRole("toolbar").element();
		await expect.element(screen.getByRole("button", { name: "Add link" })).toBeInTheDocument();
		expect(toolbar.querySelector('[aria-label="Insert Table"]')).toBeNull();
		expect(toolbar.querySelector('[aria-label="Insert Horizontal Rule"]')).toBeNull();
	});

	it("has history buttons (initially disabled)", async () => {
		const screen = await renderWithToolbar();
		const undoBtn = screen.getByRole("button", { name: "Undo" });
		const redoBtn = screen.getByRole("button", { name: "Redo" });
		await expect.element(undoBtn).toBeInTheDocument();
		await expect.element(redoBtn).toBeInTheDocument();
		await expect.element(undoBtn).toBeDisabled();
		await expect.element(redoBtn).toBeDisabled();
	});

	it("does not include a spotlight mode button", async () => {
		const screen = await renderWithToolbar();
		expect(screen.getByRole("button", { name: /Spotlight Mode/i }).query()).toBeNull();
	});

	it("toggles bold aria-pressed when clicked", async () => {
		const screen = await renderWithToolbar();
		const pm = document.querySelector(".ProseMirror") as HTMLElement;
		await focusEditor(pm);

		const boldBtn = screen.getByRole("button", { name: "Bold" });
		await expect.element(boldBtn).toHaveAttribute("aria-pressed", "false");

		await boldBtn.click();

		await vi.waitFor(
			async () => {
				await expect.element(boldBtn).toHaveAttribute("aria-pressed", "true");
			},
			{ timeout: 2000 },
		);
	});

	it("toggles italic aria-pressed when clicked", async () => {
		const screen = await renderWithToolbar();
		const pm = document.querySelector(".ProseMirror") as HTMLElement;
		await focusEditor(pm);

		const italicBtn = screen.getByRole("button", { name: "Italic" });
		await expect.element(italicBtn).toHaveAttribute("aria-pressed", "false");

		await italicBtn.click();

		await vi.waitFor(
			async () => {
				await expect.element(italicBtn).toHaveAttribute("aria-pressed", "true");
			},
			{ timeout: 2000 },
		);
	});

	it("changes the current block to Heading 1 from the heading menu", async () => {
		const screen = await renderWithToolbar();
		const pm = document.querySelector(".ProseMirror") as HTMLElement;
		await focusEditor(pm);

		const trigger = screen.getByRole("button", { name: "Headings" });
		await trigger.click();
		await screen.getByRole("menuitem", { name: "Heading 1" }).click();

		await vi.waitFor(
			() => {
				expect(pm.querySelector("h1")).toBeTruthy();
				expect(trigger.element().hasAttribute("aria-pressed")).toBe(false);
			},
			{ timeout: 2000 },
		);
	});

	it("enables Undo after typing and Redo after undoing", async () => {
		let editorRef: Editor | null = null;
		const screen = await render(
			<PortableTextEditor
				value={[textBlock("Toolbar test")]}
				onEditorReady={(editor) => {
					editorRef = editor;
				}}
			/>,
		);
		await waitForEditor();
		await vi.waitFor(() => expect(editorRef).toBeTruthy(), { timeout: 2000 });

		const undoBtn = screen.getByRole("button", { name: "Undo" });
		const redoBtn = screen.getByRole("button", { name: "Redo" });

		// Initially both disabled
		await expect.element(undoBtn).toBeDisabled();
		await expect.element(redoBtn).toBeDisabled();

		// Type something via editor API
		typeIntoEditor(editorRef!, "Some text");

		// Undo should become enabled
		await vi.waitFor(
			async () => {
				await expect.element(undoBtn).toBeEnabled();
			},
			{ timeout: 2000 },
		);

		// Click undo
		await undoBtn.click();

		// Redo should become enabled
		await vi.waitFor(
			async () => {
				await expect.element(redoBtn).toBeEnabled();
			},
			{ timeout: 2000 },
		);
	});

	it("toolbar not present in minimal mode", async () => {
		await render(<PortableTextEditor minimal={true} value={[textBlock("Minimal")]} />);
		await waitForEditor();
		const toolbar = document.querySelector('[role="toolbar"]');
		expect(toolbar).toBeNull();
	});
});

// =============================================================================
// 4. Slash Commands
// =============================================================================

describe("Slash commands", () => {
	it("renders without errors with default commands", async () => {
		await render(<PortableTextEditor value={[textBlock("Slash test")]} />);
		const pm = await waitForEditor();
		expect(pm).toBeTruthy();
	});

	it("renders without errors with pluginBlocks prop", async () => {
		const pluginBlocks: PluginBlockDef[] = [
			{ type: "youtube", pluginId: "embeds", label: "YouTube Video" },
			{ type: "tweet", pluginId: "social", label: "Tweet" },
		];
		await render(
			<PortableTextEditor value={[textBlock("Plugin test")]} pluginBlocks={pluginBlocks} />,
		);
		const pm = await waitForEditor();
		expect(pm).toBeTruthy();
	});

	it("editor accepts pluginBlocks without crashing when typing", async () => {
		const pluginBlocks: PluginBlockDef[] = [
			{ type: "youtube", pluginId: "embeds", label: "YouTube Video" },
		];
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({
			pluginBlocks,
			onChange,
		});

		typeIntoEditor(editor, "Hello");

		await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 2000 });
	});
});

// =============================================================================
// 5. Round-trip: onChange output shape
// =============================================================================

describe("onChange output shape", () => {
	it("onChange returns blocks with _type and _key", async () => {
		const onChange = vi.fn();
		const { editor } = await renderAndGetEditor({ onChange });

		typeIntoEditor(editor, "Test");

		await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 2000 });

		const blocks = onChange.mock.calls.at(-1)![0] as Array<{
			_type: string;
			_key: string;
			children?: Array<{ _type: string; text: string }>;
		}>;
		expect(blocks.length).toBeGreaterThan(0);
		const block = blocks[0]!;
		expect(block._type).toBe("block");
		expect(typeof block._key).toBe("string");
		expect(block.children).toBeDefined();
		expect(block.children!.length).toBeGreaterThan(0);
		expect(block.children![0]!._type).toBe("span");
		expect(block.children![0]!.text).toContain("Test");
	});

	it("heading value roundtrips through onEditorReady", async () => {
		let capturedEditor: Editor | null = null;
		const value = [textBlock("My Heading", { style: "h1" })];

		await render(
			<PortableTextEditor
				value={value}
				onEditorReady={(editor) => {
					capturedEditor = editor;
				}}
			/>,
		);
		await waitForEditor();

		await vi.waitFor(() => expect(capturedEditor).toBeTruthy(), { timeout: 2000 });

		// Verify the editor has a heading node
		const json = capturedEditor!.getJSON();
		const headingNode = json.content?.find((n: { type: string }) => n.type === "heading");
		expect(headingNode).toBeTruthy();
		expect((headingNode as { attrs?: { level?: number } }).attrs?.level).toBe(1);
	});

	it("code block value roundtrips through onEditorReady", async () => {
		let capturedEditor: Editor | null = null;
		const value = [{ _type: "code" as const, _key: "c1", code: "let a = 1;", language: "js" }];

		await render(
			<PortableTextEditor
				value={value}
				onEditorReady={(editor) => {
					capturedEditor = editor;
				}}
			/>,
		);
		await waitForEditor();

		await vi.waitFor(() => expect(capturedEditor).toBeTruthy(), { timeout: 2000 });

		const json = capturedEditor!.getJSON();
		const codeNode = json.content?.find((n: { type: string }) => n.type === "codeBlock");
		expect(codeNode).toBeTruthy();
	});

	it("list value roundtrips through onEditorReady", async () => {
		let capturedEditor: Editor | null = null;
		const value = [
			textBlock("Alpha", { listItem: "bullet" }),
			textBlock("Beta", { listItem: "bullet" }),
		];

		await render(
			<PortableTextEditor
				value={value}
				onEditorReady={(editor) => {
					capturedEditor = editor;
				}}
			/>,
		);
		await waitForEditor();

		await vi.waitFor(() => expect(capturedEditor).toBeTruthy(), { timeout: 2000 });

		const json = capturedEditor!.getJSON();
		const listNode = json.content?.find((n: { type: string }) => n.type === "bulletList");
		expect(listNode).toBeTruthy();
	});
});

describe("Code block toolbar", () => {
	it("takes keyboard focus and arrow keys in a newly inserted block", async () => {
		const { screen, editor } = await renderAndGetEditor();

		editor.commands.insertContent({ type: "codeBlock", content: [{ type: "text", text: "a" }] });

		const languageButton = screen.getByRole("button", {
			name: "Set language (current: Plain text)",
		});
		await expect.element(languageButton).toHaveAttribute("tabindex", "0");
		languageButton.element().focus();
		await userEvent.keyboard("{ArrowRight}");
		await expect.element(screen.getByRole("button", { name: "Copy code" })).toHaveFocus();
	});

	it.each([
		["ltr", "Hello"],
		["rtl", "مرحبا"],
	] as const)(
		"rounds the outer corners and divides the buttons in %s content",
		async (dir, text) => {
			const { screen } = await renderAndGetEditor({
				value: [textBlock(text), { _type: "code", _key: "code", code: "const a = 1;" }],
			});
			const languageButton = screen.getByRole("button", {
				name: "Set language (current: Plain text)",
			});
			await expect.element(languageButton).toBeInTheDocument();
			const language = getComputedStyle(languageButton.element());
			const copy = getComputedStyle(screen.getByRole("button", { name: "Copy code" }).element());
			const [start, end] = dir === "rtl" ? ["right", "left"] : ["left", "right"];

			expect(copy.direction).toBe(dir);
			expect(language.getPropertyValue(`border-${start}-width`)).toBe("0px");
			expect(copy.getPropertyValue(`border-${start}-width`)).toBe("1px");
			expect(copy.getPropertyValue(`border-${end}-width`)).toBe("0px");
			expect(language.getPropertyValue(`border-top-${start}-radius`)).not.toBe("0px");
			expect(language.getPropertyValue(`border-top-${end}-radius`)).toBe("0px");
			expect(copy.getPropertyValue(`border-top-${start}-radius`)).toBe("0px");
			expect(copy.getPropertyValue(`border-top-${end}-radius`)).not.toBe("0px");
		},
	);
});

describe("Code block copy action", () => {
	it("copies raw code and resets its accessible feedback", async () => {
		const clipboardWrite = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
		try {
			const { screen } = await renderAndGetEditor({
				value: [
					{
						_type: "code",
						_key: "code",
						code: "const greeting = 'hello';",
						language: "javascript",
					},
				],
			});
			await expect
				.element(screen.getByRole("button", { name: "Set language (current: JavaScript)" }))
				.toBeInTheDocument();
			const copyButton = screen.getByRole("button", { name: "Copy code" });
			await expect.element(copyButton).toBeInTheDocument();
			vi.useFakeTimers();
			await copyButton.click();
			await vi.waitFor(() => {
				expect(clipboardWrite).toHaveBeenCalledWith("const greeting = 'hello';");
			});
			await expect.element(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument();
			const status = await vi.waitFor(() =>
				domScreen.getByText("Copied", { selector: '[role="status"]' }),
			);
			await expect.element(status).toHaveTextContent("Copied");
			await vi.advanceTimersByTimeAsync(1500);
			await expect.element(status).toHaveTextContent("");
		} finally {
			vi.useRealTimers();
			clipboardWrite.mockRestore();
		}
	});

	it("keeps the newest copy feedback and reports failures", async () => {
		let rejectFirst!: (reason: unknown) => void;
		let resolveSecond!: () => void;
		const firstCopy = new Promise<void>((_resolve, reject) => {
			rejectFirst = reject;
		});
		const secondCopy = new Promise<void>((resolve) => {
			resolveSecond = resolve;
		});
		const clipboardWrite = vi
			.spyOn(navigator.clipboard, "writeText")
			.mockImplementationOnce(() => firstCopy)
			.mockImplementationOnce(() => secondCopy)
			.mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"));
		const copyCommand = vi.spyOn(document, "execCommand").mockReturnValue(false);
		try {
			const { screen } = await renderAndGetEditor({
				value: [
					{
						_type: "code",
						_key: "code",
						code: "copy()",
						language: "javascript",
					},
				],
			});
			const copyButton = screen.getByRole("button", { name: "Copy code" }).element();
			copyButton.click();
			await vi.waitFor(() => expect(clipboardWrite).toHaveBeenCalledTimes(1));
			copyButton.click();
			await vi.waitFor(() => expect(clipboardWrite).toHaveBeenCalledTimes(2));

			resolveSecond();
			const status = await vi.waitFor(() =>
				domScreen.getByText("Copied", { selector: '[role="status"]' }),
			);
			await expect.element(status).toHaveTextContent("Copied");
			rejectFirst(new DOMException("Denied", "NotAllowedError"));
			await vi.waitFor(() => expect(status.textContent).toBe("Copied"));

			copyButton.click();
			await vi.waitFor(() => expect(clipboardWrite).toHaveBeenCalledTimes(3));
			await expect.element(screen.getByRole("button", { name: "Retry copy" })).toBeVisible();
			await expect.element(status).toHaveTextContent("Copy failed");
			expect(copyCommand).toHaveBeenCalledTimes(1);
		} finally {
			copyCommand.mockRestore();
			clipboardWrite.mockRestore();
		}
	});

	it("falls back after Clipboard API rejection and restores focus and selection", async () => {
		const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		const clipboardWrite = vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
		const copyCommand = vi.spyOn(document, "execCommand").mockReturnValue(true);
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: clipboardWrite },
		});
		try {
			const { screen, editor } = await renderAndGetEditor({
				value: [
					{
						_type: "code",
						_key: "code",
						code: "first line\nsecond line",
						language: "plaintext",
					},
				],
			});
			const copyButton = screen.getByRole("button", { name: "Copy code" });
			await expect.element(copyButton).toBeInTheDocument();
			editor.chain().focus().setTextSelection({ from: 3, to: 13 }).run();
			const selectionBeforeCopy = {
				from: editor.state.selection.from,
				to: editor.state.selection.to,
			};
			await vi.waitFor(() => expect(document.getSelection()?.toString()).not.toBe(""));
			const domSelection = document.getSelection();
			const rangeBeforeCopy = domSelection!.getRangeAt(0).cloneRange();
			const activeElement = document.activeElement;
			await copyButton.click();
			await vi.waitFor(() => {
				expect(clipboardWrite).toHaveBeenCalledWith("first line\nsecond line");
				expect(copyCommand).toHaveBeenCalledWith("copy");
			});
			expect(document.activeElement).toBe(activeElement);
			expect(editor.state.selection.from).toBe(selectionBeforeCopy.from);
			expect(editor.state.selection.to).toBe(selectionBeforeCopy.to);
			expect(domSelection?.toString()).not.toBe("");
			const rangeAfterCopy = domSelection!.getRangeAt(0);
			expect(rangeAfterCopy.startContainer).toBe(rangeBeforeCopy.startContainer);
			expect(rangeAfterCopy.startOffset).toBe(rangeBeforeCopy.startOffset);
			expect(rangeAfterCopy.endContainer).toBe(rangeBeforeCopy.endContainer);
			expect(rangeAfterCopy.endOffset).toBe(rangeBeforeCopy.endOffset);
		} finally {
			copyCommand.mockRestore();
			if (clipboardDescriptor) {
				Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
			} else {
				Reflect.deleteProperty(navigator, "clipboard");
			}
		}
	});

	it("preserves alias, free-form, and cancel behavior", async () => {
		const { screen, editor } = await renderAndGetEditor({
			value: [
				{
					_type: "code",
					_key: "code",
					code: "custom()",
					language: "plaintext",
				},
			],
		});
		const storedLanguage = () =>
			editor.getJSON().content?.find((item) => item.type === "codeBlock")?.attrs?.language;
		await screen.getByRole("button", { name: "Set language (current: Plain text)" }).click();
		await screen.getByPlaceholder("Search for a language…").fill("js");
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(storedLanguage()).toBe("javascript"));
		await screen.getByRole("button", { name: "Set language (current: JavaScript)" }).click();
		const discardedInput = screen.getByPlaceholder("Search for a language…");
		await discardedInput.fill("Discarded Language");
		const discardedInputElement = discardedInput.element() as HTMLInputElement;
		await userEvent.keyboard("{Escape}");
		expect(discardedInputElement.value).toBe("Discarded Language");
		expect(storedLanguage()).toBe("javascript");

		await screen.getByRole("button", { name: "Set language (current: JavaScript)" }).click();
		await screen.getByRole("combobox", { name: "Language" }).fill("Custom Language");
		await expect
			.element(screen.getByText("No matches. Press Enter to use “custom-language”."))
			.toBeVisible();
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(storedLanguage()).toBe("custom-language"));

		await screen.getByRole("button", { name: "Set language (current: custom-language)" }).click();
		await userEvent.keyboard("{ArrowDown}{Enter}");
		await vi.waitFor(() => expect(storedLanguage()).toBe("astro"));
	});

	it("keeps language suggestions available while typing over the current language", async () => {
		const { screen, editor } = await renderAndGetEditor({
			value: [
				{
					_type: "code",
					_key: "code",
					code: 'const greeting = "hello";',
					language: "plaintext",
				},
			],
		});
		await screen.getByRole("button", { name: "Set language (current: Plain text)" }).click();

		const input = screen.getByPlaceholder("Search for a language…");
		await expect.element(input).toHaveValue("");
		expect(
			screen
				.getByRole("option")
				.elements()
				.slice(0, 3)
				.map((option) => option.textContent?.trim()),
		).toEqual(["Astro", "Bash", "C"]);
		const emptyStatus = document.querySelector<HTMLElement>('.kumo-popover-popup [role="status"]');
		expect(emptyStatus).not.toBeNull();
		expect(emptyStatus?.offsetHeight).toBe(0);
		await input.fill(" js ");
		await expect.element(screen.getByRole("option", { name: "JavaScript" })).toBeVisible();
		expect(emptyStatus?.offsetHeight).toBe(0);
		await input.fill("");
		await userEvent.keyboard("Java");

		await expect.element(input).toHaveValue("Java");
		await screen.getByRole("option", { name: "JavaScript" }).click();

		await vi.waitFor(() => {
			const codeBlock = editor.getJSON().content?.find((item) => item.type === "codeBlock");
			expect(codeBlock?.attrs?.language).toBe("javascript");
			expect(codeBlock?.content?.[0]?.text).toBe('const greeting = "hello";');
		});
	});

	it("identifies the search and marks the stored language", async () => {
		const { screen } = await renderAndGetEditor({
			value: [
				{
					_type: "code",
					_key: "code",
					code: "Console.WriteLine();",
					language: "csharp",
				},
			],
		});
		await screen.getByRole("button", { name: "Set language (current: C#)" }).click();

		await expect.element(screen.getByRole("combobox", { name: "Language" })).toBeVisible();
		await expect
			.element(screen.getByRole("option", { name: "C#" }))
			.toHaveAttribute("aria-selected", "true");
	});

	it("prevents block formatting that cannot survive inside a table cell", async () => {
		const { editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();

		const changedToHeading = editor.chain().focus().toggleHeading({ level: 2 }).run();
		const table = editor.getJSON().content?.find((node) => node.type === "table");
		const cellContent = table?.content?.[0]?.content?.[0]?.content;

		expect(changedToHeading).toBe(false);
		expect(cellContent?.map((node) => node.type)).toEqual(["paragraph"]);
	});

	it("assigns stable unique keys to newly created table structures", async () => {
		const { editor } = await renderAndGetEditor();
		editor.chain().focus().insertTable({ rows: 1, cols: 2, withHeaderRow: false }).run();

		const tableKeys = () => {
			const keys: string[] = [];
			editor.state.doc.descendants((node) => {
				if (!["table", "tableRow", "tableCell", "tableHeader"].includes(node.type.name)) {
					return;
				}
				keys.push(node.attrs.emdashKey);
			});
			return keys;
		};
		const initialKeys = tableKeys();

		expect(initialKeys).toHaveLength(4);
		expect(initialKeys.every((key) => typeof key === "string" && key.length > 0)).toBe(true);
		expect(new Set(initialKeys).size).toBe(initialKeys.length);

		editor.chain().focus().addRowAfter().run();
		const expandedKeys = tableKeys();
		expect(expandedKeys.slice(0, initialKeys.length)).toEqual(initialKeys);
		expect(new Set(expandedKeys).size).toBe(expandedKeys.length);
	});

	it("does not erase opaque metadata when separate tables reuse structural keys", async () => {
		const table = (key: string, text: string, source: string) => ({
			_type: "table",
			_key: key,
			rows: [
				{
					_type: "tableRow",
					_key: "shared-row",
					cells: [
						{
							_type: "tableCell",
							_key: "shared-cell",
							source,
							content: [{ _type: "span", _key: `${key}-span`, text }],
						},
					],
				},
			],
		});
		const { editor } = await renderAndGetEditor({
			value: [
				table("first-table", "First", "first-source"),
				table("second-table", "Second", "second-source"),
			],
		});
		let firstTextPosition = 0;
		editor.state.doc.descendants((node, position) => {
			if (node.isText && node.text === "First") firstTextPosition = position;
		});

		editor.chain().focus().setTextSelection(firstTextPosition).addRowAfter().run();

		const tables = editor.getJSON().content?.filter((node) => node.type === "table") ?? [];
		expect(tables[0]?.content?.[0]?.content?.[0]?.attrs?.emdashData).toEqual({
			source: "first-source",
		});
		expect(tables[1]?.content?.[0]?.content?.[0]?.attrs?.emdashData).toEqual({
			source: "second-source",
		});
		expect(tables[0]?.content?.[0]?.content?.[0]?.attrs?.emdashKey).toBe("shared-cell");
		expect(tables[1]?.content?.[0]?.content?.[0]?.attrs?.emdashKey).toBe("shared-cell");
	});

	it("refuses to edit stored table cell content that cannot round-trip safely", async () => {
		const screen = await render(
			<PortableTextEditor
				value={[
					{
						_type: "table",
						_key: "unsafe-table",
						rows: [
							{
								_type: "tableRow",
								_key: "unsafe-row",
								cells: [
									{
										_type: "tableCell",
										_key: "unsafe-cell",
										content: [{ _type: "image", src: "/lost.png" }],
									},
								],
							},
						],
					},
				]}
			/>,
		);

		await expect
			.element(screen.getByRole("alert"))
			.toHaveTextContent("This table cannot be edited safely");
		expect(document.querySelector(".ProseMirror")).toBeNull();
	});
});
