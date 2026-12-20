import type { Kysely } from "kysely";
import { sql } from "kysely";
import { ulid } from "ulidx";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { exportSeed } from "../../../src/cli/commands/export-seed.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import { RedirectRepository } from "../../../src/database/repositories/redirect.js";
import type { Database } from "../../../src/database/types.js";
import { setDefaultDnsResolver } from "../../../src/import/ssrf.js";
import { BlockTypeRegistry } from "../../../src/schema/block-type-registry.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { applySeed } from "../../../src/seed/apply.js";
import type { SeedFile } from "../../../src/seed/types.js";
import { getSiteSettingsWithDb, setSiteSettings } from "../../../src/settings/index.js";
import type { Storage, UploadOptions } from "../../../src/storage/types.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const MEDIA_BASE_URL = "https://source.example.com";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

let previousResolver: ReturnType<typeof setDefaultDnsResolver> | undefined;
beforeAll(() => {
	previousResolver = setDefaultDnsResolver(async () => ["93.184.216.34"]);
});
afterAll(() => {
	setDefaultDnsResolver(previousResolver ?? null);
});

function createMemoryStorage(): Storage & { uploads: UploadOptions[] } {
	const uploads: UploadOptions[] = [];
	return {
		uploads,
		async upload(options) {
			uploads.push(options);
		},
		async download(key) {
			const upload = uploads.find((u) => u.key === key);
			if (!upload) throw new Error(`Not found: ${key}`);
			return { body: upload.body, contentType: upload.contentType };
		},
		async delete() {},
		async exists(key) {
			return uploads.some((u) => u.key === key);
		},
		getPublicUrl(key) {
			return `https://storage.example.com/${key}`;
		},
	} as Storage & { uploads: UploadOptions[] };
}

function pngResponse(): Response {
	return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
		status: 200,
		headers: { "content-type": "image/png" },
	});
}

async function applyToFreshDatabase(
	seed: SeedFile,
	run: (restored: Kysely<Database>) => Promise<void>,
): Promise<void> {
	const restored = await setupTestDatabase();
	try {
		await applySeed(restored, structuredClone(seed), {
			includeContent: true,
			storage: createMemoryStorage(),
		});
		await run(restored);
	} finally {
		await teardownTestDatabase(restored);
	}
}

