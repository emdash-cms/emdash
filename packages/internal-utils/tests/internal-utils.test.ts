import { describe, expect, it } from "vitest";

import { createTextAnchor, locateQuote, resolveAnchor } from "../src/editorial-anchors.js";
import { generateSlug } from "../src/generate-slug.js";
import { buildHtmlBlockFrame, htmlBlockFields } from "../src/html-block.js";
import { equalJsonValues } from "../src/json-values.js";
import { normalizeAdjacentLinks } from "../src/portable-text-links.js";
import {
	UnsupportedPortableTextMarksError,
	assertPortableTextMarksSupported,
	assertProseMirrorMarksSupported,
	findUnsupportedPortableTextMarks,
} from "../src/portable-text-marks.js";
import { normalizePortableTextTable } from "../src/portable-text-table.js";
import { slugifyIdentifier } from "../src/slugify-identifier.js";
import { slugify } from "../src/slugify.js";
import { isVideoBlock, videoBlockFields, videoNodeAttrs } from "../src/video-block.js";

describe("slugify", () => {
	it("normalizes unicode text and falls back deterministically for unusable input", () => {
		expect(slugify("Hello World")).toBe("hello-world");
		expect(slugify("Ｃａｆｅ\u0301＿２０２６")).toBe("café-2026");
		expect(slugify("---hello---world---")).toBe("hello-world");
		expect(slugify("hello-world", 6)).toBe("hello");
		expect(slugify("-".repeat(10_000))).toMatch(/^untitled-[a-z0-9]+$/);
		expect(slugify("क्षक्ष", 1)).toBe("क्ष");
		const fallback = slugify("😀😀");
		expect(fallback).toMatch(/^untitled-[a-z0-9]+$/);
		expect(slugify("😀😀")).toBe(fallback);
		expect(slugify("🎉")).not.toBe(fallback);
	});
});

describe("generateSlug", () => {
	it.each([
		["Nội dung ở đây có dấu", "noi-dung-o-day-co-dau"],
		["Đồng Tháp", "dong-thap"],
		["Tiếng Việt".normalize("NFD"), "tieng-viet"],
		["Mai Tấn Lợi", "mai-tan-loi"],
		["Začínáme s EmDash", "zaciname-s-emdash"],
		["Začínáme s EmDash".normalize("NFD"), "zaciname-s-emdash"],
		["přijímání", "prijimani"],
		[
			"Žijeme s tajemstvími, která jsou příliš nádherná",
			"zijeme-s-tajemstvimi-ktera-jsou-prilis-nadherna",
		],
		["Árvíztűrő tükörfúrógép", "arvizturo-tukorfurogep"],
		["İstanbul", "istanbul"],
	])("removes Latin diacritics from %s", (title, expected) => {
		expect(generateSlug(title)).toBe(expected);
	});

	it("spells out Latin letters that have no base form", () => {
		expect(generateSlug("ß æ œ ø ł đ")).toBe("ss-ae-oe-o-l-d");
		expect(generateSlug("Straße Łódź ØRE")).toBe("strasse-lodz-ore");
	});

	it("applies no language-specific spelling", () => {
		expect(generateSlug("Ärger mit Öl für Übung")).toBe("arger-mit-ol-fur-ubung");
	});

	it.each([
		"東京",
		"東京 タワー",
		"Καλημέρα κόσμε",
		"Привет мир",
		"й ё",
		"مَرْحَبًا",
		"שָׁלוֹם",
		"สวัสดี โลก",
		"మేష రాసి",
		"क्षक्ष",
		"한국어",
	])("leaves %s as slugify writes it", (title) => {
		expect(generateSlug(title)).toBe(slugify(title));
	});

	it("changes only the Latin part of mixed-script text", () => {
		expect(generateSlug("Příjem 東京")).toBe("prijem-東京");
		expect(generateSlug("a\u064e")).toBe("a\u064e");
	});

	it("keeps the length limit and the fallback of slugify", () => {
		expect(generateSlug("Đồng Tháp Mười", 9)).toBe("dong-thap");
		expect(generateSlug("Straße", 5)).toBe("stras");
		expect(generateSlug("😀😀")).toBe(slugify("😀😀"));
		expect(generateSlug("")).toBe(slugify(""));
	});

	it("does not change what slugify returns", () => {
		expect(slugify("Začínáme s EmDash")).toBe("začínáme-s-emdash");
		expect(slugify("Đồng Tháp")).toBe("đồng-tháp");
	});
});

