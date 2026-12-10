import { describe, expect, it } from "vitest";

import {
	apiPath,
	encodePathSegment,
	encodeUpstreamSegment,
	isApiPath,
	pathSegments,
	upstreamPath,
	upstreamSegments,
	withQuery,
} from "../../src/api-path.js";

describe("encodePathSegment", () => {
	it.each([
		["ordinary", "post-1", "post-1"],
		["ULID", "01JABCDEF0123456789ABCDEFG", "01JABCDEF0123456789ABCDEFG"],
		["number", 42, "42"],
		["slash", "a/b", "a%2Fb"],
		["question mark", "a?b", "a%3Fb"],
		["hash", "a#b", "a%23b"],
		["percent", "100%", "100%25"],
		["already encoded", "a%2Fb", "a%252Fb"],
		["space", "a b", "a%20b"],
		["scoped plugin ID", "@scope/name", "@scope%2Fname"],
		["sub-delimiters kept", "c++:x;y=z,w&v$u", "c++:x;y=z,w&v$u"],
		["unreserved kept", "a-b.c_d~e!f*g'h(i)", "a-b.c_d~e!f*g'h(i)"],
		["dots inside", "a..b", "a..b"],
		["three dots", "...", "..."],
		["leading dot", ".hidden", ".hidden"],
		["non-ASCII", "über", "%C3%BCber"],
		["CJK", "音楽", "%E9%9F%B3%E6%A5%BD"],
		["emoji", "🙂", "%F0%9F%99%82"],
		["quotes and brackets", '"<a>"[b]{c}|^`', "%22%3Ca%3E%22%5Bb%5D%7Bc%7D%7C%5E%60"],
	])("encodes %s", (_, value, expected) => {
		expect(encodePathSegment(value)).toBe(expected);
	});

	it.each([
		["empty", ""],
		["dot", "."],
		["dot-dot", ".."],
		["backslash", "a\\b"],
		["NUL", "a\u0000b"],
		["tab", "a\tb"],
		["newline", "a\nb"],
		["carriage return", "a\rb"],
		["DEL", "a\u007Fb"],
		["C1 control", "a\u0085b"],
	])("rejects %s", (_, value) => {
		expect(() => encodePathSegment(value)).toThrow(TypeError);
	});

	it("round-trips through the URL parser and decoding as one segment", () => {
		const values = ["a/b", "a?b#c", "100%", "@scope/name", "über", "c++", "a b"];
		for (const value of values) {
			const url = new URL(`https://example.test/items/${encodePathSegment(value)}/tail`);
			const segments = url.pathname.split("/");
			expect(segments).toHaveLength(4);
			expect(decodeURIComponent(segments[2]!)).toBe(value);
			expect(url.search).toBe("");
			expect(url.hash).toBe("");
		}
	});
});

describe("apiPath", () => {
	it("keeps literal text and encodes each interpolated value", () => {
		const path = apiPath`/_emdash/api/content/${"posts"}/${"a/b?c"}/publish`;
		expect(isApiPath(path)).toBe(true);
		expect(String(path)).toBe("/_emdash/api/content/posts/a%2Fb%3Fc/publish");
	});

	it("inserts an interpolated ApiPath as it is", () => {
		const base = apiPath`/_emdash/api`;
		expect(String(apiPath`${base}/media/${"m/1"}`)).toBe("/_emdash/api/media/m%2F1");
	});

	it("treats a plain string base as one segment", () => {
		expect(String(apiPath`${"/_emdash/api"}/x`)).toBe("%2F_emdash%2Fapi/x");
	});

	it.each([[""], ["."], [".."], ["a\\b"]])("throws for %j", (value) => {
		expect(() => apiPath`/items/${value}`).toThrow(TypeError);
	});
});

describe("pathSegments", () => {
	it("encodes each slash-separated segment", () => {
		expect(String(apiPath`/files/${pathSegments("dir/sub dir/a?b.json")}`)).toBe(
			"/files/dir/sub%20dir/a%3Fb.json",
		);
	});

	it.each([
		["a//b", "a//b"],
		["a/", "a/"],
		["/a", "/a"],
		["api/v1/", "api/v1/"],
	])("keeps the empty segments in %j", (value, expected) => {
		expect(String(pathSegments(value))).toBe(expected);
		expect(String(upstreamSegments(value))).toBe(expected);
	});

	it.each([[""], ["a/../b"], ["./a"], ["a/."], ["a\\b/c"]])("rejects %j", (value) => {
		expect(() => pathSegments(value)).toThrow(TypeError);
	});
});

const SEGMENT_VALUES = [
	"post-1",
	"01JABCDEF0123456789ABCDEFG",
	"a/b",
	"a?b#c",
	"100%",
	"a%2Fb",
	"a b",
	"@scope/name",
	"c++",
	"a:b;c=d,e&f$g",
	"a-b.c_d~e!f*g'h(i)",
	"über",
	"🙂",
	'"<a>"[b]{c}|^`',
];

