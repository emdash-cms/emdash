import { describe, expect, it } from "vitest";

import { createRedactor } from "../src/redact.js";

/** A made-up token as a two-line CI secret or a misquoted env file would give it. */
const TWO_LINE_TOKEN = "abc123SECRET\nline2part  ";

describe("createRedactor", () => {
	it("hides a secret that is printed without the whitespace at its ends", () => {
		let quoted = "";
		try {
			new Headers().append("authorization", `Bearer ${TWO_LINE_TOKEN}`);
		} catch (error) {
			quoted = (error as Error).message;
		}
		expect(quoted).toContain("abc123SECRET\nline2part");
		const redact = createRedactor([TWO_LINE_TOKEN]);

		const redacted = redact(quoted);

		expect(redacted).toContain("[redacted]");
		expect(redacted).not.toContain("abc123SECRET");
		expect(redacted).not.toContain("line2part");
	});

	it("hides the trimmed form of a secret added during the run", () => {
		const redact = createRedactor();
		redact.add("  generated-key-value\n");

		expect(redact("key generated-key-value")).toBe("key [redacted]");
	});

	it("leaves a word alone when only the secret's trimmed form is short", () => {
		const redact = createRedactor(["ab    "]);

		expect(redact("ab is short, ab     is not")).toBe("ab is short, [redacted] is not");
	});
});
