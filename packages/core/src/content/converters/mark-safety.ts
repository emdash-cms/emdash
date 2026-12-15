import {
	SUPPORTED_PROSEMIRROR_MARKS,
	UnsupportedPortableTextMarksError,
} from "@emdash-cms/internal-utils/portable-text-marks";

import type { ProseMirrorDocument, ProseMirrorNode } from "./types.js";

export {
	UnsupportedPortableTextMarksError,
	assertPortableTextMarksSupported,
	findUnsupportedPortableTextMarks,
} from "@emdash-cms/internal-utils/portable-text-marks";

function collectProseMirrorMarks(node: ProseMirrorNode, unsupported: Set<string>): void {
	for (const mark of node.marks ?? []) {
		if (!SUPPORTED_PROSEMIRROR_MARKS.has(mark.type)) {
			unsupported.add(mark.type);
		}
	}
	for (const child of node.content ?? []) {
		collectProseMirrorMarks(child, unsupported);
	}
}

export function assertProseMirrorMarksSupported(document: ProseMirrorDocument): void {
	const unsupported = new Set<string>();
	for (const node of document.content) {
		collectProseMirrorMarks(node, unsupported);
	}
	if (unsupported.size > 0) {
		throw new UnsupportedPortableTextMarksError(unsupported);
	}
}