describe("encodeUpstreamSegment", () => {
	it.each(SEGMENT_VALUES)("encodes %j as encodeURIComponent does", (value) => {
		expect(encodeUpstreamSegment(value)).toBe(encodeURIComponent(value));
	});

	it("encodes numbers", () => {
		expect(encodeUpstreamSegment(42)).toBe("42");
	});

	it.each([
		["at sign", "@", "%40"],
		["colon", ":", "%3A"],
		["plus", "+", "%2B"],
		["comma", ",", "%2C"],
		["semicolon", ";", "%3B"],
		["equals", "=", "%3D"],
		["ampersand", "&", "%26"],
		["dollar", "$", "%24"],
	])("escapes %s, which encodePathSegment keeps", (_, value, expected) => {
		expect(encodeUpstreamSegment(value)).toBe(expected);
		expect(encodePathSegment(value)).toBe(value);
	});

	it.each(["", ".", "..", "a\\b", "a\u0000b", "a\nb", "a\u007Fb", "a\u0085b"])(
		"rejects %j as encodePathSegment does",
		(value) => {
			expect(() => encodeUpstreamSegment(value)).toThrow(TypeError);
			expect(() => encodePathSegment(value)).toThrow(TypeError);
		},
	);
});

describe("upstreamPath", () => {
	it("keeps literal text and encodes each interpolated value", () => {
		const path = upstreamPath`https://example.test/api/v1/plugins/${"@scope/name"}/versions`;
		expect(isApiPath(path)).toBe(true);
		expect(String(path)).toBe("https://example.test/api/v1/plugins/%40scope%2Fname/versions");
	});

	it("inserts an interpolated ApiPath as it is", () => {
		const base = upstreamPath`https://example.test/accounts/${"a:b"}`;
		expect(String(upstreamPath`${base}/items/${"c+d"}`)).toBe(
			"https://example.test/accounts/a%3Ab/items/c%2Bd",
		);
	});

	it.each([[""], ["."], [".."], ["a\\b"]])("throws for %j", (value) => {
		expect(() => upstreamPath`/items/${value}`).toThrow(TypeError);
	});
});

describe("upstreamSegments", () => {
	it("encodes each slash-separated segment as encodeURIComponent does", () => {
		expect(String(upstreamSegments("dir/a+b/c@d.json"))).toBe("dir/a%2Bb/c%40d.json");
	});

	it.each([[""], ["a/../b"], ["./a"], ["a/."], ["a\\b/c"]])("rejects %j", (value) => {
		expect(() => upstreamSegments(value)).toThrow(TypeError);
	});
});

describe("withQuery", () => {
	const path = apiPath`/_emdash/api/search`;

	it("appends parameters, skipping null and undefined", () => {
		expect(
			String(withQuery(path, { q: "a&b=c", limit: 10, draft: false, cursor: undefined, x: null })),
		).toBe("/_emdash/api/search?q=a%26b%3Dc&limit=10&draft=false");
	});

	it("keeps empty strings and zero", () => {
		expect(String(withQuery(path, { q: "", page: 0 }))).toBe("/_emdash/api/search?q=&page=0");
	});

	it("repeats array parameters", () => {
		expect(String(withQuery(path, { id: ["a", "b"] }))).toBe("/_emdash/api/search?id=a&id=b");
	});

	it("accepts URLSearchParams", () => {
		expect(String(withQuery(path, new URLSearchParams({ q: "x y" })))).toBe(
			"/_emdash/api/search?q=x+y",
		);
	});

	it("returns the path unchanged when there are no parameters", () => {
		expect(withQuery(path, {})).toBe(path);
	});

	it("joins onto an existing query", () => {
		const withFlag = apiPath`/_emdash/api/taxonomies/${"tag"}/terms?includeCounts=false`;
		expect(String(withQuery(withFlag, { locale: "ar" }))).toBe(
			"/_emdash/api/taxonomies/tag/terms?includeCounts=false&locale=ar",
		);
	});
});

describe("rejections shared by both encodings", () => {
	it.each([
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["negative infinity", Number.NEGATIVE_INFINITY],
		["unpaired high surrogate", "a\uD800b"],
		["unpaired low surrogate", "a\uDC00b"],
	])("rejects %s with a TypeError", (_, value) => {
		expect(() => encodePathSegment(value)).toThrow(TypeError);
		expect(() => encodeUpstreamSegment(value)).toThrow(TypeError);
	});
});

describe("ApiPath brand", () => {
	it.each([
		["a plain object", { toString: () => "/raw" }],
		["an object with a symbol brand", { [Symbol.for("emdash.api-path")]: true }],
		["an object with the class prototype", Object.create(Object.getPrototypeOf(apiPath`/x`))],
		["a string", "/raw"],
	])("does not recognise %s", (_, value) => {
		expect(isApiPath(value)).toBe(false);
	});

	it("refuses a look-alike object rather than inserting it", () => {
		const fake = { toString: () => "a/b" } as unknown as string;
		expect(() => apiPath`/items/${fake}`).toThrow(TypeError);
	});

	it.each([
		["a plain array", Object.assign(["/raw/", ""], { raw: ["/raw/", ""] })],
		["an array without raw", Object.freeze(["/raw/", ""])],
		["a length mismatch", Object.freeze(Object.assign(["/raw"], { raw: Object.freeze(["/raw"]) }))],
	])("rejects being called with %s", (_, strings) => {
		const tag = apiPath as unknown as (strings: unknown, ...values: unknown[]) => unknown;
		expect(() => tag(strings, "x")).toThrow(TypeError);
		const upstream = upstreamPath as unknown as (strings: unknown, ...values: unknown[]) => unknown;
		expect(() => upstream(strings, "x")).toThrow(TypeError);
	});
});
