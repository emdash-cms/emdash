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
const endOfSecondBlock = (client: Client) =>
	EMPTY_BLOCK + client.editor.state.doc.child(1).content.size;

/** Clients 1 and 2 each type into the empty block, and client 1 receives client 2's text node. */
function bothTypeIntoTheEmptyBlock() {
	const [first, second] = clients(2) as [Client, Client];
	first.editor.commands.insertContentAt(EMPTY_BLOCK, "a");
	second.editor.commands.insertContentAt(EMPTY_BLOCK, "b");
	deliver(second, first);
	expect(secondBlock(first)).toBe("ab");
	return [first, second] as const;
}

function exchange(first: Client, second: Client) {
	deliver(first, second);
	deliver(second, first);
}

it("keeps what a client types into its own text node after another client writes the block", () => {
	const [first, second] = bothTypeIntoTheEmptyBlock();
	first.editor.commands.insertContentAt(endOfSecondBlock(first), "c");
	second.editor.commands.insertContentAt(endOfSecondBlock(second), "d");
	exchange(first, second);
	expect([secondBlock(first), secondBlock(second)]).toEqual(["abcd", "abcd"]);
});

it("doesn't duplicate text when both clients write a block holding both their text nodes", () => {
	const [first, second] = bothTypeIntoTheEmptyBlock();
	deliver(first, second);
	expect(secondBlock(second)).toBe("ab");
	first.editor.commands.insertContentAt(endOfSecondBlock(first), "c");
	second.editor.commands.insertContentAt(endOfSecondBlock(second), "d");
	exchange(first, second);
	expect([secondBlock(first), secondBlock(second)]).toEqual(["abcd", "abcd"]);
});

it("keeps what a third client typed into a text node while another client writes the block", () => {
	const [first, second, third] = clients(3) as [Client, Client, Client];
	first.editor.commands.insertContentAt(EMPTY_BLOCK, "a");
	second.editor.commands.insertContentAt(EMPTY_BLOCK, "b");
	deliver(second, third);
	third.editor.commands.insertContentAt(EMPTY_BLOCK + 1, "c");
	deliver(second, first);
	first.editor.commands.insertContentAt(endOfSecondBlock(first), "x");
	for (const from of [first, second, third]) {
		for (const to of [first, second, third]) if (from !== to) deliver(from, to);
	}
	expect([first, second, third].map(secondBlock)).toEqual(["abxc", "abxc", "abxc"]);
});

it("keeps what a client types between line breaks while another moves text past them", () => {
	const [first, second] = clients(2) as [Client, Client];
	const line = (text: string) => [{ type: "hardBreak" }, { type: "text", text }];
	first.editor.commands.insertContentAt(EMPTY_BLOCK, [
		{ type: "text", text: "a" },
		...line("b"),
		...line("c"),
		...line("e"),
	]);
	deliver(first, second);
	second.editor.commands.insertContentAt(EMPTY_BLOCK + 3, "X");
	// One change removes the first line break and its text, and adds one at the end, so the block
	// still holds a text node and an element in the same order.
	first.editor
		.chain()
		.deleteRange({ from: EMPTY_BLOCK + 1, to: EMPTY_BLOCK + 3 })
		.insertContentAt(EMPTY_BLOCK + 5, line("w"))
		.run();
	exchange(first, second);
	expect(secondBlock(first)).toBe(secondBlock(second));
	expect(secondBlock(first)).toContain("X");
});

it("keeps what a client types into its own text node while another adds a block before it", () => {
	const [first, second] = bothTypeIntoTheEmptyBlock();
	second.editor.commands.insertContentAt(endOfSecondBlock(second), "d");
	first.editor.chain().setTextSelection(4).splitBlock().run();
	exchange(first, second);
	for (const client of [first, second]) {
		expect(client.editor.state.doc.content.childCount).toBe(4);
		expect(client.editor.state.doc.child(2).textContent).toBe("abd");
	}
});

/** Each character's formats in a block's text nodes, keyed as stored. */
function formatsOf(block: Y.XmlElement): unknown[] {
	return block
		.toArray()
		.flatMap((child) =>
			child instanceof Y.XmlText
				? (child.toDelta() as Array<{ insert: string; attributes?: unknown }>).flatMap(
						({ insert, attributes }) => Array.from(insert, () => attributes ?? {}),
					)
				: [],
		);
}

it("formats text across both clients' text nodes as y-tiptap stores formats", () => {
	const [first, second] = bothTypeIntoTheEmptyBlock();
	first.editor
		.chain()
		.setTextSelection({ from: EMPTY_BLOCK, to: EMPTY_BLOCK + 2 })
		.toggleBold()
		.toggleCode()
		.run();
	exchange(first, second);

	const block = first.doc.getXmlFragment("default").get(1) as Y.XmlElement;
	expect(block.length).toBe(2);
	const stored = new Y.Doc();
	prosemirrorToYXmlFragment(
		first.editor.schema.node("doc", null, [first.editor.state.doc.child(1)]),
		stored.getXmlFragment("default"),
	);
	expect(formatsOf(block)).toEqual(
		formatsOf(stored.getXmlFragment("default").get(0) as Y.XmlElement),
	);
	expect(second.editor.state.doc.child(1).toJSON()).toEqual(
		first.editor.state.doc.child(1).toJSON(),
	);
});

it("keeps what a client types into a block while another adds a line break at its start", () => {
	const [first, second] = clients(2) as [Client, Client];
	second.editor.commands.insertContentAt(6, "!");
	first.editor.chain().setTextSelection(1).setHardBreak().run();
	exchange(first, second);
	for (const client of [first, second]) {
		const block = client.editor.state.doc.child(0);
		expect(block.firstChild?.type.name).toBe("hardBreak");
		expect(block.textContent).toBe("Alpha!");
	}
});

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
