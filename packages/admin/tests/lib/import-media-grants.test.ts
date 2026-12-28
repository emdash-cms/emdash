import { afterEach, describe, expect, it, vi } from "vitest";

import { createRewriteBatchId, MediaImportGrantStore } from "../../src/lib/import-media-grants.js";

afterEach(() => vi.unstubAllGlobals());

describe("createRewriteBatchId", () => {
	it("creates distinct RFC 4122 version 4 UUIDs without randomUUID", () => {
		const crypto = globalThis.crypto;
		vi.stubGlobal("crypto", {
			getRandomValues: crypto.getRandomValues.bind(crypto),
			randomUUID: undefined,
		});
		const first = createRewriteBatchId();
		const second = createRewriteBatchId();

		expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(second).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(first).not.toBe(second);
	});

	it("returns undefined without Web Crypto", () => {
		vi.stubGlobal("crypto", undefined);
		expect(createRewriteBatchId()).toBeUndefined();
	});
});

describe("media import grant store", () => {
	it("adds and deduplicates grants within an isolated batch", () => {
		const store = new MediaImportGrantStore();
		const firstBatch = "batch-one";

		expect(store.add(firstBatch, ["first", "first"])).toEqual(["first"]);
		expect(store.add(firstBatch, ["second", "first"])).toEqual(["first", "second"]);
		expect(store.get(firstBatch)).toEqual(["first", "second"]);
	});

	it("does not share grants between batches", () => {
		const store = new MediaImportGrantStore();
		store.add("batch-one", ["one"]);
		store.add("batch-two", ["two"]);

		expect(store.get("batch-one")).toEqual(["one"]);
		expect(store.get("batch-two")).toEqual(["two"]);
		expect(store.get("batch-new")).toEqual([]);
	});

	it("replaces all grants for a batch", () => {
		const store = new MediaImportGrantStore();
		store.add("batch-one", ["old", "keep"]);

		expect(store.replace("batch-one", ["refreshed", "refreshed"])).toEqual(["refreshed"]);
		expect(store.get("batch-one")).toEqual(["refreshed"]);
	});

	it("replaces only consumed grants", () => {
		const store = new MediaImportGrantStore();
		store.add("batch-one", ["old-a", "old-b", "keep"]);

		expect(store.replaceConsumed("batch-one", ["old-a", "old-b"], ["new-a", "new-b"])).toEqual([
			"keep",
			"new-a",
			"new-b",
		]);
		expect(store.get("batch-two")).toEqual([]);
	});

	it("does not cache grants without a batch id", () => {
		const store = new MediaImportGrantStore();
		expect(store.add(undefined, ["grant"])).toEqual([]);
		expect(store.replace(undefined, ["grant"])).toEqual([]);
		expect(store.replaceConsumed(undefined, [], ["grant"])).toEqual([]);
		expect(store.get(undefined)).toEqual([]);
	});

	it("does not resurrect grants in a new store instance", () => {
		const store = new MediaImportGrantStore();
		store.add("batch-one", ["old"]);

		expect(new MediaImportGrantStore().get("batch-one")).toEqual([]);
	});
});