describe("exportSeed → applySeed round trip", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		mockFetch.mockReset();
		mockFetch.mockImplementation(async () => pngResponse());
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("warns and skips a legacy archive pattern while restoring the other SEO settings", async () => {
		const seo = { authorUrlPattern: "/legacy-static-path", robotsTxt: "Keep" };
		await setSiteSettings({ seo }, db);
		const warn = vi.fn();
		const seed = await exportSeed(db, undefined, { warn });
		await applyToFreshDatabase(seed, async (restored) => {
			expect((await getSiteSettingsWithDb(restored)).seo).toEqual({ robotsTxt: "Keep" });
		});
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("settings.seo.authorUrlPattern"));
		expect((await getSiteSettingsWithDb(db)).seo).toEqual(seo);
	});

	it("restores a supported author archive pattern", async () => {
		const seo = { authorUrlPattern: "/writers/{slug}/" };
		await setSiteSettings({ seo }, db);
		await applyToFreshDatabase(await exportSeed(db), async (restored) => {
			expect((await getSiteSettingsWithDb(restored)).seo).toEqual(seo);
		});
	});

	it("restores sections", async () => {
		const now = new Date().toISOString();
		await db
			.insertInto("_emdash_sections")
			.values([
				{
					id: ulid(),
					slug: "hero-banner",
					title: "Hero banner",
					description: "Large intro block",
					keywords: JSON.stringify(["hero", "intro"]),
					content: JSON.stringify([
						{ _type: "block", _key: "a1", children: [{ _type: "span", _key: "s1", text: "Hi" }] },
					]),
					preview_media_id: null,
					source: "user",
					theme_id: null,
					created_at: now,
					updated_at: now,
				},
				{
					id: ulid(),
					slug: "imported-cta",
					title: "Imported CTA",
					description: null,
					keywords: null,
					content: JSON.stringify([]),
					preview_media_id: null,
					source: "import",
					theme_id: null,
					created_at: now,
					updated_at: now,
				},
			])
			.execute();

		const seed = await exportSeed(db);

		await applyToFreshDatabase(seed, async (restored) => {
			const sections = await restored
				.selectFrom("_emdash_sections")
				.select(["slug", "title", "description", "keywords", "content", "source"])
				.orderBy("slug")
				.execute();
			expect(sections).toEqual([
				{
					slug: "hero-banner",
					title: "Hero banner",
					description: "Large intro block",
					keywords: JSON.stringify(["hero", "intro"]),
					content: JSON.stringify([
						{ _type: "block", _key: "a1", children: [{ _type: "span", _key: "s1", text: "Hi" }] },
					]),
					source: "user",
				},
				{
					slug: "imported-cta",
					title: "Imported CTA",
					description: null,
					keywords: null,
					content: "[]",
					source: "import",
				},
			]);
		});
	});

	it("leaves out sections whose slug a seed cannot carry", async () => {
		const now = new Date().toISOString();
		await db
			.insertInto("_emdash_sections")
			.values(
				["valid-slug", "wp_block_slug"].map((slug) => ({
					id: ulid(),
					slug,
					title: slug,
					description: null,
					keywords: null,
					content: "[]",
					preview_media_id: null,
					source: "import",
					theme_id: null,
					created_at: now,
					updated_at: now,
				})),
			)
			.execute();

		const warnings: string[] = [];
		const seed = await exportSeed(db, undefined, { warn: (message) => warnings.push(message) });

		expect(seed.sections?.map((s) => s.slug)).toEqual(["valid-slug"]);
		expect(warnings).toEqual([expect.stringContaining('"wp_block_slug"')]);
		await applyToFreshDatabase(seed, async () => {});
	});

	it("exports one redirect per source when older rows share a source", async () => {
		const redirects = new RedirectRepository(db);
		await redirects.create({ source: "/dup", destination: "/current" });
		// Duplicate sources survive only from before the source guard existed;
		// the guard trigger would otherwise claim the uniqueness slot.
		await sql`DROP TRIGGER emdash_redirect_guard_insert`.execute(db);
		const now = new Date().toISOString();
		await db
			.insertInto("_emdash_redirects")
			.values({
				id: ulid(),
				source: "/dup",
				destination: "/stale",
				type: 301,
				is_pattern: 0,
				enabled: 1,
				hits: 0,
				last_hit_at: null,
				group_name: null,
				auto: 0,
				config_revision: ulid(),
				source_guard: 0,
				write_generation: 0,
				created_at: now,
				updated_at: now,
			})
			.execute();

		const warnings: string[] = [];
		const seed = await exportSeed(db, undefined, { warn: (message) => warnings.push(message) });

		expect(seed.redirects).toEqual([{ source: "/dup", destination: "/current", type: 301 }]);
		expect(warnings).toEqual([expect.stringContaining('"/dup"')]);
		await applyToFreshDatabase(seed, async () => {});
	});

	it("restores redirects", async () => {
		const redirects = new RedirectRepository(db);
		await redirects.create({ source: "/old", destination: "/new", type: 302 });
		await redirects.create({
			source: "/legacy/[slug]",
			destination: "/blog/[slug]",
			enabled: false,
			groupName: "migration",
		});

		const seed = await exportSeed(db);

		await applyToFreshDatabase(seed, async (restored) => {
			const rows = await restored
				.selectFrom("_emdash_redirects")
				.select(["source", "destination", "type", "enabled", "group_name", "is_pattern"])
				.orderBy("source")
				.execute();
			expect(rows).toEqual([
				{
					source: "/legacy/[slug]",
					destination: "/blog/[slug]",
					type: 301,
					enabled: 0,
					group_name: "migration",
					is_pattern: 1,
				},
				{
					source: "/old",
					destination: "/new",
					type: 302,
					enabled: 1,
					group_name: null,
					is_pattern: 0,
				},
			]);
		});
	});

	it("leaves out terminal redirects the seed format cannot represent", async () => {
		const redirects = new RedirectRepository(db);
		await redirects.create({ source: "/kept", destination: "/target" });
		await redirects.create({ source: "/gone", destination: "", type: 410 });

		const warnings: string[] = [];
		const seed = await exportSeed(db, undefined, { warn: (message) => warnings.push(message) });

		expect(seed.redirects?.map((r) => r.source)).toEqual(["/kept"]);
		expect(warnings).toEqual([expect.stringContaining('"/gone"')]);
		await applyToFreshDatabase(seed, async () => {});
	});

	it("points menu items at the restored content", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "pages", label: "Pages" });
		await registry.createField("pages", { slug: "title", label: "Title", type: "string" });
		await registry.createCollection({ slug: "products", label: "Products" });
		await registry.createField("products", { slug: "title", label: "Title", type: "string" });

		const contentRepo = new ContentRepository(db);
		const about = await contentRepo.create({
			type: "pages",
			slug: "about",
			status: "published",
			data: { title: "About" },
		});
		const widget = await contentRepo.create({
			type: "products",
			slug: "widget",
			status: "published",
			data: { title: "Widget" },
		});

		const menuId = ulid();
		await db
			.insertInto("_emdash_menus")
			.values({ id: menuId, name: "primary", label: "Primary", locale: "en" })
			.execute();
		await db
			.insertInto("_emdash_menu_items")
			.values([
				{
					id: ulid(),
					menu_id: menuId,
					sort_order: 0,
					type: "page",
					reference_collection: "pages",
					reference_id: about.translationGroup ?? about.id,
					label: "About",
					locale: "en",
				},
				{
					id: ulid(),
					menu_id: menuId,
					sort_order: 1,
					type: "collection",
					reference_collection: "products",
					reference_id: widget.translationGroup ?? widget.id,
					label: "Widget",
					locale: "en",
				},
				{
					id: ulid(),
					menu_id: menuId,
					sort_order: 2,
					type: "collection",
					reference_collection: "products",
					reference_id: null,
					label: "All products",
					locale: "en",
				},
			])
			.execute();

		const seed = await exportSeed(db, "all");

		await applyToFreshDatabase(seed, async (restored) => {
			const restoredRepo = new ContentRepository(restored);
			const restoredAbout = await restoredRepo.findBySlug("pages", "about");
			const restoredWidget = await restoredRepo.findBySlug("products", "widget");

			const items = await restored
				.selectFrom("_emdash_menu_items")
				.select(["label", "type", "reference_collection", "reference_id"])
				.orderBy("sort_order")
				.execute();
			expect(items).toEqual([
				{
					label: "About",
					type: "page",
					reference_collection: "pages",
					reference_id: restoredAbout?.translationGroup,
				},
				{
					label: "Widget",
					type: "collection",
					reference_collection: "products",
					reference_id: restoredWidget?.translationGroup,
				},
				{
					label: "All products",
					type: "collection",
					reference_collection: "products",
					reference_id: null,
				},
			]);
		});
	});

	it("points a menu item at the translation group of multi-locale content", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "pages", label: "Pages" });
		await registry.createField("pages", { slug: "title", label: "Title", type: "string" });

		const contentRepo = new ContentRepository(db);
		const about = await contentRepo.create({
			type: "pages",
			slug: "about",
			status: "published",
			locale: "en",
			data: { title: "About" },
		});
		await contentRepo.create({
			type: "pages",
			slug: "a-propos",
			status: "published",
			locale: "fr",
			translationOf: about.id,
			data: { title: "À propos" },
		});

		const menuId = ulid();
		await db
			.insertInto("_emdash_menus")
			.values({ id: menuId, name: "primary", label: "Primary", locale: "fr" })
			.execute();
		await db
			.insertInto("_emdash_menu_items")
			.values({
				id: ulid(),
				menu_id: menuId,
				sort_order: 0,
				type: "page",
				reference_collection: "pages",
				reference_id: about.translationGroup ?? about.id,
				label: "À propos",
				locale: "fr",
			})
			.execute();

		const seed = await exportSeed(db, "all");

		await applyToFreshDatabase(seed, async (restored) => {
			const restoredRepo = new ContentRepository(restored);
			const restoredEn = await restoredRepo.findBySlug("pages", "about", "en");
			const restoredFr = await restoredRepo.findBySlug("pages", "a-propos", "fr");
			expect(restoredFr?.translationGroup).toBe(restoredEn?.translationGroup);

			const item = await restored
				.selectFrom("_emdash_menu_items")
				.select("reference_id")
				.executeTakeFirstOrThrow();
			expect(item.reference_id).toBe(restoredEn?.translationGroup);
		});
	});

	describe("media", () => {
		async function createMediaSite(
			libraryCaption: string | null = "Library caption",
		): Promise<{ storageKey: string }> {
			const registry = new SchemaRegistry(db);
			await registry.createCollection({ slug: "posts", label: "Posts" });
			await registry.createField("posts", { slug: "title", label: "Title", type: "string" });
			await registry.createField("posts", { slug: "cover", label: "Cover", type: "image" });
			await registry.createField("posts", {
				slug: "attachment",
				label: "Attachment",
				type: "file",
			});
			await registry.createField("posts", {
				slug: "slides",
				label: "Slides",
				type: "repeater",
				validation: {
					subFields: [
						{ slug: "caption", label: "Caption", type: "string" },
						{ slug: "photo", label: "Photo", type: "image" },
					],
				},
			});

			const storageKey = `${ulid()}.png`;
			const media = await new MediaRepository(db).create({
				filename: "cover.png",
				mimeType: "image/png",
				storageKey,
				alt: "A cover",
				caption: libraryCaption ?? undefined,
				status: "ready",
			});
			const value = {
				provider: "local",
				id: media.id,
				filename: "cover.png",
				meta: { storageKey },
			};

			await new ContentRepository(db).create({
				type: "posts",
				slug: "hello",
				status: "published",
				data: {
					title: "Hello",
					cover: { ...value, caption: "Per-use cover" },
					attachment: { ...value, caption: "" },
					slides: [{ caption: "First", photo: value }],
				},
			});

			return { storageKey };
		}

		it("exports and restores media nested in content values", async () => {
			const { storageKey } = await createMediaSite();
			const media = await db
				.selectFrom("media")
				.select(["id", "filename"])
				.where("storage_key", "=", storageKey)
				.executeTakeFirstOrThrow();
			const mediaValue = {
				provider: "local",
				id: media.id,
				filename: media.filename,
				meta: { storageKey },
				alt: "Nested alt",
				caption: "Nested caption",
			};
			const inlineAsset = {
				_type: "reference",
				_ref: media.id,
				url: "/old/inline.png",
				provider: "local",
			};
			const nonImageBlocks = [
				{ _type: "video", asset: { _ref: media.id, url: "/old/video.mp4" } },
				{ _type: "custom", asset: { _ref: media.id, url: "/old/custom" } },
			];
			const registry = new SchemaRegistry(db);
			await new BlockTypeRegistry(db).createBlockType({
				slug: "hero",
				label: "Hero",
				fields: [
					{ slug: "image", label: "Image", type: "image" },
					{ slug: "heading", label: "Heading", type: "string" },
				],
			});
			await registry.createField("posts", { slug: "body", label: "Body", type: "portableText" });
			await registry.createField("posts", {
				slug: "layout",
				label: "Layout",
				type: "blocks",
				validation: { allowedTypes: ["hero"] },
			});
			await registry.createField("posts", { slug: "extra", label: "Extra", type: "json" });
			const contentRepo = new ContentRepository(db);
			const post = await contentRepo.findBySlug("posts", "hello");
			if (!post) throw new Error("Expected media fixture post");
			await contentRepo.update("posts", post.id, {
				data: {
					...post.data,
					body: [
						{
							_type: "image",
							_key: "inline",
							asset: inlineAsset,
							alt: "Inline",
							width: 1200,
							height: 800,
							darkVariant: {
								asset: inlineAsset,
								width: 1200,
								height: 800,
							},
						},
						{ _type: "gallery", images: [{ asset: inlineAsset, caption: "Gallery caption" }] },
						{ _type: "custom", nested: { stored: mediaValue } },
						...nonImageBlocks,
					],
					layout: [{ _type: "hero", image: mediaValue, heading: "Keep metadata" }],
					slides: [{ caption: "First", photo: mediaValue, details: { stored: mediaValue } }],
					extra: {
						deep: { stored: mediaValue },
						unknown: { provider: "local", id: "missing-media" },
						external: { _type: "reference", _ref: "external-media", provider: "remote" },
						plain: { id: media.id, value: null },
						values: [null, false, 0, "text"],
						missingImage: { _type: "image", asset: { _ref: "missing-media" } },
					},
				},
			});

			const seed = await exportSeed(db, "all", { mediaBaseUrl: MEDIA_BASE_URL });
			const exported = seed.content?.posts?.[0]?.data;
			const body = exported?.body as Array<Record<string, unknown>>;
			const exportedMedia = {
				$media: expect.objectContaining({
					url: `${MEDIA_BASE_URL}/_emdash/api/media/file/${storageKey}`,
					alt: "Nested alt",
					caption: "Nested caption",
				}),
			};
			const exportedAsset = {
				$media: expect.objectContaining({
					url: `${MEDIA_BASE_URL}/_emdash/api/media/file/${storageKey}`,
					alt: "A cover",
					caption: "Library caption",
				}),
			};
			expect(body[0]).toEqual(
				expect.objectContaining({
					_type: "image",
					alt: "Inline",
					width: 1200,
					height: 800,
					asset: exportedAsset,
					darkVariant: {
						asset: exportedAsset,
						width: 1200,
						height: 800,
					},
				}),
			);
			expect(body[1]).toEqual({
				_type: "gallery",
				images: [{ asset: exportedAsset, caption: "Gallery caption" }],
			});
			expect(body[2]).toEqual({ _type: "custom", nested: { stored: exportedMedia } });
			expect(body.slice(3)).toEqual(nonImageBlocks);
			expect(exported?.layout).toEqual([
				{ _type: "hero", image: exportedMedia, heading: "Keep metadata" },
			]);
			expect(exported?.slides).toEqual([
				{ caption: "First", photo: exportedMedia, details: { stored: exportedMedia } },
			]);
			expect(exported?.extra).toEqual({
				deep: { stored: exportedMedia },
				unknown: { provider: "local", id: "missing-media" },
				external: { _type: "reference", _ref: "external-media", provider: "remote" },
				plain: { id: media.id, value: null },
				values: [null, false, 0, "text"],
				missingImage: { _type: "image", asset: { _ref: "missing-media" } },
			});

			await applyToFreshDatabase(seed, async (restored) => {
				const restoredPost = await new ContentRepository(restored).findBySlug("posts", "hello");
				const restoredData = restoredPost?.data;
				const restoredMedia = await restored.selectFrom("media").select("id").execute();
				const restoredIds = new Set(restoredMedia.map((row) => row.id));
				expect(restoredIds.has(media.id)).toBe(false);
				type RestoredBodyItem = {
					asset?: { _ref?: string };
					darkVariant?: { asset?: { _ref?: string } };
					images?: Array<{ asset?: { _ref?: string } }>;
				};
				const restoredBody = restoredData?.body as RestoredBodyItem[];
				expect(restoredBody.slice(3)).toEqual(nonImageBlocks);
				expect(restoredIds.has(restoredBody[0]?.asset?._ref ?? "")).toBe(true);
				expect(restoredIds.has(restoredBody[0]?.darkVariant?.asset?._ref ?? "")).toBe(true);
				expect(restoredIds.has(restoredBody[1]?.images?.[0]?.asset?._ref ?? "")).toBe(true);
				const restoredHero = (
					restoredData?.layout as
						| Array<{
								image?: { id?: string; alt?: string; caption?: string };
								heading?: string;
						  }>
						| undefined
				)?.[0];
				expect(restoredIds.has(restoredHero?.image?.id ?? "")).toBe(true);
				const restoredSlides = restoredData?.slides as Array<{
					photo?: { id?: string };
					details?: { stored?: { id?: string } };
				}>;
				expect(restoredIds.has(restoredSlides[0]?.photo?.id ?? "")).toBe(true);
				expect(restoredIds.has(restoredSlides[0]?.details?.stored?.id ?? "")).toBe(true);
				expect(restoredBody[0]).toEqual(
					expect.objectContaining({ alt: "Inline", width: 1200, height: 800 }),
				);
				expect(restoredHero?.heading).toBe("Keep metadata");
				expect(restoredHero?.image).toEqual(
					expect.objectContaining({ alt: "Nested alt", caption: "Nested caption" }),
				);
			});
		});

		it("emits absolute media URLs when given a base URL", async () => {
			const { storageKey } = await createMediaSite();

			const seed = await exportSeed(db, "all", { mediaBaseUrl: MEDIA_BASE_URL });

			const post = seed.content?.posts?.[0];
			const expected = {
				$media: expect.objectContaining({
					url: `${MEDIA_BASE_URL}/_emdash/api/media/file/${storageKey}`,
					filename: "cover.png",
					caption: "Library caption",
					libraryCaption: "Library caption",
				}),
			};
			expect(post?.data.cover).toEqual({
				$media: expect.objectContaining({
					url: `${MEDIA_BASE_URL}/_emdash/api/media/file/${storageKey}`,
					filename: "cover.png",
					caption: "Per-use cover",
					libraryCaption: "Library caption",
				}),
			});
			expect(post?.data.attachment).toEqual({
				$media: expect.objectContaining({
					url: `${MEDIA_BASE_URL}/_emdash/api/media/file/${storageKey}`,
					filename: "cover.png",
					caption: "",
					libraryCaption: "Library caption",
				}),
			});
			expect(post?.data.slides).toEqual([{ caption: "First", photo: expected }]);
		});

		it("exports legacy meta captions, including an explicit empty caption", async () => {
			const { storageKey } = await createMediaSite();
			const media = await db
				.selectFrom("media")
				.select(["id", "filename"])
				.where("storage_key", "=", storageKey)
				.executeTakeFirst();
			const contentRepo = new ContentRepository(db);
			const post = await contentRepo.findBySlug("posts", "hello");
			if (!media || !post) throw new Error("Expected media and post fixtures");

			await contentRepo.update("posts", post.id, {
				data: {
					...post.data,
					cover: {
						provider: "local",
						id: media.id,
						filename: media.filename,
						meta: { storageKey, caption: "Legacy credit" },
					},
					attachment: {
						provider: "local",
						id: media.id,
						filename: media.filename,
						meta: { storageKey, caption: "" },
					},
				},
			});

			const seed = await exportSeed(db, "all", { mediaBaseUrl: MEDIA_BASE_URL });
			const exported = seed.content?.posts?.[0];
			expect(exported?.data.cover).toMatchObject({ $media: { caption: "Legacy credit" } });
			expect(exported?.data.attachment).toMatchObject({ $media: { caption: "" } });
		});

		it("re-uploads exported media into the restored site", async () => {
			const { storageKey } = await createMediaSite();

			const seed = await exportSeed(db, "all", { mediaBaseUrl: MEDIA_BASE_URL });

			await applyToFreshDatabase(seed, async (restored) => {
				const post = await new ContentRepository(restored).findBySlug("posts", "hello");
				const media = await restored.selectFrom("media").select("id").execute();
				const restoredIds = new Set(media.map((m) => m.id));

				const cover = post?.data.cover as { id?: string; caption?: string } | null;
				const attachment = post?.data.attachment as { id?: string; caption?: string } | null;
				const slides = post?.data.slides as Array<{
					photo: { id?: string; caption?: string } | null;
				}>;
				expect(restoredIds.has(cover?.id ?? "")).toBe(true);
				expect(restoredIds.has(attachment?.id ?? "")).toBe(true);
				expect(restoredIds.has(slides[0]?.photo?.id ?? "")).toBe(true);
				expect(cover?.caption).toBe("Per-use cover");
				expect(attachment?.caption).toBe("");
				expect(slides[0]?.photo?.caption).toBe("Library caption");
				const restoredMedia = await restored
					.selectFrom("media")
					.select("caption")
					.executeTakeFirstOrThrow();
				expect(restoredMedia.caption).toBe("Library caption");
			});
			expect(mockFetch).toHaveBeenCalledWith(
				`${MEDIA_BASE_URL}/_emdash/api/media/file/${storageKey}`,
				expect.anything(),
			);
		});

		it("exports and restores an image's dark variant", async () => {
			const { storageKey } = await createMediaSite();
			const mediaRepo = new MediaRepository(db);
			const light = await db
				.selectFrom("media")
				.select(["id", "filename"])
				.where("storage_key", "=", storageKey)
				.executeTakeFirstOrThrow();
			const darkStorageKey = `${ulid()}.png`;
			const dark = await mediaRepo.create({
				filename: "cover-dark.png",
				mimeType: "image/png",
				storageKey: darkStorageKey,
				alt: "A dark cover",
				status: "ready",
			});
			const lightValue = {
				provider: "local",
				id: light.id,
				filename: light.filename,
				meta: { storageKey },
			};
			const darkVariant = {
				provider: "local",
				id: dark.id,
				filename: "cover-dark.png",
				alt: "Dark alt",
				meta: { storageKey: darkStorageKey },
			};
			await new BlockTypeRegistry(db).createBlockType({
				slug: "hero",
				label: "Hero",
				fields: [{ slug: "image", label: "Image", type: "image", options: { darkVariant: true } }],
			});
			await new SchemaRegistry(db).createField("posts", {
				slug: "layout",
				label: "Layout",
				type: "blocks",
				validation: { allowedTypes: ["hero"] },
			});
			const contentRepo = new ContentRepository(db);
			const post = await contentRepo.findBySlug("posts", "hello");
			if (!post) throw new Error("Expected media fixture post");
			await contentRepo.update("posts", post.id, {
				data: {
					...post.data,
					cover: { ...lightValue, caption: "Per-use cover", darkVariant },
					slides: [{ caption: "First", photo: { ...lightValue, darkVariant } }],
					layout: [{ _type: "hero", image: { ...lightValue, darkVariant } }],
				},
			});
			// Distinct bytes per file, so content-hash deduplication can't fold the
			// variant into the primary image.
			mockFetch.mockImplementation(
				async (url: string) =>
					new Response(
						new Uint8Array([0x89, 0x50, 0x4e, 0x47, url.includes(darkStorageKey) ? 1 : 0]),
						{
							status: 200,
							headers: { "content-type": "image/png" },
						},
					),
			);

			const seed = await exportSeed(db, "all", { mediaBaseUrl: MEDIA_BASE_URL });

			const exported = seed.content?.posts?.[0]?.data;
			const exportedDark = {
				$media: expect.objectContaining({
					url: `${MEDIA_BASE_URL}/_emdash/api/media/file/${darkStorageKey}`,
					filename: "cover-dark.png",
					alt: "Dark alt",
				}),
			};
			const exportedLight = expect.objectContaining({
				url: `${MEDIA_BASE_URL}/_emdash/api/media/file/${storageKey}`,
			});
			expect(exported?.cover).toEqual({
				$media: exportedLight,
				darkVariant: exportedDark,
			});
			expect(exported?.slides).toEqual([
				{ caption: "First", photo: { $media: exportedLight, darkVariant: exportedDark } },
			]);
			expect(exported?.layout).toEqual([
				{ _type: "hero", image: { $media: exportedLight, darkVariant: exportedDark } },
			]);

			await applyToFreshDatabase(seed, async (restored) => {
				const restoredPost = await new ContentRepository(restored).findBySlug("posts", "hello");
				const restoredMedia = await restored
					.selectFrom("media")
					.select(["id", "filename"])
					.execute();
				const idByFilename = new Map(restoredMedia.map((row) => [row.filename, row.id]));
				const lightId = idByFilename.get("cover.png");
				const darkId = idByFilename.get("cover-dark.png");
				expect(lightId).toBeDefined();
				expect(darkId).toBeDefined();
				const restoredImage = {
					id: lightId,
					darkVariant: expect.objectContaining({ id: darkId, alt: "Dark alt" }),
				};

				expect(restoredPost?.data.cover).toEqual(
					expect.objectContaining({ ...restoredImage, caption: "Per-use cover" }),
				);
				expect(restoredPost?.data.slides).toEqual([
					{ caption: "First", photo: expect.objectContaining(restoredImage) },
				]);
				expect(restoredPost?.data.layout).toEqual([
					expect.objectContaining({ _type: "hero", image: expect.objectContaining(restoredImage) }),
				]);
			});
		});

		it("exports a library dark variant of an image from another media provider", async () => {
			const { storageKey } = await createMediaSite();
			const media = await db
				.selectFrom("media")
				.select("id")
				.where("storage_key", "=", storageKey)
				.executeTakeFirstOrThrow();
			const external = {
				provider: "external",
				id: "external-light",
				src: "https://cdn.example.com/light.png",
			};
			const contentRepo = new ContentRepository(db);
			const post = await contentRepo.findBySlug("posts", "hello");
			if (!post) throw new Error("Expected media fixture post");
			await contentRepo.update("posts", post.id, {
				data: {
					...post.data,
					cover: {
						...external,
						darkVariant: { provider: "local", id: media.id, meta: { storageKey } },
					},
				},
			});

			const seed = await exportSeed(db, "all", { mediaBaseUrl: MEDIA_BASE_URL });

			expect(seed.content?.posts?.[0]?.data.cover).toEqual({
				...external,
				darkVariant: {
					$media: expect.objectContaining({
						url: `${MEDIA_BASE_URL}/_emdash/api/media/file/${storageKey}`,
					}),
				},
			});
			await applyToFreshDatabase(seed, async (restored) => {
				const restoredPost = await new ContentRepository(restored).findBySlug("posts", "hello");
				const restoredMedia = await restored.selectFrom("media").select("id").execute();
				const restoredIds = new Set(restoredMedia.map((row) => row.id));
				const cover = restoredPost?.data.cover as { darkVariant?: { id?: string } } | undefined;
				expect(cover).toMatchObject(external);
				expect(restoredIds.has(cover?.darkVariant?.id ?? "")).toBe(true);
			});
		});

		it.each(["", null])(
			"restores library default %j independently of per-use captions",
			async (libraryCaption) => {
				await createMediaSite(libraryCaption);
				const seed = await exportSeed(db, "all", { mediaBaseUrl: MEDIA_BASE_URL });
				expect(seed.content?.posts?.[0]?.data.cover).toMatchObject({
					$media: { caption: "Per-use cover", libraryCaption },
				});
				await applyToFreshDatabase(seed, async (restored) => {
					const media = await restored
						.selectFrom("media")
						.select("caption")
						.executeTakeFirstOrThrow();
					expect(media.caption).toBe(libraryCaption);
					const post = await new ContentRepository(restored).findBySlug("posts", "hello");
					expect(post?.data.cover).toHaveProperty("caption", "Per-use cover");
					expect(post?.data.attachment).toHaveProperty("caption", "");
				});
			},
		);

		it("warns that site-relative media URLs cannot be imported", async () => {
			const { storageKey } = await createMediaSite();

			const warnings: string[] = [];
			const seed = await exportSeed(db, "all", { warn: (message) => warnings.push(message) });

			expect(seed.content?.posts?.[0]?.data.cover).toMatchObject({
				$media: { url: `/_emdash/api/media/file/${storageKey}` },
			});
			expect(warnings).toEqual([expect.stringContaining("3 media reference(s)")]);
		});

		it("rejects a media base URL that applySeed could not download from", async () => {
			await expect(exportSeed(db, "all", { mediaBaseUrl: "ftp://example.com" })).rejects.toThrow(
				"http or https",
			);
			await expect(exportSeed(db, "all", { mediaBaseUrl: "example.com" })).rejects.toThrow(
				"Invalid media base URL",
			);
		});

		it("accepts a base URL with a path and trailing slash", async () => {
			const { storageKey } = await createMediaSite();

			const seed = await exportSeed(db, "all", { mediaBaseUrl: "https://cdn.example.com/site/" });

			expect(seed.content?.posts?.[0]?.data.cover).toMatchObject({
				$media: { url: `https://cdn.example.com/site/_emdash/api/media/file/${storageKey}` },
			});
		});
	});

	it("keeps scheduled entries unpublished", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "posts", label: "Posts" });
		await registry.createField("posts", { slug: "title", label: "Title", type: "string" });

		const contentRepo = new ContentRepository(db);
		const upcoming = await contentRepo.create({
			type: "posts",
			slug: "upcoming",
			data: { title: "Upcoming" },
		});
		await contentRepo.schedule(
			"posts",
			upcoming.id,
			new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
		);

		const seed = await exportSeed(db, "all");

		await applyToFreshDatabase(seed, async (restored) => {
			const restoredEntry = await new ContentRepository(restored).findBySlug("posts", "upcoming");
			expect(restoredEntry?.status).toBe("draft");
			expect(restoredEntry?.publishedAt).toBeNull();
		});
	});

	it("restores collection display settings and field translatability", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "events",
			label: "Events",
			commentsEnabled: true,
		});
		await registry.createField("events", { slug: "name", label: "Name", type: "string" });
		await registry.createField("events", { slug: "starts_at", label: "Starts", type: "datetime" });
		await registry.createField("events", {
			slug: "venue_code",
			label: "Venue code",
			type: "string",
			translatable: false,
		});
		await registry.updateCollection("events", { titleField: "name", dateField: "starts_at" });

		const seed = await exportSeed(db);

		await applyToFreshDatabase(seed, async (restored) => {
			const restoredRegistry = new SchemaRegistry(restored);
			const collection = await restoredRegistry.getCollection("events");
			expect(collection).toMatchObject({
				commentsEnabled: true,
				titleField: "name",
				dateField: "starts_at",
			});
			const fields = await restoredRegistry.listFields(collection!.id);
			expect(Object.fromEntries(fields.map((field) => [field.slug, field.translatable]))).toEqual({
				name: true,
				starts_at: true,
				venue_code: false,
			});
		});
	});

	it("keeps the Site URL out of exported seeds", async () => {
		await setSiteSettings({ title: "Demo", url: "https://demo.example" }, db);

		const seed = await exportSeed(db);

		expect(seed.settings).toEqual({ title: "Demo" });
	});
});
