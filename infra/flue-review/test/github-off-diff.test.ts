import { describe, expect, it } from "vitest";

import { foldOffDiffFindings } from "../.flue/lib/github.js";
import type { ReviewResult } from "../.flue/lib/review-schema.js";

type Finding = ReviewResult["findings"][number];

// Base lines 10-14 of a.ts become head lines 10-15; b.ts is a new 3-line file.
const DIFF = [
	"diff --git a/a.ts b/a.ts",
	"--- a/a.ts",
	"+++ b/a.ts",
	"@@ -10,5 +10,6 @@ function run() {",
	" keep",
	" keep",
	"-old",
	"+new",
	"+added",
	" keep",
	" keep",
	"diff --git a/b.ts b/b.ts",
	"new file mode 100644",
	"--- /dev/null",
	"+++ b/b.ts",
	"@@ -0,0 +1,3 @@",
	"+one",
	"+two",
	"+three",
	"",
].join("\n");

const finding = (overrides: Partial<Finding>): Finding => ({
	path: "a.ts",
	line: 11,
	side: "RIGHT",
	severity: "needs_fixing",
	body: "**Inside**",
	...overrides,
});

const review = (findings: Finding[]): ReviewResult => ({
	verdict: "request_changes",
	summary: "Summary.",
	findings,
});

describe("foldOffDiffFindings", () => {
	it("keeps findings inside a hunk inline, context lines included, and moves the rest to the body", () => {
		const { result, folded } = foldOffDiffFindings(
			review([
				finding({}),
				finding({ startLine: 14, line: 15, body: "**Hunk end**" }),
				finding({ path: "b.ts", line: 3, body: "**New file**" }),
				finding({ side: "LEFT", line: 12, body: "**Deleted line**" }),
				finding({ line: 200, body: "**Far away**" }),
				finding({ startLine: 14, line: 16, body: "**Runs past the hunk**" }),
				finding({ side: "LEFT", line: 15, body: "**Past the base hunk**" }),
				finding({ path: "untouched.ts", line: 1, body: "**Untouched file**" }),
			]),
			DIFF,
		);
		expect(result.findings.map((kept) => kept.body)).toEqual([
			"**Inside**",
			"**Hunk end**",
			"**New file**",
			"**Deleted line**",
		]);
		expect(folded).toBe(4);
		expect(result.verdict).toBe("request_changes");
		expect(result.summary.startsWith("Summary.\n\n---\n\n### Findings outside the diff\n\n")).toBe(
			true,
		);
		for (const body of ["Far away", "Runs past the hunk", "Past the base hunk", "Untouched file"]) {
			expect(result.summary).toContain(body);
		}
		expect(result.summary).toContain("`a.ts:14-16`");
	});

	it("leaves a review with every finding in the diff unchanged", () => {
		const original = review([finding({})]);
		expect(foldOffDiffFindings(original, DIFF)).toEqual({ result: original, folded: 0 });
	});
});
