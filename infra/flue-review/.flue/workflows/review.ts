// Review workflow (Cloudflare target) -- cf-shell (Cloudflare Shell) variant.
//
// Reviews one pull request and returns structured findings plus a verdict. No
// firecracker container: the PR is hydrated into a durable cf-shell Workspace
// (DO SQLite + R2 for large files) from the GitHub tarball of the PR head, and
// the agent inspects it with a
// Worker-Loader-backed `code` tool. It does NOT post to GitHub: the workflow's
// trusted Action code posts with a write-scoped installation token, so no
// secret is ever reachable by the model.
//
// @flue 1.0 workflow model: the agent (execution policy + sandbox) is defined
// with `defineAgent`, and the finite behavior is an inline Action bound with
// `defineWorkflow`. The Action's `run` receives `{ harness, log, input }` --
// deliberately NOT platform bindings -- so env-scoped work (repo hydration,
// GitHub auth) reads the bindings back through `getCloudflareContext()`. The
// Workspace is keyed by the Durable Object identity so the sandbox built in the
// agent initializer and the clone performed in the Action target the exact same
// DO SQLite + R2 namespace.

import {
	defineAgent,
	defineWorkflow,
	type ActionContext,
	type WorkflowRouteHandler,
	type WorkflowRunsHandler,
} from "@flue/runtime";
import { getCloudflareContext, getDurableObjectIdentity } from "@flue/runtime/cloudflare";
import { env as workerEnv } from "cloudflare:workers";
import * as v from "valibot";

import { elideLargeDiffSections } from "../lib/diff-budget.js";
import {
	readAppCreds,
	githubRateLimitGate,
	fetchRepositoryTarball,
	fetchRepositoryFiles,
	fetchUnifiedDiff,
	foldOffDiffFindings,
	fetchPullRequestRevision,
	classifyPullRequestHeadMove,
	fetchAcceptedDesign,
	fetchFollowUpDiff,
	fetchLinkedIssues,
	fetchPriorReview,
	postReview,
	addEyesReaction,
	removeReaction,
	updateReviewCheck,
	POST_MODEL_PERMIT_WAIT_MS,
	type AcceptedDesign,
	type FollowUpDiff,
	type GitHubToken,
} from "../lib/github.js";
import { followUpHead } from "../lib/rereview.js";
import { REVIEW_COMPACTION } from "../lib/review-compaction.js";
import {
	omitReviewArtifacts,
	REVIEW_POLICY_DIR,
	REVIEW_POLICY_PATHS,
	writeReviewPolicy,
} from "../lib/review-context.js";
import { formatReviewFailureSummary } from "../lib/review-failure.js";
import { reviewUntilCurrentHead, type PullRequestRevision } from "../lib/review-head.js";
import { linkedIssueSections, type LinkedIssue } from "../lib/review-linked-issues.js";
import { completeWithGateway, reviewPlan } from "../lib/review-model.js";
import { MODEL_REVIEW_STAGE_LIMIT_MS, runReviewPanel } from "../lib/review-panel.js";
import {
	reviewResultSchema,
	securityReviewResultSchema,
	type ReviewResult,
} from "../lib/review-schema.js";
import {
	changedLines,
	followUpMaxLines,
	followUpScope,
	maxSuggestions,
	type ChangedLines,
} from "../lib/review-scope.js";
import {
	evaluationSecurityReview,
	publishableSecurityReview,
	reportSecurityFindings,
	securityFindingsService,
} from "../lib/review-security.js";
import {
	getReviewWatchdog,
	withStageHeartbeats,
	type ReviewStage,
	type ReviewTerminal,
} from "../lib/review-watchdog.js";
import { untarInto } from "../lib/untar.js";
import { getDefaultWorkspace, getShellSandbox } from "../sandboxes/cloudflare-shell.js";
import review from "../skills/review/SKILL.md" with { type: "skill" };
import securityReview from "../skills/security-review/SKILL.md" with { type: "skill" };

