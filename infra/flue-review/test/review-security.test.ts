import { describe, expect, it } from "vitest";

import type { SecurityReviewResult } from "../.flue/lib/review-schema.js";
import {
	publishableSecurityReview,
	reportSecurityFindings,
	type SecurityFindingsReport,
} from "../.flue/lib/review-security.js";

type Finding = SecurityReviewResult["findings"][number];

const finding = (overrides: Partial<Finding>): Finding => ({
	path: "changed.ts",
	line: 5,
	side: "RIGHT",
	exploitableAtBase: false,
	level: "medium",
	confidence: "high",
	body: "**Defect**",
	...overrides,
});

describe("publishableSecurityReview", () => {
	const sort = (findings: Finding[]) => publishableSecurityReview({ summary: "", findings });

	it("posts findings the change creates, reports the rest whatever their rating, and never publishes the summary", () => {
		const { review, report } = publishableSecurityReview({
			summary: "The importer has an older prototype pollution flaw that this change exposes.",
			findings: [
				finding({ body: "**New defect**" }),
				finding({ level: "low", path: "elsewhere.ts", line: 400, body: "**New low elsewhere**" }),
				finding({ exploitableAtBase: true, level: "high", body: "**Older flaw**" }),
				finding({ exploitableAtBase: true, level: "low", body: "**Older low**" }),
			],
		});
		expect(review.findings.map((kept) => kept.body)).toEqual([
			"**New defect**",
			"**New low elsewhere**",
		]);
		expect(report.map((kept) => kept.body)).toEqual(["**Older flaw**", "**Older low**"]);
		const published = JSON.stringify(review);
		expect(published).not.toContain("Older");
		expect(published).not.toContain("prototype pollution");
	});

	it("approves with no findings when every finding is exploitable at the base", () => {
		expect(sort([finding({ exploitableAtBase: true, level: "critical" })]).review).toEqual({
			verdict: "approve",
			summary: "The security review found no security defect in this change.",
			findings: [],
		});
	});

	it("requests changes for any posted finding, whatever its rating", () => {
		expect(sort([finding({ level: "low", confidence: "low" })]).review.verdict).toBe(
			"request_changes",
		);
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
	const atBase = finding({ exploitableAtBase: true, startLine: 4, side: "LEFT" });

	it("sends each finding's anchor, rating and body to emdash-red", async () => {
		const sent: SecurityFindingsReport[] = [];
		const service = {
			report: async (input: SecurityFindingsReport) => {
				sent.push(input);
				return { added: ["P-0123456789ab"] };
			},
		};
		expect(
			await reportSecurityFindings(service, false, { prNumber: 12 }, head, "cyber/gpt-6.2-sol", [
				atBase,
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
		expect(await reportSecurityFindings(service, true, { prNumber: 1 }, head, "m", [atBase])).toBe(
			"skipped in evaluation",
		);
		expect(
			await reportSecurityFindings(undefined, false, { prNumber: 1 }, head, "m", [atBase]),
		).toBe("no SECURITY_FINDINGS binding");
		expect(calls).toBe(0);
	});

	it("says why a report failed instead of failing the review", async () => {
		const service = {
			report: async () => {
				throw new Error("malformed pull request findings report");
			},
		};
		expect(await reportSecurityFindings(service, false, { prNumber: 1 }, head, "m", [atBase])).toBe(
			"failed: malformed pull request findings report",
		);
	});

	it("gives up on a report that never answers", async () => {
		const service = { report: () => new Promise<{ added: string[] }>(() => {}) };
		expect(
			await reportSecurityFindings(service, false, { prNumber: 1 }, head, "m", [atBase], 20),
		).toBe("failed: no answer within 20ms");
	});
});