describe("slugifyIdentifier", () => {
	it("folds umlauts and ligatures into valid ASCII identifiers", () => {
		expect(slugifyIdentifier("Größe")).toBe("groesse");
		expect(slugifyIdentifier("Ärger mit Öl")).toBe("aerger_mit_oel");
		expect(slugifyIdentifier("___hello___world___")).toBe("hello_world");
		expect(slugifyIdentifier(`${"a".repeat(62)}_b`)).toBe("a".repeat(62));
		expect(slugifyIdentifier("æon")).toBe("aeon");
		expect(slugifyIdentifier("Łódź")).toBe("lodz");
		expect(slugifyIdentifier("2024年")).toBe("");
		expect(slugifyIdentifier("a".repeat(100))).toBe("a".repeat(63));
	});
});

describe("html-block", () => {
	it("omits empty optional fields and escapes frame attributes safely", () => {
		expect(htmlBlockFields({ html: "<p>Hi</p>", css: "", js: "", isolated: false })).toEqual({
			html: "<p>Hi</p>",
		});
		expect(htmlBlockFields({ html: "<p>Hi</p>", css: "p{}", js: "1", isolated: true })).toEqual({
			html: "<p>Hi</p>",
			css: "p{}",
			js: "1",
			isolated: true,
		});

		const frame = buildHtmlBlockFrame({
			html: "<p>Hi</p>",
			css: "p {} </style><p>leak</p>",
			js: 'const s = "</script><p>leak</p>";',
			title: 'A "quoted" <title>',
		});
		expect(frame).toContain('title="A &quot;quoted&quot; &lt;title&gt;"');
		expect(frame).not.toContain("allow-same-origin");

		const srcdocMatch = frame.match(/srcdoc="([^"]*)"/);
		expect(srcdocMatch).not.toBeNull();
		const innerDoc = srcdocMatch![1]!
			.replaceAll("&quot;", '"')
			.replaceAll("&lt;", "<")
			.replaceAll("&gt;", ">")
			.replaceAll("&amp;", "&");
		expect(innerDoc).toContain("<\\/style><p>leak</p></style>");
		expect(innerDoc).not.toContain("</style><p>leak");
		expect(innerDoc).toContain('\\x3c/script><p>leak</p>";</script>');
		expect(innerDoc).not.toContain("</script><p>leak");
	});
});

describe("portable-text-table", () => {
	it("normalizes ragged rows into a rectangular table", () => {
		const result = normalizePortableTextTable(
			{
				_type: "table",
				_key: "t1",
				hasHeaderRow: true,
				rows: [
					{ _type: "tableRow", _key: "r1", cells: ["A", "B"] },
					{ _type: "tableRow", _key: "r2", cells: ["1"] },
				],
			},
			{ path: "test", createKey: () => "k" },
		);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.width).toBe(2);
			expect(result.height).toBe(2);
			expect(result.table.rows[0]?.cells.every((cell) => cell.isHeader === true)).toBe(true);
			expect(result.table.rows[1]?.cells).toHaveLength(2);
		}
	});
});

