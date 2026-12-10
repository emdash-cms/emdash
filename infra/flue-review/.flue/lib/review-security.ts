// The security reviewer's result, reduced to what may be posted publicly.
//
// A finding the change `reopened` or `exposed` describes a weakness already in
// the code, so posting it on a public pull request would disclose it. Only
// `introduced` findings are published; the rest, and the reviewer's own
// summary, which may describe them, go to the logs for the maintainers.

import type { ReviewResult, SecurityReviewResult } from "./review-schema.js";

type SecurityFinding = SecurityReviewResult["findings"][number];

export interface PublishableSecurityReview {
	readonly review: ReviewResult;
	readonly withheld: readonly SecurityFinding[];
}

function blocks(finding: SecurityFinding): boolean {
	return finding.level === "critical" || (finding.level === "high" && finding.confidence !== "low");
}

export function publishableSecurityReview(result: SecurityReviewResult): PublishableSecurityReview {
	const published = result.findings.filter((finding) => finding.change === "introduced");
	const withheld = result.findings.filter((finding) => finding.change !== "introduced");
	const findings: ReviewResult["findings"] = published.map(
		({ path, line, startLine, side, body }) => ({
			path,
			line,
			...(startLine === undefined ? {} : { startLine }),
			side,
			severity: "needs_fixing",
			body,
		}),
	);
	return {
		review: {
			verdict: published.some(blocks)
				? "request_changes"
				: published.length > 0
					? "comment"
					: "approve",
			summary:
				published.length === 0
					? "The security review found no security defect in this change."
					: `The security review found ${published.length} security defect${published.length === 1 ? "" : "s"} in this change.`,
			findings,
		},
		withheld,
	};
}
