import { describe, expect, it } from "vitest";

import type { SecurityReviewResult } from "../.flue/lib/review-schema.js";
import type { ChangedLines } from "../.flue/lib/review-scope.js";
import {
	publishableSecurityReview,
	reportSecurityFindings,
	type SecurityFindingsReport,
} from "../.flue/lib/review-security.js";

type Finding = SecurityReviewResult["findings"][number];

const finding = (overrides: Partial<Finding>): Finding => ({
	path: "packages/core/src/a.ts",
	line: 10,
	side: "RIGHT",
	change: "introduced",
	level: "medium",
	confidence: "high",
	body: "**Defect**",
	...overrides,
});

const changed: ChangedLines = new Map([["changed.ts", new Set([5, 6])]]);

describe("publishableSecurityReview", () => {
	it("posts introduced findings and lows on changed lines, reports the rest at medium and above, and never publishes the summary", () => {
		const { review, report, withheld } = publishableSecurityReview(
			{
				summary: "The importer has an older prototype pollution flaw that this change exposes.",
				findings: [
					finding({ path: "new.ts", body: "**New defect**" }),
					finding({ path: "old.ts", change: "exposed", body: "**Older flaw**" }),
					finding({
						path: "check.ts",
						change: "reopened",
						level: "high",
						body: "**Removed check**",
					}),
					finding({
						path: "changed.ts",
						line: 6,
						change: "exposed",
						level: "low",
						body: "**Low here**",
					}),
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
		expect(review.findings.map((kept) => kept.path)).toEqual(["new.ts", "changed.ts"]);
		expect(report.map((kept) => kept.path)).toEqual(["old.ts", "check.ts"]);
		expect(withheld.map((kept) => kept.path)).toEqual(["elsewhere.ts"]);
		const published = JSON.stringify(review);
		expect(published).not.toContain("Older flaw");
		expect(published).not.toContain("Removed check");
		expect(published).not.toContain("Low elsewhere");
		expect(published).not.toContain("prototype pollution");
	});

	it("approves with no findings when every finding is kept back", () => {
		const { review } = publishableSecurityReview(
			{
				summary: "One exposed flaw.",
				findings: [finding({ change: "exposed", level: "critical" })],
			},
			changed,
		);
		expect(review).toEqual({
			verdict: "approve",
			summary: "The security review found no security defect in this change.",
			findings: [],
		});
	});

	it("requests changes for a critical finding, or a high one unless its confidence is low", () => {
		const verdict = (level: Finding["level"], confidence: Finding["confidence"]) =>
			publishableSecurityReview(
				{ summary: "", findings: [finding({ level, confidence })] },
				changed,
			).review.verdict;
		expect(verdict("critical", "low")).toBe("request_changes");
		expect(verdict("high", "medium")).toBe("request_changes");
		expect(verdict("high", "low")).toBe("comment");
		expect(verdict("medium", "high")).toBe("comment");
	});

	it("posts each published finding as needs_fixing with its anchor", () => {
		const { review } = publishableSecurityReview(
			{ summary: "", findings: [finding({ startLine: 4, line: 9, side: "LEFT" })] },
			changed,
		);
		expect(review.findings).toEqual([
			{
				path: "packages/core/src/a.ts",
				startLine: 4,
				line: 9,
				side: "LEFT",
				severity: "needs_fixing",
				body: "**Defect**",
			},
		]);
	});
});

describe("reportSecurityFindings", () => {
	const head = { headSha: "b".repeat(40), baseSha: "a".repeat(40) };
	const exposed = finding({ change: "exposed", startLine: 8, side: "LEFT" });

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
						path: "packages/core/src/a.ts",
						line: 10,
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
});
