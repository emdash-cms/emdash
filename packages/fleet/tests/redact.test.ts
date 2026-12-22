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

	it("hides each line of a secret when a tool starts every line with its own text", () => {
		const redact = createRedactor(["ghp_FAKEfirstline1234\nREGISTRY_PASSWORD=FAKEpass5678  "]);
		const printed = [
			"npm error Bearer ghp_FAKEfirstline1234",
			"npm error REGISTRY_PASSWORD=FAKEpass5678 is not a legal HTTP header value",
		].join("\n");

		const redacted = redact(printed);

		expect(redacted).not.toContain("ghp_FAKEfirstline1234");
		expect(redacted).not.toContain("FAKEpass5678");
	});

	it.each([
		{ name: "CRLF", lineEnd: "\r\n" },
		{ name: "CR", lineEnd: "\r" },
	])("hides a secret of several lines once its $name line ends became LF", ({ lineEnd }) => {
		const redact = createRedactor([`FAKEtokenOne1234${lineEnd}FAKEtokenTwo5678`]);

		const redacted = redact("Bearer FAKEtokenOne1234\nFAKEtokenTwo5678 is invalid");

		expect(redacted).not.toContain("FAKEtokenOne1234");
		expect(redacted).not.toContain("FAKEtokenTwo5678");
	});

	it("hides a secret whole when a shorter secret it contains was added first", () => {
		const redact = createRedactor(["FAKEinner123456", "FAKEinner123456XYZouter789"]);

		expect(redact("token FAKEinner123456XYZouter789 refused")).toBe("token [redacted] refused");
	});

	it("hides a secret whole when it is added during the run after a shorter one it contains", () => {
		const redact = createRedactor(["FAKEinner123456"]);
		expect(redact("token FAKEinner123456 refused")).toBe("token [redacted] refused");

		redact.add("FAKEinner123456XYZouter789");

		expect(redact("token FAKEinner123456XYZouter789 refused")).toBe("token [redacted] refused");
	});

	it("leaves a word alone when only the secret's trimmed form is short", () => {
		const redact = createRedactor(["ab    "]);

		expect(redact("ab is short, ab     is not")).toBe("ab is short, [redacted] is not");
	});
});
