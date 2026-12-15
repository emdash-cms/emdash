import type { Editor } from "@tiptap/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import {
	PortableTextEditor,
	type PortableTextEditorProps,
} from "../../src/components/PortableTextEditor";
import { render } from "../utils/render";

vi.mock("../../src/components/MediaPickerModal", () => ({
	MediaPickerModal: () => null,
}));

vi.mock("../../src/components/SectionPickerModal", () => ({
	SectionPickerModal: () => null,
}));

vi.mock("../../src/components/editor/DragHandleWrapper", () => ({
	DragHandleWrapper: () => null,
}));

const pluginBlocks: NonNullable<PortableTextEditorProps["pluginBlocks"]> = [
	{
		type: "test.hero",
		pluginId: "test-blocks",
		label: "Test Hero",
		fields: [
			{
				type: "text_input",
				action_id: "heading",
				label: "Heading",
			},
		],
	},
	{
		type: "test.cards",
		pluginId: "test-blocks",
		label: "Test Cards",
		fields: [
			{
				type: "text_input",
				action_id: "heading",
				label: "Heading",
			},
			{
				type: "repeater",
				action_id: "cards",
				label: "Cards",
				item_label: "card",
				fields: [{ type: "text_input", action_id: "title", label: "Title" }],
			},
		],
	},
];

async function openCardsBlockWithStoredString(
	onChange: NonNullable<PortableTextEditorProps["onChange"]>,
) {
	const screen = await render(
		<PortableTextEditor
			value={[
				{
					_type: "test.cards",
					_key: "cards-1",
					heading: "Before",
					cards: "First card\nSecond card",
				},
			]}
			onChange={onChange}
			pluginBlocks={pluginBlocks}
		/>,
	);
	await screen.getByRole("button", { name: "Edit" }).click();
	await expect.element(screen.getByRole("dialog")).toBeVisible();
	return screen;
}

/** Opens the editing modal of the only block in `value`, stored with `_key` unless it is null. */
async function openHeroBlock(
	onChange: NonNullable<PortableTextEditorProps["onChange"]>,
	key: string | null = "hero-1",
) {
	let editor: Editor | null = null;
	const hero = { _type: "test.hero", heading: "Before", ...(key === null ? {} : { _key: key }) };
	const screen = await render(
		<PortableTextEditor
			value={[hero] as PortableTextEditorProps["value"]}
			onChange={onChange}
			onEditorReady={(instance) => {
				editor = instance;
			}}
			pluginBlocks={pluginBlocks}
		/>,
	);
	await screen.getByRole("button", { name: "Edit" }).click();
	await expect.element(screen.getByRole("dialog")).toBeVisible();
	return { screen, editor: editor! };
}

function lastSavedCardsBlock(onChange: ReturnType<typeof vi.fn>) {
	const blocks = onChange.mock.lastCall?.[0] as Array<Record<string, unknown>> | undefined;
	return blocks?.find((block) => block._type === "test.cards");
}

async function openOptionsBlock(optionsRoute: string, pluginId = "test-blocks") {
	const screen = await render(
		<PortableTextEditor
			value={[{ _type: "test.options", _key: "options-1", choice: "" }]}
			onChange={vi.fn()}
			pluginBlocks={[
				{
					type: "test.options",
					pluginId,
					label: "Options test",
					fields: [
						{
							type: "select",
							action_id: "choice",
							label: "Choice",
							options: [{ label: "Static", value: "static" }],
							optionsRoute,
						},
					],
				},
			]}
		/>,
	);
	await screen.getByRole("button", { name: "Edit" }).click();
	const dialog = screen.getByRole("dialog");
	await expect.element(dialog).toBeVisible();
	return dialog;
}

