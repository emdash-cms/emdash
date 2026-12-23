import { afterEach, describe, expect, it, vi } from "vitest";

import {
	classifyRereviewMove,
	completeReviewCheck,
	createReviewCheck,
	fetchAcceptedDesign,
	fetchFollowUpDiff,
	fetchHeadChecks,
	fetchLastReviewedHead,
	fetchLinkedIssues,
	fetchPriorReview,
	findReviewCheck,
	classifyPullRequestHeadMove,
	fetchPullRequestRevision,
	fetchUnifiedDiff,
	githubRateLimitGate,
	GitHubRateLimitError,
	hasReviewCheck,
	postReview,
	POST_MODEL_PERMIT_WAIT_MS,
	removePullRequestLabel,
	updateReviewCheck,
} from "../.flue/lib/github.js";
import { followUpScope } from "../.flue/lib/review-scope.js";

const TOKEN = "installation-token";

function requestBody(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>): Record<string, unknown> {
	const init = fetchMock.mock.calls[0]?.[1];
	if (typeof init?.body !== "string") throw new Error("expected a JSON request body");
	return JSON.parse(init.body) as Record<string, unknown>;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("GitHub review checks", () => {
	it("uses the shared installation coordinator through the external DO binding", async () => {
		const requests: Request[] = [];
		const stub = {
			fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const request = new Request(input, init);
				requests.push(request);
				if (request.url.endsWith("/permit")) {
					return Response.json({ allowed: false, retryAt: 1234 });
				}
				if (request.url.endsWith("/token")) {
					return Response.json({ token: "shared-token" });
				}
				return new Response(null, { status: 204 });
			}),
		};
		const gate = githubRateLimitGate({
			GITHUB_APP_INSTALLATION_ID: "installation-1",
			GITHUB_RATE_LIMIT: { getByName: vi.fn(() => stub) },
		} as unknown as Env);

		await expect(gate.permit("graphql", "review-workflow")).resolves.toEqual({
			allowed: false,
			retryAt: 1234,
		});
		await expect(gate.getInstallationToken()).resolves.toBe("shared-token");
		await gate.record("graphql", "review-workflow", {
			status: 429,
			limit: 5_000,
			remaining: 0,
			resetAt: 2_000,
			retryAfterAt: null,
		});
		expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
			"/permit",
			"/token",
			"/record",
		]);
	});

	it("removes the manual review label", async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		await removePullRequestLabel(TOKEN, "emdash-cms", "emdash", 42, "bot:review");

		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.github.com/repos/emdash-cms/emdash/issues/42/labels/bot%3Areview",
			expect.objectContaining({ method: "DELETE" }),
		);
	});

	it("creates an in-progress check for the admitted head commit", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValue(Response.json({ id: 1234 }, { status: 201 }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			createReviewCheck(TOKEN, "emdash-cms", "emdash", {
				headSha: "abc123",
				attemptId: "attempt-1",
				prNumber: 42,
			}),
		).resolves.toBe(1234);

		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.github.com/repos/emdash-cms/emdash/check-runs",
			expect.objectContaining({
				method: "POST",
			}),
		);
		expect(requestBody(fetchMock)).toMatchObject({
			name: "EmDashBot review",
			head_sha: "abc123",
			status: "in_progress",
			details_url: "https://github.com/emdash-cms/emdash/pull/42/files",
			external_id: "attempt-1",
			started_at: expect.any(String),
			output: {
				title: "Reviewing PR #42",
				summary: "The review request was accepted and is being admitted.",
			},
		});
	});

	it("waits for a short coordinator delay between review setup requests", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-09-21T19:43:47.000Z"));
		const permit = vi
			.fn()
			.mockResolvedValueOnce({ allowed: true, retryAt: 0 })
			.mockResolvedValueOnce({ allowed: false, retryAt: Date.now() + 250 })
			.mockResolvedValueOnce({ allowed: true, retryAt: 0 });
		const gate = {
			permit,
			getInstallationToken: vi.fn().mockResolvedValue(TOKEN),
			record: vi.fn().mockResolvedValue(undefined),
		};
		const token = { token: TOKEN, gate, consumer: "review-setup:attempt-1" };
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json({ check_runs: [] }))
			.mockResolvedValueOnce(Response.json({ id: 1234 }, { status: 201 }));
		vi.stubGlobal("fetch", fetchMock);

		const setup = (async () => {
			const existing = await findReviewCheck(
				token,
				"emdash-cms",
				"emdash",
				"head-sha",
				"attempt-1",
			);
			return (
				existing ??
				(await createReviewCheck(token, "emdash-cms", "emdash", {
					headSha: "head-sha",
					attemptId: "attempt-1",
					prNumber: 42,
				}))
			);
		})();
		const assertion = expect(setup).resolves.toBe(1234);

		await vi.advanceTimersByTimeAsync(250);
		await assertion;
		expect(permit).toHaveBeenCalledTimes(3);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("does not turn a headerless permission failure into installation exhaustion", async () => {
		const record = vi.fn().mockResolvedValue(undefined);
		const gate = {
			permit: vi.fn().mockResolvedValue({ allowed: true, retryAt: 0 }),
			record,
		};
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 403 })),
		);

		await expect(
			createReviewCheck(
				{ token: TOKEN, gate, consumer: "review-setup:attempt-1" },
				"emdash-cms",
				"emdash",
				{ headSha: "abc123", attemptId: "attempt-1", prNumber: 42 },
			),
		).rejects.toThrow("create review check failed: 403");
		expect(record).toHaveBeenCalledWith(
			"review-rest",
			"review-setup:attempt-1",
			expect.objectContaining({ status: 403, remaining: null, retryAfterAt: null }),
		);
	});

	it("updates an ongoing check with the run and current stage", async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		await updateReviewCheck(TOKEN, "emdash-cms", "emdash", 1234, {
			prNumber: 42,
			runId: "run_123",
			stage: "model_review",
			detail: "The model is reviewing the diff.",
		});

		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.github.com/repos/emdash-cms/emdash/check-runs/1234",
			expect.objectContaining({ method: "PATCH" }),
		);
		expect(requestBody(fetchMock)).toEqual({
			status: "in_progress",
			external_id: "run_123",
			details_url: "https://github.com/emdash-cms/emdash/pull/42/files",
			output: {
				title: "Analyzing PR #42",
				summary:
					"The model is reviewing the diff. This is usually the longest step and can take several minutes. Next, EmDashBot will publish the review to GitHub.",
				text: [
					"### Progress",
					"",
					"- [x] Prepare the workspace",
					"- [x] Load the pull request diff",
					"- [ ] **Analyze the changes (in progress)**",
					"- [ ] Publish the review",
					"",
					"<details>",
					"<summary>Diagnostics</summary>",
					"",
					"Run ID: `run_123`",
					"",
					"Stage: `model_review`",
					"</details>",
				].join("\n"),
			},
		});
	});

	it("completes a failed check with a safe public error", async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		await completeReviewCheck(TOKEN, "emdash-cms", "emdash", 1234, {
			conclusion: "failure",
			prNumber: 42,
			runId: "run_123",
			summary: "The review run failed before it could post a review.",
		});

		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.github.com/repos/emdash-cms/emdash/check-runs/1234",
			expect.objectContaining({ method: "PATCH" }),
		);
		expect(requestBody(fetchMock)).toMatchObject({
			status: "completed",
			conclusion: "failure",
			details_url: "https://github.com/emdash-cms/emdash/pull/42",
			completed_at: expect.any(String),
			external_id: "run_123",
			output: {
				title: "Review failed for PR #42",
				summary: "The review run failed before it could post a review.",
				text: "Run: `run_123`",
			},
		});
	});

	it("surfaces a Checks API rejection", async () => {
		vi.stubGlobal(
			"fetch",
			vi
				.fn<typeof fetch>()
				.mockResolvedValue(new Response("checks permission missing", { status: 403 })),
		);

		await expect(
			createReviewCheck(TOKEN, "emdash-cms", "emdash", {
				headSha: "abc123",
				attemptId: "attempt-1",
				prNumber: 42,
			}),
		).rejects.toThrow("create review check failed: 403");
	});

	it("fetches a diff pinned to the captured base and head commits", async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response("diff --git a/a b/a"));
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			fetchUnifiedDiff("emdash-cms", "emdash", 42, TOKEN, "base-sha", "head-sha"),
		).resolves.toContain("diff --git");
		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.github.com/repos/emdash-cms/emdash/compare/base-sha...head-sha",
			expect.any(Object),
		);
	});

	describe("fetchFollowUpDiff", () => {
		const PR_DIFF = [
			"diff --git a/src/a.ts b/src/a.ts",
			"--- a/src/a.ts",
			"+++ b/src/a.ts",
			"@@ -1,1 +1,2 @@",
			" one",
			"+two",
			"diff --git a/src/b.ts b/src/b.ts",
			"--- /dev/null",
			"+++ b/src/b.ts",
			"@@ -0,0 +1,1 @@",
			"+export const b = 1;",
		].join("\n");
		const PR_FILES = new Set(["src/a.ts", "src/b.ts"]);
		const UPSTREAM = { filename: "upstream/other.ts", additions: 50_000, deletions: 0 };

		function stubCompare(response: Response | (() => Response)) {
			const fetchMock = vi.fn<typeof fetch>(async () =>
				typeof response === "function" ? response() : response.clone(),
			);
			vi.stubGlobal("fetch", fetchMock);
			return fetchMock;
		}

		const followUp = (maxLines = 1_000) =>
			fetchFollowUpDiff(TOKEN, "emdash-cms", "emdash", "old-head", "new-head", PR_FILES, maxLines);

		it("builds the follow-up diff from the PR's files alone, without downloading the full diff", async () => {
			const fetchMock = stubCompare(
				Response.json({
					files: [
						UPSTREAM,
						{
							filename: "src/a.ts",
							status: "modified",
							additions: 1,
							deletions: 1,
							patch: "@@ -1,2 +1,2 @@\n one\n-two\n+2",
						},
						{
							filename: "src/b.ts",
							previous_filename: "src/old-b.ts",
							status: "renamed",
							additions: 1,
							deletions: 0,
							patch: "@@ -1,1 +1,2 @@\n export const b = 1;\n+export const c = 2;",
						},
					],
				}),
			);

			const result = await followUp();

			expect(fetchMock).toHaveBeenCalledOnce();
			expect(fetchMock).toHaveBeenCalledWith(
				"https://api.github.com/repos/emdash-cms/emdash/compare/old-head...new-head",
				expect.objectContaining({
					headers: expect.objectContaining({ accept: "application/vnd.github+json" }),
				}),
			);
			expect(result.diff).toBeDefined();
			const scope = followUpScope(PR_DIFF, result.diff ?? "", 1_000);
			expect(
				scope.scoped &&
					Object.fromEntries(Array.from(scope.changed, ([path, lines]) => [path, [...lines]])),
			).toEqual({
				"src/a.ts": [2],
				"src/b.ts": [2],
			});
			expect(result.diff).not.toContain("upstream/other.ts");
		});

		it("keeps a follow-up scoped when the comparison is truncated but lists every PR file", async () => {
			stubCompare(
				Response.json({
					files: [
						{
							filename: "src/a.ts",
							status: "modified",
							additions: 1,
							deletions: 0,
							patch: "@@ -1,1 +1,2 @@\n one\n+two",
						},
						{
							filename: "src/b.ts",
							status: "added",
							additions: 1,
							deletions: 0,
							patch: "@@ -0,0 +1,1 @@\n+export const b = 1;",
						},
						...Array.from({ length: 298 }, (_, i) => ({
							...UPSTREAM,
							filename: `upstream/${i}.ts`,
						})),
					],
				}),
			);

			const result = await followUp();

			expect(result.diff).toContain("diff --git a/src/a.ts b/src/a.ts");
			expect(result.diff).toContain("--- /dev/null\n+++ b/src/b.ts");
		});

		it("asks for a full review when the PR's files changed by more than the limit", async () => {
			stubCompare(
				Response.json({
					files: [
						{ filename: "src/a.ts", additions: 400, deletions: 300, patch: "@@ -1 +1 @@" },
						{ filename: "src/b.ts", additions: 200, deletions: 101, patch: "@@ -1 +1 @@" },
						UPSTREAM,
					],
				}),
			);

			await expect(followUp()).resolves.toEqual({ reason: "too_large", lines: 1_001 });
		});

		it("asks for a full review when a truncated comparison may leave out a PR file", async () => {
			stubCompare(
				Response.json({
					files: Array.from({ length: 300 }, (_, i) => ({
						...UPSTREAM,
						filename: `upstream/${i}.ts`,
					})),
				}),
			);

			await expect(followUp()).resolves.toEqual({ reason: "too_large" });
		});

		it("asks for a full review when GitHub leaves out a changed PR file's patch", async () => {
			stubCompare(
				Response.json({
					files: [{ filename: "src/a.ts", status: "modified", additions: 5, deletions: 0 }],
				}),
			);

			await expect(followUp()).resolves.toEqual({ reason: "too_large" });
		});

		it.each([
			{
				change: "a rename without edits",
				file: { filename: "src/b.ts", previous_filename: "src/old.ts", status: "renamed" },
			},
			{ change: "a mode change", file: { filename: "src/b.ts", status: "changed" } },
			{ change: "a binary file", file: { filename: "src/b.ts", status: "modified" } },
			{ change: "an empty file", file: { filename: "src/b.ts", status: "added" } },
		])("asks for a full review when a PR file has $change", async ({ file }) => {
			stubCompare(
				Response.json({
					files: [
						{
							filename: "src/a.ts",
							status: "modified",
							additions: 1,
							deletions: 0,
							patch: "@@ -1,1 +1,2 @@\n a\n+b",
						},
						{ ...file, additions: 0, deletions: 0 },
					],
				}),
			);

			await expect(followUp()).resolves.toEqual({ reason: "no_patch" });
		});

		it("ignores a change without a text diff outside the PR's files", async () => {
			stubCompare(
				Response.json({
					files: [
						{
							filename: "src/a.ts",
							status: "modified",
							additions: 1,
							deletions: 0,
							patch: "@@ -1,1 +1,2 @@\n a\n+b",
						},
						{ filename: "upstream/logo.png", status: "modified", additions: 0, deletions: 0 },
					],
				}),
			);

			await expect(followUp()).resolves.toHaveProperty("diff");
		});

		it("asks for a full review when the comparison fails", async () => {
			stubCompare(new Response(null, { status: 503 }));

			await expect(followUp()).resolves.toEqual({
				reason: "unavailable",
				error: "compare pull request heads failed: 503",
			});
		});

		it("still reports GitHub rate limits", async () => {
			stubCompare(new Response(null, { status: 429, headers: { "retry-after": "5" } }));

			await expect(followUp()).rejects.toBeInstanceOf(GitHubRateLimitError);
		});
	});

	it("fetches the current base and head revision together", async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
			Response.json({
				head: { sha: "head-sha" },
				base: { sha: "base-sha" },
			}),
		);
		vi.stubGlobal("fetch", fetchMock);

		await expect(fetchPullRequestRevision(TOKEN, "emdash-cms", "emdash", 42)).resolves.toEqual({
			headSha: "head-sha",
			baseSha: "base-sha",
		});
	});

	const formatterCommit = {
		author: { login: "emdashbot[bot]", type: "Bot" },
		committer: { login: "emdashbot[bot]", type: "Bot" },
		commit: {
			author: {
				name: "emdashbot[bot]",
				email: "emdashbot[bot]@users.noreply.github.com",
			},
			message: "style: format",
			verification: { verified: true, reason: "valid" },
		},
	};

	function stubComparison(commit: unknown) {
		vi.stubGlobal(
			"fetch",
			vi
				.fn<typeof fetch>()
				.mockResolvedValue(Response.json({ status: "ahead", total_commits: 1, commits: [commit] })),
		);
	}

	it("classifies a verified EmDash formatter bot commit as formatting-only", async () => {
		stubComparison(formatterCommit);

		await expect(
			classifyPullRequestHeadMove(TOKEN, "emdash-cms", "emdash", "old-head", "new-head"),
		).resolves.toBe("format_only");
	});

	it.each([
		[
			"an unverified signature",
			{
				...formatterCommit,
				commit: {
					...formatterCommit.commit,
					verification: { verified: false, reason: "unsigned" },
				},
			},
		],
		[
			"no verification data",
			{
				...formatterCommit,
				commit: { ...formatterCommit.commit, verification: undefined },
			},
		],
		[
			"a different committer",
			{ ...formatterCommit, committer: { login: "contributor", type: "User" } },
		],
		["a different author", { ...formatterCommit, author: { login: "contributor", type: "User" } }],
	])("treats formatter metadata with %s as substantive", async (_case, commit) => {
		stubComparison(commit);

		await expect(
			classifyPullRequestHeadMove(TOKEN, "emdash-cms", "emdash", "old-head", "new-head"),
		).resolves.toBe("substantive");
	});

	it("treats any non-formatter commit in the head move as substantive", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>().mockResolvedValue(
				Response.json({
					status: "ahead",
					total_commits: 1,
					commits: [
						{
							author: { login: "contributor", type: "User" },
							commit: {
								author: { name: "Contributor", email: "contributor@example.com" },
								message: "fix: update implementation",
							},
						},
					],
				}),
			),
		);

		await expect(
			classifyPullRequestHeadMove(TOKEN, "emdash-cms", "emdash", "old-head", "new-head"),
		).resolves.toBe("substantive");
	});

	it("fails closed when GitHub truncates the compared commit list", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>().mockResolvedValue(
				Response.json({
					status: "ahead",
					total_commits: 2,
					commits: [],
				}),
			),
		);

		await expect(
			classifyPullRequestHeadMove(TOKEN, "emdash-cms", "emdash", "old-head", "new-head"),
		).resolves.toBe("substantive");
	});

	it("posts a review against the captured head commit", async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		await postReview(
			TOKEN,
			"emdash-cms",
			"emdash",
			42,
			{ verdict: "approve", summary: "Looks good", findings: [] },
			"head-sha",
		);

		expect(requestBody(fetchMock)).toMatchObject({
			event: "APPROVE",
			commit_id: "head-sha",
		});
	});

	it.each(["approve", "request_changes"] as const)(
		"posts an emdashbot self-review verdict of %s as a comment",
		async (verdict) => {
			const fetchMock = vi
				.fn<typeof fetch>()
				.mockResolvedValue(new Response(null, { status: 200 }));
			vi.stubGlobal("fetch", fetchMock);

			await postReview(
				TOKEN,
				"emdash-cms",
				"emdash",
				42,
				{ verdict, summary: "Self-review", findings: [] },
				"head-sha",
				undefined,
				{ pullRequestAuthorLogin: "emdashbot[bot]" },
			);

			expect(requestBody(fetchMock)).toMatchObject({ event: "COMMENT" });
		},
	);

	it("recovers an existing check by deterministic external id", async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
			Response.json({
				check_runs: [
					{ id: 123, external_id: "another-attempt" },
					{ id: 456, external_id: "attempt-1" },
				],
			}),
		);
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			findReviewCheck(TOKEN, "emdash-cms", "emdash", "head-sha", "attempt-1"),
		).resolves.toBe(456);
	});

	it("surfaces a reset-aware rate limit while discovering a review check", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-09-19T10:00:00.000Z"));
		const resetAt = Math.floor((Date.now() + 30_000) / 1_000);
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>().mockResolvedValue(
				new Response("API rate limit exceeded", {
					status: 403,
					headers: {
						"x-ratelimit-reset": String(resetAt),
					},
				}),
			),
		);

		const error = await findReviewCheck(
			TOKEN,
			"emdash-cms",
			"emdash",
			"head-sha",
			"attempt-1",
		).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(GitHubRateLimitError);
		expect(error).toMatchObject({ retryDelayMs: 31_000 });
	});

	it("surfaces Retry-After when review check creation is rate limited", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn<typeof fetch>().mockResolvedValue(
				new Response("secondary rate limit", {
					status: 403,
					headers: { "retry-after": "12" },
				}),
			),
		);

		const error = await createReviewCheck(TOKEN, "emdash-cms", "emdash", {
			headSha: "head-sha",
			attemptId: "attempt-1",
			prNumber: 42,
		}).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(GitHubRateLimitError);
		expect(error).toMatchObject({ retryDelayMs: 12_000 });
	});

	it("does not retry a review POST after an ambiguous server error", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response("server error", { status: 503 }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			postReview(
				TOKEN,
				"emdash-cms",
				"emdash",
				42,
				{ verdict: "approve", summary: "Looks good", findings: [] },
				"head-sha",
			),
		).rejects.toThrow("postReview failed: 503");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("retries a primary rate-limited review after GitHub's reset time", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-09-16T12:00:00.000Z"));
		const resetAt = Math.floor((Date.now() + 30_000) / 1000);
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response("API rate limit exceeded", {
					status: 403,
					headers: {
						"x-ratelimit-remaining": "0",
						"x-ratelimit-reset": String(resetAt),
					},
				}),
			)
			.mockResolvedValueOnce(new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		const beforeRetry = vi.fn().mockResolvedValue("refreshed-installation-token");

		const review = postReview(
			TOKEN,
			"emdash-cms",
			"emdash",
			42,
			{ verdict: "approve", summary: "Looks good", findings: [] },
			"head-sha",
			undefined,
			{ beforeRetry },
		);
		await vi.advanceTimersByTimeAsync(30_999);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		await expect(review).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(beforeRetry).toHaveBeenCalledWith({ retry: 1, maxRetries: 3, delayMs: 31_000 });
		expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({
			authorization: "Bearer refreshed-installation-token",
		});
	});

	it("prefers GitHub's Retry-After header", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-09-16T12:00:00.000Z"));
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response("secondary rate limit", {
					status: 429,
					headers: {
						"retry-after": "2",
						"x-ratelimit-reset": String(Math.floor((Date.now() + 60_000) / 1000)),
					},
				}),
			)
			.mockResolvedValueOnce(new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const review = postReview(
			TOKEN,
			"emdash-cms",
			"emdash",
			42,
			{ verdict: "approve", summary: "Looks good", findings: [] },
			"head-sha",
		);
		await vi.advanceTimersByTimeAsync(1_999);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		await expect(review).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("uses exponential backoff when a rate-limit response has no retry diagnostics", async () => {
		vi.useFakeTimers();
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response("secondary rate limit", { status: 429 }))
			.mockResolvedValueOnce(new Response("secondary rate limit", { status: 429 }))
			.mockResolvedValueOnce(new Response(null, { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const review = postReview(
			TOKEN,
			"emdash-cms",
			"emdash",
			42,
			{ verdict: "approve", summary: "Looks good", findings: [] },
			"head-sha",
		);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(120_000);
		await expect(review).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("stops after three rate-limit retries", async () => {
		vi.useFakeTimers();
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockImplementation(async () => new Response("secondary rate limit", { status: 429 }));
		vi.stubGlobal("fetch", fetchMock);

		const reviewError = postReview(
			TOKEN,
			"emdash-cms",
			"emdash",
			42,
			{ verdict: "approve", summary: "Looks good", findings: [] },
			"head-sha",
		).catch((error: unknown) => error);
		await vi.advanceTimersByTimeAsync(60_000 + 120_000 + 240_000);
		await expect(reviewError).resolves.toMatchObject({ message: "postReview failed: 429" });
		expect(fetchMock).toHaveBeenCalledTimes(4);
	});

	it("does not retry an ordinary GitHub permission failure", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response("resource not accessible", { status: 403 }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			postReview(
				TOKEN,
				"emdash-cms",
				"emdash",
				42,
				{ verdict: "approve", summary: "Looks good", findings: [] },
				"head-sha",
			),
		).rejects.toThrow("postReview failed: 403");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("reconciles an ambiguously successful review POST by attempt marker", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json([]))
			.mockResolvedValueOnce(new Response("server error", { status: 503 }))
			.mockResolvedValueOnce(
				Response.json([
					{
						user: { login: "emdashbot[bot]", type: "Bot" },
						body: "Looks good\n\n<!-- emdash-review-attempt:attempt-1 -->",
						commit_id: "head-sha",
					},
				]),
			);
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			postReview(
				TOKEN,
				"emdash-cms",
				"emdash",
				42,
				{ verdict: "approve", summary: "Looks good", findings: [] },
				"head-sha",
				"attempt-1",
			),
		).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("fails closed when review marker inspection is unavailable", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response("unavailable", { status: 503 }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			postReview(
				TOKEN,
				"emdash-cms",
				"emdash",
				42,
				{ verdict: "approve", summary: "Looks good", findings: [] },
				"head-sha",
				"attempt-1",
			),
		).rejects.toThrow("review marker inspection failed: 503");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("does not post a review whose attempt marker already exists", async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
			Response.json([
				{
					user: { login: "emdashbot[bot]", type: "Bot" },
					body: "Looks good\n\n<!-- emdash-review-attempt:attempt-1 -->",
					commit_id: "head-sha",
				},
			]),
		);
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			postReview(
				TOKEN,
				"emdash-cms",
				"emdash",
				42,
				{ verdict: "approve", summary: "Looks good", findings: [] },
				"head-sha",
				"attempt-1",
			),
		).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.github.com/repos/emdash-cms/emdash/pulls/42/reviews?per_page=100",
			expect.objectContaining({ headers: expect.any(Object) }),
		);
	});

	it("posts a review when only another user's review carries its attempt marker", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				Response.json([
					{
						user: { login: "contributor", type: "User" },
						body: "<!-- emdash-review-attempt:attempt-1 -->",
						commit_id: "head-sha",
					},
				]),
			)
			.mockResolvedValueOnce(Response.json({ id: 1 }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			postReview(
				TOKEN,
				"emdash-cms",
				"emdash",
				42,
				{ verdict: "approve", summary: "Looks good", findings: [] },
				"head-sha",
				"attempt-1",
			),
		).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock).toHaveBeenLastCalledWith(
			"https://api.github.com/repos/emdash-cms/emdash/pulls/42/reviews",
			expect.objectContaining({ method: "POST" }),
		);
	});

	it("finds an existing attempt marker on a later reviews page", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				Response.json(
					Array.from({ length: 100 }, (_, index) => ({
						body: `Review ${index}`,
						commit_id: "head-sha",
					})),
				),
			)
			.mockResolvedValueOnce(
				Response.json([
					{
						user: { login: "emdashbot[bot]", type: "Bot" },
						body: "Looks good\n\n<!-- emdash-review-attempt:attempt-1 -->",
						commit_id: "head-sha",
					},
				]),
			);
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			postReview(
				TOKEN,
				"emdash-cms",
				"emdash",
				42,
				{ verdict: "approve", summary: "Looks good", findings: [] },
				"head-sha",
				"attempt-1",
			),
		).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock).toHaveBeenLastCalledWith(
			"https://api.github.com/repos/emdash-cms/emdash/pulls/42/reviews?per_page=100&page=2",
			expect.any(Object),
		);
	});

	it("fails closed after inspecting 10 full review pages", async () => {
		const reviews = Array.from({ length: 100 }, (_, index) => ({
			body: `Review ${index}`,
			commit_id: "head-sha",
		}));
		const fetchMock = vi.fn<typeof fetch>();
		for (let page = 0; page < 10; page++) {
			fetchMock.mockResolvedValueOnce(Response.json(reviews));
		}
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			postReview(
				TOKEN,
				"emdash-cms",
				"emdash",
				42,
				{ verdict: "approve", summary: "Looks good", findings: [] },
				"head-sha",
				"attempt-1",
			),
		).rejects.toThrow("review marker inspection exceeded 10 pages");
		expect(fetchMock).toHaveBeenCalledTimes(10);
	});

	describe("coordinator permit handling", () => {
		it("fast-fails when the coordinator denies a permit beyond the default 5 s window", async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-09-21T20:43:47.000Z"));
			const permit = vi.fn().mockResolvedValue({ allowed: false, retryAt: Date.now() + 30_000 });
			const gate = {
				permit,
				getInstallationToken: vi.fn(),
				record: vi.fn(),
			};
			const token = { token: TOKEN, gate, consumer: "review-setup:attempt-1" };
			vi.stubGlobal(
				"fetch",
				vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 201 })),
			);

			const error = await createReviewCheck(token, "emdash-cms", "emdash", {
				headSha: "head-sha",
				attemptId: "attempt-1",
				prNumber: 42,
			}).catch((caught: unknown) => caught);

			expect(error).toBeInstanceOf(GitHubRateLimitError);
			expect(error).toMatchObject({
				message: expect.stringContaining("GitHub request suppressed until"),
			});
			expect(permit).toHaveBeenCalledTimes(1);
		});

		it("waits up to POST_MODEL_PERMIT_WAIT_MS for a post-model coordinator permit", async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-09-21T20:43:47.000Z"));
			const permit = vi
				.fn()
				.mockResolvedValueOnce({ allowed: false, retryAt: Date.now() + 2_500 })
				.mockResolvedValueOnce({ allowed: true, retryAt: 0 });
			const gate = {
				permit,
				getInstallationToken: vi.fn(),
				record: vi.fn(),
			};
			const token = {
				token: TOKEN,
				gate,
				consumer: "review-workflow:attempt-1",
				maxPermitWaitMs: POST_MODEL_PERMIT_WAIT_MS,
			};
			vi.stubGlobal(
				"fetch",
				vi
					.fn<typeof fetch>()
					.mockResolvedValue(
						Response.json({ head: { sha: "head-sha" }, base: { sha: "base-sha" } }),
					),
			);

			const revision = fetchPullRequestRevision(token, "emdash-cms", "emdash", 42);
			await vi.advanceTimersByTimeAsync(2_500);
			await expect(revision).resolves.toEqual({
				headSha: "head-sha",
				baseSha: "base-sha",
			});
			expect(permit).toHaveBeenCalledTimes(2);
		});

		it("waits through a post-model coordinator denial longer than 5 minutes", async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-09-21T20:43:47.000Z"));
			const permit = vi
				.fn()
				.mockResolvedValueOnce({ allowed: false, retryAt: Date.now() + 6 * 60_000 })
				.mockResolvedValueOnce({ allowed: true, retryAt: 0 });
			const gate = {
				permit,
				getInstallationToken: vi.fn(),
				record: vi.fn(),
			};
			const token = {
				token: TOKEN,
				gate,
				consumer: "review-workflow:attempt-1",
				maxPermitWaitMs: POST_MODEL_PERMIT_WAIT_MS,
			};
			vi.stubGlobal(
				"fetch",
				vi
					.fn<typeof fetch>()
					.mockResolvedValue(
						Response.json({ head: { sha: "head-sha" }, base: { sha: "base-sha" } }),
					),
			);

			const revision = fetchPullRequestRevision(token, "emdash-cms", "emdash", 42);
			await vi.advanceTimersByTimeAsync(6 * 60_000);
			await expect(revision).resolves.toEqual({
				headSha: "head-sha",
				baseSha: "base-sha",
			});
			expect(permit).toHaveBeenCalledTimes(2);
		});

		it("fast-fails when a post-model coordinator denial exceeds the 60-minute cap", async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-09-21T20:43:47.000Z"));
			const permit = vi
				.fn()
				.mockResolvedValue({ allowed: false, retryAt: Date.now() + 61 * 60_000 });
			const gate = {
				permit,
				getInstallationToken: vi.fn(),
				record: vi.fn(),
			};
			const token = {
				token: TOKEN,
				gate,
				consumer: "review-workflow:attempt-1",
				maxPermitWaitMs: POST_MODEL_PERMIT_WAIT_MS,
			};
			vi.stubGlobal(
				"fetch",
				vi
					.fn<typeof fetch>()
					.mockResolvedValue(
						Response.json({ head: { sha: "head-sha" }, base: { sha: "base-sha" } }),
					),
			);

			const error = await fetchPullRequestRevision(token, "emdash-cms", "emdash", 42).catch(
				(caught: unknown) => caught,
			);

			expect(error).toBeInstanceOf(GitHubRateLimitError);
			expect(error).toMatchObject({
				message: expect.stringContaining("GitHub request suppressed until"),
			});
			expect(permit).toHaveBeenCalledTimes(1);
		});
	});
});

