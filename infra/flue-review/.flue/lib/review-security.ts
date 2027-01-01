// The security reviewer's result, sorted into what may be posted publicly and
// what may not.
//
// The reviewer says of each finding whether the weakness can already be
// exploited at the pull request's base. One that can't exists only in the pull
// request, so it is posted and requests changes. One that can is in released
// code, so posting it could disclose it: it goes to emdash-red for private
// triage, written about the base. The reviewer's own summary may describe any
// finding, so it goes only to the logs.

import type { ReviewResult, SecurityReviewResult } from "./review-schema.js";

type SecurityFinding = SecurityReviewResult["findings"][number];

export interface PublishableSecurityReview {
	readonly review: ReviewResult;
	/** For emdash-red: exploitable at the base. */
	readonly report: readonly SecurityFinding[];
}

function verdict(findings: readonly SecurityFinding[]): ReviewResult["verdict"] {
	return findings.length > 0 ? "request_changes" : "approve";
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
	const published = result.findings.filter((finding) => !finding.exploitableAtBase);
	return {
		review: {
			verdict: verdict(published),
			summary:
				published.length === 0
					? "The security review found no security defect in this change."
					: `The security review found ${published.length} security defect${published.length === 1 ? "" : "s"} in this change.`,
			findings: published.map((finding) => asReviewFinding(finding, finding.body)),
		},
		report: result.findings.filter((finding) => finding.exploitableAtBase),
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
		"path" | "line" | "level" | "confidence" | "body"
	>[];
}

const REPORT_TIMEOUT_MS = 15_000;

/**
 * Sends the findings for emdash-red to triage, and says what happened, for the
 * logs. Never throws, and gives up after `timeoutMs`: the panel waits on the
 * security reviewer, so a failed or stalled report must not hold up or fail the
 * review, and the logs keep every finding regardless.
 */
export async function reportSecurityFindings(
	service: SecurityFindingsService | undefined,
	evaluation: boolean,
	payload: { readonly prNumber: number },
	revision: { readonly headSha: string; readonly baseSha: string },
	model: string,
	findings: readonly SecurityFinding[],
	timeoutMs = REPORT_TIMEOUT_MS,
): Promise<string> {
	if (findings.length === 0) return "none";
	if (evaluation) return "skipped in evaluation";
	if (!service) return "no SECURITY_FINDINGS binding";
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<string>((resolve) => {
		timer = setTimeout(resolve, timeoutMs, `failed: no answer within ${timeoutMs}ms`);
	});
	const sent = service
		.report({
			prNumber: payload.prNumber,
			headSha: revision.headSha,
			baseSha: revision.baseSha,
			model,
			findings: findings.map(({ path, line, level, confidence, body }) => ({
				path,
				line,
				level,
				confidence,
				body,
			})),
		})
		.then(
			({ added }) => `sent, ${added.length} new`,
			(error: unknown) => `failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	try {
		return await Promise.race([sent, timeout]);
	} finally {
		clearTimeout(timer);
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
				`${finding.exploitableAtBase ? "exploitable at base" : "new"}, severity \`${finding.level}\`, confidence \`${finding.confidence}\`\n\n${finding.body}`,
			),
		),
	};
}
