import assert from "node:assert/strict";
import test from "node:test";

import { flaggedLines } from "../lib/api-path-test.mjs";

await test("flags the public apiFetch and accepts the client module's", () => {
	const source = [
		'import { apiFetch } from "../lib/api";',
		'import { apiFetch as fetchApi } from "../lib/api/index.js";',
		'import { publicApiFetch } from "../lib/api/client";',
		'import { apiFetch as internal } from "../lib/api/client";',
		'import { apiFetch as internalJs, API_BASE_PATH } from "./client.js";',
		"export { fetchApi, internal, internalJs, API_BASE_PATH, apiFetch, publicApiFetch };",
	].join("\n");

	assert.deepEqual(flaggedLines("admin-internal-fetch", source), [1, 2, 3]);
});

await test("flags API_BASE interpolated into an encoder tag", () => {
	const source = [
		"declare const API_BASE: string, API_BASE_PATH: unknown, apiPath: any, upstreamPath: any;",
		"const a = apiPath`${API_BASE}/items`;",
		"const b = upstreamPath`${API_BASE}/items`;",
		"const c = apiPath`${API_BASE_PATH}/items`;",
		"const d = `${API_BASE}/items`;",
	].join("\n");

	assert.deepEqual(flaggedLines("admin-internal-fetch", source), [2, 3]);
});
