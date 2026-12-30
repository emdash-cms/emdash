import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleMediaCreate } from "../../../src/api/handlers/media.js";
import { POST as postMedia } from "../../../src/astro/routes/api/media.js";
import { POST as postUploadUrl } from "../../../src/astro/routes/api/media/upload-url.js";
import { MediaFolderRepository } from "../../../src/database/repositories/media-folders.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import type { Database } from "../../../src/database/types.js";
import { waitForDeferredTasks } from "../../../src/deferred-tasks.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import type { MediaAfterUploadEvent } from "../../../src/plugins/types.js";
import { computeContentHash } from "../../../src/utils/hash.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const bytes = new Uint8Array([1, 2, 3]);

function uploadRequest(
	deduplicate?: string,
	folderId?: string,
	ensureUniqueFilename?: string,
	filename = "photo.png",
	fields: Record<string, string | Blob> = {},
): Request {
	const form = new FormData();
	form.set("file", new File([bytes], filename, { type: "image/png" }));
	if (deduplicate !== undefined) form.set("deduplicate", deduplicate);
	if (folderId !== undefined) form.set("folderId", folderId);
	if (ensureUniqueFilename !== undefined) {
		form.set("ensureUniqueFilename", ensureUniqueFilename);
	}
	for (const [name, value] of Object.entries(fields)) form.set(name, value);
	return new Request("http://localhost/_emdash/api/media", {
		method: "POST",
		headers: { "X-EmDash-Request": "1" },
		body: form,
	});
}

function buildContext(
	db: Kysely<Database>,
	request: Request,
	upload: ReturnType<typeof vi.fn>,
	hooks?: unknown,
	handleCreate?: unknown,
): APIContext {
	return {
		params: {},
		url: new URL(request.url),
		request,
		locals: {
			emdash: {
				db,
				config: {},
				storage: { upload },
				handleMediaCreate:
					handleCreate ??
					((input: Parameters<typeof handleMediaCreate>[1]) => handleMediaCreate(db, input)),
				hooks,
			},
			user: { id: "author-1", email: "author@example.com", name: "Author", role: 30 },
		},
	} as unknown as APIContext;
}