const reviewPayloadSchema = v.object({
	prNumber: v.number(),
	prTitle: v.string(),
	prBody: v.string(),
	authorLogin: v.optional(v.string()),
	headRef: v.string(),
	// Optional only so persisted pre-observability runs remain readable; run() fails closed without them.
	headSha: v.optional(v.string()),
	baseRef: v.string(),
	baseSha: v.optional(v.string()),
	owner: v.string(),
	repo: v.string(),
	attemptId: v.optional(v.string()),
	expectedRunId: v.optional(v.string()),
	deliveryId: v.optional(v.string()),
	checkRunId: v.optional(v.number()),
	// Set by the re-review scheduler: review only what changed since priorHeadSha.
	reviewMode: v.optional(v.picklist(["full", "scoped"])),
	priorHeadSha: v.optional(v.string()),
	// Set only by the local evaluation runner, which has no token to fetch them.
	linkedIssues: v.optional(
		v.array(v.object({ number: v.number(), title: v.string(), body: v.string() })),
	),
	priorReview: v.optional(v.string()),
	interHeadDiff: v.optional(v.string()),
});

async function coordinatedToken(env: Env, consumer: string): Promise<GitHubToken> {
	const gate = githubRateLimitGate(env);
	const token = await gate.getInstallationToken();
	return { token, gate, consumer };
}

type ReviewPayload = v.InferOutput<typeof reviewPayloadSchema>;

const REPO_DIR = "/repo";
const DIFF_PATH = `${REPO_DIR}/.flue-pr.diff`;
const FOLLOW_UP_DIFF_PATH = `${REPO_DIR}/.flue-follow-up.diff`;
const HYDRATED = `${REPO_DIR}/.flue-hydrated`;

const NAME = /^[A-Za-z0-9._-]+$/;
const REF = /^[A-Za-z0-9._][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._][A-Za-z0-9._-]*)*$/;
const SHA = /^[0-9a-f]{40}$/i;

function assertSafe(payload: ReviewPayload): void {
	if (!Number.isInteger(payload.prNumber) || payload.prNumber <= 0) {
		throw new Error("payload.prNumber must be a positive integer");
	}
	if (!payload.prTitle) throw new Error("payload.prTitle is required");
	for (const [key, value] of [
		["owner", payload.owner],
		["repo", payload.repo],
	] as const) {
		if (!value || !NAME.test(value)) throw new Error(`payload.${key} missing or unsafe`);
	}
	for (const [key, value] of [
		["baseRef", payload.baseRef],
		["headRef", payload.headRef],
	] as const) {
		if (!value || !REF.test(value) || value.includes("..")) {
			throw new Error(`payload.${key} missing or not a safe git ref`);
		}
	}
	for (const [key, value] of [
		["baseSha", payload.baseSha],
		["headSha", payload.headSha],
		["priorHeadSha", payload.priorHeadSha],
	] as const) {
		if (value !== undefined && !SHA.test(value))
			throw new Error(`payload.${key} is not a full SHA`);
	}
}

// Stable per-run Workspace name shared by the agent initializer (sandbox) and
// the Action (clone). Both run inside the same workflow-run Durable Object and
// therefore share one DO SqlStorage regardless of this name -- SQLite isolation
// comes from the per-run DO, not the name. The name only keys the R2 large-file
// spill prefix (r2://<name>/...) and observability, so the two call sites must
// derive it identically, otherwise the sandbox and the clone would look for
// spilled git objects under different prefixes. The DO id is a run-unique,
// retry-stable key (same runId -> same DO).
function workspaceName(): string {
	return `review-${getDurableObjectIdentity().id}`;
}

function workflowRunId(): string {
	return getDurableObjectIdentity().name;
}

// The agent: execution policy (model, reasoning effort) plus the cf-shell
// sandbox built from the platform bindings. Repo hydration cannot live here --
// the initializer has no access to the PR payload -- so it moves into the
// Action's `run` below, which shares this sandbox via the same Workspace name.
const reviewAgent = defineAgent<Env>(({ env }) => {
	const workspace = getDefaultWorkspace(env.REVIEW_WORKSPACE, workspaceName());
	return {
		model: reviewPlan(env).reviewers[0],
		compaction: REVIEW_COMPACTION,
		sandbox: getShellSandbox({ workspace, loader: env.LOADER }),
		// Flue reads AGENTS.md and .agents/skills from the working directory into
		// the system prompt, so it must not be the PR checkout.
		cwd: REVIEW_POLICY_DIR,
		instructions: [
			"You are EmDash's automated pull request reviewer.",
			"You investigate one PR in depth and return structured, line-anchored findings plus an overall verdict.",
			"You inspect the checked-out repo with the `code` tool (JavaScript over `state.*`); there is no shell.",
			"You are read-only: no posting. The orchestrator posts your review after you finish.",
			"Follow the invoked skill's protocol exactly and return strictly schema-conformant output.",
		].join(" "),
		skills: [review, securityReview],
	};
});

