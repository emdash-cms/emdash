import { consola } from "consola";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { output } from "../../../src/cli/output.js";

const ESC = "\u001b";

describe("CLI pretty output", () => {
	let isTTY: boolean | undefined;
	let lines: string[];

	beforeEach(() => {
		isTTY = process.stdout.isTTY;
		process.stdout.isTTY = true;
		lines = [];
		vi.spyOn(consola, "log").mockImplementation((...args: unknown[]) => {
			lines.push(args.map(String).join(" "));
		});
	});

	afterEach(() => {
		process.stdout.isTTY = isTTY as boolean;
		vi.restoreAllMocks();
	});

	it("shows control characters from response data as visible text", () => {
		output(
			{
				items: [
					{
						title: `Hello${ESC}[2J${ESC}[H`,
						[`key${ESC}[31m`]: "red",
						excerpt: "first\r\nfake status line",
					},
				],
				nextCursor: `abc${ESC}]0;title\u0007`,
			},
			{},
		);
		output(`plain${ESC}[1A\u009b`, {});

		const printed = lines.join("\n");
		expect(printed).not.toContain(ESC);
		expect(printed).not.toContain("\r");
		expect(printed).not.toContain("\u0007");
		expect(printed).not.toContain("\u009b");
		expect(lines).toContain("title: Hello\\x1b[2J\\x1b[H");
		expect(lines).toContain("key\\x1b[31m: red");
		expect(lines).toContain("excerpt: first\\r\\nfake status line");
		expect(lines).toContain("\nNext cursor: abc\\x1b]0;title\\x07");
		expect(lines).toContain("plain\\x1b[1A\\x9b");
	});
});
