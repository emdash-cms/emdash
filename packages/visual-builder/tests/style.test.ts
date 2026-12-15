import { describe, expect, it } from "vitest";

import { LayoutRejected, parseLayout, type Column, type Style } from "../src/document.js";
import { columnsToCss, resolveColumnShares, resolveDevice, styleToCss } from "../src/style.js";

describe("resolveDevice", () => {
	const style: Style = {
		base: { fontSize: 18, color: "#111111", padding: { top: 10, bottom: 10 } },
		tablet: { color: "#222222" },
		mobile: { padding: { top: 4 } },
	};

	it("maps a generic font id to its family and any other id to the site's variable", () => {
		expect(styleToCss({ base: { fontFamily: "sans-serif" } })).toBe("font-family:sans-serif");
		expect(styleToCss({ base: { fontFamily: "serif" } })).toBe("font-family:serif");
		expect(styleToCss({ base: { fontFamily: "inter" } })).toBe("font-family:var(--font-inter)");
	});

	it("keeps the desktop font size when a tablet partial sets only color", () => {
		expect(resolveDevice(style, "tablet")).toEqual({
			fontSize: 18,
			color: "#222222",
			padding: { top: 10, bottom: 10 },
		});
	});

	it("returns base for desktop and ignores device partials", () => {
		expect(resolveDevice(style, "desktop")).toEqual(style.base);
	});

	it("falls mobile through tablet, then base, key by key", () => {
		expect(resolveDevice(style, "mobile")).toEqual({
			fontSize: 18,
			color: "#222222",
			padding: { top: 4, bottom: 10 },
		});
	});

	it("does not carry unknown keys into the result", () => {
		const dirty = { base: { fontSize: 12, css: "x" }, tablet: { html: "y" } } as unknown as Style;
		expect(resolveDevice(dirty, "tablet")).toEqual({ fontSize: 12 });
	});
});

