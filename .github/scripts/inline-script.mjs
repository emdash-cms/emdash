import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const AsyncFunction = Object.getPrototypeOf(async () => null).constructor;
const NON_SPACE = /\S/;

// Returns the github-script body of the first `script: |` block after the line
// `marker` in `file` (resolved against `base`), as a function of
// (github, context, core, require).
export function inlineScript(file, marker, base) {
	const lines = readFileSync(new URL(file, base), "utf8").split("\n");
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
