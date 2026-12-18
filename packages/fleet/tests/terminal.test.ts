import { describe, expect, it } from "vitest";

import { hasControlCharacters, withoutControlCharacters } from "../src/terminal.js";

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
