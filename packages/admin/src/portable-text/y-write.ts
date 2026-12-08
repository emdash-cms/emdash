/**
 * y-tiptap's `updateYFragment`, made to keep the text nodes of the blocks it writes.
 *
 * y-tiptap pairs a block's text nodes and inline nodes with the editor's by position, one text node
 * per run of text, and deletes what it can't pair. When two clients first type into the same empty
 * block, each makes its own text node there, and y-tiptap merges the two by copying one into the
 * other and deleting it. It also replaces a text node when a change adds a line break before it or
 * deletes the text beside one. Another client's typing in a deleted node is lost, and when two
 * clients merge the same nodes, the text is in the block twice. This writes such a block's content
 * into the text nodes it has, in place.
 *
 * Works around https://github.com/ueberdosis/tiptap/issues/8816. Remove it once the y-tiptap pin
 * writes text into the text nodes a block has, including where a change adds a line break.
 *
 * Server-safe: nothing here touches the DOM, React or `crypto` when loaded.
 */

import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type BindingMetadata, type ProsemirrorMapping, updateYFragment } from "@tiptap/y-tiptap";
import * as buffer from "lib0/buffer";
import * as sha256 from "lib0/hash/sha256";
import * as Y from "yjs";

/** What y-tiptap writes through: a stand-in for the document, and a view of the mapping. */
interface Writer {
	y: Parameters<typeof updateYFragment>[0];
	meta: BindingMetadata;
	/** The mapping itself, with the inline nodes the view hides. */
	mapping: ProsemirrorMapping;
}

type Attributes = Record<string, Record<string, unknown>>;

/** The text of a text node, as y-tiptap reads it. */
function textOf(text: Y.XmlText): string {
	let content = "";
	for (let item = text._start; item; item = item.right) {
		if (!item.deleted && item.countable && item.content instanceof Y.ContentString) {
			content += item.content.str;
		}
	}
	return content;
}

/** Every format a text node has, cleared, so a delta removes the marks the node no longer has. */
function clearedFormats(text: Y.XmlText): Record<string, null> {
	const formats: Record<string, null> = {};
	for (let item = text._start; item; item = item.right) {
		if (!item.deleted && item.content instanceof Y.ContentFormat) formats[item.content.key] = null;
	}
	return formats;
}

function hashOfJSON(json: unknown): string {
	const digest = sha256.digest(buffer.encodeAny(json));
	for (let index = 6; index < digest.length; index++) digest[index % 6]! ^= digest[index]!;
	return buffer.toBase64(digest.slice(0, 6));
}

/** A text node's attributes for marks, keyed as y-tiptap keys them. */
function attributesOf(marks: readonly Mark[], meta: BindingMetadata): Attributes {
	const attributes: Attributes = {};
	for (const mark of marks) {
		if (mark.type.name === "ychange") continue;
		let overlaps = meta.isOMark.get(mark.type);
		if (overlaps === undefined) {
			overlaps = !mark.type.excludes(mark.type);
			meta.isOMark.set(mark.type, overlaps);
		}
		const key = overlaps ? `${mark.type.name}--${hashOfJSON(mark.toJSON())}` : mark.type.name;
		attributes[key] = mark.attrs;
	}
	return attributes;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

function sameValue(left: unknown, right: unknown): boolean {
	if (left === right) return true;
	if (!isRecord(left) || !isRecord(right) || Array.isArray(left) !== Array.isArray(right)) {
		return false;
	}
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every((key) => key in right && sameValue(left[key], right[key]))
	);
}

/**
 * Whether a text node already holds these runs. A delta that doesn't change a node can still add
 * formats to it where marks overlap, so a node that matches isn't written.
 */
function holds(text: Y.XmlText, runs: ReadonlyArray<{ insert: string; attributes: Attributes }>) {
	const delta: Array<{ insert?: unknown; attributes?: unknown }> = text.toDelta();
	return (
		delta.length === runs.length &&
		delta.every(
			(run, index) =>
				run.insert === runs[index]!.insert &&
				sameValue(run.attributes ?? {}, runs[index]!.attributes),
		)
	);
}

