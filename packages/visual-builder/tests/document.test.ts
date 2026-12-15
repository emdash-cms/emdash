import { describe, expect, it } from "vitest";

import { LayoutRejected, parseLayout } from "../src/document.js";

function heading(extra: Record<string, unknown> = {}) {
	return { type: "heading", text: "Hello", level: 1, style: { base: {} }, ...extra };
}

function layoutWith(block: unknown, style: unknown = { base: {} }) {
	return {
		sections: [{ style, columns: [{ share: 12, blocks: [block] }] }],
	};
}

function codeOf(input: unknown): string | undefined {
	try {
		parseLayout(input);
	} catch (error) {
		if (error instanceof LayoutRejected) return error.code;
		throw error;
	}
	return undefined;
}

describe("parseLayout", () => {
	it("accepts a section with one full-width column and a heading", () => {
		const doc = parseLayout(layoutWith(heading()));
		expect(doc.sections).toHaveLength(1);
		expect(doc.sections[0]!.columns[0]!.share).toBe(12);
		expect(doc.sections[0]!.columns[0]!.blocks[0]).toMatchObject({ type: "heading", text: "Hello" });
	});

	it("accepts every block type and device overrides", () => {
		const doc = parseLayout({
			sections: [
				{
					style: {
						base: { contentWidth: "boxed", padding: { top: 24, bottom: 24 }, background: { color: "#fff" } },
						tablet: { gap: 16 },
						mobile: { visibility: "hidden" },
					},
					columns: [
						{
							share: 8,
							blocks: [
								{ type: "text", text: "Body", style: { base: { fontSize: 16, color: "#111111" } } },
								{
									type: "image",
									image: { id: "m1", src: "/media/a.png", alt: "A" },
									style: { base: { border: { width: 1, radius: 4, color: "#000" } } },
								},
								{ type: "spacer", style: { base: { minHeight: 40 } } },
							],
						},
						{
							share: 4,
							blocks: [
								{
									type: "button",
									label: "Go",
									url: "mailto:a@example.com",
									newTab: true,
									style: { base: {} },
								},
							],
						},
					],
				},
			],
		});
		expect(doc.sections[0]!.columns.map((c) => c.share)).toEqual([8, 4]);
		expect(doc.sections[0]!.style.mobile).toEqual({ visibility: "hidden" });
	});

	it("rejects a javascript: button URL", () => {
		const button = (url: string) =>
			layoutWith({ type: "button", label: "Go", url, newTab: false, style: { base: {} } });
		expect(codeOf(button("javascript:alert(1)"))).toBe("BAD_URL");
		expect(codeOf(button("JaVaScRiPt:alert(1)"))).toBe("BAD_URL");
		expect(codeOf(button("java\tscript:alert(1)"))).toBe("BAD_URL");
		expect(codeOf(button("data:text/html,x"))).toBe("BAD_URL");
		expect(codeOf(button("//evil.example"))).toBe("BAD_URL");
		expect(codeOf(button("/contact"))).toBeUndefined();
		expect(codeOf(button("https://example.com"))).toBeUndefined();
		expect(codeOf(button("tel:+15555550100"))).toBeUndefined();
	});

	it("rejects a style key css", () => {
		expect(codeOf(layoutWith(heading(), { base: { css: "color: red" } }))).toBe("UNKNOWN_KEY");
		expect(codeOf(layoutWith(heading({ style: { base: { css: "x" } } })))).toBe("UNKNOWN_KEY");
		expect(codeOf(layoutWith(heading({ style: { desktop: {} } })))).toBe("UNKNOWN_KEY");
	});

	it("rejects column shares that sum to 11", () => {
		const doc = {
			sections: [
				{
					style: { base: {} },
					columns: [
						{ share: 6, blocks: [] },
						{ share: 5, blocks: [] },
					],
				},
			],
		};
		expect(codeOf(doc)).toBe("BAD_SHARE");
	});

	it("accepts per-device column shares that sum to 12 and keeps unset devices", () => {
		const doc = parseLayout({
			sections: [
				{
					style: { base: {} },
					columns: [
						{ share: 6, tablet: 4, blocks: [] },
						{ share: 6, tablet: 8, blocks: [] },
					],
				},
			],
		});
		expect(doc.sections[0]!.columns.map((c) => c.tablet)).toEqual([4, 8]);
		expect(doc.sections[0]!.columns.map((c) => c.mobile)).toEqual([undefined, undefined]);
	});

	it("rejects device shares that do not sum to 12 or are set on only some columns", () => {
		const section = (columns: unknown[]) => ({ sections: [{ style: { base: {} }, columns }] });
		expect(
			codeOf(
				section([
					{ share: 6, tablet: 4, blocks: [] },
					{ share: 6, tablet: 6, blocks: [] },
				]),
			),
		).toBe("BAD_SHARE");
		expect(
			codeOf(
				section([
					{ share: 6, mobile: 6, blocks: [] },
					{ share: 6, mobile: 5, blocks: [] },
				]),
			),
		).toBe("BAD_SHARE");
		expect(
			codeOf(
				section([
					{ share: 6, tablet: 12, blocks: [] },
					{ share: 6, blocks: [] },
				]),
			),
		).toBe("BAD_SHARE");
		expect(codeOf(section([{ share: 12, tablet: 1.5, blocks: [] }]))).toBe("BAD_SHARE");
	});

	it("rejects a nested column", () => {
		const nestedKey = {
			sections: [
				{
					style: { base: {} },
					columns: [{ share: 12, blocks: [], columns: [{ share: 12, blocks: [] }] }],
				},
			],
		};
		expect(codeOf(nestedKey)).toBe("BAD_TREE");
		expect(
			codeOf(layoutWith({ type: "column", share: 12, blocks: [], style: { base: {} } })),
		).toBe("BAD_TREE");
	});

	it("rejects a payload whose JSON is over 256KB", () => {
		const big = layoutWith({
			type: "text",
			text: "x".repeat(256 * 1024),
			style: { base: {} },
		});
		expect(codeOf(big)).toBe("TOO_LARGE");
	});

	it("drops nothing silently: unknown keys on blocks are rejected", () => {
		expect(codeOf(layoutWith(heading({ html: "<b>x</b>" })))).toBe("UNKNOWN_KEY");
	});

	it("rejects out-of-range values and bad media sources", () => {
		expect(codeOf(layoutWith(heading(), { base: { fontSize: 5000 } }))).toBe("BAD_TREE");
		expect(codeOf(layoutWith(heading(), { base: { color: "red; background:url(x)" } }))).toBe(
			"BAD_TREE",
		);
		expect(
			codeOf(
				layoutWith({
					type: "image",
					image: { id: "m", src: "javascript:alert(1)", alt: "" },
					style: { base: {} },
				}),
			),
		).toBe("BAD_URL");
	});
});
