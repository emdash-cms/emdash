import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OXLINT = join(REPO_ROOT, "node_modules/.bin/oxlint");

/** Lints `source` with only `emdash/no-direct-request-body` on, and returns the flagged lines. */
function flaggedLines(source) {
	const dir = mkdtempSync(join(tmpdir(), "emdash-lint-"));
	try {
		const config = join(dir, "oxlintrc.json");
		writeFileSync(
			config,
			JSON.stringify({
				jsPlugins: [join(REPO_ROOT, "scripts/lint/emdash-plugin.mjs")],
				rules: { "emdash/no-direct-request-body": "error" },
			}),
		);
		const file = join(dir, "route.ts");
		writeFileSync(file, source);
		let output;
		try {
			output = execFileSync(OXLINT, ["-c", config, "--format", "unix", file], {
				encoding: "utf8",
			});
		} catch (error) {
			output = error.stdout;
		}
		return Array.from(output.matchAll(/route\.ts:(\d+):\d+:/g), (match) => Number(match[1]));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

await test("flags direct reads of an incoming request body", () => {
	const source = [
		"export async function handler(request: Request, req: Request, ctx: { request: Request }, c: { req: { raw: Request } }) {",
		"	await request.json();",
		"	await req.text();",
		"	await ctx.request.formData();",
		"	await request.clone().json();",
		"	await (request as Request).arrayBuffer();",
		"	await request!.blob();",
		"	await c.req.raw.json();",
		"	await request?.bytes();",
		"	const stream = request.body;",
		"	const { body } = request;",
		"	return [stream, body];",
		"}",
	].join("\n");

	assert.deepEqual(flaggedLines(source), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

await test("leaves response reads and other request properties alone", () => {
	const source = [
		"export async function handler(request: Request, response: Response, res: Response) {",
		"	await response.json();",
		"	await res.text();",
		"	const upstreamRequest = new Request(request.url);",
		"	await upstreamRequest.text();",
		"	const { headers, method } = request;",
		"	return [headers, method, request.headers.get('content-type')];",
		"}",
	].join("\n");

	assert.deepEqual(flaggedLines(source), []);
});
