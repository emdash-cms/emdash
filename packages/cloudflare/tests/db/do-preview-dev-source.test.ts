import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	DurableObject: class {
		ctx: unknown;

		constructor(ctx: unknown) {
			this.ctx = ctx;
		}
	},
}));
vi.mock("virtual:emdash/build", () => ({ buildTime: 0, devServer: true }));

import { EmDashPreviewDB } from "../../src/db/do-class.js";

function previewDb() {
	const exec = vi.fn(() => {
		throw new Error("no such table: _emdash_do_meta");
	});
	return new EmDashPreviewDB({ storage: { sql: { exec } } } as never, {});
}

describe("EmDashPreviewDB snapshot source under astro dev", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each([
		["localhost", "http://localhost:4321"],
		["127.0.0.1", "http://127.0.0.1:4321"],
		["[::1]", "http://[::1]:4321"],
	])("requests the snapshot from a %s source", async (_name, source) => {
		const fetchMock = vi.fn(async () => new Response("unavailable", { status: 503 }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(previewDb().populateFromSnapshot(source, "sig")).rejects.toThrow(
			"Snapshot fetch failed: 503",
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("still refuses a private network source", async () => {
		const fetchMock = vi.fn(async () => new Response("{}"));
		vi.stubGlobal("fetch", fetchMock);

		await expect(previewDb().populateFromSnapshot("http://10.0.0.5", "sig")).rejects.toThrow();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
