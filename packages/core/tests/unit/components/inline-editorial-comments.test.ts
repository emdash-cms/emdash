// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InlinePortableTextEditor } from "../../../src/components/InlinePortableTextEditor.js";

const actGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

const LABELS = {
	commentOnSelection: "Comment on the selection",
	selectionTooLong: "Too long",
	selectionOneParagraph: "One paragraph",
	selectionUnsupported: "Unsupported",
	selectionUnkeyed: "Unkeyed",
};

const body = [
	{
		_type: "block" as const,
		_key: "b1",
		style: "normal" as const,
		markDefs: [],
		children: [{ _type: "span" as const, _key: "b1s", text: "One fish.", marks: [] }],
	},
	{
		_type: "block" as const,
		_key: "b2",
		style: "normal" as const,
		markDefs: [],
		children: [{ _type: "span" as const, _key: "b2s", text: "Two fish.", marks: [] }],
	},
];

const fishThread = {
	id: "t-fish",
	status: "open",
	anchorState: "attached",
	anchor: {
		type: "text",
		field: "body",
		blockKey: "b1",
		start: 4,
		end: 8,
		quote: "fish",
		prefix: "One ",
		suffix: ".",
	},
};

interface TestEditor {
	commands: {
		insertContentAt: (pos: number, text: string) => boolean;
		deleteRange: (range: { from: number; to: number }) => boolean;
		setTextSelection: (range: number | { from: number; to: number }) => boolean;
	};
}

describe("inline editor comments", () => {
	let container: HTMLDivElement;
	let root: Root;
	let finishPut: Array<() => void>;
	let anchorPatches: unknown[];

	beforeEach(() => {
		actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		document.body.append(container);
		root = createRoot(container);
		finishPut = [];
		anchorPatches = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string, init?: RequestInit) => {
				if (init?.method === "PUT") {
					await new Promise<void>((resolve) => finishPut.push(resolve));
					return Response.json({ data: { _rev: "rev-2" } });
				}
				if (init?.method === "PATCH" && input.endsWith("/threads/anchors")) {
					if (typeof init.body === "string") anchorPatches.push(JSON.parse(init.body));
				}
				return Response.json({ data: {} });
			}),
		);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
		delete actGlobal.IS_REACT_ACT_ENVIRONMENT;
		vi.unstubAllGlobals();
	});

	async function mount(threads: unknown[] = [fishThread]) {
		await act(async () => {
			root.render(
				React.createElement(InlinePortableTextEditor, {
					value: structuredClone(body),
					collection: "posts",
					entryId: "post-1",
					field: "body",
				}),
			);
		});
		const editable = container.querySelector<HTMLElement>(".ProseMirror")!;
		await act(async () => {
			document.dispatchEvent(
				new CustomEvent("emdash:editorial-threads", {
					detail: {
						collection: "posts",
						id: "post-1",
						field: "body",
						threads,
						labels: LABELS,
					},
				}),
			);
		});
		return {
			editable,
			editor: (editable as HTMLElement & { editor: TestEditor }).editor,
		};
	}

	async function blur(editable: HTMLElement) {
		const outside = document.createElement("button");
		document.body.append(outside);
		await act(async () => {
			editable.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }));
		});
		outside.remove();
	}

	it("doesn't move anchors to text typed while the save was sending, and moves them once the editor is back to the saved text", async () => {
		const { editable, editor } = await mount();
		await act(async () => editor.commands.insertContentAt(1, "Big "));
		await blur(editable);
		expect(finishPut).toHaveLength(1);

		await act(async () => editor.commands.insertContentAt(9, "y"));
		await act(async () => finishPut.shift()!());
		await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(anchorPatches).toEqual([]);

		await act(async () => editor.commands.deleteRange({ from: 9, to: 10 }));
		await blur(editable);
		await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(finishPut).toHaveLength(0);
		expect(anchorPatches).toEqual([
			{
				_rev: "rev-2",
				anchors: [
					{
						threadId: "t-fish",
						anchorState: "attached",
						anchor: { ...fishThread.anchor, start: 8, end: 12, prefix: "Big One " },
					},
				],
			},
		]);
	});

	it("clears the reason a comment couldn't start once the selection or text changes", async () => {
		const { editable, editor } = await mount();
		const notice = () => container.querySelector('[role="status"]')?.textContent ?? null;
		const pressCommentShortcut = () =>
			act(async () => {
				editable.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "m",
						code: "KeyM",
						ctrlKey: true,
						altKey: true,
						bubbles: true,
						cancelable: true,
					}),
				);
			});

		await act(async () => editor.commands.setTextSelection({ from: 2, to: 15 }));
		await pressCommentShortcut();
		expect(notice()).toBe("One paragraph");

		await act(async () => editor.commands.setTextSelection(3));
		expect(notice()).toBeNull();

		await act(async () => editor.commands.setTextSelection({ from: 2, to: 15 }));
		await pressCommentShortcut();
		expect(notice()).toBe("One paragraph");

		await act(async () => editor.commands.insertContentAt(2, "x"));
		expect(notice()).toBeNull();
	});

	it("asks the popover to take focus and sit at the thread's text when the shortcut opens it", async () => {
		const { editable, editor } = await mount();
		const opened: Array<Record<string, unknown>> = [];
		const onOpen = (event: Event) => opened.push((event as CustomEvent).detail);
		document.addEventListener("emdash:editorial-open", onOpen);

		await act(async () => editor.commands.setTextSelection(6));
		await act(async () => {
			editable.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "m",
					code: "KeyM",
					ctrlKey: true,
					altKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		document.removeEventListener("emdash:editorial-open", onOpen);

		expect(opened).toHaveLength(1);
		const detail = opened[0]!;
		expect(detail.threadId).toBe("t-fish");
		expect(detail.returnFocus === editable).toBe(true);
		expect((detail.position as { contextElement?: Element }).contextElement === editable).toBe(
			true,
		);
	});

	async function pressShortcut(editable: HTMLElement, editor: TestEditor, caret: number) {
		const opened: Array<Record<string, unknown>> = [];
		const onOpen = (event: Event) => opened.push((event as CustomEvent).detail);
		document.addEventListener("emdash:editorial-open", onOpen);
		await act(async () => editor.commands.setTextSelection(caret));
		await act(async () => {
			editable.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "m",
					code: "KeyM",
					ctrlKey: true,
					altKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		document.removeEventListener("emdash:editorial-open", onOpen);
		return opened;
	}

	it("opens the inner thread from the shortcut when one thread's text is inside another's", async () => {
		const sentence = {
			...fishThread,
			id: "t-sentence",
			anchor: {
				...fishThread.anchor,
				start: 0,
				end: 9,
				quote: "One fish.",
				prefix: "",
				suffix: "",
			},
		};
		const { editable, editor } = await mount([sentence, fishThread]);

		const opened = await pressShortcut(editable, editor, 6);

		expect(opened.map((detail) => detail.threadId)).toEqual(["t-fish"]);
	});

	it("opens every thread on the same text together", async () => {
		const second = { ...fishThread, id: "t-fish-2" };
		const { editable, editor } = await mount([fishThread, second]);

		const opened = await pressShortcut(editable, editor, 6);

		expect(opened).toHaveLength(1);
		expect(opened[0]!.threadIds).toEqual(["t-fish", "t-fish-2"]);
	});
});