/**
 * Whether `writeInline` writes this element's children instead of y-tiptap: a textblock whose
 * children aren't one text node per run of text and one element per inline node, in order.
 * y-tiptap pairs those by position and deletes what doesn't pair. It never counts such an element
 * equal to its node, so it maps one to its node only when it starts writing it.
 */
function writesInline(element: Y.XmlElement, node: ProseMirrorNode): boolean {
	if (!node.inlineContent || element.doc === null) return false;
	const children = element.toArray();
	if (!children.every((child) => child instanceof Y.XmlText || child instanceof Y.XmlElement)) {
		return false;
	}
	let index = 0;
	let paired = true;
	let inText = false;
	node.forEach((child) => {
		if (child.isText && inText) return;
		inText = child.isText;
		const shared = children[index++];
		paired &&= child.isText
			? shared instanceof Y.XmlText
			: shared instanceof Y.XmlElement && shared.nodeName === child.type.name;
	});
	return !paired || index !== children.length;
}

type SharedToken = { char: string; text: Y.XmlText; offset: number } | { element: Y.XmlElement };
type NodeToken = { char: string } | { node: ProseMirrorNode };

const sameToken = (shared: SharedToken | undefined, wanted: NodeToken | undefined) =>
	shared !== undefined &&
	wanted !== undefined &&
	("char" in shared
		? "char" in wanted && shared.char === wanted.char
		: "node" in wanted && shared.element.nodeName === wanted.node.type.name);

const charMatches = (token: SharedToken | undefined, pattern: RegExp) =>
	token !== undefined && "char" in token && pattern.test(token.char);

const HIGH_SURROGATE = /[\uD800-\uDBFF]/;
const LOW_SURROGATE = /[\uDC00-\uDFFF]/;

const childOf = (token: SharedToken) => ("char" in token ? token.text : token.element);

/**
 * Writes a textblock's content into its element's children in place. Characters and inline nodes
 * are compared as one sequence; what changed is deleted from and inserted into the text nodes
 * around it, splitting one only to put an inline node inside it. No text node is deleted.
 */
