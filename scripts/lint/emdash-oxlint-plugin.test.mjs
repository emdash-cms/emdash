import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "../..");
const oxlint = join(root, "node_modules/.bin/oxlint");
const plugin = join(root, "scripts/lint/emdash-oxlint-plugin.mjs");

function lint(source) {
	const dir = mkdtempSync(join(tmpdir(), "emdash-lint-"));
	try {
		writeFileSync(
			join(dir, ".oxlintrc.json"),
			JSON.stringify({
				jsPlugins: [plugin],
				categories: {},
				rules: { "emdash/no-request-origin": "error" },
			}),
		);
		writeFileSync(join(dir, "route.ts"), source);
		let output;
		try {
			output = execFileSync(oxlint, ["-c", join(dir, ".oxlintrc.json"), "-f", "json", dir], {
				encoding: "utf8",
			});
		} catch (error) {
			output = error.stdout;
		}
		return JSON.parse(output).diagnostics.filter((d) => d.code?.includes("no-request-origin"))
			.length;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const flagged = [
	[
		"a destructured route url",
		"export const GET = ({ url }) => Response.redirect(`${url.origin}/x`);",
	],
	["Astro.url", "export const origin = (Astro) => Astro.url.origin;"],
	["context.url.host", "export const host = (context) => context.url.host;"],
	["a parsed request URL", "export const f = (request) => new URL(request.url).origin;"],
	[
		"a variable holding the parsed request URL",
		"export const f = (request) => { const u = new URL(request.url); return u.hostname; };",
	],
	["a URL parameter named url", "export const f = (url: URL) => url.origin;"],
	["the Host header", 'export const f = (request) => request.headers.get("Host");'],
	["X-Forwarded-Host", 'export const f = (request) => request.headers.get("x-forwarded-host");'],
	["X-Forwarded-Proto", 'export const f = (request) => request.headers.get("X-Forwarded-Proto");'],
	["Forwarded", 'export const f = (ctx) => ctx.request.headers.get("forwarded");'],
	["the Origin header", 'export const f = (request) => request.headers.get("Origin");'],
	[
		"origin destructured from a route url",
		"export const f = ({ url }) => { const { origin } = url; return origin; };",
	],
	["the url of an options object", "export const f = (opts) => opts.url.origin;"],
	["a bare headers object", 'export const f = (headers: Headers) => headers.get("host");'],
	["a template-literal header name", "export const f = (request) => request.headers.get(`host`);"],
	["Node's incoming Host header", "export const f = (req) => req.headers.host;"],
	["Node's X-Forwarded-Host", 'export const f = (req) => req.headers["x-forwarded-host"];'],
	["Astro.site", "export const f = (Astro) => Astro.site;"],
];

const allowed = [
	["an unrelated URL's origin", "export const f = (href: string) => new URL(href).origin;"],
	["a config URL", "export const f = (config) => new URL(config.siteUrl).origin;"],
	["another header", 'export const f = (request) => request.headers.get("content-type");'],
	["the request path", "export const f = ({ url }) => url.pathname;"],
	[
		"a header name held in a variable named host",
		"export const f = (headers: Headers, host: string) => headers.get(host);",
	],
	[
		"a variable named origin",
		"export const f = (headers: Headers, origin: string) => headers.get(origin);",
	],
	[
		"the pathname destructured from a route url",
		"export const f = ({ url }) => { const { pathname } = url; return pathname; };",
	],
	["another site property", "export const f = (config) => config.site;"],
	[
		"a disabled line with a reason",
		"// oxlint-disable-next-line emdash/no-request-origin -- request check\nexport const f = ({ url }) => url.origin;",
	],
];

for (const [name, source] of flagged) {
	await test(`flags ${name}`, () => {
		assert.equal(lint(source), 1);
	});
}

for (const [name, source] of allowed) {
	await test(`allows ${name}`, () => {
		assert.equal(lint(source), 0);
	});
}
