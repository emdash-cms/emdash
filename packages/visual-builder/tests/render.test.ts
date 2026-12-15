import { describe, expect, it } from "vitest";

import { parseLayout, type LayoutDocument } from "../src/document.js";
import { renderLayout } from "../src/render.js";

const media = (id: string) => ({ src: `/_emdash/api/media/file/${id}.png`, alt: "from media" });

function doc(...blocks: unknown[]): LayoutDocument {
	return parseLayout({
		sections: [{ style: { base: {} }, columns: [{ share: 12, blocks }] }],
	});
}

const heading = (level: unknown, text = "Hello") => ({
	type: "heading",
	text,
	level,
	style: { base: {} },
});

describe("renderLayout", () => {
	it("emits the chrome element named by the argument", () => {
		const d = doc(heading(1));
		for (const chrome of ["header", "main", "footer"] as const) {
			const html = renderLayout(d, chrome, media);
			expect(html.startsWith(`<${chrome}`)).toBe(true);
			expect(html.endsWith(`</${chrome}>`)).toBe(true);
		}
	});

	it("emits an empty chrome element with no child for an empty document", () => {
		expect(renderLayout({ sections: [] }, "footer", media)).toBe("<footer></footer>");
	});

	it("emits h1 through h4 only and escapes heading text", () => {
		for (const level of [1, 2, 3, 4]) {
			expect(renderLayout(doc(heading(level)), "main", media)).toMatch(
				new RegExp(`<h${level}[ >][^]*</h${level}>`),
			);
		}
		const html = renderLayout(doc(heading(1, `<script>alert("x")</script> & co`)), "main", media);
		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co");
		// A level outside 1-4 (unparsed input) never produces h5, h6 or h0.
		const forged = { sections: [{ style: { base: {} }, columns: [{ share: 12, blocks: [{ ...heading(1), level: 6 }] }] }] } as unknown as LayoutDocument;
		expect(renderLayout(forged, "main", media)).not.toMatch(/<h[56]/);
	});

	it("renders text with escaped content", () => {
		const html = renderLayout(
			doc({ type: "text", text: `a <b>bold</b>\nsecond "line"`, style: { base: {} } }),
			"main",
			media,
		);
		expect(html).not.toContain("<b>");
		expect(html).toContain("a &lt;b&gt;bold&lt;/b&gt;<br>second &quot;line&quot;");
	});

	it("emits the media src and the stored alt for an image", () => {
		const html = renderLayout(
			doc({
				type: "image",
				image: { id: "m1", src: "/old.png", alt: 'A "cat"' },
				style: { base: {} },
			}),
			"main",
			media,
		);
		expect(html).toContain('src="/_emdash/api/media/file/m1.png"');
		expect(html).toContain('alt="A &quot;cat&quot;"');
		expect(html).not.toContain("/old.png");
	});

	it("omits the image src when the media cannot be resolved", () => {
		const html = renderLayout(
			doc({ type: "image", image: { id: "gone", src: "/old.png", alt: "x" }, style: { base: {} } }),
			"main",
			() => null,
		);
		expect(html).toContain("<img");
		expect(html).not.toContain("src=");
		expect(html).not.toContain("/old.png");
	});

	it("omits an image src that is not http(s) or root-relative", () => {
		const html = renderLayout(
			doc({ type: "image", image: { id: "m", src: "/a.png", alt: "x" }, style: { base: {} } }),
			"main",
			() => ({ src: "javascript:alert(1)", alt: "x" }),
		);
		expect(html).not.toContain("src=");
		expect(html).not.toContain("javascript:");
	});

	it("renders a button as an anchor", () => {
		const html = renderLayout(
			doc({
				type: "button",
				label: "Go & see",
				url: "https://example.com/?a=1&b=\"2\"",
				newTab: true,
				style: { base: {} },
			}),
			"main",
			media,
		);
		expect(html).toMatch(/<a [^>]*href="https:\/\/example\.com\/\?a=1&amp;b=/);
		expect(html).toContain(">Go &amp; see</a>");
		expect(html).toContain('target="_blank"');
		expect(html).toContain('rel="noopener noreferrer"');
	});

	it("never emits javascript: even for unparsed input", () => {
		const forged = {
			sections: [
				{
					style: { base: {} },
					columns: [
						{
							share: 12,
							blocks: [
								{ type: "button", label: "x", url: "javascript:alert(1)", newTab: false, style: { base: {} } },
								{ type: "button", label: "y", url: "JaVa\tScRiPt:alert(1)", newTab: false, style: { base: {} } },
							],
						},
					],
				},
			],
		} as unknown as LayoutDocument;
		const html = renderLayout(forged, "main", media);
		expect(html.toLowerCase()).not.toContain("javascript:");
		expect(html).not.toContain("href=");
	});

	it("emits styles from styleToCss with per-device media queries and no administrator CSS", () => {
		const d = parseLayout({
			sections: [
				{
					style: {
						base: { padding: { top: 20 }, background: { color: "#ff0000" } },
						tablet: { padding: { top: 10 } },
						mobile: { visibility: "hidden" },
					},
					columns: [
						{ share: 6, blocks: [] },
						{ share: 6, blocks: [] },
					],
				},
			],
		});
		const html = renderLayout(d, "main", media);
		expect(html).toContain("padding-top:20px");
		expect(html).toContain("background-color:#ff0000");
		expect(html).toMatch(/@media \(max-width:1024px\)\{[^]*padding-top:10px/);
		expect(html).toMatch(/@media \(max-width:640px\)\{[^]*display:none/);
		expect(html).toContain("grid-template-columns:minmax(0,6fr) minmax(0,6fr)");
	});

	it("restores display when a section hidden on tablet is visible on desktop only", () => {
		const d = parseLayout({
			sections: [
				{
					style: { base: { visibility: "hidden" }, tablet: { visibility: "visible" } },
					columns: [{ share: 12, blocks: [] }],
				},
			],
		});
		const html = renderLayout(d, "main", media);
		expect(html).toMatch(/@media \(max-width:1024px\)\{[^}]*display:grid/);
	});

	it("cannot be broken out of its style element by a background image src", () => {
		const d = parseLayout({
			sections: [
				{
					style: {
						base: {
							background: {
								image: { id: "m", src: "https://a.example/</style><img/src=x/onerror=alert(1)>", alt: "" },
							},
						},
					},
					columns: [{ share: 12, blocks: [] }],
				},
			],
		});
		const html = renderLayout(d, "main", media);
		expect(html).not.toContain("</style><img");
		expect(html.match(/<\/style>/g)).toHaveLength(1);
	});
});
