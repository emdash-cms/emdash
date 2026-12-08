import { Toasty } from "@cloudflare/kumo";
import { RouterContextProvider } from "@tanstack/react-router";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { ContentEditor, type FieldDescriptor } from "../src/components/ContentEditor.js";
import type { ContentItem } from "../src/lib/api.js";
import { createAdminRouter } from "../src/router.js";
import { render } from "./utils/render.js";
import { createTestQueryClient } from "./utils/test-helpers.js";

const fields: Record<string, FieldDescriptor> = {
	title: { kind: "string", label: "Title" },
	content: { kind: "portableText", label: "Content" },
};

function textBlocks(text: string) {
	return [
		{
			_type: "block",
			_key: "block-1",
			style: "normal",
			markDefs: [],
			children: [{ _type: "span", _key: "span-1", text, marks: [] }],
		},
	];
}

function item(
	data: Record<string, unknown> = { title: "Title", content: textBlocks("Original") },
): ContentItem {
	return {
		id: "post-1",
		type: "posts",
		slug: "post-one",
		status: "draft",
		locale: "en",
		translationGroup: null,
		data,
		authorId: null,
		primaryBylineId: null,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		publishedAt: null,
		scheduledAt: null,
		liveRevisionId: null,
		draftRevisionId: null,
	};
}

async function renderEditor(overrides: Partial<React.ComponentProps<typeof ContentEditor>> = {}) {
	const onSave = overrides.onSave ?? vi.fn();
	const router = createAdminRouter(createTestQueryClient());
	const screen = await render(
		<Toasty>
			<RouterContextProvider router={router}>
				<ContentEditor
					collection="posts"
					collectionLabel="Post"
					fields={fields}
					item={item()}
					onSave={onSave}
					{...overrides}
				/>
			</RouterContextProvider>
		</Toasty>,
	);
	return { screen, onSave };
}

function shortcut(init: KeyboardEventInit & { initiallyPrevented?: boolean } = {}) {
	const { initiallyPrevented, ...keyboardInit } = init;
	const event = new KeyboardEvent("keydown", {
		key: "s",
		code: "KeyS",
		bubbles: true,
		cancelable: true,
		...keyboardInit,
	});
	if (initiallyPrevented) event.preventDefault();
	(document.activeElement ?? document).dispatchEvent(event);
	return event;
}

