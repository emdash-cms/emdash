import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	WorkerEntrypoint: class {
		ctx: unknown;
		env: unknown;
		constructor(ctx: unknown, env: unknown) {
			this.ctx = ctx;
			this.env = env;
		}
	},
	// eslint-disable-next-line typescript/no-extraneous-class -- Cloudflare RPC base class stub
	RpcTarget: class {},
}));

import { setupTestDatabase, teardownTestDatabase } from "../../../../core/tests/utils/test-db.js";
import { PluginBridge, setMediaStorageCallback } from "../../../src/sandbox/bridge.js";
import { createD1Shim, kyselyExecutor } from "../../utils/d1-shim.js";

const STORAGE_KEY = "media-storage-key-1";

function stream(bytes: number[]) {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array(bytes));
			controller.close();
		},
	});
}

function bucketWith(bytes: number[]) {
	return {
		get: vi.fn(async () => ({
			body: stream(bytes),
			httpMetadata: { contentType: "image/jpeg" },
			size: bytes.length,
		})),
	};
}

function callbackStorageWith(bytes: number[]) {
	return {
		download: vi.fn(async () => ({
			body: stream(bytes),
			contentType: "image/jpeg",
			size: bytes.length,
		})),
	};
}

describe("PluginBridge media storage", () => {
	let db: Kysely<any>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		await db
			.insertInto("media")
			.values({
				id: "media-1",
				filename: "photo.jpg",
				mime_type: "image/jpeg",
				size: 3,
				storage_key: "photo.jpg",
				status: "ready",
				created_at: new Date().toISOString(),
			})
			.execute();
	});

	afterEach(async () => {
		setMediaStorageCallback(STORAGE_KEY, null);
		await teardownTestDatabase(db);
	});

	function makeBridge(bucket?: unknown, mediaStorageKey?: string) {
		return new PluginBridge(
			{
				props: {
					pluginId: "media-test",
					pluginVersion: "1.0.0",
					capabilities: ["media:bytes:read"],
					allowedHosts: [],
					storageCollections: [],
					mediaStorageKey,
				},
			} as never,
			{
				DB: createD1Shim(kyselyExecutor(db)),
				...(bucket !== undefined ? { MEDIA: bucket } : {}),
			} as never,
		);
	}

	it("reads bytes using an env.MEDIA R2 binding", async () => {
		const bucket = bucketWith([1, 2, 3]);

		const result = (await makeBridge(bucket).mediaReadBytes("media-1")) as { bytes: Uint8Array };

		expect(bucket.get).toHaveBeenCalledWith("photo.jpg");
		expect([...result.bytes]).toEqual([1, 2, 3]);
	});

	it("falls back to the storage callback when env.MEDIA is absent", async () => {
		const storage = callbackStorageWith([4, 5]);
		setMediaStorageCallback(STORAGE_KEY, storage);

		const result = (await makeBridge(undefined, STORAGE_KEY).mediaReadBytes("media-1")) as {
			bytes: Uint8Array;
		};

		expect(storage.download).toHaveBeenCalledWith("photo.jpg");
		expect([...result.bytes]).toEqual([4, 5]);
	});

	it("prefers env.MEDIA over a registered storage callback", async () => {
		const storage = callbackStorageWith([4, 5]);
		setMediaStorageCallback(STORAGE_KEY, storage);

		const result = (await makeBridge(bucketWith([1, 2, 3]), STORAGE_KEY).mediaReadBytes(
			"media-1",
		)) as { bytes: Uint8Array };

		expect(storage.download).not.toHaveBeenCalled();
		expect([...result.bytes]).toEqual([1, 2, 3]);
	});

	it("throws when neither env.MEDIA nor a storage callback is available", async () => {
		const d1 = createD1Shim(kyselyExecutor(db));
		const bridge = new PluginBridge(
			{
				props: {
					pluginId: "media-test",
					pluginVersion: "1.0.0",
					capabilities: ["media:bytes:read"],
					allowedHosts: [],
					storageCollections: [],
				},
			} as never,
			{ DB: d1 } as never,
		);

		await expect(bridge.mediaReadBytes("media-1")).rejects.toThrow(
			"Media storage is not configured",
		);
		expect(d1.stats.requests).toBe(0);
	});

	it("reads without a byte limit of its own when maxBytes is omitted", async () => {
		const bucket = bucketWith([1, 2, 3]);
		const bridge = makeBridge(bucket);

		const result = (await bridge.mediaReadBytes("media-1")) as { bytes: Uint8Array };
		expect([...result.bytes]).toEqual([1, 2, 3]);
		await expect(bridge.mediaReadBytes("media-1", 2)).rejects.toThrow(
			"Media exceeds the requested 2-byte limit",
		);
	});

	it("rejects reads after the fallback callback is removed", async () => {
		const bridge = makeBridge(undefined, STORAGE_KEY);
		setMediaStorageCallback(STORAGE_KEY, callbackStorageWith([4, 5]));
		await bridge.mediaReadBytes("media-1");

		setMediaStorageCallback(STORAGE_KEY, null);

		await expect(bridge.mediaReadBytes("media-1")).rejects.toThrow(
			"Media storage is not configured",
		);
	});

	describe("without env.MEDIA, with a storage callback that can write", () => {
		function writableStorage() {
			return { ...callbackStorageWith([4, 5]), upload: vi.fn(), delete: vi.fn() };
		}

		function makeWriteBridge() {
			return new PluginBridge(
				{
					props: {
						pluginId: "media-test",
						pluginVersion: "1.0.0",
						capabilities: ["media:write"],
						allowedHosts: [],
						storageCollections: [],
						mediaStorageKey: STORAGE_KEY,
					},
				} as never,
				{ DB: createD1Shim(kyselyExecutor(db)) } as never,
			);
		}

		it("deletes the media row and leaves the stored file in place", async () => {
			const storage = writableStorage();
			setMediaStorageCallback(STORAGE_KEY, storage);

			await expect(makeWriteBridge().mediaDelete("media-1")).resolves.toBe(true);

			expect(storage.delete).not.toHaveBeenCalled();
			const rows = await db.selectFrom("media").select("id").execute();
			expect(rows).toEqual([]);
		});

		it("deletes only the media row through the runtime bridge", async () => {
			const storage = writableStorage();
			setMediaStorageCallback(STORAGE_KEY, storage);
			const { PluginRuntimeBridge } = await import("../../../src/sandbox/runtime-bridge.js");
			const bridge = new PluginRuntimeBridge(
				"media-test",
				["media:write"],
				"invocation-1",
				{ DB: createD1Shim(kyselyExecutor(db)) } as never,
				{},
			);

			await expect(bridge.mediaDelete("media-1")).resolves.toBe(true);

			expect(storage.delete).not.toHaveBeenCalled();
			const rows = await db.selectFrom("media").select("id").execute();
			expect(rows).toEqual([]);
		});

		it("refuses an upload without writing anything", async () => {
			const storage = writableStorage();
			setMediaStorageCallback(STORAGE_KEY, storage);

			await expect(
				makeWriteBridge().mediaUpload("new.jpg", "image/jpeg", new Uint8Array([1]).buffer),
			).rejects.toThrow(
				'Media storage (R2) not configured. Add a MEDIA binding in cloudflare.config.ts (`MEDIA: bindings.r2({ name: "my-bucket" })`) or wrangler.jsonc.',
			);

			expect(storage.upload).not.toHaveBeenCalled();
			const rows = await db.selectFrom("media").select("id").execute();
			expect(rows).toEqual([{ id: "media-1" }]);
		});
	});
});

describe("Cloudflare media storage from an R2 binding", () => {
	async function downloadThrough(object: Record<string, unknown>) {
		const { createCloudflareOperationContext } =
			await import("../../../src/sandbox/bridge-host.js");
		const bucket = { get: vi.fn(async () => object) };
		const db = await setupTestDatabase();
		try {
			const context = createCloudflareOperationContext(
				{ MEDIA: bucket } as never,
				{ pluginId: "media-test" } as never,
				{} as never,
				db,
			);
			const result = await context.host.mediaStorage!.download("photo.jpg");
			expect(bucket.get).toHaveBeenCalledWith("photo.jpg");
			return result;
		} finally {
			await teardownTestDatabase(db);
		}
	}

	it("reports the object's content type and size", async () => {
		const body = stream([1, 2, 3]);

		await expect(
			downloadThrough({ body, httpMetadata: { contentType: "image/jpeg" }, size: 342_000 }),
		).resolves.toEqual({ body, contentType: "image/jpeg", size: 342_000 });
	});

	it("reports a generic content type and zero size when R2 has neither", async () => {
		const body = stream([1]);

		await expect(downloadThrough({ body })).resolves.toEqual({
			body,
			contentType: "application/octet-stream",
			size: 0,
		});
	});
});
