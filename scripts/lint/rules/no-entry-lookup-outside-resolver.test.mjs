import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OXLINT = join(REPO_ROOT, "node_modules/.bin/oxlint");
const PLUGIN = join(REPO_ROOT, "scripts/lint/emdash-plugin.mjs");
const FLAGGED = /route\.ts:(\d+):\d+: (.*)$/gm;

/**
 * Lints `source` with only `emdash/no-entry-lookup-outside-resolver` on and
 * returns the flagged lines with their messages. `existing` gives the file's
 * allowed count. The file is written inside the repository so the rule sees a
 * stable relative path.
 */
function lint(source, { existing } = {}) {
	const dir = mkdtempSync(join(REPO_ROOT, ".tmp-lint-"));
	try {
		const file = join(dir, "route.ts");
		const path = relative(REPO_ROOT, file).replaceAll("\\", "/");
		const options = existing === undefined ? {} : { existing: { [path]: existing } };
		const config = join(dir, "oxlintrc.json");
		writeFileSync(
			config,
			JSON.stringify({
				jsPlugins: [PLUGIN],
				categories: { correctness: "off", suspicious: "off", perf: "off" },
				rules: { "emdash/no-entry-lookup-outside-resolver": ["error", options] },
			}),
		);
		writeFileSync(file, source);
		let output;
		try {
			output = execFileSync(OXLINT, ["-c", config, "--format", "unix", file], {
				encoding: "utf8",
			});
		} catch (error) {
			output = error.stdout;
		}
		return Array.from(output.matchAll(FLAGGED), (match) => ({
			line: Number(match[1]),
			message: match[2],
		}));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function lines(results) {
	return results.map((result) => result.line).toSorted((a, b) => a - b);
}

const TWO_LOOKUPS = [
	"export async function load(repo: any, id: string) {",
	"	const a = await repo.findByIdOrSlug('posts', id);",
	"	const b = await repo.findManyByIdOrSlug('posts', [id]);",
	"	return [a, b];",
	"}",
].join("\n");

await test("flags every direct entry lookup", () => {
	const source = [
		"export async function load(repo: any, db: any, id: string) {",
		"	await repo.findByIdOrSlug('posts', id);",
		"	await repo.findByIdOrSlugIncludingTrashed('posts', id, 'fr');",
		"	await repo.findManyByIdOrSlug('posts', [id]);",
		"	await repo.findByEntryRef('posts', { id });",
		"	await repo.findManyByEntryRefs('posts', []);",
		"	await new Repo(db).findByIdOrSlug('posts', id);",
		"	await repo?.findByIdOrSlug('posts', id);",
		"	await repo['findByIdOrSlug']('posts', id);",
		"}",
	].join("\n");

	assert.deepEqual(lines(lint(source)), [2, 3, 4, 5, 6, 7, 8, 9]);
});

await test("leaves resolver calls and other lookups alone", () => {
	const source = [
		"export async function load(repo: any, id: string) {",
		"	await resolveEntry(repo, 'posts', id, { access: 'write' });",
		"	await resolveEntriesForWrite(repo, 'posts', [id]);",
		"	await repo.findById('posts', id);",
		"	await repo.findBySlug('posts', id, 'en');",
		"}",
	].join("\n");

	assert.deepEqual(lint(source), []);
});

await test("flags slug lookups on a content repository, and only there", () => {
	const source = [
		"export async function load(db: any, typed: ContentRepository, terms: any, id: string) {",
		"	const repo = new ContentRepository(db);",
		"	await repo.findBySlug('posts', id);",
		"	await typed.findBySlugIncludingTrashed('posts', id);",
		"	await new ContentRepository(db).findBySlug('posts', id, 'en');",
		"	await terms.findBySlug('tags', id);",
		"	await new TaxonomyRepository(db).findBySlug('tags', id);",
		"}",
	].join("\n");

	assert.deepEqual(lines(lint(source)), [3, 4, 5]);
});

await test("names the method in its message", () => {
	const [result] = lint("export const x = (repo: any) => repo.findByIdOrSlug('posts', 'a');");
	assert.ok(result.message.includes("findByIdOrSlug()"), result.message);
});

await test("accepts an allow-listed file that holds exactly its count", () => {
	assert.deepEqual(lint(TWO_LOOKUPS, { existing: 2 }), []);
});

await test("flags every lookup when an allow-listed file exceeds its count", () => {
	assert.deepEqual(lines(lint(TWO_LOOKUPS, { existing: 1 })), [2, 3]);
});

await test("asks for a lower count when an allow-listed file holds fewer lookups", () => {
	const results = lint(TWO_LOOKUPS, { existing: 3 });
	assert.equal(results.length, 1);
	assert.ok(results[0].message.includes("from 3 to 2"), results[0].message);
});
