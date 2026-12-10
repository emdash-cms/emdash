import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleMediaCreate } from "../../../src/api/handlers/media.js";
import { POST as postMedia } from "../../../src/astro/routes/api/media.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import type { Database } from "../../../src/database/types.js";
import { streamedRequest } from "../../utils/streamed-request.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

function buildContext(
	db: Kysely<Database>,
	request: Request,
	upload: ReturnType<typeof vi.fn>,
	maxUploadSize: number,
): APIContext {
	return {
		params: {},
		url: new URL(request.url),
		request,
		locals: {
			emdash: {
				db,
				config: { maxUploadSize },
				storage: { upload },
				handleMediaCreate: (input: Parameters<typeof handleMediaCreate>[1]) =>
					handleMediaCreate(db, input),
			},
			user: { id: "author-1", email: "author@example.com", name: "Author", role: 30 },
		},
	} as unknown as APIContext;
}

describe("direct media upload size limit", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("stops reading a body without Content-Length once it passes the upload size limit", async () => {
		const upload = vi.fn();
		const form = new FormData();
		form.set("file", new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" }));
		form.set("padding", "x".repeat(256 * 1024));
		const { request, progress } = await streamedRequest(
			new Request("http://localhost/_emdash/api/media", {
				method: "POST",
				headers: { "X-EmDash-Request": "1" },
				body: form,
			}),
		);

		const response = await postMedia(buildContext(db, request, upload, 1024));

		expect(response.status).toBe(413);
		expect(upload).not.toHaveBeenCalled();
		const { sent, total, cancelled } = progress();
		expect(cancelled).toBe(true);
		expect(sent).toBeLessThan(total);
		expect((await new MediaRepository(db).findMany()).items).toHaveLength(0);
	});
});
