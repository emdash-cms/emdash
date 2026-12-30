import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, it } from "node:test";

const workflow = readFileSync(new URL("../workflows/approval.yml", import.meta.url), "utf8");
const script = workflow
	.split("          script: |\n")[1]
	.split("\n")
	.map((line) => line.slice(12))
	.join("\n");
const AsyncFunction = Object.getPrototypeOf(async () => null).constructor;
const execute = new AsyncFunction("github", "context", "core", "require", script);
const rules = await new AsyncFunction(
	"context",
	`${script.split("\nlet governanceFile;")[0]}\nreturn { readOnlyWorkflows, readOnlyScripts, privilegedEvents };`,
)({ repo: {} });
const workflowsDir = new URL("../workflows/", import.meta.url);
const checkName = "Human Maintainer approval";

function review(login, state = "APPROVED", commit = "head", type = "User") {
	return {
		user: { login, type },
		state,
		commit_id: commit,
		submitted_at: "2026-10-10T09:00:00Z",
	};
}

const governance = `### Project Lead

<!-- project-lead:start -->
- [Lead](https://github.com/project-lead)
<!-- project-lead:end -->

<!-- maintainers:start -->
https://github.com/project-lead
https://github.com/maintainer-one
https://github.com/maintainer-two
<!-- maintainers:end -->`;

function rfc({ authors = ["contributor"], sponsor = "maintainer-one", type = "rfc" } = {}) {
	return [
		"---",
		"title: Example",
		`type: ${type}`,
		"status: proposed",
		"authors:",
		...authors.map((author) => `  - Name (@${author})`),
		`champion: Name (@${authors[0]})`,
		`sponsor: ${sponsor ? `Name (@${sponsor})` : "null"}`,
		"---",
		"",
		"# Example",
	].join("\n");
}

const indexRow = {
	filename: "proposals/README.md",
	patch: "@@ -1,2 +1,3 @@\n | a | b |\n+| [Example](example.md) | RFC | | |",
};

