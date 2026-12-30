import { expect, it } from "vitest";
import * as Y from "yjs";

import { fragmentName, readField, writeField } from "../../src/co-editing/layout.js";

const BODY = { slug: "body", type: "portableText" } as const;

const sync = (from: Y.Doc, to: Y.Doc) =>
	Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));

it("writes rich text into the text nodes a block has, so another client's typing in them stays", () => {
	const [room, client] = [1, 2].map((clientID) => Object.assign(new Y.Doc(), { clientID })) as [
		Y.Doc,
		Y.Doc,
	];
	const body = (doc: Y.Doc) => doc.getXmlFragment(fragmentName(BODY.slug));
	// Two clients first typed into the same empty block, each into a text node of its own.
	room.transact(() => {
		const paragraph = new Y.XmlElement("paragraph");
		paragraph.insert(0, [new Y.XmlText("a"), new Y.XmlText("b")]);
		body(room).insert(0, [paragraph]);
	});
	sync(room, client);

	((body(client).get(0) as Y.XmlElement).get(1) as Y.XmlText).insert(1, "c");
	expect(writeField(room, BODY, readField(room, BODY), [], "merge")).toBe(true);
	sync(room, client);
	sync(client, room);

	for (const doc of [room, client]) {
		const texts = (body(doc).get(0) as Y.XmlElement).toArray() as Y.XmlText[];
		const content = texts.map((text) =>
			(text.toDelta() as Array<{ insert: string }>).map(({ insert }) => insert).join(""),
		);
		expect(content).toEqual(["a", "bc"]);
	}
});
