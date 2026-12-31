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

	it("hides a secret that is printed with a colour code inside it", () => {
		const redact = createRedactor(["generated-key-value"]);

		expect(redact("key generated\u001B[31m-key-value\u001B[39m refused")).toBe(
			"key [redacted] refused",
		);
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

	it("hides a secret that a tool's line wrap splits, and the same secret unwrapped", () => {
		const redact = createRedactor([
			"glpat-FAKE1234abcd#5678efgh-9012ijkl",
			"FAKEb64tok/en+with=pad==",
		]);
		const printed = [
			"Failed to resolve dependency tree: Failed to resolve dependency: Failed",
			"      to fetch metadata from http://fakeuser:glpat-FAKE1234abcd#5678efgh-",
			"      9012ijkl@127.0.0.1:9/fa4-madeup-dependency: builder error",
			"      Failed to fetch metadata from http://fakeuser:FAKEb64tok/",
			"      en+with=pad==@127.0.0.1:9/fa4-madeup-dependency",
			"Again glpat-FAKE1234abcd#5678efgh-9012ijkl",
		].join("\n");

		const redacted = redact(printed);

		expect(redacted).toContain("fakeuser:[redacted]@127.0.0.1:9/fa4-madeup-dependency: builder");
		expect(redacted).toContain("Again [redacted]");
		for (const piece of ["glpat-FAKE1234abcd", "9012ijkl", "FAKEb64tok", "en+with=pad"]) {
			expect(redacted).not.toContain(piece);
		}
	});

	it("hides a secret whose space a line wrap took", () => {
		const redact = createRedactor(["FAKE pass phrase 99"]);

		expect(redact("password FAKE pass\n      phrase 99 refused")).toBe(
			"password [redacted] refused",
		);
		expect(redact("password FAKE pass \n      phrase 99 refused")).toBe(
			"password [redacted] refused",
		);
	});

	it("keeps the line break beside a secret that starts or ends with spaces", () => {
		const redact = createRedactor(["  FAKElead12345", "FAKEtrail12345  "]);

		expect(redact("first\n  FAKElead12345 rest")).toBe("first\n[redacted] rest");
		expect(redact("FAKEtrail12345\n      next")).toBe("[redacted]\n      next");
	});

	it("stays fast on a secret of many lines that the text holds only in part", () => {
		const lines = Array.from({ length: 28 }, (_, index) => `FAKEkeyline${index}`);
		const redact = createRedactor([lines.join("\n")]);
		const printed = `${lines.slice(0, -1).join("\n")}\nFAKEkeyline2X`;

		const started = performance.now();
		const redacted = redact(printed);

		expect(performance.now() - started).toBeLessThan(500);
		expect(redacted).not.toContain("FAKEkeyline");
	});

	it("stays fast on a secret of many spaces that the text breaks after each one", () => {
		const words = Array.from({ length: 30 }, (_, index) => `w${index}`);
		const redact = createRedactor([`${words.join(" ")} END`]);
		const printed = `${words.join(" \n")} \nENX`;

		const started = performance.now();
		redact(printed);

		expect(performance.now() - started).toBeLessThan(500);
	});

	it("leaves a word alone when only the secret's trimmed form is short", () => {
		const redact = createRedactor(["ab    "]);

		expect(redact("ab is short, ab     is not")).toBe("ab is short, [redacted] is not");
	});
});
