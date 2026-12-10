// The security reviewer's result, sorted into what may be posted publicly and
// what may not.
//
// A finding the change `reopened` or `exposed` describes a weakness already in
// the code, so posting it on a public pull request could disclose it. Every
// `introduced` finding is posted, and so is a low-rated reopened or exposed one
// on lines the change touches. A reopened or exposed finding rated medium or
// higher goes to emdash-red for private triage. A low one elsewhere goes only
// to the logs, with the reviewer's own summary, which may describe any of them.

import type { ReviewResult, SecurityReviewResult } from "./review-schema.js";
import { type ChangedLines, touchesChange } from "./review-scope.js";

type SecurityFinding = SecurityReviewResult["findings"][number];

export interface PublishableSecurityReview {
	readonly review: ReviewResult;
	/** For emdash-red: reopened or exposed, rated medium or higher. */
	readonly report: readonly SecurityFinding[];
	/** For the logs only: reopened or exposed, rated low, outside the change. */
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

export function publishableSecurityReview(
	result: SecurityReviewResult,
	changed: ChangedLines,
): PublishableSecurityReview {
	const published: SecurityFinding[] = [];
	const report: SecurityFinding[] = [];
	const withheld: SecurityFinding[] = [];
	for (const finding of result.findings) {
		if (finding.change === "introduced") published.push(finding);
		else if (finding.level !== "low") report.push(finding);
		else if (touchesChange(finding, changed)) published.push(finding);
		else withheld.push(finding);
	}
	return {
		review: {
			verdict: verdict(published),
			summary:
				published.length === 0
					? "The security review found no security defect in this change."
					: `The security review found ${published.length} security defect${published.length === 1 ? "" : "s"} in this change.`,
			findings: published.map((finding) => asReviewFinding(finding, finding.body)),
		},
		report,
		withheld,
	};
}

/** emdash-red's `PullRequestFindingsEntrypoint`, bound as `SECURITY_FINDINGS`. */
export interface SecurityFindingsService {
	report(input: SecurityFindingsReport): Promise<{ added: string[] }>;
}

/** The `SECURITY_FINDINGS` binding, typed as the entrypoint it names. */
export function securityFindingsService(
	binding: Service | undefined,
): SecurityFindingsService | undefined {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- wrangler types can't see an entrypoint in another repository
	return binding as unknown as SecurityFindingsService | undefined;
}

export interface SecurityFindingsReport {
	readonly prNumber: number;
	readonly headSha: string;
	readonly baseSha: string;
	readonly model: string;
	readonly findings: readonly Pick<
		SecurityFinding,
		"path" | "line" | "change" | "level" | "confidence" | "body"
	>[];
}

/**
 * Sends the findings for emdash-red to triage, and says what happened, for the
 * logs. Never throws: a failed report must not fail the review, and the logs
 * keep every finding regardless.
 */
export async function reportSecurityFindings(
	service: SecurityFindingsService | undefined,
	evaluation: boolean,
	payload: { readonly prNumber: number },
	revision: { readonly headSha: string; readonly baseSha: string },
	model: string,
	findings: readonly SecurityFinding[],
): Promise<string> {
	if (findings.length === 0) return "none";
	if (evaluation) return "skipped in evaluation";
	if (!service) return "no SECURITY_FINDINGS binding";
	try {
		const { added } = await service.report({
			prNumber: payload.prNumber,
			headSha: revision.headSha,
			baseSha: revision.baseSha,
			model,
			findings: findings.map(({ path, line, change, level, confidence, body }) => ({
				path,
				line,
				change,
				level,
				confidence,
				body,
			})),
		});
		return `sent, ${added.length} new`;
	} catch (error) {
		return `failed: ${error instanceof Error ? error.message : String(error)}`;
	}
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