function fixture({
	reviews = [],
	files = [],
	checks = [],
	draft = false,
	sweep = false,
	title = "fix: example",
	opener = "contributor",
	proposals = {},
} = {}) {
	const pr = {
		number: 42,
		title,
		body: "",
		user: { login: opener, type: "User" },
		head: { sha: "head" },
		base: { ref: "main" },
		labels: [],
		draft,
	};
	const state = {
		reviews,
		files: files.map((file) => (typeof file === "string" ? { filename: file } : file)),
		commits: [{ sha: "head", parents: [{ sha: "base" }] }],
		comparisons: {},
		compareCalls: 0,
		checks: checks.map((check) => ({ name: checkName, ...check })),
		comments: [],
		commentWrites: 0,
		writes: [],
	};
	const github = {
		rest: {
			repos: {
				compareCommitsWithBasehead: async ({ basehead }) => {
					state.compareCalls += 1;
					const comparison = state.comparisons[basehead];
					assert.ok(comparison, `unexpected comparison ${basehead}`);
					if (comparison instanceof Error) throw comparison;
					return { data: comparison };
				},
				getContent: async ({ path, ref }) => {
					const text = path === "GOVERNANCE.md" ? governance : proposals[path];
					assert.ok(text !== undefined, `unexpected read of ${path}`);
					if (path !== "GOVERNANCE.md") assert.equal(ref, "head");
					return { data: { type: "file", content: Buffer.from(text).toString("base64") } };
				},
			},
			pulls: {
				listReviews: async () => state.reviews,
				listCommits: async () => state.commits,
				listFiles: async () => state.files,
				list: async () => [pr],
			},
			checks: {
				listForRef: async () => ({ data: { check_runs: structuredClone(state.checks) } }),
				update: async (params) => {
					state.writes.push(params);
					const check = state.checks.find((item) => item.id === params.check_run_id);
					assert.ok(check, "updated check must exist");
					Object.assign(check, params);
				},
				create: async (params) => {
					state.writes.push(params);
					state.checks.unshift({ id: state.checks.length + 100, ...params });
				},
			},
			issues: {
				listComments: async () => structuredClone(state.comments),
				createComment: async ({ body }) => {
					state.commentWrites += 1;
					state.comments.push({
						id: state.comments.length + 1,
						user: { login: "github-actions[bot]" },
						body,
					});
				},
				deleteComment: async ({ comment_id }) => {
					state.commentWrites += 1;
					state.comments = state.comments.filter((comment) => comment.id !== comment_id);
				},
				updateComment: async ({ comment_id, body }) => {
					state.commentWrites += 1;
					state.comments.find((comment) => comment.id === comment_id).body = body;
				},
				addLabels: async ({ labels }) => {
					pr.labels.push(...labels.map((name) => ({ name })));
				},
				removeLabel: async ({ name }) => {
					pr.labels = pr.labels.filter((label) => label.name !== name);
				},
			},
		},
		paginate: async (method, params) => {
			const result = await method(params);
			return Array.isArray(result) ? result : result.data.check_runs;
		},
	};
	const context = {
		repo: { owner: "emdash-cms", repo: "emdash" },
		serverUrl: "https://github.com",
		runId: 123,
		payload: {},
	};
	const core = {
		info: () => null,
		notice: () => null,
		warning: (message) => assert.fail(message),
		setFailed: (message) => assert.fail(message),
	};
	const run = async () => {
		const dir = sweep ? null : mkdtempSync(join(tmpdir(), "approval-"));
		if (dir) {
			process.env.PR_FILE = join(dir, "pr.json");
			writeFileSync(process.env.PR_FILE, JSON.stringify(pr));
		}
		try {
			return await execute(github, context, core, createRequire(import.meta.url));
		} finally {
			delete process.env.PR_FILE;
			if (dir) rmSync(dir, { recursive: true, force: true });
		}
	};
	return { state, pr, run };
}

function assertStatus(test, conclusion, label) {
	assert.equal(test.state.checks[0].status, "completed");
	assert.equal(test.state.checks[0].conclusion, conclusion);
	assert.deepEqual(
		test.pr.labels.map((item) => item.name),
		label ? [label] : [],
	);
	assert.ok(test.state.writes.every((write) => write.status === "completed"));
}

function workflowEdit(filename, line) {
	return {
		filename,
		status: "modified",
		patch: `@@ -40,2 +40,3 @@ jobs:\n       - run: pnpm build\n${line}`,
	};
}

function changedFiles(paths) {
	return paths.map((filename) => ({ filename }));
}

async function assertNeedsTwo(files) {
	const test = fixture({ reviews: [review("maintainer-one")], files });
	await test.run();
	assertStatus(test, "neutral", "review/needs-review");
	assert.ok(test.state.checks[0].output.summary.includes("❌ 2 human Maintainer approvals"));
}

