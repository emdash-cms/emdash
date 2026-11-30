import { Editor, Extension } from "@tiptap/core";
import { prosemirrorToYXmlFragment, ySyncPlugin } from "@tiptap/y-tiptap";
import { afterEach, expect, it } from "vitest";
import * as Y from "yjs";

import { portableTextExtensions, portableTextSchema } from "../../src/internal/portable-text.js";
import { PortableTextYSync } from "../../src/portable-text/y-sync.js";

const REMOTE = Symbol("remote");
const editors: Editor[] = [];

afterEach(() => {
	for (const editor of editors.splice(0)) {
		editor.options.element?.remove();
		editor.destroy();
	}
});

function mount(doc: Y.Doc): Editor {
	const fragment = doc.getXmlFragment("default");
	const element = document.createElement("div");
	document.body.append(element);
	const editor = new Editor({
		element,
		extensions: [
			...portableTextExtensions(),
			PortableTextYSync,
			Extension.create({
				name: "testSync",
				priority: 1000,
				addProseMirrorPlugins: () => [ySyncPlugin(fragment)],
			}),
		],
		injectCSS: false,
	});
	editors.push(editor);
	return editor;
}

function unmount(editor: Editor) {
	editors.splice(editors.indexOf(editor), 1);
	editor.options.element?.remove();
	editor.destroy();
}

interface Client {
	editor: Editor;
	doc: Y.Doc;
	/** Updates this client made, in order, that each other client hasn't received yet. */
	outbox: Map<Client, Uint8Array[]>;
}

/** Clients on one shared document, each receiving another's updates only when told to. */
function clients(count: number): Client[] {
	const schema = portableTextSchema();
	const seed = new Y.Doc();
	prosemirrorToYXmlFragment(
		schema.node("doc", null, [
			schema.node("paragraph", null, [schema.text("Alpha")]),
			schema.node("paragraph"),
			schema.node("paragraph", null, [schema.text("Omega")]),
		]),
		seed.getXmlFragment("default"),
	);
	const all = Array.from({ length: count }, (_, index): Client => {
		const doc = new Y.Doc();
		doc.clientID = index + 1;
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed), REMOTE);
		return { editor: mount(doc), doc, outbox: new Map() };
	});
	for (const client of all) {
		for (const other of all) if (other !== client) client.outbox.set(other, []);
		client.doc.on("update", (update: Uint8Array, origin: unknown) => {
			if (origin === REMOTE) return;
			for (const queue of client.outbox.values()) queue.push(update);
		});
	}
	return all;
}

function deliver(from: Client, to: Client) {
	for (const update of from.outbox.get(to)!.splice(0)) Y.applyUpdate(to.doc, update, REMOTE);
}

const EMPTY_BLOCK = 8;
const secondBlock = (client: Client) => client.editor.state.doc.child(1).textContent;

it("keeps what a third client typed into a text node another client made", () => {
	const [first, second, third] = clients(3);
	first!.editor.commands.insertContentAt(EMPTY_BLOCK, "a");
	second!.editor.commands.insertContentAt(EMPTY_BLOCK, "b");

	deliver(second!, third!);
	third!.editor.commands.insertContentAt(EMPTY_BLOCK + 1, "c");
	expect(secondBlock(third!)).toBe("bc");

	deliver(first!, second!);
	expect(secondBlock(second!)).toBe("ab");

	for (const from of [first!, second!, third!]) {
		for (const to of [first!, second!, third!]) if (from !== to) deliver(from, to);
	}
	expect([first, second, third].map((client) => secondBlock(client!))).toEqual([
		"abc",
		"abc",
		"abc",
	]);
});

it("doesn't write when it opens on text nodes this client made", () => {
	const [first, second] = clients(2);
	first!.editor.commands.insertContentAt(EMPTY_BLOCK, "a");
	second!.editor.commands.insertContentAt(EMPTY_BLOCK, "b");
	unmount(second!.editor);
	deliver(first!, second!);

	const writes: Uint8Array[] = [];
	second!.doc.on("update", (update: Uint8Array, origin: unknown) => {
		if (origin !== REMOTE) writes.push(update);
	});
	const reopened = mount(second!.doc);

	expect(reopened.state.doc.child(1).textContent).toBe("ab");
	expect(writes).toEqual([]);
});
