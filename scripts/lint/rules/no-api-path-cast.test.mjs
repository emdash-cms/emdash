import assert from "node:assert/strict";
import test from "node:test";

import { flaggedLines } from "../lib/api-path-test.mjs";

await test("flags casts to ApiPath and accepts other casts", () => {
	const source = [
		"type ApiPath = { readonly brand: unique symbol };",
		"declare const value: unknown;",
		"const a = value as ApiPath;",
		"const b = <ApiPath>value;",
		"const c = value satisfies ApiPath;",
		"const d = value as string;",
		"const e: ApiPath | undefined = undefined;",
	].join("\n");

	assert.deepEqual(flaggedLines("no-api-path-cast", source), [3, 4, 5]);
});