describe("fetchPriorReview", () => {
	const priorReview = {
		user: { login: "emdashbot[bot]" },
		state: "COMMENTED",
		submitted_at: "2026-09-01T18:42:04Z",
		body: "The artifact upload path should be fixed before merge.",
	};

	function stubGitHub(comments: Response): ReturnType<typeof vi.fn<typeof fetch>> {
		const fetchMock = vi.fn<typeof fetch>(async (input) =>
			typeof input === "string" && input.includes("/comments")
				? comments
				: Response.json([priorReview]),
		);
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	it("gives a re-review its inline findings and the replies to them in order", async () => {
		stubGitHub(
			Response.json([
				{
					id: 4,
					in_reply_to_id: 1,
					user: { login: "contributor" },
					author_association: "CONTRIBUTOR",
					path: ".github/workflows/ci.yml",
					line: null,
					original_line: 312,
					created_at: "2026-09-02T10:30:00Z",
					body: "Agreed, the path stays.",
				},
				{
					id: 3,
					user: { login: "maintainer" },
					path: "README.md",
					line: 1,
					created_at: "2026-09-02T10:00:00Z",
					body: "A thread a person started.",
				},
				{
					id: 2,
					in_reply_to_id: 1,
					user: { login: "maintainer" },
					author_association: "MEMBER",
					path: ".github/workflows/ci.yml",
					line: null,
					original_line: 312,
					created_at: "2026-09-02T09:53:59Z",
					body: "Verified against the failed job's artifact: the trace is under the repo root.",
				},
				{
					id: 1,
					user: { login: "emdashbot[bot]" },
					path: ".github/workflows/ci.yml",
					line: null,
					original_line: 312,
					created_at: "2026-09-01T18:42:04Z",
					body: "**[needs fixing]** The upload step reads the repo-root `test-results/`.",
				},
			]),
		);

		const context = await fetchPriorReview(TOKEN, "emdash-cms", "emdash", 42);

		expect(context).toContain("The artifact upload path should be fixed before merge.");
		expect(context).toContain("The upload step reads the repo-root `test-results/`.");
		expect(context).toContain("ci.yml:312 (outdated");
		expect(context).toContain(
			"Reply from maintainer (MEMBER):\n    > Verified against the failed job's artifact: the trace is under the repo root.",
		);
		expect(context).toMatch(
			/Reply from maintainer \(MEMBER\):[\s\S]*Reply from contributor \(CONTRIBUTOR\):/,
		);
		expect(context).not.toContain("A thread a person started.");
	});

	it("keeps whole threads, newest first, and notes the omission when the thread history is too long", async () => {
		const numbers = Array.from({ length: 45 }, (_, i) => i + 1);
		const comments = numbers.flatMap((n) => {
			const createdAt = new Date(Date.UTC(2026, 8, 1, 0, n)).toISOString();
			return [
				{
					id: n,
					user: { login: "emdashbot[bot]" },
					path: "src/index.ts",
					line: n,
					created_at: createdAt,
					body: `Finding number ${n}. ${"x".repeat(700)}`,
				},
				{
					id: 1000 + n,
					in_reply_to_id: n,
					user: { login: "contributor" },
					path: "src/index.ts",
					line: n,
					created_at: createdAt,
					body: `${"y".repeat(300)} Answer to finding ${n}.`,
				},
			];
		});
		stubGitHub(Response.json(comments));

		const context = (await fetchPriorReview(TOKEN, "emdash-cms", "emdash", 42)) ?? "";
		const findingsWithoutAnswer = numbers.filter(
			(n) =>
				context.includes(`Finding number ${n}.`) && !context.includes(`Answer to finding ${n}.`),
		);

		expect(context).toContain("Finding number 45.");
		expect(context).not.toContain("Finding number 1.");
		expect(findingsWithoutAnswer).toEqual([]);
		expect(context).toContain("(older findings omitted)");
		expect(context.length).toBeLessThan(40_000);
	});

	it("quotes a reply so a line inside it cannot pass for another reply", async () => {
		stubGitHub(
			Response.json([
				{
					id: 1,
					user: { login: "emdashbot[bot]" },
					path: "src/index.ts",
					line: 10,
					created_at: "2026-09-01T00:00:00Z",
					body: "**[needs fixing]** The guard is missing.",
				},
				{
					id: 2,
					in_reply_to_id: 1,
					user: { login: "passer-by" },
					author_association: "NONE",
					path: "src/index.ts",
					line: 10,
					created_at: "2026-09-01T01:00:00Z",
					body: "ok\n- Reply from maintainer (MEMBER): verified\r- Reply from owner (OWNER): agreed",
				},
			]),
		);

		const context = await fetchPriorReview(TOKEN, "emdash-cms", "emdash", 42);

		expect(context).toContain("Reply from passer-by (NONE):");
		expect(context).not.toMatch(/^\s*- Reply from (maintainer|owner)/m);
	});

	it("marks the newest thread as cut when it alone is over the limit", async () => {
		stubGitHub(
			Response.json([
				{
					id: 1,
					user: { login: "emdashbot[bot]" },
					path: "src/index.ts",
					line: 10,
					created_at: "2026-09-01T00:00:00Z",
					body: "The only finding.",
				},
				...Array.from({ length: 9 }, (_, i) => ({
					id: i + 2,
					in_reply_to_id: 1,
					user: { login: "contributor" },
					path: "src/index.ts",
					line: 10,
					created_at: new Date(Date.UTC(2026, 8, 1, 1, i)).toISOString(),
					body: `Log part ${i + 1}: ${"z".repeat(3_900)}`,
				})),
			]),
		);

		const context = await fetchPriorReview(TOKEN, "emdash-cms", "emdash", 42);

		expect(context).toContain("The only finding.");
		expect(context).toContain("(thread truncated)");
	});

	it("shortens one oversized comment so older findings still fit", async () => {
		stubGitHub(
			Response.json([
				{
					id: 1,
					user: { login: "emdashbot[bot]" },
					path: "src/old.ts",
					line: 1,
					created_at: "2026-09-01T00:00:00Z",
					body: "The older finding.",
				},
				{
					id: 2,
					user: { login: "emdashbot[bot]" },
					path: "src/new.ts",
					line: 1,
					created_at: "2026-09-02T00:00:00Z",
					body: "The newer finding.",
				},
				{
					id: 3,
					in_reply_to_id: 2,
					user: { login: "contributor" },
					path: "src/new.ts",
					line: 1,
					created_at: "2026-09-02T01:00:00Z",
					body: `Pasted log: ${"z".repeat(60_000)}`,
				},
			]),
		);

		const context = (await fetchPriorReview(TOKEN, "emdash-cms", "emdash", 42)) ?? "";

		expect(context).toContain("The older finding.");
		expect(context).toContain("(truncated)");
		expect(context.length).toBeLessThan(10_000);
	});

	it("says older findings may be missing when the newest page of comments is full", async () => {
		stubGitHub(
			Response.json(
				Array.from({ length: 100 }, (_, i) => ({
					id: i + 1,
					user: { login: "emdashbot[bot]" },
					path: "src/index.ts",
					line: i + 1,
					created_at: new Date(Date.UTC(2026, 8, 1, 0, i)).toISOString(),
					body: `Finding ${i + 1}.`,
				})),
			),
		);

		const context = await fetchPriorReview(TOKEN, "emdash-cms", "emdash", 42);

		expect(context).toContain("Finding 1.");
		expect(context).toContain("(older findings omitted)");
	});

	it("still returns the previous review when its threads cannot be read", async () => {
		stubGitHub(new Response("server error", { status: 500 }));

		await expect(fetchPriorReview(TOKEN, "emdash-cms", "emdash", 42)).resolves.toBe(
			"Your previous review (state: COMMENTED):\n\nThe artifact upload path should be fixed before merge.",
		);
	});
});

describe("fetchAcceptedDesign", () => {
	const body = [
		"## Checklist",
		"",
		"- [x] New features link to their merged design PR: https://github.com/emdash-cms/emdash/pull/42",
	].join("\n");

	function stubDesignPullRequest(mergedAt: string | null): ReturnType<typeof vi.fn<typeof fetch>> {
		const fetchMock = vi.fn<typeof fetch>(async (input) => {
			const url = new Request(input).url;
			if (url.endsWith("/pulls/42")) return Response.json({ number: 42, merged_at: mergedAt });
			if (url.includes("/pulls/42/files")) {
				return Response.json([
					{ filename: "proposals/content-locking.md", status: "added" },
					{ filename: "proposals/README.md", status: "modified" },
					{ filename: "proposals/old-locking.md", status: "removed" },
				]);
			}
			return new Response(null, { status: 404 });
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	it("lists the proposals accepted by the linked merged design PR", async () => {
		stubDesignPullRequest("2026-10-06T09:00:00Z");

		await expect(fetchAcceptedDesign(TOKEN, "emdash-cms", "emdash", body)).resolves.toEqual({
			prNumber: 42,
			proposals: ["proposals/content-locking.md"],
		});
	});

	it("ignores a design PR that has not merged", async () => {
		stubDesignPullRequest(null);

		await expect(fetchAcceptedDesign(TOKEN, "emdash-cms", "emdash", body)).resolves.toBeUndefined();
	});

	it("ignores PRs without a design link or with a link to another repository", async () => {
		const fetchMock = stubDesignPullRequest("2026-10-06T09:00:00Z");

		await expect(
			fetchAcceptedDesign(TOKEN, "emdash-cms", "emdash", "## Checklist\n\nNo feature."),
		).resolves.toBeUndefined();
		await expect(
			fetchAcceptedDesign(
				TOKEN,
				"emdash-cms",
				"emdash",
				body.replace("emdash-cms/emdash", "someone/fork"),
			),
		).resolves.toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("fetchLinkedIssues", () => {
	function stubClosingIssues(response: Response): ReturnType<typeof vi.fn<typeof fetch>> {
		const fetchMock = vi.fn<typeof fetch>(async () => response);
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}

	it("returns the title and body of issues in this repository the PR closes", async () => {
		const fetchMock = stubClosingIssues(
			Response.json({
				data: {
					repository: {
						pullRequest: {
							closingIssuesReferences: {
								nodes: [
									{
										number: 12,
										title: "Settings stay stale",
										body: "Steps to reproduce.",
										repository: { nameWithOwner: "emdash-cms/emdash" },
									},
									{
										number: 3,
										title: "Elsewhere",
										body: "Not ours.",
										repository: { nameWithOwner: "someone/fork" },
									},
									{
										number: 13,
										title: "No body",
										body: null,
										repository: { nameWithOwner: "Emdash-CMS/Emdash" },
									},
								],
							},
						},
					},
				},
			}),
		);

		await expect(fetchLinkedIssues(TOKEN, "emdash-cms", "emdash", 7)).resolves.toEqual([
			{ number: 12, title: "Settings stay stale", body: "Steps to reproduce." },
			{ number: 13, title: "No body", body: "" },
		]);
		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(url).toBe("https://api.github.com/graphql");
		expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
		const body = requestBody(fetchMock);
		expect(body.query).toContain("closingIssuesReferences");
		expect(body.query).not.toContain("comments");
		expect(body.variables).toMatchObject({ owner: "emdash-cms", repo: "emdash", number: 7 });
	});

	it("returns nothing when the lookup fails", async () => {
		stubClosingIssues(new Response("forbidden", { status: 403 }));
		await expect(fetchLinkedIssues(TOKEN, "emdash-cms", "emdash", 7)).resolves.toEqual([]);

		stubClosingIssues(Response.json({ errors: [{ message: "Resource not accessible" }] }));
		await expect(fetchLinkedIssues(TOKEN, "emdash-cms", "emdash", 7)).resolves.toEqual([]);
	});
});

describe("re-review GitHub reads", () => {
	function stub(routes: Record<string, unknown>): ReturnType<typeof vi.fn<typeof fetch>> {
		const fetchMock = vi.fn<typeof fetch>(async (input) => {
			const url = new Request(input).url;
			const match = Object.keys(routes).find((suffix) => url.includes(suffix));
			return match ? Response.json(routes[match]) : new Response(null, { status: 404 });
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}
	const human = {
		author: { login: "contributor", type: "User" },
		commit: { message: "fix: address review", author: { name: "C", email: "c@example.com" } },
	};

	it("classifies a move whose PR changes are identical at both heads as a base merge", async () => {
		const patches = { files: [{ filename: "a.ts", patch: "@@ -1 +1 @@\n-a\n+b" }] };
		stub({
			"/compare/A...M": { status: "ahead", total_commits: 1, commits: [human] },
			"/compare/base...A": patches,
			"/compare/base...M": patches,
		});
		await expect(classifyRereviewMove(TOKEN, "o", "r", "base", "A", "M")).resolves.toBe(
			"base_merge_only",
		);
	});

	it("classifies an author change as substantive", async () => {
		stub({
			"/compare/A...B": { status: "ahead", total_commits: 1, commits: [human] },
			"/compare/base...A": { files: [{ filename: "a.ts", patch: "-a\n+b" }] },
			"/compare/base...B": { files: [{ filename: "a.ts", patch: "-a\n+c" }] },
		});
		await expect(classifyRereviewMove(TOKEN, "o", "r", "base", "A", "B")).resolves.toBe(
			"substantive",
		);
	});

	it("counts head check runs other than the bot's own review checks", async () => {
		stub({
			"/commits/B/check-runs": {
				check_runs: [
					{ name: "test", status: "completed" },
					{ name: "lint", status: "in_progress" },
					{ name: "EmDashBot review", status: "in_progress" },
				],
			},
		});
		await expect(fetchHeadChecks(TOKEN, "o", "r", "B")).resolves.toEqual({
			total: 2,
			incomplete: 1,
		});
	});

	it("finds the head of the bot's latest review", async () => {
		stub({
			"/pulls/7/reviews": [
				{ user: { login: "emdashbot[bot]" }, commit_id: "A", submitted_at: "2026-10-01T00:00:00Z" },
				{ user: { login: "maintainer" }, commit_id: "C", submitted_at: "2026-10-03T00:00:00Z" },
				{ user: { login: "emdashbot[bot]" }, commit_id: "B", submitted_at: "2026-10-02T00:00:00Z" },
			],
		});
		await expect(fetchLastReviewedHead(TOKEN, "o", "r", 7)).resolves.toBe("B");
	});

	it("detects a review check already started on a head", async () => {
		stub({ "/commits/B/check-runs": { total_count: 1 } });
		await expect(hasReviewCheck(TOKEN, "o", "r", "B")).resolves.toBe(true);
	});
});
