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
 * Lints `source` with only `emdash/no-role-comparison` on and returns the
 * flagged lines with their messages. `existing` gives the file's allowed count.
 * The file is written inside the repository so the rule sees a stable relative
 * path.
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
				rules: { "emdash/no-role-comparison": ["error", options] },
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
	return results.map((result) => result.line);
}

const THREE_COMPARISONS = [
	"export function check(role: number) {",
	"	if (role >= 50) return 'admin';",
	"	if (role >= 40) return 'editor';",
	"	if (role >= 30) return 'author';",
	"	return 'other';",
	"}",
].join("\n");

await test("flags role-level comparisons, arithmetic and requireRole calls", () => {
	const source = [
		"import { Role, Permissions, type RoleLevel } from '@emdash-cms/auth';",
		"export function check(user: { role: RoleLevel }, role: number, item: { minRole: number }, userRole: number) {",
		"	if (user.role >= Role.EDITOR) return 1;",
		"	if (user.role < 30) return 2;",
		"	if (role > 20) return 3;",
		"	if (userRole <= item.minRole) return 4;",
		"	if (50 <= user!.role) return 5;",
		"	if ((user.role as number) > 10) return 6;",
		"	if (x() >= Permissions['content:read']) return 7;",
		"	const next = user.role + 10;",
		"	requireRole(extra, Role.ADMIN);",
		"	server.requireRole(extra, Role.ADMIN);",
		"	if ((user?.role ?? 0) >= ROLE_ADMIN) return 8;",
		"	if (level >= EDITORIAL_COMMENT_MIN_ROLE) return 9;",
		"	if ((ok ? user.role : 0) > 20) return 10;",
		"	return next;",
		"}",
	].join("\n");

	assert.deepEqual(lines(lint(source)), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
});

await test("leaves equality checks and unrelated comparisons alone", () => {
	const source = [
		"export function check(user: { role: number; age: number }, items: unknown[], roles: string[]) {",
		"	if (user.role === 50) return 1;",
		"	if (user.age >= 18) return 2;",
		"	if (items.length > 0) return 3;",
		"	if (roles.length > 1) return 4;",
		"	const label = 'role: ' + roles.join(', ');",
		"	return label;",
		"}",
	].join("\n");

	assert.deepEqual(lint(source), []);
});

await test("accepts an allow-listed file that holds exactly its count", () => {
	assert.deepEqual(lint(THREE_COMPARISONS, { existing: 3 }), []);
});

await test("flags every comparison when an allow-listed file exceeds its count", () => {
	assert.deepEqual(lines(lint(THREE_COMPARISONS, { existing: 2 })), [2, 3, 4]);
});

await test("asks for a lower count when an allow-listed file holds fewer comparisons", () => {
	const results = lint(THREE_COMPARISONS, { existing: 4 });
	assert.equal(results.length, 1);
	assert.ok(results[0].message.includes("from 4 to 3"), results[0].message);
});
