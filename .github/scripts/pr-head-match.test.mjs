import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const AsyncFunction = Object.getPrototypeOf(async () => null).constructor;
const NON_SPACE = /\S/;

// Returns the github-script body of the first `script: |` block after `marker`.
function inlineScript(file, marker) {
	const lines = readFileSync(new URL(file, import.meta.url), "utf8").split("\n");
	const start = lines.findIndex(
		(line, index) => index > lines.indexOf(marker) && line.trim() === "script: |",
	);
	assert.ok(lines.includes(marker) && start !== -1, `no script after ${marker} in ${file}`);
	const indent = lines[start].search(NON_SPACE) + 2;
	const body = [];
	for (const line of lines.slice(start + 1)) {
		if (line.trim() && line.search(NON_SPACE) < indent) break;
		body.push(line.slice(indent));
	}
	return new AsyncFunction("github", "context", "core", "require", body.join("\n"));
}

const BASE = { id: 1, full_name: "emdash-cms/emdash", fork: false };
const FORK = { id: 2, full_name: "contributor/emdash", fork: true };
const OTHER_FORK = { id: 3, full_name: "someone-else/emdash", fork: true };

function pullRequest({ repo = FORK, ref = "feature" } = {}) {
	return {
		number: 42,
		user: { login: "contributor" },
		base: { ref: "main" },
		head: { sha: "abc123", ref, repo },
	};
}

function workflowRun({ repo = FORK, branch = "feature" } = {}) {
	return { id: 7, head_sha: "abc123", head_branch: branch, head_repository: repo };
}

function measureRun({ id, repo = FORK, branch = "feature", event = "pull_request" }) {
	return { id, status: "completed", event, head_branch: branch, head_repository: repo };
}

function harness(pr, payload = {}) {
	const outputs = {};
	const failures = [];
	const comments = [];
	const github = {
		rest: {
			pulls: { get: async () => ({ data: pr }) },
			issues: { createComment: async (params) => comments.push(params) },
			actions: { listWorkflowRuns: async () => ({ data: payload.runs ?? {} }) },
		},
	};
	const context = {
		repo: { owner: "emdash-cms", repo: "emdash" },
		issue: { number: pr.number },
		payload,
	};
	const core = {
		setOutput: (name, value) => (outputs[name] = value),
		setFailed: (message) => failures.push(message),
		info: () => {},
	};
	return { github, context, core, outputs, failures, comments };
}

let temp;
beforeEach(() => {
	temp = mkdtempSync(join(tmpdir(), "pr-head-match-"));
	process.env.RUNNER_TEMP = temp;
});
afterEach(() => {
	rmSync(temp, { recursive: true, force: true });
	delete process.env.RUNNER_TEMP;
	delete process.env.ALLOWED_ACTIONS;
});

const resolvers = [
	{
		name: "resolve-pr-event",
		run: inlineScript("../actions/resolve-pr-event/action.yml", "    - id: resolve"),
		prepare() {
			mkdirSync(join(temp, "pr-event"));
			writeFileSync(join(temp, "pr-event", "number"), "42");
			writeFileSync(join(temp, "pr-event", "action"), "synchronize");
			process.env.ALLOWED_ACTIONS = "synchronize";
		},
	},
	...[
		["query-counts-apply", "qc-artifact"],
		["auto-format-apply", "af-artifact"],
		["env-types-apply", "et-artifact"],
	].map(([workflow, dir]) => ({
		name: workflow,
		run: inlineScript(`../workflows/${workflow}.yml`, "      - name: Resolve PR"),
		prepare() {
			mkdirSync(join(temp, dir));
			writeFileSync(join(temp, dir, "pr-number"), "42\n");
		},
	})),
];

for (const resolver of resolvers) {
	describe(resolver.name, () => {
		async function resolve(pr, run) {
			resolver.prepare();
			const h = harness(pr, { workflow_run: run });
			await resolver.run(h.github, h.context, h.core, require);
			return h;
		}

		it("accepts a fork PR on the branch the run was for", async () => {
			const { outputs, failures } = await resolve(pullRequest(), workflowRun());
			assert.deepEqual(failures, []);
			assert.equal(outputs.number, "42");
		});

		it("accepts a same-repository PR on the branch the run was for", async () => {
			const { outputs, failures } = await resolve(
				pullRequest({ repo: BASE }),
				workflowRun({ repo: BASE }),
			);
			assert.deepEqual(failures, []);
			assert.equal(outputs.number, "42");
		});

		it("rejects a PR from another repository at the same commit", async () => {
			const { outputs, failures } = await resolve(pullRequest({ repo: OTHER_FORK }), workflowRun());
			assert.equal(failures.length, 1);
			assert.equal(outputs.number, undefined);
		});

		it("rejects a PR on another branch at the same commit", async () => {
			const { outputs, failures } = await resolve(
				pullRequest({ repo: BASE, ref: "other" }),
				workflowRun({ repo: BASE }),
			);
			assert.equal(failures.length, 1);
			assert.equal(outputs.number, undefined);
		});
	});
}

describe("visual-apply", () => {
	const run = inlineScript(
		"../workflows/visual-apply.yml",
		"      - name: Resolve PR and measure run",
	);

	async function resolve(runs) {
		const h = harness(pullRequest(), { runs: { workflow_runs: runs } });
		await run(h.github, h.context, h.core, require);
		return h;
	}

	it("uses the measure run from the PR's own branch", async () => {
		const { outputs } = await resolve([
			measureRun({ id: 1, repo: OTHER_FORK }),
			measureRun({ id: 2, branch: "other" }),
			measureRun({ id: 3, event: "push" }),
			measureRun({ id: 4 }),
		]);
		assert.equal(outputs.eligible, "true");
		assert.equal(outputs.run_id, "4");
	});

	it("finds no run when only other branches have measured the commit", async () => {
		const { outputs, comments } = await resolve([measureRun({ id: 1, repo: OTHER_FORK })]);
		assert.equal(outputs.eligible, "false");
		assert.equal(outputs.run_id, undefined);
		assert.equal(comments.length, 1);
	});
});
