import assert from "node:assert/strict";
import test from "node:test";

import { flaggedLines } from "../lib/api-path-test.mjs";

const lines = (...source) => source.join("\n");

await test("flags raw values after a slash in URL templates and concatenations", () => {
	const source = lines(
		"declare const id: string, baseUrl: string, api: { origin: string };",
		"fetch(`/_emdash/api/content/${id}`);",
		"const a = `https://example.com/items/${id}`;",
		"const b = `${baseUrl}/items/${id}`;",
		"const c = `${api.origin}/items/${id}`;",
		'const d = "/_emdash/api/items/" + id;',
		"new URL(`/items/${id}`, baseUrl);",
		"new Request(`/items/${id}`);",
	);

	assert.deepEqual(flaggedLines("no-raw-url-path", source), [2, 3, 4, 5, 6, 7, 8]);
});

await test("accepts encoded values, numbers, authorities and templates that are not URLs", () => {
	const source = lines(
		"declare const id: string, host: string, name: string, apiPath: any, upstreamPath: any;",
		"declare const pathSegments: any, withQuery: any;",
		"fetch(String(apiPath`/_emdash/api/content/${id}`));",
		"const a = `https://example.com/items/${String(upstreamPath`/${id}`)}`;",
		"const b = `https://example.com/items/${pathSegments(id)}`;",
		"const c = `https://example.com/v/${1}`;",
		"const d = `https://${host}/items`;",
		"const e = `Hello ${name}/friend`;",
		'const f = "/" + name;',
		"const g = `https://example.com/items?q=${id}`;",
		"const h = `${name}/items/${id}`;",
		"const i = withQuery(apiPath`/items`, { id });",
	);

	assert.deepEqual(flaggedLines("no-raw-url-path", source), []);
});

await test("accepts encodeURIComponent only with allowEncodeURIComponent", () => {
	const source = lines(
		"declare const id: string;",
		"fetch(`https://example.com/items/${encodeURIComponent(id)}`);",
	);

	assert.deepEqual(flaggedLines("no-raw-url-path", source), [2]);
	assert.deepEqual(
		flaggedLines("no-raw-url-path", source, { options: { allowEncodeURIComponent: true } }),
		[],
	);
});
