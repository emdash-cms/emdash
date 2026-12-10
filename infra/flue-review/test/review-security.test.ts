import { describe, expect, it } from "vitest";

import type { SecurityReviewResult } from "../.flue/lib/review-schema.js";
import { changedLines, deletedLines } from "../.flue/lib/review-scope.js";
import {
	type ChangedSides,
	publishableSecurityReview,
	reportSecurityFindings,
	type SecurityFindingsReport,
} from "../.flue/lib/review-security.js";

type Finding = SecurityReviewResult["findings"][number];

// Base lines 4-6 of changed.ts become head lines 4-5: line 5 is deleted and line 5 of the head is added.
const DIFF = [
	"diff --git a/changed.ts b/changed.ts",
	"--- a/changed.ts",
	"+++ b/changed.ts",
	"@@ -4,3 +4,3 @@",
	" keep",
	"-if (!allowed) throw new Error();",
	"+run();",
	" keep",
	"",
].join("\n");

const changed: ChangedSides = { right: changedLines(DIFF), left: deletedLines(DIFF) };

const finding = (overrides: Partial<Finding>): Finding => ({
	path: "changed.ts",
	line: 5,
	side: "RIGHT",
	change: "introduced",
	existing: false,
	level: "medium",
	confidence: "high",
	body: "**Defect**",
	...overrides,
});

describe("deletedLines", () => {
	it("numbers deleted lines in the base version", () => {
		expect(deletedLines(DIFF)).toEqual(new Map([["changed.ts", new Set([5])]]));
	});
});

describe("publishableSecurityReview", () => {
	const sort = (findings: Finding[]) =>
		publishableSecurityReview({ summary: "", findings }, changed);

	it("posts introduced findings and lows on changed lines, reports the rest at medium and above, and never publishes the summary", () => {
		const { review, report, withheld } = publishableSecurityReview(
			{
				summary: "The importer has an older prototype pollution flaw that this change exposes.",
				findings: [
					finding({ body: "**New defect**" }),
					finding({ change: "exposed", body: "**Older flaw**" }),
					finding({
						path: "check.ts",
						change: "reopened",
						level: "high",
						body: "**Removed check**",
					}),
					finding({ change: "exposed", level: "low", body: "**Low here**" }),
					finding({
						path: "elsewhere.ts",
						change: "reopened",
						level: "low",
						body: "**Low elsewhere**",
					}),
				],
			},
			changed,
		);
		expect(review.findings.map((kept) => kept.body)).toEqual(["**New defect**", "**Low here**"]);
		expect(report.map((kept) => kept.body)).toEqual(["**Older flaw**", "**Removed check**"]);
		expect(withheld.map((kept) => kept.body)).toEqual(["**Low elsewhere**"]);
		const published = JSON.stringify(review);
		expect(published).not.toContain("Older flaw");
		expect(published).not.toContain("Removed check");
		expect(published).not.toContain("Low elsewhere");
		expect(published).not.toContain("prototype pollution");
	});

	it("keeps back a LEFT anchor on a base line the change didn't delete, even in a changed file", () => {
		const { review, withheld } = sort([
			finding({ side: "LEFT", line: 5, change: "exposed", level: "low", body: "**Deleted line**" }),
			finding({
				side: "LEFT",
				line: 200,
				change: "exposed",
				level: "low",
				body: "**Unchanged line**",
			}),
		]);
		expect(review.findings.map((kept) => kept.body)).toEqual(["**Deleted line**"]);
		expect(withheld.map((kept) => kept.body)).toEqual(["**Unchanged line**"]);
	});

	it("treats an introduced finding outside the change like an older weakness", () => {
		const { review, report, withheld } = sort([
			finding({ line: 40, body: "**Medium elsewhere**" }),
			finding({ line: 40, level: "low", body: "**Low elsewhere**" }),
		]);
		expect(review.findings).toEqual([]);
		expect(report.map((kept) => kept.body)).toEqual(["**Medium elsewhere**"]);
		expect(withheld.map((kept) => kept.body)).toEqual(["**Low elsewhere**"]);
	});

	it("keeps back an introduced finding the reviewer says is exploitable at the base", () => {
		const { review, report } = sort([
			finding({ existing: true, level: "critical", body: "**Moved flaw**" }),
		]);
		expect(review.findings).toEqual([]);
		expect(report.map((kept) => kept.body)).toEqual(["**Moved flaw**"]);
	});

	it("approves with no findings when every finding is kept back", () => {
		expect(sort([finding({ change: "exposed", level: "critical" })]).review).toEqual({
			verdict: "approve",
			summary: "The security review found no security defect in this change.",
			findings: [],
		});
	});

	it("requests changes for any new finding, and only comments on an older low one", () => {
		const verdict = (overrides: Partial<Finding>) => sort([finding(overrides)]).review.verdict;
		expect(verdict({ level: "low", confidence: "low" })).toBe("request_changes");
		expect(verdict({ level: "medium", confidence: "medium" })).toBe("request_changes");
		expect(verdict({ change: "exposed", level: "low" })).toBe("comment");
		expect(verdict({ existing: true, level: "low" })).toBe("comment");
	});

	it("posts each published finding as needs_fixing with its anchor", () => {
		expect(sort([finding({ startLine: 4, line: 5, side: "LEFT" })]).review.findings).toEqual([
			{
				path: "changed.ts",
				startLine: 4,
				line: 5,
				side: "LEFT",
				severity: "needs_fixing",
				body: "**Defect**",
			},
		]);
	});
});

