import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { inlineScript } from "./inline-script.mjs";

const require = createRequire(import.meta.url);
const commitFormatting = inlineScript(
	"../workflows/auto-format-apply.yml",
	"      - name: Commit (same-repo)",
	import.meta.url,
);

const git = (...args) =>
	execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
		encoding: "utf8",
	}).trim();

function harness({ verified = true, updateRefError = null } = {}) {
	const calls = { blobs: [], trees: [], commits: [], refs: [] };
	const failures = [];
	const github = {
		rest: {
			git: {
				createBlob: async (params) => {
					calls.blobs.push(params);
					return { data: { sha: `blob-${calls.blobs.length}` } };
				},
				createTree: async (params) => {
					calls.trees.push(params);
					return { data: { sha: "tree-sha" } };
				},
				createCommit: async (params) => {
					calls.commits.push(params);
					return { data: { sha: "commit-sha", verification: { verified } } };
				},
				updateRef: async (params) => {
					calls.refs.push(params);
					if (updateRefError) throw updateRefError;
				},
			},
		},
	};
	const context = { repo: { owner: "emdash-cms", repo: "emdash" } };
	const core = { setFailed: (message) => failures.push(message), info: () => {} };
	return {
		calls,
		failures,
		run: () => commitFormatting(github, context, core, require),
	};
}

let cwd;
let temp;
let headSha;
beforeEach(() => {
	cwd = process.cwd();
	temp = mkdtempSync(join(tmpdir(), "auto-format-commit-"));
	process.chdir(temp);
	git("init", "-q");
	writeFileSync("a.ts", "const a=1\n");
	writeFileSync("bin.mjs", "#!/usr/bin/env node\nconsole.log( 1 )\n");
	chmodSync("bin.mjs", 0o755);
	writeFileSync("latin1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
	symlinkSync("a.ts", "link");
	git("add", "-A");
	git("commit", "-qm", "initial");
	headSha = git("rev-parse", "HEAD");
	process.env.HEAD_SHA = headSha;
	process.env.HEAD_REF = "feature";
});
afterEach(() => {
	process.chdir(cwd);
	rmSync(temp, { recursive: true, force: true });
	delete process.env.HEAD_SHA;
	delete process.env.HEAD_REF;
});

describe("auto-format-apply commit", () => {
	it("commits the staged file contents and modes on top of the measured commit", async () => {
		writeFileSync("a.ts", "const a = 1;\n");
		writeFileSync("bin.mjs", "#!/usr/bin/env node\nconsole.log(1);\n");
		writeFileSync("latin1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x21, 0x0a]));
		git("add", "-u");
		const { calls, failures, run } = harness();

		await run();

		assert.deepEqual(failures, []);
		const contents = calls.blobs.map((blob) => Buffer.from(blob.content, "base64"));
		assert.deepEqual(contents, [
			Buffer.from("const a = 1;\n"),
			Buffer.from("#!/usr/bin/env node\nconsole.log(1);\n"),
			Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x21, 0x0a]),
		]);
		assert.deepEqual(calls.trees, [
			{
				owner: "emdash-cms",
				repo: "emdash",
				base_tree: headSha,
				tree: [
					{ path: "a.ts", mode: "100644", type: "blob", sha: "blob-1" },
					{ path: "bin.mjs", mode: "100755", type: "blob", sha: "blob-2" },
					{ path: "latin1.txt", mode: "100644", type: "blob", sha: "blob-3" },
				],
			},
		]);
		// GitHub signs an app's commit only when it carries no custom author,
		// committer or signature.
		assert.deepEqual(calls.commits, [
			{
				owner: "emdash-cms",
				repo: "emdash",
				message: "style: format",
				tree: "tree-sha",
				parents: [headSha],
			},
		]);
		assert.deepEqual(calls.refs, [
			{
				owner: "emdash-cms",
				repo: "emdash",
				ref: "heads/feature",
				sha: "commit-sha",
				force: false,
			},
		]);
	});

	it("refuses a staged change to a symbolic link", async () => {
		writeFileSync("a.ts", "const a = 1;\n");
		unlinkSync("link");
		symlinkSync("/etc/hosts", "link");
		git("add", "-u");
		const { calls, failures, run } = harness();

		await run();

		assert.equal(failures.length, 1);
		assert.deepEqual(calls.blobs, []);
		assert.deepEqual(calls.refs, []);
	});

	it("leaves the branch alone when the new commit is not signed", async () => {
		writeFileSync("a.ts", "const a = 1;\n");
		git("add", "-u");
		const { calls, failures, run } = harness({ verified: false });

		await run();

		assert.equal(failures.length, 1);
		assert.deepEqual(calls.refs, []);
	});

	it("fails when the branch has moved past the measured commit", async () => {
		writeFileSync("a.ts", "const a = 1;\n");
		git("add", "-u");
		const { failures, run } = harness({
			updateRefError: new Error("Update is not a fast forward"),
		});

		await run();

		assert.equal(failures.length, 1);
	});
});
