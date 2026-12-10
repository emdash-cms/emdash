import { describe, expect, it } from "vitest";

import type { SecurityReviewResult } from "../.flue/lib/review-schema.js";
import { publishableSecurityReview } from "../.flue/lib/review-security.js";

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

describe("publishableSecurityReview", () => {
	it("withholds reopened and exposed findings and never publishes the reviewer's summary", () => {
		const { review, withheld } = publishableSecurityReview({
			summary: "The importer has an older prototype pollution flaw that this change exposes.",
			findings: [
				finding({ path: "new.ts", body: "**New defect**" }),
				finding({ path: "old.ts", change: "exposed", body: "**Older flaw**" }),
				finding({ path: "check.ts", change: "reopened", body: "**Removed check**" }),
			],
		});
		expect(review.findings.map((kept) => kept.path)).toEqual(["new.ts"]);
		expect(withheld.map((kept) => kept.path)).toEqual(["old.ts", "check.ts"]);
		const published = JSON.stringify(review);
		expect(published).not.toContain("Older flaw");
		expect(published).not.toContain("Removed check");
		expect(published).not.toContain("prototype pollution");
	});

	it("approves with no findings when every finding is withheld", () => {
		const { review } = publishableSecurityReview({
			summary: "One exposed flaw.",
			findings: [finding({ change: "exposed", level: "critical" })],
		});
		expect(review).toEqual({
			verdict: "approve",
			summary: "The security review found no security defect in this change.",
			findings: [],
		});
	});

	it("requests changes for a critical finding, or a high one unless its confidence is low", () => {
		const verdict = (level: Finding["level"], confidence: Finding["confidence"]) =>
			publishableSecurityReview({ summary: "", findings: [finding({ level, confidence })] }).review
				.verdict;
		expect(verdict("critical", "low")).toBe("request_changes");
		expect(verdict("high", "medium")).toBe("request_changes");
		expect(verdict("high", "low")).toBe("comment");
		expect(verdict("medium", "high")).toBe("comment");
	});

	it("posts each published finding as needs_fixing with its anchor", () => {
		const { review } = publishableSecurityReview({
			summary: "",
			findings: [finding({ startLine: 4, line: 9, side: "LEFT" })],
		});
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
