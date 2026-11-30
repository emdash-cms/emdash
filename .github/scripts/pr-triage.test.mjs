import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const workflow = readFileSync(new URL("../workflows/pr-triage.yml", import.meta.url), "utf8");
const script = workflow
	.split("      - name: Triage PR\n")[1]
	.split("          script: |\n")[1]
	.split("\n")
	.map((line) => line.slice(12))
	.join("\n");
const AsyncFunction = Object.getPrototypeOf(async () => null).constructor;
const execute = new AsyncFunction("github", "context", "core", script);
process.env.GITHUB_WORKSPACE = fileURLToPath(new URL("../..", import.meta.url));

const catalog = "packages/admin/src/locales/ja/messages.po";
const component = "packages/admin/src/components/Editor.tsx";

function fakePullRequest() {
	const state = { labels: new Set(["custom"]), files: [], comments: [] };
	const pullRequest = () => ({
		number: 1,
		user: { login: "translator" },
		title: "Update Japanese translation",
		body: "",
		labels: Array.from(state.labels, (name) => ({ name })),
		changed_files: state.files.length,
		mergeable: true,
	});
	const github = {
		paginate: Object.assign(async (method) => (await method()).data, {
			async *iterator() {
				yield { data: [] };
			},
		}),
		rest: {
			pulls: {
				get: async () => ({ data: pullRequest() }),
				listFiles: async () => ({ data: state.files }),
			},
			issues: {
				listLabelsForRepo: async () => ({ data: [] }),
				createLabel: async () => {},
				addLabels: async ({ labels }) => labels.forEach((label) => state.labels.add(label)),
				removeLabel: async ({ name }) => {
					if (!state.labels.delete(name)) throw Object.assign(new Error(), { status: 404 });
				},
				listComments: async () => ({ data: state.comments }),
				createComment: async ({ body }) => {
					state.comments.push({
						id: state.comments.length + 1,
						body,
						user: { login: "github-actions[bot]" },
					});
				},
				updateComment: async ({ comment_id, body }) => {
					state.comments.find((comment) => comment.id === comment_id).body = body;
				},
				deleteComment: async ({ comment_id }) => {
					state.comments = state.comments.filter((comment) => comment.id !== comment_id);
				},
			},
		},
	};
	return {
		state,
		github,
		setFiles(paths) {
			state.files = paths.map((filename) => ({ filename, additions: 1, deletions: 0 }));
		},
		event(paths) {
			const pull_request = { ...pullRequest(), changed_files: paths.length };
			return { payload: { action: "synchronize", pull_request }, repo: {} };
		},
	};
}

async function triage(pr, event) {
	await execute(pr.github, event, { info() {} });
	return {
		areas: [...pr.state.labels].filter((label) => label.startsWith("area/")),
		scopeComments: pr.state.comments.length,
	};
}

// The push lands while the first run is in progress, so its event payload lists
// the labels from before that run applied its own.
describe("PR triage", () => {
	it("relabels a translation PR that gains a code change", async () => {
		const pr = fakePullRequest();
		pr.setFiles([catalog]);
		const opened = pr.event([catalog]);
		const pushed = pr.event([catalog, component]);

		assert.deepEqual(await triage(pr, opened), { areas: ["area/translations"], scopeComments: 0 });
		pr.setFiles([catalog, component]);
		assert.deepEqual(await triage(pr, pushed), { areas: ["area/admin"], scopeComments: 1 });
		assert.ok(pr.state.labels.has("custom"));
	});

	it("relabels a PR that drops its code change and keeps only translations", async () => {
		const pr = fakePullRequest();
		pr.setFiles([catalog, component]);
		const opened = pr.event([catalog, component]);
		const pushed = pr.event([catalog]);

		assert.deepEqual(await triage(pr, opened), { areas: ["area/admin"], scopeComments: 1 });
		pr.setFiles([catalog]);
		assert.deepEqual(await triage(pr, pushed), { areas: ["area/translations"], scopeComments: 0 });
	});
});
