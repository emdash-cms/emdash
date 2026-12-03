import { DomUtils, parseDocument } from "htmlparser2";

export function addHeadingAnchors(html: string, reservedIds: string[] = []): string {
	const document = parseDocument(html, { withStartIndices: true });
	const elements = DomUtils.findAll(() => true, document.children);
	const used = new Set(reservedIds);
	for (const element of elements) {
		if (element.attribs.id) used.add(element.attribs.id);
	}

	const insertions: { offset: number; text: string }[] = [];
	for (const element of elements) {
		if (element.name !== "h2" && element.name !== "h3") continue;
		if (Object.hasOwn(element.attribs, "id") || element.startIndex === null) continue;

		const base =
			DomUtils.textContent(element)
				.normalize("NFKC")
				.toLowerCase()
				.replace(/[^\p{L}\p{N}\p{M}\s-]/gu, "")
				.trim()
				.replace(/[\s-]+/g, "-") || "section";
		let id = base;
		let suffix = 2;
		while (used.has(id)) id = `${base}-${suffix++}`;
		used.add(id);
		insertions.push({ offset: element.startIndex + 3, text: ` id="${id}"` });
	}

	// Insert backwards so offsets still refer to the original rendered HTML.
	for (const { offset, text } of insertions.toReversed()) {
		html = html.slice(0, offset) + text + html.slice(offset);
	}
	return html;
}
