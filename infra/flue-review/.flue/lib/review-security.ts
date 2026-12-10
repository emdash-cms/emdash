// The security reviewer's result, sorted into what may be posted publicly and
// what may not.
//
// A finding the change `reopened` or `exposed` describes a weakness already in
// the code, so posting it on a public pull request could disclose it, and so
// could a finding labelled `introduced` that the reviewer says can already be
// exploited at the base, or that points at code the change didn't touch. Only
// findings on lines the change adds, modifies or deletes are posted: every new
// one, which requests changes, and a low-rated older one. The rest go to
// emdash-red for private triage when rated medium or higher, and otherwise only
// to the logs, with the reviewer's own summary, which may describe any of them.

import type { ReviewResult, SecurityReviewResult } from "./review-schema.js";
import type { ChangedLines } from "./review-scope.js";

type SecurityFinding = SecurityReviewResult["findings"][number];

/** The pull request's changed lines: RIGHT anchors number the head, LEFT anchors the base. */
export interface ChangedSides {
	readonly right: ChangedLines;
	readonly left: ChangedLines;
}

export interface PublishableSecurityReview {
	readonly review: ReviewResult;
	/** For emdash-red: not publishable, rated medium or higher. */
	readonly report: readonly SecurityFinding[];
	/** For the logs only: not publishable, rated low. */
	readonly withheld: readonly SecurityFinding[];
}

function isNew(finding: SecurityFinding): boolean {
	return finding.change === "introduced" && !finding.existing;
}

function verdict(findings: readonly SecurityFinding[]): ReviewResult["verdict"] {
	return findings.some(isNew) ? "request_changes" : findings.length > 0 ? "comment" : "approve";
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

function onChangedLine(finding: SecurityFinding, changed: ChangedSides): boolean {
	const lines = (finding.side === "LEFT" ? changed.left : changed.right).get(finding.path);
	if (!lines) return false;
	for (let line = finding.startLine ?? finding.line; line <= finding.line; line++) {
		if (lines.has(line)) return true;
	}
	return false;
}

function publishable(finding: SecurityFinding, changed: ChangedSides): boolean {
	return (isNew(finding) || finding.level === "low") && onChangedLine(finding, changed);
}

export function publishableSecurityReview(
	result: SecurityReviewResult,
	changed: ChangedSides,
): PublishableSecurityReview {
	const published: SecurityFinding[] = [];
	const report: SecurityFinding[] = [];
	const withheld: SecurityFinding[] = [];
	for (const finding of result.findings) {
		if (publishable(finding, changed)) published.push(finding);
		else if (finding.level !== "low") report.push(finding);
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
			findings: findings.map(({ path, line, change, level, confidence, body }) => ({
				path,
				line,
				change,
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
				`change \`${finding.change}\`, ${finding.existing ? "exploitable at base" : "new"}, severity \`${finding.level}\`, confidence \`${finding.confidence}\`\n\n${finding.body}`,
			),
		),
	};
}