describe("Maintainer review status", () => {
	it("finishes neutrally when no human Maintainer has approved", async () => {
		const test = fixture({ reviews: [review("emdashbot[bot]", "APPROVED", "head", "Bot")] });
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(test.state.checks[0].output.summary.includes("found 0"));
	});

	it("reports success when the current revision has enough human approval", async () => {
		const test = fixture({ reviews: [review("maintainer-one")] });
		await test.run();
		assertStatus(test, "success", "review/approved");
	});

	it("needs two distinct Maintainers for privileged changes", async () => {
		const test = fixture({
			reviews: [review("maintainer-one")],
			files: [".github/workflows/approval.yml"],
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(test.state.checks[0].output.summary.includes("found 1"));
		test.state.reviews.push(review("maintainer-two"));
		await test.run();
		assertStatus(test, "success", "review/approved");
		assert.equal(test.state.checks.length, 1);
	});

	it("needs one approval for edits to read-only workflows and their scripts", async () => {
		const test = fixture({
			reviews: [review("maintainer-one")],
			files: [
				workflowEdit(".github/workflows/ci.yml", "+      - run: pnpm test"),
				workflowEdit(".github/workflows/visual.yml", "-      - run: pnpm test:e2e"),
				workflowEdit(".github/workflows/query-counts.yml", "+    name: Measure queries"),
				{ filename: ".github/scripts/test-plan.mjs", status: "modified" },
			],
		});
		await test.run();
		assertStatus(test, "success", "review/approved");
	});

	for (const [change, line] of [
		["adds a write permission", "+  contents: write"],
		["requests an OIDC token", "+      id-token: write"],
		["uses a secret", "+          TOKEN: ${{ secrets.APP_PRIVATE_KEY }}"],
		["uses a secret in capitals", "+          TOKEN: ${{ SECRETS.APP_PRIVATE_KEY }}"],
		["spells a secret with a YAML escape", '+          TOKEN: "${{ \\x73ecrets.APP_ID }}"'],
		["removes its permissions", "-permissions:"],
		["adds a pull_request_target trigger", "+  pull_request_target:"],
		["adds a workflow_run trigger", "+  workflow_run:"],
		["adds an issue_comment trigger", "+  issue_comment:"],
		["renames the workflow", "+name: Format"],
		["renames the workflow with a quoted key", '+"name": Format'],
		["removes its name", "-name: CI"],
	]) {
		it(`keeps two approvals when an edit to a read-only workflow ${change}`, async () => {
			await assertNeedsTwo([workflowEdit(".github/workflows/ci.yml", line)]);
		});
	}

	for (const { change, files } of [
		{
			change: "adds a workflow under a read-only workflow's name",
			files: [{ filename: ".github/workflows/ci.yml", status: "added", patch: "+name: CI" }],
		},
		{
			change: "renames a workflow to a read-only workflow's name",
			files: [
				{
					...workflowEdit(".github/workflows/ci.yml", "+      - run: pnpm test"),
					previous_filename: ".github/workflows/release.yml",
					status: "renamed",
				},
			],
		},
		{
			change: "deletes the test-plan script",
			files: [{ filename: ".github/scripts/test-plan.mjs", status: "removed" }],
		},
		{
			change: "lists as many files as GitHub returns for a pull request",
			files: Array.from({ length: 3000 }, (_, index) => `docs/${index}.md`),
		},
		{
			change: "moves a workflow out of the workflows directory",
			files: [
				{
					filename: "archive/release.yml",
					previous_filename: ".github/workflows/release.yml",
					status: "renamed",
				},
			],
		},
		{
			change: "removes a permission scope from a read-only workflow",
			files: [workflowEdit(".github/workflows/env-types.yml", "-  contents: read")],
		},
		{
			change: "also edits a privileged workflow",
			files: [
				workflowEdit(".github/workflows/ci.yml", "+      - run: pnpm test"),
				workflowEdit(".github/workflows/release.yml", "+      - run: pnpm test"),
			],
		},
		{
			change: "edits a read-only workflow so much that GitHub sends no patch",
			files: [{ filename: ".github/workflows/ci.yml", status: "modified" }],
		},
	]) {
		it(`keeps two approvals when a change ${change}`, async () => {
			await assertNeedsTwo(files);
		});
	}

	it("reports change requests neutrally rather than leaving a running check", async () => {
		const test = fixture({ reviews: [review("maintainer-one", "CHANGES_REQUESTED")] });
		await test.run();
		assertStatus(test, "neutral", "review/awaiting-author");
		assert.ok(test.state.checks[0].output.summary.includes("maintainer-one"));
	});

	it("updates a successful check to neutral when substantive code changes", async () => {
		const test = fixture({ reviews: [review("maintainer-one")] });
		await test.run();
		assertStatus(test, "success", "review/approved");
		test.state.commits.unshift({ sha: "reviewed", parents: [{ sha: "base" }] });
		test.state.reviews[0].commit_id = "reviewed";
		await test.run();
		assertStatus(test, "neutral", "review/needs-rereview");
		assert.equal(test.state.checks.length, 1);
	});

	function mergeUpdate({
		onBase = "ahead",
		fromBranch = ["packages/core/src/a.ts"],
		fromBase = ["packages/core/src/b.ts"],
		branchSide = ["packages/core/src/b.ts"],
		baseSide = ["packages/core/src/a.ts"],
	} = {}) {
		const test = fixture({ reviews: [review("maintainer-one", "APPROVED", "reviewed")] });
		test.state.commits = [
			{ sha: "reviewed", parents: [{ sha: "base" }] },
			{ sha: "head", parents: [{ sha: "reviewed" }, { sha: "main-tip" }] },
		];
		test.state.comparisons = {
			"main-tip...main": { status: onBase, files: [] },
			"reviewed...head": { status: "ahead", files: changedFiles(fromBranch) },
			"main-tip...head": { status: "ahead", files: changedFiles(fromBase) },
			"main-tip...reviewed": { status: "diverged", files: changedFiles(branchSide) },
			"reviewed...main-tip": { status: "diverged", files: changedFiles(baseSide) },
		};
		return test;
	}

	it("preserves approval after a merge-only main update", async () => {
		const test = mergeUpdate();
		await test.run();
		assertStatus(test, "success", "review/approved");
	});

	it("needs re-review when a merge commit keeps the branch's copy of a file the base branch changed", async () => {
		const test = mergeUpdate({
			fromBranch: [],
			fromBase: ["packages/core/src/a.ts", "packages/core/src/b.ts"],
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-rereview");
	});

	it("needs re-review when both sides changed a file before the merge", async () => {
		const test = mergeUpdate({
			branchSide: ["packages/core/src/a.ts", "packages/core/src/b.ts"],
			fromBase: ["packages/core/src/a.ts", "packages/core/src/b.ts"],
			fromBranch: [],
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-rereview");
	});

	it("needs re-review when a merge commit cannot be compared", async () => {
		const test = mergeUpdate();
		test.state.comparisons["reviewed...head"] = Object.assign(new Error("Server Error"), {
			status: 500,
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-rereview");
	});

	it("needs re-review when the commit list ends before the head", async () => {
		const test = mergeUpdate();
		test.pr.head.sha = "later";
		await test.run();
		assertStatus(test, "neutral", "review/needs-rereview");
	});

	it("compares each merge once when reviews cover different commits", async () => {
		const test = mergeUpdate();
		test.state.reviews.push(review("maintainer-two", "APPROVED", "merged"));
		test.state.commits = [
			{ sha: "reviewed", parents: [{ sha: "base" }] },
			{ sha: "merged", parents: [{ sha: "reviewed" }, { sha: "main-tip" }] },
			{ sha: "head", parents: [{ sha: "merged" }, { sha: "main-next" }] },
		];
		const a = changedFiles(["packages/core/src/a.ts"]);
		const b = changedFiles(["packages/core/src/b.ts"]);
		const c = changedFiles(["packages/core/src/c.ts"]);
		Object.assign(test.state.comparisons, {
			"reviewed...merged": { status: "ahead", files: a },
			"main-tip...merged": { status: "ahead", files: b },
			"main-next...main": { status: "identical", files: [] },
			"merged...head": { status: "ahead", files: c },
			"main-next...head": { status: "ahead", files: b },
			"main-next...merged": { status: "diverged", files: b },
			"merged...main-next": { status: "diverged", files: c },
		});
		await test.run();
		assertStatus(test, "success", "review/approved");
		assert.equal(test.state.compareCalls, 10);
	});

	it("needs re-review when a merge commit also edits a file", async () => {
		const test = mergeUpdate({
			fromBranch: ["packages/core/src/a.ts", "packages/core/src/b.ts"],
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-rereview");
	});

	it("needs re-review when a merge commit brings in a commit that is not on the base branch", async () => {
		const test = mergeUpdate({ onBase: "diverged" });
		await test.run();
		assertStatus(test, "neutral", "review/needs-rereview");
	});

	it("needs re-review when a merge commit changes too many files to compare", async () => {
		const many = Array.from({ length: 300 }, (_, index) => `docs/${index}.md`);
		const test = mergeUpdate({ fromBranch: many });
		await test.run();
		assertStatus(test, "neutral", "review/needs-rereview");
	});

	it("needs re-review when a merge commit does not build on the reviewed commit", async () => {
		const test = mergeUpdate();
		test.state.commits = [
			{ sha: "unreviewed", parents: [{ sha: "base" }] },
			{ sha: "reviewed", parents: [{ sha: "base" }] },
			{ sha: "head", parents: [{ sha: "unreviewed" }, { sha: "main-tip" }] },
		];
		await test.run();
		assertStatus(test, "neutral", "review/needs-rereview");
	});

	it("finishes all legacy running checks during a sweep", async () => {
		const test = fixture({
			sweep: true,
			checks: [
				{ id: 2, status: "in_progress" },
				{ id: 1, status: "in_progress" },
			],
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(test.state.checks.every((check) => check.status === "completed"));
		assert.equal(test.state.checks.length, 2);
	});

	it("finishes a legacy running check and clears review labels on a draft", async () => {
		const test = fixture({ draft: true, checks: [{ id: 1, status: "in_progress" }] });
		test.pr.labels = [{ name: "review/needs-review" }];
		await test.run();
		assertStatus(test, "neutral", null);
		assert.ok(test.state.checks[0].output.title.includes("Draft"));
	});
});

describe("Read-only workflow list", () => {
	it("lists only workflows without a write permission, a secret or a privileged trigger", () => {
		const privilege = new RegExp(
			`secrets|\\bwrite\\b|\\b(?:${rules.privilegedEvents.join("|")})\\b`,
			"i",
		);
		for (const path of rules.readOnlyWorkflows) {
			const lines = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
				.split("\n")
				.filter((line) => !line.trimStart().startsWith("#"));
			assert.ok(
				lines.some((line) => line.startsWith("permissions:")),
				`${path} sets no top-level permissions`,
			);
			for (const line of lines) assert.doesNotMatch(line, privilege, path);
		}
	});

	it("lists only scripts that no other workflow runs", () => {
		for (const name of readdirSync(workflowsDir)) {
			const path = `.github/workflows/${name}`;
			if (name === "approval.yml" || rules.readOnlyWorkflows.has(path)) continue;
			const text = readFileSync(new URL(name, workflowsDir), "utf8");
			for (const listed of rules.readOnlyScripts) {
				assert.ok(!text.includes(basename(listed)), `${path} runs ${listed}`);
			}
		}
	});
});

describe("Design pull request review status", () => {
	function design(options) {
		return fixture({
			title: "design: example",
			files: ["proposals/example.md", indexRow],
			...options,
			proposals: { "proposals/example.md": rfc(), ...options?.proposals },
		});
	}

	it("accepts an RFC with sponsor, supporter, and Project Lead approval", async () => {
		const test = design({ reviews: [review("maintainer-one"), review("project-lead")] });
		await test.run();
		assertStatus(test, "success", "review/approved");
	});

	it("waits for the Project Lead to accept an RFC", async () => {
		const test = design({ reviews: [review("maintainer-one"), review("maintainer-two")] });
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(test.state.checks[0].output.summary.includes("@project-lead has not accepted"));
	});

	it("needs an RFC supporter other than the Project Lead", async () => {
		const test = design({
			reviews: [review("project-lead")],
			proposals: { "proposals/example.md": rfc({ sponsor: "project-lead" }) },
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(
			test.state.checks[0].output.summary.includes(
				"❌ Support from a Maintainer other than the author and the Project Lead",
			),
		);
	});

	it("needs the RFC sponsor to approve", async () => {
		const test = design({ reviews: [review("maintainer-two"), review("project-lead")] });
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(test.state.checks[0].output.summary.includes("@maintainer-one has not approved"));
	});

	it("needs the RFC sponsor to be a Maintainer", async () => {
		const test = design({
			reviews: [review("maintainer-one"), review("project-lead")],
			proposals: { "proposals/example.md": rfc({ sponsor: "contributor" }) },
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(test.state.checks[0].output.summary.includes("found `@contributor`"));
	});

	it("lets a Maintainer sponsor their own RFC with one other supporter", async () => {
		const test = design({
			opener: "maintainer-one",
			reviews: [review("project-lead")],
			proposals: { "proposals/example.md": rfc({ authors: ["maintainer-one"] }) },
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(
			test.state.checks[0].output.summary.includes(
				"✅ The RFC sponsor `@maintainer-one` opened this pull request.",
			),
		);
		test.state.reviews.push(review("maintainer-two"));
		await test.run();
		assertStatus(test, "success", "review/approved");
	});

	it("counts the Project Lead opening an RFC as acceptance", async () => {
		const test = design({
			opener: "project-lead",
			reviews: [review("maintainer-one")],
			proposals: { "proposals/example.md": rfc({ authors: ["project-lead"] }) },
		});
		await test.run();
		assertStatus(test, "success", "review/approved");
	});

	it("does not count a listed author's approval as support", async () => {
		const test = design({
			reviews: [review("maintainer-one"), review("project-lead")],
			proposals: {
				"proposals/example.md": rfc({ authors: ["contributor", "maintainer-one"] }),
			},
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(
			test.state.checks[0].output.summary.includes(
				"❌ Support from a Maintainer other than the author and the Project Lead",
			),
		);
	});

	it("accepts a feature plan with one approval from a non-author", async () => {
		const plan = "---\ntype: feature-plan\nauthors:\n  - Name (@maintainer-two)\n---\n";
		const test = design({
			reviews: [review("maintainer-two")],
			proposals: { "proposals/example.md": plan },
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		test.state.reviews.push(review("maintainer-one"));
		await test.run();
		assertStatus(test, "success", "review/approved");
	});

	it("needs two approvals when a design PR changes proposal policy text", async () => {
		const plan = "---\ntype: feature-plan\nauthors:\n  - Name (@contributor)\n---\n";
		const test = design({
			reviews: [review("maintainer-one")],
			files: [
				"proposals/example.md",
				{
					filename: "proposals/README.md",
					patch: "@@ -1 +1 @@\n-An RFC requires:\n+An RFC needs:",
				},
			],
			proposals: { "proposals/example.md": plan },
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(test.state.checks[0].output.summary.includes("❌ 2 human Maintainer approvals"));
	});

	it("needs two approvals when a design PR renames a file to the proposal index", async () => {
		const plan = "---\ntype: feature-plan\nauthors:\n  - Name (@contributor)\n---\n";
		const test = design({
			reviews: [review("maintainer-one")],
			files: [
				"proposals/example.md",
				{ ...indexRow, previous_filename: "MAINTAINING.md", status: "renamed" },
			],
			proposals: { "proposals/example.md": plan },
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(test.state.checks[0].output.summary.includes("❌ 2 human Maintainer approvals"));
	});

	it("needs one approval when a design PR only adds a proposal index row", async () => {
		const plan = "---\ntype: feature-plan\nauthors:\n  - Name (@contributor)\n---\n";
		const test = design({
			reviews: [review("maintainer-one")],
			proposals: { "proposals/example.md": plan },
		});
		await test.run();
		assertStatus(test, "success", "review/approved");
	});

	for (const file of [
		{ filename: "proposals/example.md", status: "added" },
		{ filename: "proposals/example.md", status: "renamed", previous_filename: "notes/example.md" },
	]) {
		it(`applies RFC rules when a PR ${file.status === "added" ? "adds" : "moves in"} a proposal without the design marker`, async () => {
			const test = fixture({
				files: [file],
				reviews: [review("maintainer-two")],
				proposals: { "proposals/example.md": rfc() },
			});
			await test.run();
			assertStatus(test, "neutral", "review/needs-review");
			assert.ok(test.state.checks[0].output.summary.includes("@project-lead has not accepted"));
		});
	}

	it("ignores proposal front matter when a normal PR edits an existing proposal", async () => {
		const test = fixture({
			files: ["proposals/example.md"],
			reviews: [review("maintainer-one")],
		});
		await test.run();
		assertStatus(test, "success", "review/approved");
	});

	it("keeps one status comment up to date on a design PR", async () => {
		const test = design({ reviews: [review("maintainer-one")] });
		await test.run();
		assert.equal(test.state.comments.length, 1);
		assert.ok(
			test.state.comments[0].body.includes("❌ The Project Lead @project-lead has not accepted"),
		);
		await test.run();
		assert.equal(test.state.commentWrites, 1);
		test.state.reviews.push(review("project-lead"));
		await test.run();
		assert.equal(test.state.comments.length, 1);
		assert.ok(
			test.state.comments[0].body.includes("✅ The Project Lead `@project-lead` has accepted"),
		);
	});
});

describe("Approval status comment", () => {
	it("is posted on privileged PRs", async () => {
		const test = fixture({ files: [".github/workflows/approval.yml"] });
		await test.run();
		assert.equal(test.state.comments.length, 1);
		assert.ok(test.state.comments[0].body.includes("❌ 2 human Maintainer approvals"));
	});

	it("is not posted on normal PRs", async () => {
		const test = fixture({ reviews: [review("maintainer-one")] });
		await test.run();
		assert.equal(test.state.comments.length, 0);
	});

	it("updates an existing comment when the PR returns to draft, without creating one", async () => {
		const test = fixture({ files: [".github/workflows/approval.yml"] });
		await test.run();
		test.pr.draft = true;
		await test.run();
		assert.equal(test.state.comments.length, 1);
		assert.ok(test.state.comments[0].body.includes("This pull request is a draft."));

		const fresh = fixture({ draft: true, files: [".github/workflows/approval.yml"] });
		await fresh.run();
		assert.equal(fresh.state.comments.length, 0);
	});

	it("is removed when the PR no longer needs it", async () => {
		const test = fixture({ files: [".github/workflows/approval.yml"] });
		await test.run();
		assert.equal(test.state.comments.length, 1);
		test.state.files = [{ filename: "packages/core/src/index.ts" }];
		await test.run();
		assert.equal(test.state.comments.length, 0);
	});
});

describe("Proposal front matter", () => {
	for (const type of ['"rfc"', "'rfc'", "rfc # architectural change"]) {
		it(`applies RFC rules when the type is written as ${type}`, async () => {
			const test = fixture({
				title: "design: example",
				files: ["proposals/example.md"],
				reviews: [review("maintainer-two")],
				proposals: { "proposals/example.md": rfc({ type }) },
			});
			await test.run();
			assertStatus(test, "neutral", "review/needs-review");
			assert.ok(test.state.checks[0].output.summary.includes("@project-lead has not accepted"));
		});
	}

	it("does not pass a proposal with an unknown type", async () => {
		const test = fixture({
			title: "design: example",
			files: ["proposals/example.md"],
			reviews: [review("maintainer-one"), review("project-lead")],
			proposals: { "proposals/example.md": rfc({ type: "rfcc" }) },
		});
		await test.run();
		assertStatus(test, "neutral", "review/needs-review");
		assert.ok(test.state.checks[0].output.summary.includes("found `rfcc`"));
	});
});
