import { afterEach, beforeEach, expect, it } from "vitest";

import { handleContentCreate, handleContentUpdate } from "../../../src/api/handlers/content.js";
import { handleMediaRegisterUpload } from "../../../src/api/handlers/media.js";
import { handleSitemapData } from "../../../src/api/handlers/seo.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import { SeoRepository } from "../../../src/database/repositories/seo.js";
import { getSeoMeta } from "../../../src/seo/index.js";
import {
	asInlineTransaction,
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";
import { createMemoryStorage } from "../../utils/transfer/memory-storage.js";

describeEachDialect("SEO image writes", (dialect) => {
	let ctx: DialectTestContext;
	let seo: SeoRepository;
	let media: MediaRepository;
	let contentId: string;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		seo = new SeoRepository(ctx.db);
		media = new MediaRepository(ctx.db);
		await ctx.db
			.updateTable("_emdash_collections")
			.set({ has_seo: 1 })
			.where("slug", "=", "post")
			.execute();
		const post = await new ContentRepository(ctx.db).create({
			type: "post",
			slug: "sharing-image",
			status: "published",
			data: { title: "Sharing image" },
		});
		contentId = post.id;
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("stores a media ID submitted through content_update as a storage-key URL", async () => {
		const image = await media.create({
			filename: "share.webp",
			mimeType: "image/webp",
			storageKey: "different-upload-key.webp",
		});
		const result = await handleContentUpdate(ctx.db, "post", contentId, {
			seo: { image: image.id },
		});
		expect(result.success).toBe(true);
		const stored = await seo.get("post", contentId);
		expect(stored.image).toBe("/_emdash/api/media/file/different-upload-key.webp");
		const meta = getSeoMeta({ seo: stored, data: {} }, { siteUrl: "https://example.com" });
		expect(meta.ogImage).toBe(
			"https://example.com/_emdash/api/media/file/different-upload-key.webp",
		);
		const sitemap = await handleSitemapData(ctx.db, "post");
		expect(sitemap.success).toBe(true);
		expect(sitemap.data?.collections[0]?.entries[0]?.image).toBe(stored.image);
	});

	it("normalizes content_create and encodes storage key path segments", async () => {
		const image = await media.create({
			filename: "share.webp",
			mimeType: "image/webp",
			storageKey: "folder/share #1%.webp",
		});
		const result = await handleContentCreate(ctx.db, "post", {
			data: { title: "New post" },
			seo: { image: image.id },
		});
		expect(result.success).toBe(true);
		expect(result.data?.item.seo?.image).toBe(
			"/_emdash/api/media/file/folder/share%20%231%25.webp",
		);
	});

	it("keeps the SEO modification date when a media ID resolves to the saved URL", async () => {
		const image = await media.create({
			filename: "share.webp",
			mimeType: "image/webp",
			storageKey: "share.webp",
		});
		await seo.upsert("post", contentId, { image: "/_emdash/api/media/file/share.webp" });
		const timestamp = "2024-01-01T00:00:00.000Z";
		await ctx.db
			.updateTable("_emdash_seo")
			.set({ updated_at: timestamp })
			.where("content_id", "=", contentId)
			.execute();
		const input = { image: image.id };
		await seo.upsert("post", contentId, input);
		expect(input.image).toBe(image.id);
		const row = await ctx.db
			.selectFrom("_emdash_seo")
			.select("updated_at")
			.where("content_id", "=", contentId)
			.executeTakeFirstOrThrow();
		expect(row.updated_at).toBe(timestamp);
	});

	it("preserves URLs, legacy storage keys, omitted images, and explicit clearing", async () => {
		for (const image of [
			"https://cdn.example.com/share.webp",
			"/_emdash/api/media/file/share.webp",
			"//cdn.example.com/share.webp",
			"share.webp",
			"",
		]) {
			await seo.upsert("post", contentId, { image });
			expect((await seo.upsert("post", contentId, { title: "Updated" })).image).toBe(image);
		}
		expect((await seo.upsert("post", contentId, { image: null })).image).toBeNull();
	});

	it.each(["pending", "failed"] as const)(
		"preserves %s upload IDs without introducing a validation failure after content writes",
		async (status) => {
			const image = await media.create({
				filename: "share.webp",
				mimeType: "image/webp",
				storageKey: "not-ready.webp",
				status,
			});
			const result = await handleContentUpdate(asInlineTransaction(ctx.db), "post", contentId, {
				data: { title: "Updated with upload" },
				seo: { image: image.id },
			});
			expect(result.success).toBe(true);
			expect((await seo.get("post", contentId)).image).toBe(image.id);
		},
	);

	it("keeps a pending signed-upload ID repairable after confirmation retires its temporary key", async () => {
		const storage = createMemoryStorage();
		const body = new Uint8Array([1, 2, 3]);
		const temporaryKey = "signed-upload-target.webp";
		const image = await media.createPending({
			filename: "share.webp",
			mimeType: "image/webp",
			size: body.byteLength,
			storageKey: temporaryKey,
		});
		await storage.upload({ key: temporaryKey, body, contentType: "image/webp" });
		await seo.upsert("post", contentId, { image: image.id });

		const confirmed = await handleMediaRegisterUpload(ctx.db, storage, {
			storageKey: temporaryKey,
		});
		if (!confirmed.success) throw new Error(confirmed.error.message);
		const permanentKey = confirmed.data.item.storageKey;
		expect(permanentKey).not.toBe(temporaryKey);
		expect(await storage.exists(temporaryKey)).toBe(false);
		expect(await storage.exists(permanentKey)).toBe(true);
		const stored = await seo.get("post", contentId);
		expect(stored.image).toBe(image.id);

		const repaired = await seo.upsert("post", contentId, { image: stored.image });
		expect(repaired.image).toBe(`/_emdash/api/media/file/${permanentKey}`);
		expect(getSeoMeta({ seo: repaired, data: {} }).ogImage).toBe(repaired.image);
	});

	it("preserves unknown ULIDs for legacy storage keys and stale references", async () => {
		const image = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
		const result = await handleContentUpdate(ctx.db, "post", contentId, {
			seo: { image },
		});
		expect(result.success).toBe(true);
		expect((await seo.get("post", contentId)).image).toBe(image);
		await seo.copyForDuplicate("post", contentId, "duplicate-post");
		expect((await seo.get("post", "duplicate-post")).image).toBe(image);
	});
});
