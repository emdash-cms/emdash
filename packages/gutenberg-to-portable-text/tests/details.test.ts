import { describe, expect, it } from "vitest";

import { gutenbergToPortableText } from "../src/index.js";
import type { PortableTextTextBlock } from "../src/types.js";

const paragraph = (text: string) => `<!-- wp:paragraph --><p>${text}</p><!-- /wp:paragraph -->`;
const details = (summary: string, body: string) =>
	`<!-- wp:details --><details class="wp-block-details"><summary>${summary}</summary>${body}</details><!-- /wp:details -->`;
const textOf = (blocks: ReturnType<typeof gutenbergToPortableText>) =>
	blocks.map((block) =>
		(block as PortableTextTextBlock).children.map((span) => span.text).join(""),
	);

describe("Details blocks", () => {
	it("keeps each summary before its answer in the reported FAQ", () => {
		const result = gutenbergToPortableText(
			paragraph("Common questions about your order.") +
				details("Do you ship nationwide?", paragraph("Yes, we ship by mail.")) +
				details("Can I pick up my order?", paragraph("Yes, at our store.")),
		);

		expect(textOf(result)).toEqual([
			"Common questions about your order.",
			"Do you ship nationwide?",
			"Yes, we ship by mail.",
			"Can I pick up my order?",
			"Yes, at our store.",
		]);
		expect(result.every((block) => block._type === "block" && block.style === "normal")).toBe(true);
	});

	it("preserves summary marks, links, entities and line breaks", () => {
		const result = gutenbergToPortableText(
			details(
				'Ship <strong>nationwide</strong><br><em>or</em> <a href="https://example.com/?a=1&amp;b=2">pick up</a> &amp; save?',
				paragraph("Answer"),
			),
		);
		const summary = result[0] as PortableTextTextBlock;
		expect(textOf(result)).toEqual(["Ship nationwide\nor pick up & save?", "Answer"]);
		expect(summary.children).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ text: "nationwide\n", marks: ["strong"] }),
				expect.objectContaining({ text: "or", marks: ["em"] }),
			]),
		);
		const link = summary.markDefs?.find((mark) => mark._type === "link");
		expect(link).toMatchObject({ href: "https://example.com/?a=1&b=2" });
		expect(summary.children.find((span) => span.text === "pick up")?.marks).toContain(link?._key);
	});

	it("recursively preserves nested Details summaries without duplication", () => {
		const result = gutenbergToPortableText(
			details("Outer", paragraph("First") + details("Inner", paragraph("Second"))),
		);
		expect(textOf(result)).toEqual(["Outer", "First", "Inner", "Second"]);
	});

	it("keeps child block types and media resolution", () => {
		const result = gutenbergToPortableText(
			details(
				"Photo",
				'<!-- wp:image {"id":42} --><figure><img src="https://example.com/photo.jpg" alt="Photo" /></figure><!-- /wp:image -->',
			),
			{ mediaMap: new Map([[42, "imported-photo"]]) },
		);
		expect(result).toHaveLength(2);
		expect(result[1]).toMatchObject({ _type: "image", asset: { _ref: "imported-photo" } });
	});

	it("preserves Details without inner blocks as HTML", () => {
		const html =
			'<details class="wp-block-details" open><summary>Question</summary><p>Unparsed answer</p></details>';
		const result = gutenbergToPortableText(
			`<!-- wp:details {"showContent":true} -->${html}<!-- /wp:details -->`,
		);
		expect(result).toEqual([
			expect.objectContaining({
				_type: "htmlBlock",
				html,
				originalBlockName: "core/details",
				originalAttrs: { showContent: true },
			}),
		]);
	});

	it("keeps answers when the summary is missing or empty", () => {
		const missing = `<!-- wp:details --><details>${paragraph("Answer")}</details><!-- /wp:details -->`;
		expect(textOf(gutenbergToPortableText(missing))).toEqual(["Answer"]);
		expect(textOf(gutenbergToPortableText(details("", paragraph("Answer"))))).toEqual(["Answer"]);
	});
});