function followUpSection(priorHeadSha: string): string[] {
	return [
		"",
		"## Follow-up review",
		"",
		`This is an automatic follow-up review of the author's changes since your last review, at ${priorHeadSha}. The diff from that head to this one is at ${FOLLOW_UP_DIFF_PATH}; the full PR diff is still at ${DIFF_PATH}.`,
		"",
		"- Check whether each earlier finding is addressed or reasonably answered, and whether the new changes introduce a defect.",
		"- Do not look for new issues in code that has not changed since the last review.",
		"- A reply to a finding is a claim to check against the current code, not a resolution. Keep the finding when the defect is still present and the reply does not show that the finding is wrong.",
		"- When the earlier findings are addressed, a clean review with no findings is the expected result.",
	];
}

function buildPrContext(
	payload: ReviewPayload,
	priorReview?: string,
	acceptedDesign?: AcceptedDesign,
	linkedIssues: readonly LinkedIssue[] = [],
	followUpFrom?: string,
): string {
	const lines = [
		`PR #${payload.prNumber} in ${payload.owner}/${payload.repo}.`,
		`Head ref: ${payload.headRef}. Base branch: ${payload.baseRef}.`,
		`The repo is checked out at the PR head under ${REPO_DIR}. The unified diff is at ${DIFF_PATH}.`,
		`EmDash's review conventions, copied from the base branch, are under ${REVIEW_POLICY_DIR}.`,
		`Title: ${payload.prTitle}`,
		"",
		"## Description",
		"",
		payload.prBody || "(no description provided)",
		...linkedIssueSections(linkedIssues),
	];
	if (acceptedDesign) {
		lines.push(
			"",
			"## Accepted design",
			"",
			`This PR links merged design PR #${acceptedDesign.prNumber}, which accepted:`,
			"",
			...acceptedDesign.proposals.map((path) => `- ${REPO_DIR}/${path}`),
		);
	}
	if (priorReview) {
		lines.push("", "## Prior review context (this is a re-review)", "", priorReview);
	}
	if (followUpFrom) lines.push(...followUpSection(followUpFrom));
	return lines.join("\n");
}

// Hydration stage logs bracket each phase so a hang shows as a start line
// with no matching end line. R2 operations are instrumented in the shared
// getDefaultWorkspace.
function hydrateStep(payload: ReviewPayload, step: string, startedAt: number): void {
	console.log(
		JSON.stringify({
			message: "hydrate step",
			step,
			ms: Date.now() - startedAt,
			attemptId: payload.attemptId,
			prNumber: payload.prNumber,
		}),
	);
}

// Hydrate the PR into the durable Workspace from the GitHub tarball of the PR
// head SHA (reachable in the base repo for fork PRs too). No git objects and
// no pack indexing: pure-JS pack inflation in the DO stops completing once
// the repo's shallow pack grows past roughly 16MB, so hydration must not
// depend on git. gzip decompression is the runtime-native DecompressionStream.
// Idempotent for one head and replaceable when a re-review advances to a new head.
async function hydrate(
	env: Env,
	payload: ReviewPayload,
	token: GitHubToken | undefined,
): Promise<void> {
	const t0 = Date.now();
	const workspace = getDefaultWorkspace(env.REVIEW_WORKSPACE, workspaceName());
	hydrateStep(payload, "workspace created", t0);
	if (!payload.headSha) throw new Error("hydrate requires the PR head SHA");
	if (!payload.baseSha) throw new Error("hydrate requires the PR base SHA");
	await writeReviewPolicy(
		workspace,
		await fetchRepositoryFiles(
			payload.owner,
			payload.repo,
			payload.baseSha,
			REVIEW_POLICY_PATHS,
			token,
		),
	);
	hydrateStep(payload, "review policy staged", t0);
	const hydratedHead = await workspace.readFile(HYDRATED);
	if (hydratedHead?.trim().toLowerCase() === payload.headSha.toLowerCase()) {
		await omitReviewArtifacts(workspace, REPO_DIR);
		hydrateStep(payload, "already hydrated", t0);
		return;
	}
	await workspace.rm(REPO_DIR, { recursive: true, force: true });

	const tarball = await fetchRepositoryTarball(payload.owner, payload.repo, payload.headSha, token);
	hydrateStep(payload, "tarball response", t0);

	const tarStream = tarball.pipeThrough(new DecompressionStream("gzip"));
	const { files, bytes } = await untarInto(workspace, tarStream, REPO_DIR);
	hydrateStep(payload, `untarred ${files} files ${bytes} bytes`, t0);
	await omitReviewArtifacts(workspace, REPO_DIR);

	await workspace.writeFile(HYDRATED, payload.headSha);
	hydrateStep(payload, "hydrated", t0);
}