describe("styleToCss", () => {
	it("maps every control key", () => {
		const css = styleToCss({
			base: {
				contentWidth: "boxed",
				gap: 16,
				alignX: "center",
				alignY: "end",
				minHeight: 300,
				margin: { top: 8, left: -4 },
				padding: { top: 24, right: 12, bottom: 24, left: 12 },
				fontFamily: "inter",
				fontSize: 16,
				fontWeight: 700,
				lineHeight: 1.5,
				color: "#111111",
				background: { color: "#fff", image: { id: "m", src: "/media/a.png", alt: "" } },
				border: { width: 2, radius: 6, color: "#000" },
			},
		});
		const declarations = css.split(";");
		for (const expected of [
			"width:100%",
			"max-width:1200px",
			"gap:16px",
			"text-align:center",
			"align-items:flex-end",
			"min-height:300px",
			"margin-top:8px",
			"margin-left:-4px",
			"padding-top:24px",
			"padding-right:12px",
			"padding-bottom:24px",
			"padding-left:12px",
			"font-family:var(--font-inter)",
			"font-size:16px",
			"font-weight:700",
			"line-height:1.5",
			"color:#111111",
			"background-color:#fff",
			'background-image:url("/media/a.png")',
			"border-width:2px",
			"border-style:solid",
			"border-radius:6px",
			"border-color:#000",
		]) {
			expect(declarations).toContain(expected);
		}
		// An explicit margin side must win over the boxed auto margin.
		expect(declarations.lastIndexOf("margin-left:-4px")).toBeGreaterThan(
			declarations.indexOf("margin-left:auto"),
		);
	});

	it("writes horizontal alignment as properties that move the content", () => {
		const style = (alignX: "start" | "center" | "end"): Style => ({ base: { alignX } });
		// Text and buttons: text-align. justify-content does nothing on them.
		expect(styleToCss(style("center"), "desktop", "block")).toBe("text-align:center");
		expect(styleToCss(style("end"), "desktop", "block")).toBe("text-align:end");
		// A section is a grid whose fr tracks fill it: align the text and each column's content.
		expect(styleToCss(style("end"), "desktop", "section")).toBe("text-align:end;justify-items:end");
		// An image is a block box: auto margins move it.
		expect(styleToCss(style("center"), "desktop", "image")).toBe("margin-left:auto;margin-right:auto");
		expect(styleToCss(style("end"), "desktop", "image")).toBe("margin-left:auto");
		expect(styleToCss(style("start"), "desktop", "image")).toBe("margin-right:auto");
		expect(styleToCss(style("center"))).not.toContain("justify-content");
	});

	it("maps full width and visibility", () => {
		expect(styleToCss({ base: { contentWidth: "full", visibility: "visible" } })).toBe("width:100%");
		expect(styleToCss({ base: {}, mobile: { visibility: "hidden" } }, "mobile")).toBe("display:none");
		expect(styleToCss({ base: {}, mobile: { visibility: "hidden" } }, "desktop")).toBe("");
		expect(
			styleToCss({ base: { visibility: "hidden" }, tablet: { visibility: "visible" } }, "tablet"),
		).toBe("");
	});

	it("uses the device fallback", () => {
		const style: Style = { base: { fontSize: 20, color: "#111" }, tablet: { color: "#222" } };
		expect(styleToCss(style, "tablet")).toBe("font-size:20px;color:#222");
		expect(styleToCss(style, "mobile")).toBe("font-size:20px;color:#222");
	});

	it("never emits an unknown key such as css after parse", () => {
		const input = {
			sections: [
				{
					style: { base: { css: "zzq; color:red" } },
					columns: [{ share: 12, blocks: [] }],
				},
			],
		};
		expect(() => parseLayout(input)).toThrow(LayoutRejected);

		const unchecked = {
			base: { fontSize: 16, css: "zzq; color:red", margin: { top: 1, css: "zzq" } },
			tablet: { css: "zzq" },
		} as unknown as Style;
		for (const device of ["desktop", "tablet", "mobile"] as const) {
			const css = styleToCss(unchecked, device);
			expect(css).not.toContain("zzq");
			expect(css).toBe("margin-top:1px;font-size:16px");
		}
		expect(styleToCss({ base: { css: "zzq" } } as unknown as Style)).toBe("");
	});

	it("skips values that could break out of a declaration", () => {
		const hostile = {
			base: {
				color: "red; background:url(x)",
				fontFamily: "a;b",
				fontSize: "16px; x:y",
				contentWidth: "boxed; x:y",
				alignX: "constructor",
				background: { color: "#fff}", image: { src: 'x");}body{x:y', id: "", alt: "" } },
				border: { color: "#12", width: Number.NaN },
			},
		} as unknown as Style;
		expect(styleToCss(hostile)).toBe("");
		const withJs = {
			base: { background: { image: { id: "m", src: "javascript:alert(1)", alt: "" } } },
		} as unknown as Style;
		expect(styleToCss(withJs)).toBe("");
	});
});

describe("column shares", () => {
	const columns = (shares: [number, number?, number?][]): Column[] =>
		shares.map(([share, tablet, mobile]) => ({ share, tablet, mobile, blocks: [] }));

	it("stacks mobile columns that have no mobile share instead of a 12-column row", () => {
		const cols = columns([[8], [4]]);
		expect(resolveColumnShares(cols, "mobile")).toEqual([12, 12]);
		expect(columnsToCss(cols, "mobile")).toBe("grid-template-columns:1fr");
		expect(columnsToCss(cols, "mobile")).not.toContain("12");
	});

	it("keeps desktop shares on tablet when unset and uses set per-device shares", () => {
		const cols = columns([
			[8, undefined, 6],
			[4, undefined, 6],
		]);
		expect(resolveColumnShares(cols, "tablet")).toEqual([8, 4]);
		expect(columnsToCss(cols, "tablet")).toBe("grid-template-columns:minmax(0,8fr) minmax(0,4fr)");
		expect(columnsToCss(cols, "mobile")).toBe("grid-template-columns:minmax(0,6fr) minmax(0,6fr)");
		expect(columnsToCss(cols, "desktop")).toBe("grid-template-columns:minmax(0,8fr) minmax(0,4fr)");
	});
});