describe("ContentEditor save shortcut", () => {
	it.each(["ctrlKey", "metaKey"] as const)(
		"prevents the browser save dialog and saves the latest portable text with %s",
		async (modifier) => {
			const onSave = vi.fn();
			const { screen } = await renderEditor({ onSave });
			const editor = screen.getByRole("textbox", { name: "Content" });
			await editor.click();
			await userEvent.keyboard(" latest");

			const event = shortcut({ [modifier]: true });
			await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
			expect(event.defaultPrevented).toBe(true);
			const blocks = onSave.mock.calls[0]![0].data.content;
			expect(
				blocks
					.flatMap((block: { children: { text: string }[] }) => block.children)
					.map((span: { text: string }) => span.text)
					.join(""),
			).toBe("Original latest");
		},
	);

	it.each([false, true])(
		"commits focused JSON before saving (other edits: %s)",
		async (otherEdits) => {
			const onSave = vi.fn();
			const { screen } = await renderEditor({
				onSave,
				fields: { ...fields, metadata: { kind: "json", label: "Metadata" } },
				item: item({ title: "Title", metadata: { old: true } }),
			});
			if (otherEdits) await screen.getByRole("textbox", { name: "Title" }).fill("Changed title");
			const metadata = screen.getByRole("textbox", { name: "Metadata" });
			await metadata.fill('{"new":true}');
			await expect.element(metadata).toHaveFocus();
			expect(shortcut({ ctrlKey: true }).defaultPrevented).toBe(true);
			await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
			expect(onSave.mock.calls[0]![0].data).toMatchObject({ metadata: { new: true } });
			await expect.element(metadata).toHaveFocus();
		},
	);

	it.each(["ы", "σ"])("handles the S key on a non-Latin layout (%s)", async (key) => {
		const { screen, onSave } = await renderEditor();
		await screen.getByRole("textbox", { name: "Title" }).fill("Changed title");
		expect(shortcut({ ctrlKey: true, key, code: "KeyS" }).defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
	});

	it("lets the open image panel own the shortcut before saving the entry", async () => {
		const onSave = vi.fn();
		const { screen } = await renderEditor({
			item: item({
				title: "Title",
				content: [
					{
						_type: "image",
						_key: "image-1",
						asset: { _ref: "media-1", url: "/image.jpg", provider: "cloudflare-images" },
						alt: "Original alt",
						width: 400,
						height: 300,
					},
				],
			}),
			onSave,
		});

		await screen.getByRole("img", { name: "Original alt" }).click();
		await screen.getByRole("button", { name: "Image settings" }).click();
		await screen.getByRole("textbox", { name: "Alt text" }).fill("Updated alt");

		const imageEvent = shortcut({ ctrlKey: true });
		expect(imageEvent.defaultPrevented).toBe(true);
		expect(onSave).not.toHaveBeenCalled();
		await expect.element(screen.getByRole("img", { name: "Updated alt" })).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Alt text" }).query()).toBeNull();

		const entryEvent = shortcut({ ctrlKey: true });
		await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		expect(entryEvent.defaultPrevented).toBe(true);
		expect(onSave.mock.calls[0]![0].data.content[0].alt).toBe("Updated alt");
	});

	it("also handles a shortcut typed through the browser keyboard helper", async () => {
		const { screen, onSave } = await renderEditor();
		const title = screen.getByRole("textbox", { name: "Title" });
		await title.fill("Keyboard save");
		const events: KeyboardEvent[] = [];
		const observe = (event: KeyboardEvent) => events.push(event);
		window.addEventListener("keydown", observe);
		try {
			await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
		} finally {
			window.removeEventListener("keydown", observe);
		}
		await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		expect(events.find((event) => event.key === "s")?.defaultPrevented).toBe(true);
	});

	it("cancels the pending autosave after a manual shortcut save", async () => {
		const onSave = vi.fn().mockResolvedValue(undefined);
		const onAutosave = vi.fn();
		const { screen } = await renderEditor({ onSave, onAutosave });
		await screen.getByRole("textbox", { name: "Title" }).fill("Saved by shortcut");
		expect(shortcut({ ctrlKey: true }).defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setTimeout(resolve, 2200));
		expect(onAutosave).not.toHaveBeenCalled();
	});

	it.each([
		["clean", {}],
		["busy", { isNew: true, isSaving: true }],
		["autosaving", { isNew: true, isAutosaving: true }],
		["read-only", { isNew: true, readOnly: true }],
	] as const)("prevents the browser dialog without saving when %s", async (_name, props) => {
		const { onSave } = await renderEditor(props);
		expect(shortcut({ ctrlKey: true }).defaultPrevented).toBe(true);
		expect(onSave).not.toHaveBeenCalled();
	});

	it.each([{ shiftKey: true }, { altKey: true }, { initiallyPrevented: true }])(
		"does not submit modified or already handled shortcuts (%j)",
		async (init) => {
			const { screen, onSave } = await renderEditor();
			await screen.getByRole("textbox", { name: "Title" }).fill("Changed");
			const event = shortcut({ ctrlKey: true, ...init });
			expect(event.defaultPrevented).toBe("initiallyPrevented" in init);
			expect(onSave).not.toHaveBeenCalled();
		},
	);

	it("suppresses repeated keydowns without submitting again", async () => {
		const { screen, onSave } = await renderEditor();
		await screen.getByRole("textbox", { name: "Title" }).fill("Changed");
		expect(shortcut({ ctrlKey: true, repeat: true }).defaultPrevented).toBe(true);
		expect(onSave).not.toHaveBeenCalled();
	});

	it("does not submit while an editor modal is open", async () => {
		const onSave = vi.fn();
		const { screen } = await renderEditor({
			onSave,
			notice: <div role="dialog">A modal is open</div>,
		});
		await screen.getByRole("textbox", { name: "Title" }).fill("Changed");
		const event = shortcut({ metaKey: true });
		expect(event.defaultPrevented).toBe(true);
		expect(onSave).not.toHaveBeenCalled();
	});

	it("lets native required-field validation reject a shortcut save", async () => {
		const onSave = vi.fn();
		const { screen } = await renderEditor({
			onSave,
			fields: { title: { kind: "string", label: "Title", required: true } },
			item: item({ title: "Required", content: textBlocks("Original") }),
		});
		await screen.getByRole("textbox", { name: "Title" }).fill("");
		const event = shortcut({ ctrlKey: true });
		expect(event.defaultPrevented).toBe(true);
		expect(document.querySelector("form")?.checkValidity()).toBe(false);
		expect(onSave).not.toHaveBeenCalled();
	});

	it("does not claim unrelated shortcuts", async () => {
		const { onSave } = await renderEditor();
		const event = shortcut({ key: "p", code: "KeyP", ctrlKey: true });
		expect(event.defaultPrevented).toBe(false);
		expect(onSave).not.toHaveBeenCalled();
	});
});