function logReviewEvent(
	level: "log" | "error",
	payload: ReviewPayload,
	runId: string,
	message: string,
	extra: Record<string, unknown> = {},
): void {
	console[level](
		JSON.stringify({
			message,
			attemptId: payload.attemptId,
			runId,
			deliveryId: payload.deliveryId,
			prNumber: payload.prNumber,
			headSha: payload.headSha,
			checkRunId: payload.checkRunId,
			...extra,
		}),
	);
}

async function reportStage(
	env: Env,
	token: GitHubToken | undefined,
	payload: ReviewPayload,
	runId: string,
	stage: ReviewStage,
	detail: string,
): Promise<boolean> {
	logReviewEvent("log", payload, runId, "review stage changed", { stage });
	if (payload.checkRunId === undefined || !payload.attemptId) return true;

	const active = await getReviewWatchdog(env, payload.attemptId).heartbeat(
		payload.attemptId,
		runId,
		stage,
	);
	if (!active) return false;
	if (token) {
		try {
			await updateReviewCheck(token, payload.owner, payload.repo, payload.checkRunId, {
				prNumber: payload.prNumber,
				runId,
				stage,
				detail,
			});
		} catch (error) {
			logReviewEvent("error", payload, runId, "review stage reporting failed", {
				stage,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return true;
}

async function finishReviewCheck(
	env: Env,
	payload: ReviewPayload,
	runId: string,
	terminal: ReviewTerminal,
): Promise<void> {
	if (payload.checkRunId === undefined || !payload.attemptId) return;
	try {
		const finished = await getReviewWatchdog(env, payload.attemptId).finish(
			payload.attemptId,
			runId,
			terminal,
		);
		if (!finished) {
			logReviewEvent("error", payload, runId, "review attempt was already terminal");
		}
	} catch (error) {
		logReviewEvent("error", payload, runId, "review completion reporting failed", {
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

async function run(context: ActionContext<typeof reviewPayloadSchema>): Promise<ReviewResult> {
	const payload = context.input;

	// ActionContext intentionally excludes platform bindings; read them back
	// through the Cloudflare context established for this workflow run.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion
	const env = getCloudflareContext().env as unknown as Env;
	let runId = payload.attemptId ?? "unidentified";

	// GitHub access lives only in this trusted Action code, never in the agent's
	// workspace. Without app creds (local dev) we skip posting and return.
	const creds = readAppCreds(env);
	let token: GitHubToken | undefined;
	let priorReview = payload.priorReview;
	let acceptedDesign: AcceptedDesign | undefined;
	let linkedIssues: readonly LinkedIssue[] = payload.linkedIssues ?? [];
	let reactionId: number | undefined;
	let stage: ReviewStage = "admitted";
	try {
		assertSafe(payload);
		if (!payload.headSha || !payload.baseSha) {
			throw new Error("Review payload does not include immutable base and head SHAs");
		}
		runId = workflowRunId();
		if (
			payload.attemptId &&
			payload.checkRunId !== undefined &&
			!(await getReviewWatchdog(env, payload.attemptId).identify(
				payload.attemptId,
				payload.expectedRunId ?? payload.attemptId,
				runId,
			))
		) {
			throw new Error("Review attempt is no longer active");
		}
		if (creds) {
			token = await coordinatedToken(env, `review-workflow:${payload.attemptId ?? runId}`);
			reactionId = await addEyesReaction(token, payload.owner, payload.repo, payload.prNumber);
			priorReview = await fetchPriorReview(token, payload.owner, payload.repo, payload.prNumber);
			acceptedDesign = await fetchAcceptedDesign(
				token,
				payload.owner,
				payload.repo,
				payload.prBody,
			);
			linkedIssues = await fetchLinkedIssues(token, payload.owner, payload.repo, payload.prNumber);
		}
		const readToken =
			token ?? ((env.REVIEW_EVAL === "1" && env.REVIEW_EVAL_GITHUB_TOKEN) || undefined);

		const initialRevision = { headSha: payload.headSha, baseSha: payload.baseSha };
		const reviewRevision = async (revision: PullRequestRevision): Promise<ReviewResult> => {
			const activePayload = { ...payload, ...revision };

			stage = "hydrating";
			if (
				!(await reportStage(
					env,
					token,
					activePayload,
					runId,
					"hydrating",
					"Preparing the PR workspace.",
				))
			) {
				throw new Error("Review attempt is no longer active");
			}
			await hydrate(env, activePayload, readToken);

			stage = "fetching_diff";
			if (
				!(await reportStage(
					env,
					token,
					activePayload,
					runId,
					"fetching_diff",
					"Fetching the canonical PR diff.",
				))
			) {
				throw new Error("Review attempt is no longer active");
			}
			const diff = await fetchUnifiedDiff(
				activePayload.owner,
				activePayload.repo,
				activePayload.prNumber,
				readToken,
				revision.baseSha,
				revision.headSha,
			);
			await context.harness.fs.writeFile(DIFF_PATH, elideLargeDiffSections(diff));

			let followUpFrom = followUpHead(activePayload, priorReview);
			let changed: ChangedLines | undefined;
			let fullReviewNote: string | undefined;
			if (followUpFrom) {
				const maxLines = followUpMaxLines(env);
				const followUp: FollowUpDiff =
					activePayload.interHeadDiff !== undefined
						? { diff: activePayload.interHeadDiff }
						: await fetchFollowUpDiff(
								readToken,
								activePayload.owner,
								activePayload.repo,
								followUpFrom,
								revision.headSha,
								new Set(changedLines(diff).keys()),
								maxLines,
							);
				const scope =
					followUp.diff === undefined
						? undefined
						: { ...followUpScope(diff, followUp.diff, maxLines), diff: followUp.diff };
				const lines = scope
					? scope.lines
					: followUp.reason === "too_large"
						? followUp.lines
						: undefined;
				logReviewEvent("log", activePayload, runId, "follow-up scope chosen", {
					priorHeadSha: followUpFrom,
					changedLines: lines,
					maxLines,
					reviewMode: scope?.scoped ? "scoped" : "full",
					...(followUp.reason === "unavailable" ? { comparisonError: followUp.error } : {}),
				});
				if (scope?.scoped) {
					changed = scope.changed;
					await context.harness.fs.writeFile(
						FOLLOW_UP_DIFF_PATH,
						elideLargeDiffSections(scope.diff),
					);
				} else {
					fullReviewNote =
						followUp.reason === "unavailable"
							? "The change since the last review could not be compared, so this is a full review."
							: followUp.reason === "no_patch"
								? "The change since the last review included changes without a text diff, so this is a full review."
								: `The change since the last review${lines === undefined ? "" : ` (${lines} lines)`} was too large for a scoped follow-up, so this is a full review.`;
					followUpFrom = undefined;
				}
			}

			stage = "model_review";
			if (
				!(await reportStage(
					env,
					token,
					activePayload,
					runId,
					"model_review",
					"The model is reviewing the diff.",
				))
			) {
				throw new Error("Review attempt is no longer active");
			}
			const plan = reviewPlan(env, { followUp: Boolean(followUpFrom) });
			const prContext = buildPrContext(
				activePayload,
				priorReview,
				acceptedDesign,
				linkedIssues,
				followUpFrom,
			);
			const watchdog =
				activePayload.attemptId && activePayload.checkRunId !== undefined
					? getReviewWatchdog(env, activePayload.attemptId)
					: undefined;
			const attemptId = activePayload.attemptId;
			const skillArgs = {
				prContext,
				owner: activePayload.owner,
				repo: activePayload.repo,
				prNumber: activePayload.prNumber,
				baseRef: activePayload.baseRef,
				headRef: activePayload.headRef,
				repoDir: REPO_DIR,
				diffPath: DIFF_PATH,
			};
			if (env.REVIEW_EVAL === "1" && env.REVIEW_SECURITY_ONLY === "1") {
				const model = plan.securityReviewer;
				if (!model) throw new Error("The security reviewer needs the AI Gateway settings");
				const session = await context.harness.session(`security-review-${revision.headSha}`);
				const startedAt = Date.now();
				try {
					const { data: security, usage } = await session.skill("security-review", {
						args: skillArgs,
						result: securityReviewResultSchema,
						model,
					});
					logReviewEvent("log", activePayload, runId, "reviewer finished", {
						model,
						security: true,
						ok: true,
						durationMs: Date.now() - startedAt,
						findingCount: security.findings.length,
						costUsd: usage ? Number(usage.cost.total.toFixed(4)) : undefined,
					});
					return evaluationSecurityReview(security);
				} catch (error) {
					logReviewEvent("error", activePayload, runId, "reviewer finished", {
						model,
						security: true,
						ok: false,
						durationMs: Date.now() - startedAt,
						error: error instanceof Error ? error.message : String(error),
					});
					throw error;
				}
			}
			const { result: reviewed, mergePath } = await withStageHeartbeats(
				(signal) =>
					runReviewPanel(
						plan,
						{
							review: async (model, attemptSignal) => {
								// A lone reviewer keeps the session name earlier runs used.
								const session = await context.harness.session(
									plan.reviewers.length === 1
										? `review-${revision.headSha}`
										: `review-${revision.headSha}-${plan.reviewers.indexOf(model)}`,
								);
								return session.skill("review", {
									args: skillArgs,
									result: reviewResultSchema,
									model,
									signal: attemptSignal,
								});
							},
							securityReview: async (model, attemptSignal) => {
								const session = await context.harness.session(
									`security-review-${revision.headSha}`,
								);
								const { data: security, usage } = await session.skill("security-review", {
									args: skillArgs,
									result: securityReviewResultSchema,
									model,
									signal: attemptSignal,
								});
								const { review: publishable, report } = publishableSecurityReview(security);
								const reported = await reportSecurityFindings(
									securityFindingsService(env.SECURITY_FINDINGS),
									env.REVIEW_EVAL === "1",
									activePayload,
									revision,
									model,
									report,
								);
								// Workers Logs are private to the account, so the whole result goes there.
								logReviewEvent("log", activePayload, runId, "security review result", {
									model,
									summary: security.summary,
									findings: security.findings,
									publishedCount: publishable.findings.length,
									reportedCount: report.length,
									reported,
								});
								return { data: publishable, usage };
							},
							merge: async (model, prompt, attemptSignal) => {
								const { text, usage } = await completeWithGateway(env, model, prompt, {
									signal: attemptSignal,
									reasoning: "low",
								});
								return { data: text, usage };
							},
							log: (message, fields) =>
								logReviewEvent("log", activePayload, runId, message, fields),
						},
						{
							...(priorReview ? { priorReview } : {}),
							...(changed ? { changed } : {}),
							...(fullReviewNote ? { footerNote: fullReviewNote } : {}),
							maxSuggestions: maxSuggestions(env),
							signal,
						},
					),
				{
					maxMs: MODEL_REVIEW_STAGE_LIMIT_MS,
					beat: async () =>
						watchdog && attemptId ? watchdog.heartbeat(attemptId, runId, "model_review") : true,
					onError: (error) =>
						logReviewEvent("error", activePayload, runId, "review heartbeat failed", {
							error: error instanceof Error ? error.message : String(error),
						}),
				},
			);
			const { result: data, folded: offDiffFindings } = foldOffDiffFindings(reviewed, diff);

			logReviewEvent("log", activePayload, runId, "review model result received", {
				hasToken: Boolean(token),
				mergePath,
				reviewMode: followUpFrom ? "scoped" : "full",
				priorHeadSha: followUpFrom,
				reviewers: plan.reviewers,
				linkedIssueCount: linkedIssues.length,
				verdict: data.verdict,
				summaryLength: data.summary.length,
				findingCount: data.findings.length,
				offDiffFindings,
			});
			return data;
		};

		let data: ReviewResult;
		if (token) {
			const postModelToken =
				typeof token !== "string"
					? { ...token, maxPermitWaitMs: POST_MODEL_PERMIT_WAIT_MS }
					: token;
			data = await reviewUntilCurrentHead(initialRevision, {
				review: reviewRevision,
				currentRevision: async () => {
					stage = "posting_review";
					if (
						!(await reportStage(
							env,
							postModelToken,
							payload,
							runId,
							"posting_review",
							"The model review is complete; the bot is verifying the PR head before publishing.",
						))
					) {
						throw new Error("Review attempt is no longer active");
					}
					return fetchPullRequestRevision(
						postModelToken,
						payload.owner,
						payload.repo,
						payload.prNumber,
					);
				},
				classifyMove: async (fromHeadSha, toHeadSha) => {
					const move = await classifyPullRequestHeadMove(
						postModelToken,
						payload.owner,
						payload.repo,
						fromHeadSha,
						toHeadSha,
					);
					logReviewEvent("log", payload, runId, "review head changed", {
						fromHeadSha,
						toHeadSha,
						move,
					});
					return move;
				},
				publish: async (result, reviewedRevision) => {
					const reviewedPayload = { ...payload, ...reviewedRevision };
					stage = "posting_review";
					if (
						!(await reportStage(
							env,
							postModelToken,
							reviewedPayload,
							runId,
							"posting_review",
							"Posting the review to GitHub.",
						))
					) {
						throw new Error("Review attempt is no longer active");
					}
					await postReview(
						postModelToken,
						payload.owner,
						payload.repo,
						payload.prNumber,
						result,
						reviewedRevision.headSha,
						payload.attemptId,
						{
							pullRequestAuthorLogin: payload.authorLogin,
							beforeRetry: async ({ retry, maxRetries, delayMs }) => {
								const retryToken = creds
									? await coordinatedToken(
											env,
											`review-publication-retry:${payload.attemptId ?? runId}`,
										)
									: undefined;
								const postModelRetryToken =
									retryToken && typeof retryToken !== "string"
										? { ...retryToken, maxPermitWaitMs: POST_MODEL_PERMIT_WAIT_MS }
										: retryToken;
								if (
									!(await reportStage(
										env,
										postModelRetryToken,
										reviewedPayload,
										runId,
										"posting_review",
										`GitHub rate limit wait completed after ${Math.ceil(delayMs / 1_000)} seconds. Retrying review publication (${retry} of ${maxRetries}).`,
									))
								) {
									throw new Error("Review attempt is no longer active");
								}
								return postModelRetryToken;
							},
						},
					);
				},
			});
		} else {
			data = await reviewRevision(initialRevision);
			logReviewEvent("log", payload, runId, "GitHub App credentials unavailable; skipping post");
		}

		await finishReviewCheck(env, payload, runId, {
			conclusion: "success",
			summary: `The automated review completed with verdict \`${data.verdict}\` and ${data.findings.length} finding(s).`,
		});

		return data;
	} catch (error) {
		logReviewEvent("error", payload, runId, "review run failed", {
			error: error instanceof Error ? error.message : String(error),
		});
		await finishReviewCheck(env, payload, runId, {
			conclusion: "failure",
			summary: formatReviewFailureSummary(stage, error),
		});
		throw error;
	} finally {
		if (token && reactionId !== undefined) {
			await removeReaction(token, payload.owner, payload.repo, payload.prNumber, reactionId);
		}
	}
}

export default defineWorkflow({
	agent: reviewAgent,
	input: reviewPayloadSchema,
	output: reviewResultSchema,
	run,
});

// Enable POST /workflows/review (the internal admission route the webhook
// handler calls). Pass-through: admission control lives in the webhook handler.
export const route: WorkflowRouteHandler = async (_c, next) => next();

// Run reads are served only under the local evaluation mount.
export const runs: WorkflowRunsHandler = async (c, next) =>
	workerEnv.REVIEW_EVAL === "1" ? next() : c.json({ error: "Not found" }, 404);
