import { describe, expect, it } from "vitest";

import {
	hasControlCharacters,
	printableJson,
	printsSignInLink,
	withoutControlCharacters,
} from "../src/terminal.js";

describe("withoutControlCharacters", () => {
	it("keeps letters of every script", () => {
		const text = "B\u00e4ckerei M\u00fcller, \u6771\u4eac, \u0645\u062e\u0628\u0632";

		expect(withoutControlCharacters(text)).toBe(text);
		expect(hasControlCharacters(text)).toBe(false);
	});

	it.each([
		{ name: "an escape sequence", text: "1.5.0\u001b[2J", clean: "1.5.0?[2J" },
		{ name: "a line break", text: "one\r\ntwo", clean: "one??two" },
		{ name: "a C1 control", text: "1.5.0\u009b31m", clean: "1.5.0?31m" },
		{ name: "a direction override", text: "\u202egpj.exe", clean: "?gpj.exe" },
		{ name: "a direction isolate", text: "a\u2066b\u2069", clean: "a?b?" },
		{ name: "a line separator", text: "one\u2028two", clean: "one?two" },
	])("replaces $name", ({ text, clean }) => {
		expect(withoutControlCharacters(text)).toBe(clean);
		expect(hasControlCharacters(text)).toBe(true);
	});
});

describe("printableJson", () => {
	const result = {
		title: "Update \u009b31m\u202egpj.exe\u2028\u007f",
		name: "B\u00e4ckerei, \u0645\u062e\u0628\u0632",
		steps: ["one\ntwo"],
	};

	it("prints no character that acts on a terminal", () => {
		const text = printableJson(result);

		expect(text.split("\n").some(hasControlCharacters)).toBe(false);
		expect(text).toContain("B\u00e4ckerei, \u0645\u062e\u0628\u0632");
	});

	it("reads back as the same result", () => {
		expect(JSON.parse(printableJson(result))).toEqual(result);
	});
});

describe("printsSignInLink", () => {
	it.each([
		{ name: "a terminal", isTTY: true, env: {}, expected: true },
		{ name: "a pipe", isTTY: false, env: {}, expected: false },
		{ name: "a CI job's pseudo-terminal", isTTY: true, env: { CI: "true" }, expected: false },
	])("is $expected for $name without the option", ({ isTTY, env, expected }) => {
		expect(printsSignInLink(undefined, { isTTY }, env)).toBe(expected);
	});

	it("follows the option wherever the output goes", () => {
		expect(printsSignInLink(true, { isTTY: true }, { CI: "true" })).toBe(true);
		expect(printsSignInLink(true, { isTTY: false }, {})).toBe(true);
		expect(printsSignInLink(false, { isTTY: true }, {})).toBe(false);
	});
});
