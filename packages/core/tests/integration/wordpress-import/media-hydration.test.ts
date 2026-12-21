import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { GIF } = vi.hoisted(() => ({
	GIF: new Uint8Array(Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64")),
}));

vi.mock("#import/ssrf.js", () => ({
	validateExternalUrl: () => {},
	SsrfError: class SsrfError extends Error {},
	ssrfSafeFetch: async () =>
		new Response(GIF, { status: 200, headers: { "content-type": "image/gif" } }),
}));

import { importMediaWithProgress } from "../../../src/astro/routes/api/import/wordpress/media.js";
import { rewriteUrls } from "../../../src/astro/routes/api/import/wordpress/rewrite-urls.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import { createMediaProvider } from "../../../src/media/local-runtime.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import type { Storage } from "../../../src/storage/types.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const firstUrl = "https://wordpress.example/uploads/logo.gif";
const secondUrl =
	"https://cdn.wordpress.example/preview/private-grant?token=query-secret#fragment-secret";
const sourceSecrets = /private-grant|query-secret|fragment-secret/;

function fakeStorage(): Storage {
	return {
		async upload({ key, body }) {
			const bytes = body instanceof Uint8Array ? body : new Uint8Array(body as ArrayBuffer);
			return { key, url: `/m/${key}`, size: bytes.byteLength };
		},
		async download() {
			return { body: new ReadableStream(), size: 0, contentType: "image/gif" };
		},
		async delete() {},
		async exists() {
			return true;
		},
		async list() {
			return { items: [] };
		},
		async getSignedUploadUrl() {
			return { url: "/upload", key: "upload" };
		},
		getPublicUrl(key) {
			return `/m/${key}`;
		},
	};
}

describeEachDialect("WordPress import media hydration", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({ slug: "posts", label: "Posts" });
		await registry.createField("posts", {
			slug: "featured_image",
			label: "Featured image",
			type: "image",
		});
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it.each([
		["absent", undefined],
		["explicit", { alt: "Entry alt", caption: "Entry caption" }],
		["empty", { alt: "", caption: "" }],
	])(
		"does not backfill library descriptions when a deduplicated image is saved (%s)",
		async (_name, descriptions) => {
			const { db } = ctx;
			const storage = fakeStorage();
			const first = await importMediaWithProgress(
				[
					{
						id: 1,
						url: firstUrl,
						filename: "private-library-name.gif",
						mimeType: "image/gif",
						alt: "Library alt",
						caption: "Library caption",
					},
				],
				db,
				storage,
				() => {},
			);
			const second = await importMediaWithProgress(
				[{ id: 2, url: secondUrl, filename: "logo.gif", mimeType: "image/gif" }],
				db,
				storage,
				() => {},
			);

			expect(second.imported[0]?.mediaId).toBe(first.imported[0]?.mediaId);
			const media = await new MediaRepository(db).findById(first.imported[0]!.mediaId);
			expect(media).toMatchObject({ width: 1, height: 1, blurhash: null });

			const runtime = createTestRuntime(db);
			runtime.mediaProviders.set("local", createMediaProvider({ db }));
			const created = await runtime.handleContentCreate("posts", {
				slug: "deduplicated-gif",
				data: { featured_image: { provider: "external", id: "", src: secondUrl, ...descriptions } },
			});
			expect(created.success).toBe(true);
			if (!created.success) return;

			const rewritten = await rewriteUrls(db, second.urlMap, (id) => runtime.getMediaProvider(id), {
				importedEntries: new Set([`posts:${created.data.item.id}`]),
			});
			expect(rewritten.errors).toEqual([]);
			const read = await runtime.handleContentGet("posts", created.data.item.id);
			expect(read.success).toBe(true);
			if (!read.success) return;
			const beforeSave = read.data.item.data.featured_image;
			expect(beforeSave).toMatchObject({
				provider: "local",
				id: first.imported[0]!.mediaId,
				width: 1,
				height: 1,
				meta: { storageKey: media!.storageKey },
			});
			expect(beforeSave).not.toHaveProperty("filename");
			expect(JSON.stringify(beforeSave)).not.toMatch(sourceSecrets);
			expect(beforeSave).not.toHaveProperty("alt", "Library alt");
			expect(beforeSave).not.toHaveProperty("caption", "Library caption");
			expect(beforeSave).not.toHaveProperty("meta.caption", "Library caption");

			const updated = await runtime.handleContentUpdate("posts", created.data.item.id, {
				data: { featured_image: beforeSave },
			});
			expect(updated.success).toBe(true);
			if (!updated.success) return;
			const saved = updated.data.item.data.featured_image;
			expect(saved).toMatchObject({
				provider: "local",
				id: first.imported[0]!.mediaId,
				width: 1,
				height: 1,
				meta: { storageKey: media!.storageKey },
			});
			expect(saved).not.toHaveProperty("filename");
			expect(JSON.stringify(saved)).not.toMatch(sourceSecrets);
			expect(saved).not.toHaveProperty("alt", "Library alt");
			expect(saved).not.toHaveProperty("caption", "Library caption");
			expect(saved).not.toHaveProperty("meta.caption", "Library caption");
			if (descriptions) expect(saved).toMatchObject(descriptions);

			const published = await runtime.handleContentPublish("posts", created.data.item.id);
			expect(published.success).toBe(true);
			if (!published.success) return;
			const revision = await runtime.handleRevisionList("posts", created.data.item.id);
			expect(revision.success).toBe(true);
			if (!revision.success) return;
			const liveRevision = revision.data.items.find(
				(item) => item.id === published.data.item.liveRevisionId,
			);
			expect(liveRevision).toBeDefined();
			const revisionImage = liveRevision?.data.featured_image;
			expect(JSON.stringify(revisionImage)).not.toMatch(sourceSecrets);
			expect(revisionImage).toMatchObject({
				provider: "local",
				id: first.imported[0]!.mediaId,
				width: 1,
				height: 1,
				meta: { storageKey: media!.storageKey },
			});
			expect(revisionImage).not.toHaveProperty("filename");
			expect(revisionImage).not.toHaveProperty("alt", "Library alt");
			expect(revisionImage).not.toHaveProperty("caption", "Library caption");
			expect(revisionImage).not.toHaveProperty("meta.caption", "Library caption");
			if (descriptions) expect(revisionImage).toMatchObject(descriptions);
		},
	);
});
