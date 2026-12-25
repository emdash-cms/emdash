import { mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { LocalStorage } from "../../../src/storage/local.js";

describe("LocalStorage same-key upload", () => {
	let directory: string | undefined;

	afterEach(async () => {
		if (directory) await rm(directory, { recursive: true, force: true });
	});

	it("replaces the stored bytes without changing the key", async () => {
		directory = await mkdtemp(join(tmpdir(), "emdash-local-storage-"));
		const storage = new LocalStorage({ directory, baseUrl: "/media" });
		const key = "images/hero.png";

		await storage.upload({
			key,
			body: new Uint8Array([1, 2, 3]),
			contentType: "image/png",
		});
		await storage.upload({
			key,
			body: new Uint8Array([9, 8]),
			contentType: "image/png",
		});

		const stored = await storage.download(key);
		expect(new Uint8Array(await new Response(stored.body).arrayBuffer())).toEqual(
			new Uint8Array([9, 8]),
		);
	});
});

describe("LocalStorage streaming upload", () => {
	let directory: string;

	afterEach(async () => {
		if (directory) await rm(directory, { recursive: true, force: true });
	});

	async function createStorage(): Promise<LocalStorage> {
		directory = await mkdtemp(join(tmpdir(), "emdash-local-storage-"));
		return new LocalStorage({ directory, baseUrl: "/media/" });
	}

	it("writes chunks to disk before EOF and publishes only the completed file", async () => {
		const storage = await createStorage();
		await storage.upload({ key: "clip.mp4", body: new Uint8Array([9]), contentType: "video/mp4" });
		let controller!: ReadableStreamDefaultController<Uint8Array>;
		const body = new ReadableStream<Uint8Array>({
			start(value) {
				controller = value;
			},
		});
		const upload = storage.upload({ key: "clip.mp4", body, contentType: "video/mp4" });
		const chunk = new Uint8Array(128 * 1024).fill(7);
		controller.enqueue(chunk);
		try {
			await expect
				.poll(async () => {
					const entries = await readdir(directory, { recursive: true });
					const sizes = await Promise.all(
						entries
							.filter((entry) => entry !== "clip.mp4")
							.map(async (entry) => {
								const info = await stat(join(directory, entry));
								return info.isFile() ? info.size : 0;
							}),
					);
					return sizes.reduce((sum, size) => sum + size, 0);
				})
				.toBe(chunk.byteLength);
			expect(await readFile(join(directory, "clip.mp4"))).toEqual(Buffer.from([9]));
		} finally {
			controller.close();
			await upload;
		}
		expect(await upload).toEqual({
			key: "clip.mp4",
			url: "/media/clip.mp4",
			size: chunk.byteLength,
		});
		expect(await readFile(join(directory, "clip.mp4"))).toEqual(Buffer.from(chunk));
		expect(await readdir(directory)).toEqual(["clip.mp4"]);
	});

	it.each([false, true])("cleans up a failed stream (existing target: %s)", async (existing) => {
		const storage = await createStorage();
		if (existing) {
			await storage.upload({
				key: "clip.mp4",
				body: new Uint8Array([9]),
				contentType: "video/mp4",
			});
		}
		let reads = 0;
		const failure = new Error("client disconnected");
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (reads++ === 0) controller.enqueue(new Uint8Array([1, 2, 3]));
				else controller.error(failure);
			},
		});
		await expect(
			storage.upload({ key: "clip.mp4", body, contentType: "video/mp4" }),
		).rejects.toMatchObject({ code: "UPLOAD_FAILED", cause: failure });
		expect(await readdir(directory)).toEqual(existing ? ["clip.mp4"] : []);
		if (existing) expect(await readFile(join(directory, "clip.mp4"))).toEqual(Buffer.from([9]));
	});

	it("cleans up when the completed file cannot be renamed", async () => {
		const storage = await createStorage();
		await mkdir(join(directory, "clip.mp4"));
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1]));
				controller.close();
			},
		});
		await expect(
			storage.upload({ key: "clip.mp4", body, contentType: "video/mp4" }),
		).rejects.toMatchObject({ code: "UPLOAD_FAILED" });
		expect(await readdir(directory)).toEqual(["clip.mp4"]);
	});

	it("stores an empty stream in nested directories", async () => {
		const storage = await createStorage();
		const result = await storage.upload({
			key: "nested/empty.bin",
			body: new ReadableStream({
				start(controller) {
					controller.close();
				},
			}),
			contentType: "application/octet-stream",
		});
		expect(result.size).toBe(0);
		expect(await readFile(join(directory, "nested/empty.bin"))).toEqual(Buffer.alloc(0));
		expect(await readdir(join(directory, "nested"))).toEqual(["empty.bin"]);
	});

	it.each([new Uint8Array([0, 1, 2, 3]).subarray(1, 3), Buffer.from([0, 1, 2, 3]).subarray(1, 3)])(
		"stores only the bytes in an array view",
		async (body) => {
			const storage = await createStorage();
			const result = await storage.upload({
				key: "view.bin",
				body,
				contentType: "application/octet-stream",
			});
			expect(result.size).toBe(2);
			expect(await readFile(join(directory, "view.bin"))).toEqual(Buffer.from([1, 2]));
		},
	);
});

describe("LocalStorage ranged download", () => {
	let directory: string | undefined;

	afterEach(async () => {
		if (directory) await rm(directory, { recursive: true, force: true });
	});

	async function storeClip(): Promise<LocalStorage> {
		directory = await mkdtemp(join(tmpdir(), "emdash-local-storage-"));
		const storage = new LocalStorage({ directory, baseUrl: "/media" });
		await storage.upload({
			key: "clip.mp4",
			body: new TextEncoder().encode("0123456789"),
			contentType: "video/mp4",
		});
		return storage;
	}

	it("reads only the requested bytes and reports the whole file's size", async () => {
		const storage = await storeClip();

		const result = await storage.download("clip.mp4", { range: { offset: 2, length: 3 } });

		expect(result).toMatchObject({ size: 10, range: { offset: 2, length: 3 } });
		expect(await new Response(result.body).text()).toBe("234");
	});

	it("returns the whole file for a range past its end", async () => {
		const storage = await storeClip();

		const result = await storage.download("clip.mp4", { range: { offset: 10 } });

		expect(result.range).toBeUndefined();
		expect(result.size).toBe(10);
		expect(await new Response(result.body).text()).toBe("0123456789");
	});
});