describe("reportSecurityFindings", () => {
	const head = { headSha: "b".repeat(40), baseSha: "a".repeat(40) };
	const exposed = finding({ change: "exposed", startLine: 4, side: "LEFT" });

	it("sends each finding's anchor, labels and body to emdash-red", async () => {
		const sent: SecurityFindingsReport[] = [];
		const service = {
			report: async (input: SecurityFindingsReport) => {
				sent.push(input);
				return { added: ["P-0123456789ab"] };
			},
		};
		expect(
			await reportSecurityFindings(service, false, { prNumber: 12 }, head, "cyber/gpt-6.2-sol", [
				exposed,
			]),
		).toBe("sent, 1 new");
		expect(sent).toEqual([
			{
				prNumber: 12,
				...head,
				model: "cyber/gpt-6.2-sol",
				findings: [
					{
						path: "changed.ts",
						line: 5,
						change: "exposed",
						level: "medium",
						confidence: "high",
						body: "**Defect**",
					},
				],
			},
		]);
	});

	it("sends nothing in the evaluation, without the binding, or with nothing to report", async () => {
		let calls = 0;
		const service = {
			report: async () => {
				calls++;
				return { added: [] };
			},
		};
		expect(await reportSecurityFindings(service, false, { prNumber: 1 }, head, "m", [])).toBe(
			"none",
		);
		expect(await reportSecurityFindings(service, true, { prNumber: 1 }, head, "m", [exposed])).toBe(
			"skipped in evaluation",
		);
		expect(
			await reportSecurityFindings(undefined, false, { prNumber: 1 }, head, "m", [exposed]),
		).toBe("no SECURITY_FINDINGS binding");
		expect(calls).toBe(0);
	});

	it("says why a report failed instead of failing the review", async () => {
		const service = {
			report: async () => {
				throw new Error("malformed pull request findings report");
			},
		};
		expect(
			await reportSecurityFindings(service, false, { prNumber: 1 }, head, "m", [exposed]),
		).toBe("failed: malformed pull request findings report");
	});

	it("gives up on a report that never answers", async () => {
		const service = { report: () => new Promise<{ added: string[] }>(() => {}) };
		expect(
			await reportSecurityFindings(service, false, { prNumber: 1 }, head, "m", [exposed], 20),
		).toBe("failed: no answer within 20ms");
	});
});