function writeInline({ y, meta, mapping }: Writer, element: Y.XmlElement, node: ProseMirrorNode) {
	const shared: SharedToken[] = [];
	for (const child of element.toArray()) {
		if (child instanceof Y.XmlText) {
			const content = textOf(child);
			for (let offset = 0; offset < content.length; offset++) {
				shared.push({ char: content[offset]!, text: child, offset });
			}
		} else if (child instanceof Y.XmlElement) {
			shared.push({ element: child });
		}
	}
	const wanted: NodeToken[] = [];
	node.forEach((child) => {
		if (!child.isText) {
			wanted.push({ node: child });
			return;
		}
		const content = child.text ?? "";
		for (let index = 0; index < content.length; index++) wanted.push({ char: content[index]! });
	});

	let start = 0;
	while (sameToken(shared[start], wanted[start])) start++;
	// Keep a surrogate pair together.
	if (charMatches(shared[start - 1], HIGH_SURROGATE)) start--;
	let end = 0;
	while (
		start + end < shared.length &&
		start + end < wanted.length &&
		sameToken(shared[shared.length - 1 - end], wanted[wanted.length - 1 - end])
	) {
		end++;
	}
	if (end > 0 && charMatches(shared[shared.length - end], LOW_SURROGATE)) end--;

	const removed = shared.slice(start, shared.length - end);
	const cut = new Map<Y.XmlText, { from: number; count: number }>();
	for (const token of removed) {
		if (!("char" in token)) continue;
		const range = cut.get(token.text);
		if (range) range.count++;
		else cut.set(token.text, { from: token.offset, count: 1 });
	}
	for (const [text, { from, count }] of cut) text.delete(from, count);
	for (const token of removed) {
		if (!("element" in token)) continue;
		meta.mapping.delete(token.element);
		element.delete(element.toArray().indexOf(token.element), 1);
	}

	const pieces: Array<string | ProseMirrorNode> = [];
	for (const token of wanted.slice(start, wanted.length - end)) {
		const last = pieces.length - 1;
		if ("node" in token) pieces.push(token.node);
		else if (typeof pieces[last] === "string") pieces[last] += token.char;
		else pieces.push(token.char);
	}
	if (pieces.length > 0) {
		const before = shared[start - 1];
		const after = end > 0 ? shared[shared.length - end] : undefined;
		const children = element.toArray();
		const low = before ? children.indexOf(childOf(before)) : -1;
		const high = after ? children.indexOf(childOf(after)) : children.length;
		// Text nodes between the change's neighbors, all empty now.
		const empty = children.slice(low + 1, high).filter((child) => child instanceof Y.XmlText);
		let left = before && "char" in before ? { text: before.text, offset: before.offset + 1 } : null;
		let right =
			after && "char" in after
				? { text: after.text, offset: after.offset - (cut.get(after.text)?.count ?? 0) }
				: null;
		if (pieces.length === 1 && typeof pieces[0] === "string") {
			const target = left ?? (empty[0] ? { text: empty[0], offset: 0 } : right);
			if (target) {
				target.text.insert(target.offset, pieces[0]);
			} else {
				const text = new Y.XmlText();
				element.insert(low + 1, [text]);
				text.insert(0, pieces[0]);
			}
		} else {
			const head = pieces[0];
			const first = typeof head === "string" ? head : "";
			if (first) pieces.shift();
			const tail = pieces.at(-1);
			let last = typeof tail === "string" ? tail : "";
			if (last) pieces.pop();
			if (left && right && left.text === right.text) {
				// An inline node goes inside one text node, so the text after it moves to a new one.
				const rest = textOf(left.text).slice(left.offset);
				left.text.delete(left.offset, rest.length);
				last += rest;
				right = null;
			}
			left ??= empty.length > 0 ? { text: empty.shift()!, offset: 0 } : null;
			right ??= empty.length > 0 ? { text: empty.pop()!, offset: 0 } : null;
			if (first && left) left.text.insert(left.offset, first);
			else if (first) pieces.unshift(first);
			if (last && right) right.text.insert(right.offset, last);
			else if (last) pieces.push(last);
			const created = pieces.map((piece) =>
				typeof piece === "string" ? new Y.XmlText() : new Y.XmlElement(piece.type.name),
			);
			const at = left ? element.toArray().indexOf(left.text) + 1 : low + 1;
			element.insert(at, created);
			pieces.forEach((piece, index) => {
				const type = created[index];
				if (typeof piece === "string" && type instanceof Y.XmlText) type.insert(0, piece);
				else if (typeof piece !== "string" && type instanceof Y.XmlElement) {
					updateYFragment(y, type, piece, meta);
				}
			});
		}
	}

	const update = (token: SharedToken | undefined, wantedToken: NodeToken | undefined) => {
		if (token && "element" in token && wantedToken && "node" in wantedToken) {
			if (mapping.get(token.element) !== wantedToken.node) {
				updateYFragment(y, token.element, wantedToken.node, meta);
			}
		}
	};
	for (let index = 0; index < start; index++) update(shared[index], wanted[index]);
	for (let index = 1; index <= end; index++) {
		update(shared[shared.length - index], wanted[wanted.length - index]);
	}

	// Where each text node and each run of them starts among the characters and inline nodes.
	const textNodes: Array<{ start: number; node: ProseMirrorNode }> = [];
	const runs: Array<{ start: number; end: number; nodes: ProseMirrorNode[] }> = [];
	let position = 0;
	let inText = false;
	node.forEach((child) => {
		if (!child.isText) {
			position++;
			inText = false;
			return;
		}
		const length = child.text?.length ?? 0;
		textNodes.push({ start: position, node: child });
		const run = runs.at(-1);
		if (inText && run) {
			run.nodes.push(child);
			run.end += length;
		} else {
			runs.push({ start: position, end: position + length, nodes: [child] });
		}
		inText = true;
		position += length;
	});

	const children = element.toArray();
	position = 0;
	children.forEach((child, index) => {
		if (!(child instanceof Y.XmlText)) {
			position++;
			return;
		}
		const length = textOf(child).length;
		const formatted: Array<{ insert: string; attributes: Attributes }> = [];
		for (const { start: nodeStart, node: textNode } of textNodes) {
			const text = textNode.text ?? "";
			const from = Math.max(position, nodeStart);
			const to = Math.min(position + length, nodeStart + text.length);
			if (to <= from) continue;
			const insert = text.slice(from - nodeStart, to - nodeStart);
			const attributes = attributesOf(textNode.marks, meta);
			const previous = formatted.at(-1);
			if (previous && sameValue(previous.attributes, attributes)) previous.insert += insert;
			else formatted.push({ insert, attributes });
		}
		if (!holds(child, formatted)) {
			const formats = clearedFormats(child);
			child.applyDelta(
				formatted.map(({ insert, attributes }) => ({
					retain: insert.length,
					attributes: { ...formats, ...attributes },
				})),
			);
		}
		// y-tiptap maps a text node to the run it holds, and none to part of one.
		const alone =
			!(children[index - 1] instanceof Y.XmlText) && !(children[index + 1] instanceof Y.XmlText);
		const run = alone
			? runs.find(
					(candidate) => candidate.start === position && candidate.end === position + length,
				)
			: undefined;
		if (run) meta.mapping.set(child, run.nodes);
		else meta.mapping.delete(child);
		position += length;
	});
}

