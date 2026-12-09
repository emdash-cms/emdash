import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { inlineScript } from "./inline-script.mjs";

const require = createRequire(import.meta.url);
const checkTemplate = inlineScript(
	"../workflows/pr-triage.yml",
	"      - name: Check PR template",
	import.meta.url,
);

const INITIATIVE = 12;
const TASK = 34;

function body(description) {
	return [
		"## What does this PR do?",
		"",
		description,
		"",
		"## Type of change",
		"",
		"- [x] Documentation",
		"",
		"## Checklist",
		"",
		"- [x] I have read CONTRIBUTING.md",
	].join("\n");
}

function harness() {
	const failures = [];
	const github = {
		rest: {
			issues: {
				get: async ({ issue_number }) => {
					if (issue_number === INITIATIVE) return { data: { type: { name: "Initiative" } } };
					if (issue_number === TASK) return { data: { type: { name: "Task" } } };
					const error = new Error("Not Found");
					error.status = 404;
					throw error;
				},
				listComments: async () => ({ data: [] }),
				createComment: async () => {},
				updateComment: async () => {},
				deleteComment: async () => {},
			},
		},
	};
	const context = { repo: { owner: "emdash-cms", repo: "emdash" } };
	const core = { setFailed: (message) => failures.push(message) };
	return { github, context, core, failures };
}

let temp;
beforeEach(() => {
	temp = mkdtempSync(join(tmpdir(), "pr-triage-"));
});
afterEach(() => {
	rmSync(temp, { recursive: true, force: true });
	delete process.env.PR_FILE;
});

async function run(description) {
	const file = join(temp, "pr.json");
	writeFileSync(
		file,
		JSON.stringify({
			number: 99,
			title: "docs: example",
			created_at: "2026-12-01T00:00:00Z",
			body: body(description),
		}),
	);
	process.env.PR_FILE = file;
	const { github, context, core, failures } = harness();
	await checkTemplate(github, context, core, require);
	return failures.join("\n");
}

describe("closing keywords on roadmap initiatives", () => {
	for (const description of [
		`Closes #${INITIATIVE}`,
		`fixes: #${INITIATIVE}`,
		`Resolves https://github.com/emdash-cms/emdash/issues/${INITIATIVE}`,
		`Closes emdash-cms/emdash#${INITIATIVE}`,
	]) {
		it(`rejects "${description}"`, async () => {
			assert.match(await run(description), new RegExp(`#${INITIATIVE} is a roadmap initiative`));
		});
	}

	for (const description of [
		`Part of #${INITIATIVE}`,
		`enclosed #${INITIATIVE}`,
		`Closes someone/else#${INITIATIVE}`,
		`Closes #${TASK}`,
		"Closes #404",
		"Fixes the layout.",
	]) {
		it(`accepts "${description}"`, async () => {
			assert.equal(await run(description), "");
		});
	}
});
