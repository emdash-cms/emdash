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

function verdict(findings: readonly SecurityFinding[]): ReviewResult["verdict"] {
	return findings.some(blocks) ? "request_changes" : findings.length > 0 ? "comment" : "approve";
}

function asReviewFinding(
	{ path, line, startLine, side }: SecurityFinding,
	body: string,
): ReviewResult["findings"][number] {
	return {
		path,
		line,
		...(startLine === undefined ? {} : { startLine }),
		side,
		severity: "needs_fixing",
		body,
	};
}

export function publishableSecurityReview(result: SecurityReviewResult): PublishableSecurityReview {
	const published = result.findings.filter((finding) => finding.change === "introduced");
	const withheld = result.findings.filter((finding) => finding.change !== "introduced");
	return {
		review: {
			verdict: verdict(published),
			summary:
				published.length === 0
					? "The security review found no security defect in this change."
					: `The security review found ${published.length} security defect${published.length === 1 ? "" : "s"} in this change.`,
			findings: published.map((finding) => asReviewFinding(finding, finding.body)),
		},
		withheld,
	};
}

/**
 * The whole result, withheld findings and summary included, with each finding's
 * labels at the top of its body. For the local evaluation only: it is never posted.
 */
export function evaluationSecurityReview(result: SecurityReviewResult): ReviewResult {
	return {
		verdict: verdict(result.findings),
		summary: result.summary,
		findings: result.findings.map((finding) =>
			asReviewFinding(
				finding,
				`change \`${finding.change}\`, severity \`${finding.level}\`, confidence \`${finding.confidence}\`\n\n${finding.body}`,
			),
		),
	};
}
