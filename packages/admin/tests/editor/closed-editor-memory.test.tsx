import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import type { Editor as ReactEditor } from "@tiptap/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";

import {
	PortableTextEditor,
	type PortableTextEditorProps,
} from "../../src/components/PortableTextEditor.js";
import { portableTextExtensions } from "../../src/internal/portable-text.js";
import { render } from "../utils/render.js";

const RUNS = 3;

const paragraph = (key: string, text: string) => ({
	_type: "block",
	_key: key,
	style: "normal",
	markDefs: [],
	children: [{ _type: "span", _key: `${key}-span`, text, marks: [] }],
});

const LINE_AFTER_DIVIDER: PortableTextEditorProps["value"] = [
	paragraph("before", "Before the divider"),
	{ _type: "break", _key: "divider", style: "lineBreak" },
	paragraph("after", ""),
];

type Closing = (editor: object) => void;

async function collectGarbage() {
	const session = cdp();
	await session.send("HeapProfiler.enable");
	await session.send("HeapProfiler.collectGarbage");
	await session.send("HeapProfiler.disable");
	// Finalizers run in a later task.
	await new Promise((resolve) => setTimeout(resolve, 20));
}

/**
 * Runs `edit` a few times and checks that every editor it closed is garbage
 * collected. prosemirror-history and prosemirror-view keep the last state
 * they saw, or its plugins, in module-level caches, so one more run that
 * isn't counted lets the last counted editor go.
 */
async function expectClosedEditorsCollected(edit: (closing: Closing) => Promise<void> | void) {
	let collected = 0;
	const registry = new FinalizationRegistry(() => {
		collected++;
	});
	for (let run = 0; run < RUNS; run++) await edit((editor) => registry.register(editor, run));
	await edit(() => {});
	await vi.waitFor(
		async () => {
			await collectGarbage();
			expect(collected).toBe(RUNS);
		},
		{ timeout: 3000, interval: 50 },
	);
}

/** Opens an entry, presses Backspace on the empty line after its divider, and leaves it. */
async function editEntry(closing: Closing) {
	// The image toolbar's media query would otherwise keep the editor until React Query collects it.
	const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
	let editor: ReactEditor | null = null;
	const screen = await render(
		<QueryClientProvider client={queryClient}>
			<PortableTextEditor
				value={LINE_AFTER_DIVIDER}
				onEditorReady={(ready) => {
					editor ??= ready;
				}}
			/>
		</QueryClientProvider>,
	);
	await vi.waitFor(() => expect(editor).not.toBeNull());
	const { view, state } = editor!;
	view.focus();
	editor!.commands.setTextSelection(state.doc.content.size - 1);
	await userEvent.keyboard("{Backspace}");
	const { selection } = editor!.state;
	expect(selection instanceof NodeSelection && selection.node.type.name).toBe("horizontalRule");
	closing(editor!);
	await screen.unmount();
	await vi.waitFor(() => expect(editor!.isDestroyed).toBe(true));
}

function joinLineToDivider(closing: Closing) {
	const editor = new Editor({
		extensions: portableTextExtensions(),
		content: {
			type: "doc",
			content: [
				{ type: "paragraph", content: [{ type: "text", text: "Before the divider" }] },
				{ type: "horizontalRule" },
				{ type: "paragraph" },
			],
		},
	});
	editor.commands.setTextSelection(editor.state.doc.content.size - 1);
	expect(editor.commands.joinBackward()).toBe(true);
	closing(editor);
	editor.destroy();
}

describe("closed editors", () => {
	it("are garbage collected after Backspace removes the line after a divider", async () => {
		await expectClosedEditorsCollected(editEntry);
	});

	it("built from the shared extensions are garbage collected after joining a line to a divider", async () => {
		await expectClosedEditorsCollected(joinLineToDivider);
	});
});