describe("video-block", () => {
	it("identifies editor video blocks and round-trips attributes", () => {
		const block = {
			_type: "video",
			_key: "v1",
			asset: { _ref: "m1", url: "/media/v.mp4", provider: "cloudflare-stream" },
			caption: "Demo",
			width: 1280,
			height: 720,
		};
		expect(isVideoBlock(block)).toBe(true);
		expect(isVideoBlock({ ...block, customPluginField: true })).toBe(false);
		expect(videoBlockFields(videoNodeAttrs(block))).toEqual({
			asset: { _ref: "m1", url: "/media/v.mp4", provider: "cloudflare-stream" },
			caption: "Demo",
			width: 1280,
			height: 720,
		});
	});
});

describe("editorial-anchors", () => {
	it("creates, locates, and re-resolves text anchors after preceding edits", () => {
		const initial = [
			{
				_type: "block",
				_key: "b1",
				children: [{ _type: "span", _key: "s1", text: "The quick brown fox" }],
			},
		];
		const anchor = createTextAnchor(initial, "content", "b1", 10, 15);
		expect(anchor?.quote).toBe("brown");
		expect(locateQuote(initial, "content", "brown")).toEqual({ status: "found", anchor });

		const edited = [
			{
				_type: "block",
				_key: "b1",
				children: [{ _type: "span", _key: "s1", text: "Hey! The quick brown fox" }],
			},
		];
		const resolved = resolveAnchor(edited, anchor!);
		expect(resolved).toMatchObject({
			state: "attached",
			anchor: { blockKey: "b1", start: 15, end: 20, quote: "brown" },
		});
	});
});

describe("json-values and portable-text-links", () => {
	it("compares JSON values ignoring undefined properties", () => {
		expect(equalJsonValues({ a: 1, b: undefined }, { a: 1 })).toBe(true);
		expect(equalJsonValues([1, { x: 2 }], [1, { x: 2 }])).toBe(true);
		expect(equalJsonValues({ a: 1 }, { a: 2 })).toBe(false);
	});

	it("merges adjacent equivalent link mark definitions while preserving stored keys", () => {
		const children = [{ marks: ["fresh", "strong"] }, { marks: ["stored"] }];
		const defs = normalizeAdjacentLinks(
			children,
			[
				{ _key: "fresh", _type: "link", href: "https://example.com" },
				{ _key: "stored", _type: "link", href: "https://example.com", blank: false },
			],
			new Set(["stored"]),
		);
		expect(children[0]?.marks).toEqual(["stored", "strong"]);
		expect(children[1]?.marks).toEqual(["stored"]);
		expect(defs).toEqual([
			{ _key: "stored", _type: "link", href: "https://example.com", blank: false },
		]);
	});
});

describe("portable-text-marks", () => {
	it("allows supported decorators and links and rejects unsupported marks", () => {
		const valid = [
			{
				_type: "block",
				markDefs: [{ _key: "l1", _type: "link", href: "https://example.com" }],
				children: [{ _type: "span", text: "hi", marks: ["strong", "l1"] }],
			},
		];
		expect(findUnsupportedPortableTextMarks(valid)).toEqual([]);
		expect(() => assertPortableTextMarksSupported(valid)).not.toThrow();

		const invalid = [
			{
				_type: "block",
				markDefs: [{ _key: "c1", _type: "highlight" }],
				children: [{ _type: "span", text: "hi", marks: ["c1", "mystery"] }],
			},
		];
		expect(findUnsupportedPortableTextMarks(invalid)).toEqual(["highlight", "mystery"]);
		expect(() => assertPortableTextMarksSupported(invalid)).toThrow(
			UnsupportedPortableTextMarksError,
		);
		expect(() =>
			assertProseMirrorMarksSupported({
				type: "doc",
				content: [{ type: "paragraph", content: [{ type: "text", marks: [{ type: "custom" }] }] }],
			}),
		).toThrow(UnsupportedPortableTextMarksError);
		expect(() => assertProseMirrorMarksSupported(null)).not.toThrow();
		expect(() =>
			assertProseMirrorMarksSupported({
				type: "doc",
				content: [
					null,
					{ type: "paragraph", content: [{ type: "text", marks: [null, { type: 42 }] }] },
				],
			}),
		).not.toThrow();
	});
});