describe("plugin block modal", () => {
	it.each([
		["a parent segment", "../../settings"],
		["encoded dots", "%2e%2e/%2e%2e/settings"],
		["backslashes", "..\\..\\settings"],
		["a protocol-relative URL", "//example.com/options"],
		["an absolute URL", "https://example.com/options"],
		["an absolute path", "/_emdash/api/settings"],
	])("does not request options from a route with %s", async (_, optionsRoute) => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		try {
			const dialog = await openOptionsBlock(optionsRoute);
			await expect.element(dialog.getByRole("combobox")).toBeVisible();
			expect(fetchSpy).not.toHaveBeenCalled();
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it.each([
		["a parent segment", ".."],
		["a current segment", "."],
		["a slash and parent segments", "a/../.."],
		["encoded dots", "%2e%2e"],
		["a slash", "scope/name"],
	])("does not request options for a plugin ID with %s", async (_, pluginId) => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		try {
			const dialog = await openOptionsBlock("options", pluginId);
			await expect.element(dialog.getByRole("combobox")).toBeVisible();
			expect(fetchSpy).not.toHaveBeenCalled();
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it("requests options from a nested route in the plugin's namespace", async () => {
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValue(Response.json({ data: { items: [{ id: "one", name: "One" }] } }));
		try {
			const dialog = await openOptionsBlock("options/list");
			await expect.element(dialog.getByRole("combobox")).toBeVisible();
			expect(fetchSpy).toHaveBeenCalledTimes(1);
			const requested = fetchSpy.mock.calls[0]?.[0];
			expect(typeof requested).toBe("string");
			expect(new URL(requested as string, window.location.origin).href).toBe(
				`${window.location.origin}/_emdash/api/plugins/test-blocks/options/list`,
			);
			expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it.each([
		["text input", [{ type: "text_input", action_id: "heading", label: "Heading" }], "textbox"],
		[
			"multiline input",
			[{ type: "text_input", action_id: "heading", label: "Heading", multiline: true }],
			"textbox",
		],
		["number input", [{ type: "number_input", action_id: "count", label: "Count" }], "spinbutton"],
		[
			"select",
			[
				{
					type: "select",
					action_id: "choice",
					label: "Choice",
					options: [{ label: "One", value: "one" }],
				},
			],
			"combobox",
		],
		["toggle", [{ type: "toggle", action_id: "enabled", label: "Enabled" }], "switch"],
		["URL fallback", undefined, "textbox"],
	] as const)(
		"focuses the first %s when inserted from the slash menu",
		async (_name, fields, role) => {
			let editor: Editor | null = null;
			const screen = await render(
				<PortableTextEditor
					value={[]}
					onChange={vi.fn()}
					onEditorReady={(instance) => {
						editor = instance;
					}}
					pluginBlocks={[
						{
							type: "test.focus",
							pluginId: "test-blocks",
							label: "Focus test",
							...(fields ? { fields: [...fields] } : {}),
						},
					]}
				/>,
			);
			await vi.waitFor(() => expect(editor).not.toBeNull());
			editor!.view.dom.focus();
			await vi.waitFor(() => expect(document.activeElement).toBe(editor!.view.dom));
			await userEvent.keyboard("/Focus test");
			await expect.element(screen.getByRole("button", { name: /Focus test/ })).toBeVisible();
			await userEvent.keyboard("{Enter}");

			const dialog = screen.getByRole("dialog");
			const control = dialog.getByRole(role);
			await expect.element(control).toHaveFocus();
			expect(editor!.view.dom.contains(document.getSelection()?.anchorNode ?? null)).toBe(false);
			const opened = editor!.getJSON();
			if (role === "textbox") {
				await userEvent.keyboard("https://example.com/video typed");
				await expect.element(control).toHaveValue("https://example.com/video typed");
			} else {
				await userEvent.keyboard("{Tab}");
				expect(dialog.element().contains(document.activeElement)).toBe(true);
			}
			expect(editor!.getJSON()).toEqual(opened);
			await userEvent.keyboard("{Escape}");
			await expect.element(dialog).not.toBeInTheDocument();
			await vi.waitFor(() => expect(document.activeElement).toBe(editor!.view.dom));
		},
	);

	it("clears the editor selection even while the only field is loading", async () => {
		const options = Promise.withResolvers<Response>();
		const fetchOptions = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(options.promise);
		try {
			let editor: Editor | null = null;
			const screen = await render(
				<PortableTextEditor
					value={[]}
					onChange={vi.fn()}
					onEditorReady={(instance) => {
						editor = instance;
					}}
					pluginBlocks={[
						{
							type: "test.loading",
							pluginId: "test-blocks",
							label: "Loading test",
							fields: [
								{
									type: "select",
									action_id: "choice",
									label: "Choice",
									options: [],
									optionsRoute: "choices",
								},
							],
						},
					]}
				/>,
			);
			await vi.waitFor(() => expect(editor).not.toBeNull());
			editor!.view.dom.focus();
			await userEvent.keyboard("/Loading test");
			await expect.element(screen.getByRole("button", { name: /Loading test/ })).toBeVisible();
			await userEvent.keyboard("{Enter}");
			const dialog = screen.getByRole("dialog");
			await expect.element(dialog.getByText("Loading...")).toBeVisible();
			await expect.element(dialog).toHaveFocus();
			expect(editor!.view.dom.contains(document.getSelection()?.anchorNode ?? null)).toBe(false);
			const opened = editor!.getJSON();
			await userEvent.keyboard("stray input");
			expect(editor!.getJSON()).toEqual(opened);
			options.resolve(Response.json({ data: { items: [{ id: "one", name: "One" }] } }));
			await expect.element(dialog.getByRole("combobox")).toBeVisible();
		} finally {
			options.resolve(Response.json({ data: { items: [] } }));
			fetchOptions.mockRestore();
		}
	});

	it("focuses an existing block's field without changing its stored value", async () => {
		const { screen, editor } = await openHeroBlock(vi.fn());
		const field = screen.getByRole("dialog").getByRole("textbox");
		await expect.element(field).toHaveFocus();
		await expect.element(field).toHaveValue("Before");
		const opened = editor.getJSON();
		await userEvent.keyboard(" after");
		await expect.element(field).toHaveValue("Before after");
		expect(editor.getJSON()).toEqual(opened);
		await userEvent.keyboard("{Escape}");
		await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
		await vi.waitFor(() => expect(document.activeElement).toBe(editor.view.dom));
	});

	it("saves an edited block without submitting the surrounding content form", async () => {
		const onPageSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
		const onChange = vi.fn<NonNullable<PortableTextEditorProps["onChange"]>>();
		const screen = await render(
			<form onSubmit={onPageSubmit}>
				<PortableTextEditor
					value={[
						{
							_type: "test.hero",
							_key: "hero-1",
							heading: "Before",
						},
					]}
					onChange={onChange}
					pluginBlocks={pluginBlocks}
				/>
			</form>,
		);

		const editButton = screen.getByRole("button", { name: "Edit" });
		await expect.element(editButton).toBeVisible();
		await editButton.click();

		const heading = screen.getByRole("textbox");
		await expect.element(heading).toHaveValue("Before");
		await heading.fill("After");
		screen.getByRole("button", { name: "Save", exact: true }).element().click();

		expect(onPageSubmit).not.toHaveBeenCalled();
		await vi.waitFor(() => {
			const savedBlocks = onChange.mock.lastCall?.[0];
			expect(savedBlocks).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						_type: "test.hero",
						heading: "After",
					}),
				]),
			);
		});
	});

	it("saves to the block it opened after a block is inserted above it", async () => {
		const onChange = vi.fn<NonNullable<PortableTextEditorProps["onChange"]>>();
		const { screen, editor } = await openHeroBlock(onChange);

		editor.commands.insertContentAt(0, {
			type: "pluginBlock",
			attrs: { blockType: "test.hero", id: "", data: { heading: "Above" } },
		});
		const dialog = screen.getByRole("dialog");
		await dialog.getByRole("textbox").fill("After");
		dialog.getByRole("button", { name: "Save", exact: true }).element().click();

		await vi.waitFor(() => {
			expect(onChange.mock.lastCall?.[0]).toEqual([
				expect.objectContaining({ _type: "test.hero", heading: "Above" }),
				expect.objectContaining({ _type: "test.hero", _key: "hero-1", heading: "After" }),
			]);
		});
		await expect.element(dialog).not.toBeInTheDocument();
	});

	it("stays open with the input when its block was deleted", async () => {
		const onChange = vi.fn<NonNullable<PortableTextEditorProps["onChange"]>>();
		const { screen, editor } = await openHeroBlock(onChange);

		editor.commands.deleteRange({ from: 0, to: editor.state.doc.firstChild!.nodeSize });
		const dialog = screen.getByRole("dialog");
		await dialog.getByRole("textbox").fill("After");
		dialog.getByRole("button", { name: "Save", exact: true }).element().click();

		await expect
			.element(dialog.getByRole("alert"))
			.toHaveTextContent("This block was deleted, so your changes can't be saved.");
		await expect.element(dialog.getByRole("textbox")).toHaveValue("After");
		expect(JSON.stringify(onChange.mock.calls)).not.toContain("After");
	});

	it("writes nothing when it opens and closes on a block stored without a key", async () => {
		const onChange = vi.fn<NonNullable<PortableTextEditorProps["onChange"]>>();
		const { screen, editor } = await openHeroBlock(onChange, null);
		const opened = editor.getJSON();

		const dialog = screen.getByRole("dialog");
		dialog.getByRole("button", { name: "Cancel" }).element().click();

		await expect.element(dialog).not.toBeInTheDocument();
		expect(editor.getJSON()).toEqual(opened);
		expect(opened.content?.[0]?.attrs?.emdashPortableTextKey).toBeNull();
		expect(onChange).not.toHaveBeenCalled();
	});

	it("saves to a block stored without a key after a block is inserted above it, and keys it", async () => {
		const onChange = vi.fn<NonNullable<PortableTextEditorProps["onChange"]>>();
		const { screen, editor } = await openHeroBlock(onChange, null);

		editor.commands.insertContentAt(0, {
			type: "pluginBlock",
			attrs: { blockType: "test.hero", id: "", data: { heading: "Above" } },
		});
		const dialog = screen.getByRole("dialog");
		await dialog.getByRole("textbox").fill("After");
		dialog.getByRole("button", { name: "Save", exact: true }).element().click();

		await expect.element(dialog).not.toBeInTheDocument();
		const edited = editor.state.doc.child(1);
		expect(edited.attrs.data).toEqual({ heading: "After" });
		expect(edited.attrs.emdashPortableTextKey).toEqual(expect.any(String));
		expect(onChange.mock.lastCall?.[0]).toEqual([
			expect.objectContaining({ _type: "test.hero", heading: "Above" }),
			expect.objectContaining({
				_type: "test.hero",
				_key: edited.attrs.emdashPortableTextKey,
				heading: "After",
			}),
		]);
	});

	it("saves to the block it opened when another block has the same key", async () => {
		const onChange = vi.fn<NonNullable<PortableTextEditorProps["onChange"]>>();
		let editor: Editor | null = null;
		const screen = await render(
			<PortableTextEditor
				value={[
					{ _type: "test.hero", _key: "dup", heading: "First" },
					{ _type: "test.hero", _key: "dup", heading: "Second" },
				]}
				onChange={onChange}
				onEditorReady={(instance) => {
					editor = instance;
				}}
				pluginBlocks={pluginBlocks}
			/>,
		);
		await screen.getByRole("button", { name: "Edit" }).nth(1).click();
		const dialog = screen.getByRole("dialog");
		await expect.element(dialog).toBeVisible();
		await dialog.getByRole("textbox").fill("After");
		dialog.getByRole("button", { name: "Save", exact: true }).element().click();

		await expect.element(dialog).not.toBeInTheDocument();
		expect(editor!.state.doc.child(0).attrs.data).toEqual({ heading: "First" });
		expect(editor!.state.doc.child(1).attrs.data).toEqual({ heading: "After" });
	});

	it("keeps a repeater's stored non-list value through an unrelated edit and save", async () => {
		const onChange = vi.fn<NonNullable<PortableTextEditorProps["onChange"]>>();
		const screen = await openCardsBlockWithStoredString(onChange);

		await expect
			.element(screen.getByLabelText("Cards", { exact: true }))
			.toHaveValue("First card\nSecond card");
		await expect.element(screen.getByRole("alert")).toBeVisible();
		expect(screen.getByRole("button", { name: "Add card" }).query()).toBeNull();

		const heading = screen.getByRole("textbox").first();
		await expect.element(heading).toHaveValue("Before");
		await heading.fill("After");
		screen.getByRole("button", { name: "Save", exact: true }).element().click();

		await vi.waitFor(() => {
			expect(lastSavedCardsBlock(onChange)).toMatchObject({
				heading: "After",
				cards: "First card\nSecond card",
			});
		});
	});

	it("replaces a repeater's stored non-list value only through the replace action", async () => {
		const onChange = vi.fn<NonNullable<PortableTextEditorProps["onChange"]>>();
		const screen = await openCardsBlockWithStoredString(onChange);

		screen.getByRole("button", { name: "Replace with empty list" }).element().click();

		await expect.element(screen.getByText("No items yet")).toBeVisible();
		expect(screen.getByRole("alert").query()).toBeNull();
		screen.getByRole("button", { name: "Save", exact: true }).element().click();

		await vi.waitFor(() => {
			expect(lastSavedCardsBlock(onChange)).toMatchObject({ heading: "Before", cards: [] });
		});
	});
});
