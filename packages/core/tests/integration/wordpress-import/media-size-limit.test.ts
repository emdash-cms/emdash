import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const remote = vi.hoisted(() => ({ cancelled: false, chunksSent: 0 }));

vi.mock("#import/ssrf.js", () => ({
	validateExternalUrl: () => {},
	SsrfError: class SsrfError extends Error {},
	ssrfSafeFetch: async () =>
		new Response(
			new ReadableStream<Uint8Array>({
				pull(controller) {
					if (remote.chunksSent === 64) return controller.close();
					remote.chunksSent++;
					controller.enqueue(new Uint8Array(1024));
				},
				cancel() {
					remote.cancelled = true;
				},
			}),
			{ status: 200, headers: { "content-type": "image/jpeg" } },
		),
}));

import { importMediaWithProgress } from "../../../src/astro/routes/api/import/wordpress/media.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import type { Database } from "../../../src/database/types.js";
import type { Storage } from "../../../src/storage/types.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

describe("WordPress import — media size limit", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		remote.cancelled = false;
		remote.chunksSent = 0;
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("stops downloading an attachment larger than the upload size limit", async () => {
		const upload = vi.fn();
		const url = "https://cdn.example.com/huge.jpg";

		const result = await importMediaWithProgress(
			[{ id: 1, url, filename: "huge.jpg", mimeType: "image/jpeg" }],
			db,
			{ upload } as unknown as Storage,
			() => {},
			false,
			8 * 1024,
		);

		expect(result.imported).toHaveLength(0);
		expect(result.failed).toEqual([
			{ wpId: 1, originalUrl: url, error: "File exceeds the upload size limit" },
		]);
		expect(upload).not.toHaveBeenCalled();
		expect(remote.cancelled).toBe(true);
		expect(remote.chunksSent).toBeLessThan(64);
		const media = await new MediaRepository(db).findMany({ limit: 10 });
		expect(media.items).toHaveLength(0);
	});
});
