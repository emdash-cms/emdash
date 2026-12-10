import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OXLINT = join(REPO_ROOT, "node_modules/.bin/oxlint");
const PLUGIN = join(REPO_ROOT, "scripts/lint/emdash-plugin.mjs");

/**
 * Lints `source` as `file` with only the given `emdash/*` rule on, and returns the 1-based
 * line numbers it reports.
 */
export function flaggedLines(rule, source, { options, file = "source.ts" } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "emdash-lint-"));
	try {
		const config = join(dir, "oxlintrc.json");
		const setting = options ? ["error", options] : "error";
		writeFileSync(
			config,
			JSON.stringify({ jsPlugins: [PLUGIN], rules: { [`emdash/${rule}`]: setting } }),
		);
		const path = join(dir, file);
		writeFileSync(path, source);
		let output;
		try {
			output = execFileSync(OXLINT, ["-c", config, "--format", "unix", path], { encoding: "utf8" });
		} catch (error) {
			output = error.stdout;
		}
		return output
			.split("\n")
			.filter((line) => line.endsWith(`emdash(${rule})]`))
			.map((line) => Number(line.slice(line.indexOf(`${file}:`) + file.length + 1).split(":")[0]));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