describe("direct media upload deduplication", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	async function createExisting() {
		return new MediaRepository(db).create({
			filename: "existing.png",
			mimeType: "image/png",
			size: bytes.byteLength,
			storageKey: "existing.png",
			contentHash: await computeContentHash(bytes),
		});
	}

	it("deduplicates matching bytes by default", async () => {
		const existing = await createExisting();
		const upload = vi.fn();

		const response = await postMedia(buildContext(db, uploadRequest(), upload));

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			data: { item: { id: existing.id, storageKey: existing.storageKey }, deduplicated: true },
		});
		expect(upload).not.toHaveBeenCalled();
	});

	it("attributes a direct multipart upload to the authenticated admin", async () => {
		const afterUploadEvents: MediaAfterUploadEvent[] = [];
		const plugin = definePlugin({
			id: "multipart-actor-probe",
			version: "1.0.0",
			capabilities: ["media:read", "media:write"],
			hooks: {
				"media:afterUpload": async (event) => {
					afterUploadEvents.push(event);
				},
			},
		});
		const runtime = createTestRuntime(db, { plugins: [plugin] });
		const upload = vi.fn().mockResolvedValue({ key: "unused", url: "", size: bytes.byteLength });

		const response = await postMedia(
			buildContext(
				db,
				uploadRequest("false"),
				upload,
				runtime.hooks,
				runtime.handleMediaCreate.bind(runtime),
			),
		);

		expect(response.status).toBe(201);
		await waitForDeferredTasks();
		expect(afterUploadEvents).toHaveLength(1);
		expect(afterUploadEvents[0]?.actor).toEqual({
			id: "author-1",
			role: 30,
			source: "api",
		});
	});

	it("creates a distinct item and storage key when deduplication is disabled", async () => {
		const existing = await createExisting();
		const upload = vi.fn().mockResolvedValue({ key: "unused", url: "", size: bytes.byteLength });

		const response = await postMedia(buildContext(db, uploadRequest("false"), upload));

		expect(response.status).toBe(201);
		const body = (await response.json()) as {
			data: { item: { id: string; storageKey: string }; deduplicated?: boolean };
		};
		expect(body.data.deduplicated).toBeUndefined();
		expect(body.data.item.id).not.toBe(existing.id);
		expect(body.data.item.storageKey).not.toBe(existing.storageKey);
		expect((await new MediaRepository(db).findMany()).items).toHaveLength(2);
		expect(upload).toHaveBeenCalledOnce();
	});

	it("allocates an unused filename for a direct upload", async () => {
		const repo = new MediaRepository(db);
		await repo.create({
			filename: "photo-square.png",
			mimeType: "image/png",
			storageKey: "existing-square.png",
		});
		await repo.create({
			filename: "photo-square-2.png",
			mimeType: "image/png",
			storageKey: "existing-square-2.png",
		});
		const upload = vi.fn().mockResolvedValue({ key: "unused", url: "", size: bytes.byteLength });

		const response = await postMedia(
			buildContext(db, uploadRequest("false", undefined, "true", "photo-square.png"), upload),
		);

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			data: { item: { filename: "photo-square-3.png" } },
		});
	});

	it("creates a distinct item in the requested folder", async () => {
		const folder = await new MediaFolderRepository(db).create("Editorial");
		const upload = vi.fn().mockResolvedValue({ key: "unused", url: "", size: bytes.byteLength });

		const response = await postMedia(buildContext(db, uploadRequest("false", folder.id), upload));

		expect(response.status).toBe(201);
		const body = (await response.json()) as { data: { item: { id: string; folderId: string } } };
		expect(body.data.item.folderId).toBe(folder.id);
		expect(await new MediaRepository(db).findById(body.data.item.id)).toMatchObject({
			folderId: folder.id,
		});
	});

	it("creates a pending signed upload in the requested folder", async () => {
		const folder = await new MediaFolderRepository(db).create("Editorial");
		const request = new Request("http://localhost/_emdash/api/media/upload-url", {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
			body: JSON.stringify({
				filename: "crop.png",
				contentType: "image/png",
				size: bytes.byteLength,
				deduplicate: false,
				folderId: folder.id,
			}),
		});
		const response = await postUploadUrl({
			request,
			locals: {
				emdash: {
					db,
					config: {},
					storage: {
						getSignedUploadUrl: vi.fn().mockResolvedValue({
							url: "https://uploads.example/crop.png",
							method: "PUT",
							headers: {},
							expiresAt: new Date(Date.now() + 60_000),
						}),
					},
				},
				user: { id: "author-1", email: "author@example.com", name: "Author", role: 30 },
			},
		} as unknown as APIContext);

		expect(response.status).toBe(200);
		const body = (await response.json()) as { data: { mediaId: string } };
		expect(await new MediaRepository(db).findById(body.data.mediaId)).toMatchObject({
			folderId: folder.id,
			status: "pending",
		});
	});

	it("allocates an unused filename for a signed upload", async () => {
		const repo = new MediaRepository(db);
		await repo.create({
			filename: "crop-square.png",
			mimeType: "image/png",
			storageKey: "existing-crop.png",
		});
		const request = new Request("http://localhost/_emdash/api/media/upload-url", {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
			body: JSON.stringify({
				filename: "crop-square.png",
				contentType: "image/png",
				size: bytes.byteLength,
				deduplicate: false,
				ensureUniqueFilename: true,
			}),
		});
		const response = await postUploadUrl({
			request,
			locals: {
				emdash: {
					db,
					config: {},
					storage: {
						getSignedUploadUrl: vi.fn().mockResolvedValue({
							url: "https://uploads.example/crop-square-2.png",
							method: "PUT",
							headers: {},
							expiresAt: new Date(Date.now() + 60_000),
						}),
					},
				},
				user: { id: "author-1", email: "author@example.com", name: "Author", role: 30 },
			},
		} as unknown as APIContext);

		expect(response.status).toBe(200);
		const body = (await response.json()) as { data: { mediaId: string } };
		expect(await repo.findById(body.data.mediaId)).toMatchObject({
			filename: "crop-square-2.png",
			status: "pending",
		});
	});

	describe("alt text and caption", () => {
		const metadataUpload = (fields: Record<string, string | Blob>) =>
			uploadRequest(undefined, undefined, undefined, undefined, fields);

		it("stores the alt text and caption sent with the file", async () => {
			const upload = vi.fn().mockResolvedValue({ key: "unused", url: "", size: bytes.byteLength });

			const response = await postMedia(
				buildContext(db, metadataUpload({ alt: "A red bicycle", caption: "Photo: Ana" }), upload),
			);

			expect(response.status).toBe(201);
			const body = (await response.json()) as { data: { item: { id: string } } };
			expect(await new MediaRepository(db).findById(body.data.item.id)).toMatchObject({
				alt: "A red bicycle",
				caption: "Photo: Ana",
			});
		});

		it("stores empty alt text and caption as null", async () => {
			const upload = vi.fn().mockResolvedValue({ key: "unused", url: "", size: bytes.byteLength });

			const response = await postMedia(
				buildContext(db, metadataUpload({ alt: "", caption: "" }), upload),
			);

			expect(response.status).toBe(201);
			const body = (await response.json()) as { data: { item: { id: string } } };
			expect(await new MediaRepository(db).findById(body.data.item.id)).toMatchObject({
				alt: null,
				caption: null,
			});
		});

		it.each(["alt", "caption"])("rejects a file sent as the %s field", async (field) => {
			const upload = vi.fn();

			const response = await postMedia(
				buildContext(db, metadataUpload({ [field]: new Blob(["x"]) }), upload),
			);

			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
			expect(upload).not.toHaveBeenCalled();
		});
	});

	it("rejects any multipart deduplication value other than true or false", async () => {
		await createExisting();
		const upload = vi.fn();

		const response = await postMedia(buildContext(db, uploadRequest("False"), upload));

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
		expect(upload).not.toHaveBeenCalled();
	});
});
