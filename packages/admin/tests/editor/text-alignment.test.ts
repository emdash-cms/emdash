import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";

import {
	portableTextExtensions,
	portableTextToProsemirror,
	prosemirrorToPortableText,
	type PortableTextBlock,
} from "../../src/internal/portable-text.js";

const editors: Editor[] = [];

function createEditor(value: PortableTextBlock[] = []) {
	const editor = new Editor({
		extensions: portableTextExtensions(),
		content: portableTextToProsemirror(value),
	});
	editors.push(editor);
	return editor;
}

function saved(editor: Editor) {
	return prosemirrorToPortableText(editor.getJSON());
}

afterEach(() => {
	for (const editor of editors.splice(0)) editor.destroy();
});

describe("Portable Text alignment", () => {
	it.each(["p", "h2"])("does not save justified HTML pasted as %s", (tag) => {
		const editor = createEditor();
		editor.view.pasteHTML(`<p>Before</p><${tag} style="text-align: justify">Pasted text</${tag}>`);

		const block = saved(editor).find((item) => item.children?.[0]?.text === "Pasted text");
		expect(block).toBeDefined();
		expect(block?.style).toBe(tag === "h2" ? "h2" : "normal");
		expect(block).not.toHaveProperty("textAlign");
	});

	it.each(["p", "h2"])("keeps supported alignments pasted as %s", (tag) => {
		const editor = createEditor();
		editor.view.pasteHTML(
			`<p>Before</p><${tag} style="text-align: center">Centered</${tag}><${tag} style="text-align: right">Right aligned</${tag}>`,
		);

		const blocks = saved(editor);
		expect(blocks.find((block) => block.children?.[0]?.text === "Centered")?.textAlign).toBe(
			"center",
		);
		expect(blocks.find((block) => block.children?.[0]?.text === "Right aligned")?.textAlign).toBe(
			"right",
		);
	});

	it.each(["normal", "h2"])("preserves stored justified %s blocks through editing", (style) => {
		const value: PortableTextBlock[] = [
			{
				_type: "block",
				_key: "existing",
				style,
				textAlign: "justify",
				children: [{ _type: "span", _key: "text", text: "Existing text" }],
			},
		];
		const editor = createEditor(value);
		expect(saved(editor)).toEqual(value);

		editor.commands.insertContentAt(1, "Edited ");
		const updated = saved(editor);
		expect(updated[0]?.textAlign).toBe("justify");
		expect(updated[0]?.children?.map((span) => span.text).join("")).toBe("Edited Existing text");
		const reloaded = createEditor(updated);
		expect(saved(reloaded)).toEqual(updated);
		expect(reloaded.getHTML()).not.toContain("text-align: justify");
		expect(
			reloaded.view.dom.querySelector<HTMLElement>(style === "h2" ? "h2" : "p")?.style.textAlign,
		).toBe("");
		reloaded.commands.selectAll();
		const clipboard = reloaded.view.serializeForClipboard(reloaded.state.selection.content());
		expect(clipboard.dom.innerHTML).not.toContain("text-align: justify");
		expect(clipboard.text.trimEnd()).toBe("Edited Existing text");
	});
});