type Mapped = Parameters<ProsemirrorMapping["set"]>;

/**
 * Updates a fragment from a node with y-tiptap's `updateYFragment`, except the children of each
 * textblock it would delete text nodes from, which it writes in place.
 *
 * `updateYFragment` maps an element to its node, then writes the element's children in two
 * transactions. It maps such a textblock only then, so the next transaction is the textblock's
 * first, and once that is skipped, the one after it is its second.
 *
 * y-tiptap isn't shown what a textblock's children map to. It keeps children whose mapped nodes
 * moved and deletes the children between them, text nodes included. Without those mappings it
 * pairs a textblock's children by position.
 */
export function updateYFragmentInPlace(
	doc: Y.Doc,
	fragment: Y.XmlFragment,
	node: ProseMirrorNode,
	meta: BindingMetadata,
): void {
	type Textblock = { element: Y.XmlElement; node: ProseMirrorNode };
	let started: Textblock | null = null;
	let skipped: Textblock | null = null;
	const mapping = new Proxy<ProsemirrorMapping>(meta.mapping, {
		get(target, key) {
			if (key === "get") {
				return (type: Mapped[0]) => {
					const value = target.get(type);
					return Array.isArray(value) || value?.isInline ? undefined : value;
				};
			}
			if (key === "set") {
				return (type: Mapped[0], value: Mapped[1]) => {
					if (type instanceof Y.XmlElement && !Array.isArray(value) && writesInline(type, value)) {
						started = { element: type, node: value };
					}
					target.set(type, value);
					return mapping;
				};
			}
			const value: unknown = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const writer: Writer = {
		meta: { mapping, isOMark: meta.isOMark },
		mapping: meta.mapping,
		y: {
			transact(write, origin) {
				if (skipped) {
					const textblock = skipped;
					skipped = null;
					doc.transact(() => writeInline(writer, textblock.element, textblock.node), origin);
				} else if (started) {
					skipped = started;
					started = null;
				} else {
					doc.transact(write, origin);
				}
			},
		},
	};
	updateYFragment(writer.y, fragment, node, writer.meta);
}
