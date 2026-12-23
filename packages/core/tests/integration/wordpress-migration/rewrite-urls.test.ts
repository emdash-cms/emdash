import { sql } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { POST, rewriteUrls } from "../../../src/astro/routes/api/import/wordpress/rewrite-urls.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import {
	readCreatedEntries,
	signCreatedEntries,
} from "../../../src/import/wordpress-rewrite-scope.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const REWRITE_BATCH_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_REWRITE_BATCH_ID = "22222222-2222-4222-8222-222222222222";

describeEachDialect("WordPress URL rewriting", (dialect) => {
	let ctx: DialectTestContext;
	const oldUrl = "https://wordpress.example/wp-content/uploads/hero.jpg";
	const newUrl = "/_emdash/api/media/file/imported/hero.jpg";
	const urlMap = { [oldUrl]: newUrl };
	const media = { provider: "external", id: "", src: oldUrl };
	const blocks = [
		{ _type: "image", asset: { url: `${oldUrl}?w=200` } },
		{ _type: "gallery", images: [{ _type: "image", asset: { url: oldUrl } }] },
	];

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({ slug: "posts", label: "Posts" });
		await registry.createField("posts", { slug: "body", label: "Body", type: "portableText" });
		await registry.createField("posts", { slug: "hero", label: "Hero", type: "image" });
		await registry.createField("posts", { slug: "attachment", label: "Attachment", type: "file" });
		await registry.createField("posts", { slug: "excerpt", label: "Excerpt", type: "text" });
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	function scopeForPost(id: string) {
		return { importedEntries: new Map([[`posts:${id}`, 1]]) };
	}

	function decode(value: unknown): unknown {
		return typeof value === "string" ? JSON.parse(value) : value;
	}

	async function insertEntry(id = "entry") {
		await sql`INSERT INTO ec_posts (id, slug, body, hero, attachment, excerpt)
			VALUES (${id}, ${id}, ${JSON.stringify(blocks)}, ${JSON.stringify(media)},
				${JSON.stringify(media)}, ${`Image: ${oldUrl}`})`.execute(ctx.db);
	}

	async function expectRewritten() {
		const result = await rewriteUrls(ctx.db, urlMap);
		expect(result).toEqual({
			updated: 1,
			byCollection: { posts: 1 },
			urlsRewritten: 5,
			errors: [],
		});
		const { rows } = await sql<
			Record<string, unknown>
		>`SELECT * FROM ec_posts WHERE id = 'entry'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual([
			{ _type: "image", asset: { url: newUrl, _ref: newUrl } },
			{ _type: "gallery", images: [{ _type: "image", asset: { url: newUrl, _ref: newUrl } }] },
		]);
		expect(decode(rows[0].hero)).toEqual({ ...media, src: newUrl });
		expect(decode(rows[0].attachment)).toEqual({ ...media, src: newUrl });
		expect(rows[0].excerpt).toBe(`Image: ${newUrl}`);
		expect(await rewriteUrls(ctx.db, urlMap)).toEqual({
			updated: 0,
			byCollection: {},
			urlsRewritten: 0,
			errors: [],
		});
	}

	it("rewrites inline, nested, featured and file URLs and counts them once", async () => {
		await insertEntry();
		await expectRewritten();
	});

	it.each([
		{ name: "both dimensions", dimensions: { width: 256, height: 256 } },
		{ name: "width only", dimensions: { width: 256 } },
		{ name: "height only", dimensions: { height: 256 } },
		{ name: "no dimensions", dimensions: {} },
	])(
		"leaves published images and files alone when an import reuses their storage key ($name)",
		async ({ dimensions }) => {
			const item = await new MediaRepository(ctx.db).create({
				filename: "notice.png",
				mimeType: "image/png",
				storageKey: "existing/notice.png",
				width: 32,
				height: 32,
			});
			const url = "/_emdash/api/media/file/existing/notice.png";
			const body = [
				{
					_type: "image",
					asset: { url, _ref: item.id },
					...dimensions,
					blurhash: "entry-hash",
					dominantColor: "#abcdef",
				},
				{ _type: "gallery", images: [{ _type: "image", asset: { _ref: item.id }, ...dimensions }] },
				{
					_type: "image",
					asset: {
						url,
						_ref: item.id,
						...dimensions,
						meta: { blurhash: "entry-hash", dominantColor: "#abcdef" },
					},
				},
			];
			const hero = { provider: "external", id: "", src: url, ...dimensions };
			await sql`INSERT INTO ec_posts (id, slug, status, body, hero, attachment)
			VALUES ('notice', 'notice', 'published', ${JSON.stringify(body)}, ${JSON.stringify(hero)}, ${url})`.execute(
				ctx.db,
			);
			const result = await rewriteUrls(
				ctx.db,
				{ "https://wordpress.example/copy.png": url },
				scopeForPost("notice"),
			);
			expect(result.errors).toEqual([]);
			const { rows } = await sql<{ body: unknown; hero: unknown; attachment: string }>`
			SELECT body, hero, attachment FROM ec_posts WHERE id = 'notice'
		`.execute(ctx.db);
			expect(decode(rows[0].body)).toEqual(body);
			expect(decode(rows[0].hero)).toEqual(hero);
			expect(rows[0].attachment).toBe(url);
			expect(result.updated).toBe(0);
		},
	);

	it("localizes URLs without overwriting an editor’s dimensions after import", async () => {
		await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 32,
			height: 32,
		});
		await insertEntry();
		const body = [{ _type: "image", asset: { url: oldUrl }, width: 256, height: 256 }];
		await sql`UPDATE ec_posts SET body = ${JSON.stringify(body)}, version = version + 1 WHERE id = 'entry'`.execute(
			ctx.db,
		);
		const result = await rewriteUrls(ctx.db, urlMap, scopeForPost("entry"));
		expect(result.errors).toEqual([
			expect.objectContaining({ id: "entry", error: expect.stringContaining("changed") }),
		]);
		expect(result.updated).toBe(1);
		const { rows } = await sql<{
			body: unknown;
		}>`SELECT body FROM ec_posts WHERE id = 'entry'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual([{ ...body[0], asset: { url: newUrl, _ref: newUrl } }]);
	});

	it("removes the external preview when only the source URL is localized", async () => {
		const hero = { ...media, previewUrl: oldUrl, alt: "Editor text" };
		await sql`INSERT INTO ec_posts (id,slug,hero) VALUES ('preview','preview',${JSON.stringify(hero)})`.execute(
			ctx.db,
		);
		await rewriteUrls(ctx.db, urlMap);
		const { rows } = await sql<{
			hero: unknown;
		}>`SELECT hero FROM ec_posts WHERE id='preview'`.execute(ctx.db);
		expect(decode(rows[0].hero)).toEqual({ ...media, src: newUrl, alt: "Editor text" });
	});

	it("lets an editor save between reading the batch and updating the next entry", async () => {
		await insertEntry("a");
		await insertEntry("b");
		const result = await rewriteUrls(ctx.db, urlMap, {}, async () => {
			await sql`UPDATE ec_posts SET excerpt = 'editor text', version = version + 1
				WHERE excerpt = ${`Image: ${oldUrl}`}`.execute(ctx.db);
			return true;
		});
		expect(result.errors).toEqual([
			expect.objectContaining({ id: "b", error: expect.stringContaining("changed") }),
		]);
		expect(result.updated).toBe(1);
		expect(result.urlsRewritten).toBe(5);
		const { rows } = await sql<{
			excerpt: string;
		}>`SELECT excerpt FROM ec_posts WHERE excerpt = 'editor text'`.execute(ctx.db);
		expect(rows).toHaveLength(1);
	});

	it("localizes split-export URLs without replacing earlier display metadata", async () => {
		await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 32,
			height: 32,
		});
		const display = { width: 256, height: 256, blurhash: "custom", dominantColor: "#123456" };
		const body = [{ _type: "image", asset: { url: oldUrl }, ...display }];
		const hero = { ...media, ...display, alt: "editor alt" };
		await sql`INSERT INTO ec_posts (id, slug, body, hero) VALUES ('split', 'split', ${JSON.stringify(body)}, ${JSON.stringify(hero)})`.execute(
			ctx.db,
		);
		const result = await rewriteUrls(ctx.db, urlMap, { importedEntries: new Map() });
		expect(result.errors).toEqual([]);
		expect(result.updated).toBe(1);
		const { rows } = await sql<{
			body: unknown;
			hero: unknown;
		}>`SELECT body, hero FROM ec_posts WHERE id = 'split'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual([
			{ _type: "image", asset: { url: newUrl, _ref: newUrl }, ...display },
		]);
		expect(decode(rows[0].hero)).toEqual({ ...hero, src: newUrl });
	});

	it("falls back to URL-only rewrites for expired chunks while keeping fresh grants", async () => {
		await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 32,
			height: 32,
		});
		await insertEntry("expired");
		await insertEntry("fresh");
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const expired = await signCreatedEntries(
				ctx.db,
				"admin",
				new Map([["posts:expired", 1]]),
				REWRITE_BATCH_ID,
			);
			vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
			const fresh = await signCreatedEntries(
				ctx.db,
				"admin",
				new Map([["posts:fresh", 1]]),
				REWRITE_BATCH_ID,
			);
			const { entries: importedEntries, rejected } = await readCreatedEntries(
				ctx.db,
				"admin",
				[...expired, ...fresh],
				REWRITE_BATCH_ID,
			);
			expect(rejected).toBe(1);
			const result = await rewriteUrls(ctx.db, urlMap, { importedEntries });
			expect(result.updated).toBe(2);
			const { rows } = await sql<{ hero: unknown }>`SELECT hero FROM ec_posts ORDER BY id`.execute(
				ctx.db,
			);
			expect(decode(rows[0].hero)).toEqual({ ...media, src: newUrl });
			expect(decode(rows[1].hero)).toMatchObject({ provider: "local", width: 32 });
		} finally {
			vi.useRealTimers();
		}
	});

	it("continues URL-only rewrites across page boundaries when every entry was skipped", async () => {
		for (let i = 0; i < 53; i++) await insertEntry(`part-${i}`);
		const result = await rewriteUrls(ctx.db, urlMap, { importedEntries: new Map() });
		expect(result.errors).toEqual([]);
		expect(result.updated).toBe(53);
		const { rows } = await sql<{ excerpt: string }>`SELECT excerpt FROM ec_posts`.execute(ctx.db);
		expect(rows.every((row) => row.excerpt === `Image: ${newUrl}`)).toBe(true);
	});

	it("only hydrates newly created entries when a published post uses the same source", async () => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 32,
			height: 32,
		});
		const body = [
			{ _type: "image", asset: { url: oldUrl }, width: 256, height: 256, blurhash: "custom" },
		];
		await sql`INSERT INTO ec_posts (id, slug, status, body, hero, attachment) VALUES
			('prior', 'prior', 'published', ${JSON.stringify(body)}, ${JSON.stringify(media)}, ${oldUrl}),
			('fresh', 'fresh', 'published', ${JSON.stringify(blocks)}, ${JSON.stringify(media)}, ${oldUrl})`.execute(
			ctx.db,
		);
		const rewrite = (rewriteTokens?: string[], metadataOnly = false, rewriteBatchId?: string) => {
			const context = {
				request: new Request("http://localhost/_emdash/api/import/wordpress/rewrite-urls", {
					method: "POST",
					headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
					body: JSON.stringify({ urlMap, rewriteTokens, metadataOnly, rewriteBatchId }),
				}),
				locals: { emdash: { db: ctx.db }, user: { id: "test-admin", role: 50 } },
			};
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- only the request and locals are used by the route
			return POST(context as unknown as Parameters<typeof POST>[0]);
		};
		const tokens = await signCreatedEntries(
			ctx.db,
			"test-admin",
			new Map([["posts:fresh", 1]]),
			REWRITE_BATCH_ID,
		);
		const wrongActor = await rewrite(
			await signCreatedEntries(
				ctx.db,
				"another-admin",
				new Map([["posts:fresh", 1]]),
				REWRITE_BATCH_ID,
			),
			true,
		);
		expect(wrongActor.status).toBe(200);
		expect((await wrongActor.json()).data.errors).toHaveLength(1);
		const wrongBatch = await rewrite(tokens, true, OTHER_REWRITE_BATCH_ID);
		expect(wrongBatch.status).toBe(200);
		expect((await wrongBatch.json()).data.errors).toHaveLength(1);
		const missingBatch = await rewrite(tokens, true, undefined);
		expect(missingBatch.status).toBe(200);
		expect((await missingBatch.json()).data.errors).toHaveLength(1);
		const authorized = await rewrite([...tokens, "invalid"], true, REWRITE_BATCH_ID);
		expect(authorized.status).toBe(200);
		const scoped = (await authorized.json()).data;
		expect(scoped.errors).toHaveLength(1);
		const scopedEntries = await readCreatedEntries(
			ctx.db,
			"test-admin",
			scoped.rewriteTokens,
			REWRITE_BATCH_ID,
		);
		expect(scopedEntries.rejected).toBe(0);
		expect(scopedEntries.entries).toEqual(new Map([["posts:fresh", 2]]));
		expect((await rewrite()).status).toBe(200);
		const { rows } = await sql<{ id: string; body: unknown; hero: unknown; attachment: string }>`
			SELECT id, body, hero, attachment FROM ec_posts ORDER BY id
		`.execute(ctx.db);
		expect(decode(rows[1].body)).toEqual([{ ...body[0], asset: { url: newUrl, _ref: newUrl } }]);
		expect(decode(rows[1].hero)).toEqual({ ...media, src: newUrl });
		expect(decode(rows[1].attachment)).toEqual({ ...media, src: newUrl });
		expect(decode(rows[0].hero)).toMatchObject({ id: item.id, width: 32, height: 32 });
		expect(decode(rows[0].body)).toMatchObject([{ width: 32, height: 32 }, { _type: "gallery" }]);
	});

	it("hydrates only WordPress source URLs in a mixed gallery", async () => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 1600,
			height: 900,
			blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
			dominantColor: "#aabbcc",
		});
		const images = [
			{
				_type: "image",
				asset: { url: `${oldUrl}?w=200`, _ref: "42" },
				alt: "Post alt",
				caption: "Post caption",
			},
			{ _type: "image", asset: { _ref: newUrl } },
			{ _type: "image", asset: { url: newUrl, _ref: newUrl } },
			{ _type: "image", asset: { url: newUrl, _ref: item.id } },
		];
		const body = [{ _type: "columns", columns: [{ content: [{ _type: "gallery", images }] }] }];
		await sql`INSERT INTO ec_posts (id, slug, body, hero, attachment)
			VALUES ('local', 'local', ${JSON.stringify(body)}, ${JSON.stringify(media)}, ${oldUrl})`.execute(
			ctx.db,
		);
		const result = await rewriteUrls(ctx.db, urlMap, scopeForPost("local"));
		expect(result.errors).toEqual([]);
		expect(result.updated).toBe(1);
		const { rows } = await sql<
			Record<string, unknown>
		>`SELECT * FROM ec_posts WHERE id = 'local'`.execute(ctx.db);
		for (const field of ["hero", "attachment"]) {
			expect(decode(rows[0][field])).toMatchObject({
				provider: "local",
				id: item.id,
				width: 1600,
				height: 900,
				blurhash: item.blurhash,
				dominantColor: "#aabbcc",
				meta: { storageKey: item.storageKey },
			});
			expect(decode(rows[0][field])).not.toHaveProperty("src");
		}
		expect(decode(rows[0].body)).toEqual([
			{
				_type: "columns",
				columns: [
					{
						content: [
							{
								_type: "gallery",
								images: [
									{
										...images[0],
										asset: { url: newUrl, _ref: item.id },
										width: 1600,
										height: 900,
										blurhash: item.blurhash,
										dominantColor: "#aabbcc",
									},
									...images.slice(1),
								],
							},
						],
					},
				],
			},
		]);
		expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("local"))).updated).toBe(0);
	});

	it.each([
		{ input: {}, expected: {} },
		{
			input: { alt: "Imported alt", caption: "Imported caption" },
			expected: { alt: "Imported alt", caption: "Imported caption" },
		},
		{ input: { alt: "", caption: "" }, expected: { alt: "", caption: "" } },
		{
			input: { meta: { caption: "Imported legacy caption" } },
			expected: { caption: "Imported legacy caption" },
		},
	])("keeps only entry descriptions when reusing media ($input)", async ({ input, expected }) => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			contentHash: "existing-file-hash",
			alt: "Unpublished library alt",
			caption: "Unpublished library caption",
			width: 1200,
			height: 800,
		});
		await sql`INSERT INTO ec_posts (id, slug, status, hero, attachment)
			VALUES ('descriptions', 'descriptions', 'published', ${JSON.stringify({ ...media, ...input })}, ${oldUrl})`.execute(
			ctx.db,
		);
		const result = await rewriteUrls(ctx.db, urlMap, scopeForPost("descriptions"));
		expect(result.errors).toEqual([]);
		const { rows } = await sql<{
			hero: unknown;
			attachment: unknown;
		}>`SELECT hero, attachment FROM ec_posts WHERE id = 'descriptions'`.execute(ctx.db);
		const technical = {
			provider: "local",
			id: item.id,
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			meta: { storageKey: item.storageKey, preserveDescriptions: true },
		};
		expect(decode(rows[0].hero)).toEqual({ ...technical, ...expected });
		expect(decode(rows[0].attachment)).toEqual(technical);
		expect((await new MediaRepository(ctx.db).findById(item.id))?.caption).toBe(
			"Unpublished library caption",
		);
	});

	it.each([oldUrl, newUrl])("preserves per-use image options for %s", async (src) => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "library-name.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 1200,
			height: 800,
		});
		const darkVariant = {
			provider: "external",
			id: "",
			src: "https://example.com/dark.jpg",
			alt: "Dark image",
		};
		const entry = {
			provider: "external",
			id: "",
			src,
			previewUrl: src,
			filename: "entry-name.jpg",
			alt: "Entry alt",
			caption: "Entry caption",
			width: 600,
			height: 400,
			focalX: 0.25,
			focalY: 0.75,
			darkVariant,
		};
		await sql`INSERT INTO ec_posts (id, slug, hero) VALUES ('per-use', 'per-use', ${JSON.stringify(entry)})`.execute(
			ctx.db,
		);
		expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("per-use"))).errors).toEqual([]);
		const { rows } = await sql<{
			hero: unknown;
		}>`SELECT hero FROM ec_posts WHERE id = 'per-use'`.execute(ctx.db);
		if (src === newUrl) {
			expect(decode(rows[0].hero)).toEqual(entry);
			return;
		}
		const { src: _src, previewUrl: _previewUrl, ...perUse } = entry;
		expect(decode(rows[0].hero)).toEqual({
			...perUse,
			provider: "local",
			id: item.id,
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			meta: { storageKey: item.storageKey, preserveDescriptions: true },
		});
		expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("per-use"))).updated).toBe(0);
	});

	it.each(["object", "bare"])(
		"does not resolve an explicit ID-shaped relative field URL (%s) as a media ID",
		async (shape) => {
			const item = await new MediaRepository(ctx.db).create({
				filename: "hero.jpg",
				mimeType: "image/jpeg",
				storageKey: "imported/hero.jpg",
				width: 1200,
				height: 800,
			});
			const value =
				shape === "object"
					? JSON.stringify({ provider: "external", id: "", src: item.id, alt: "Rendition" })
					: item.id;
			await sql`INSERT INTO ec_posts (id, slug, status, hero, attachment) VALUES ('relative-field', 'relative-field', 'published', ${value}, ${value})`.execute(
				ctx.db,
			);
			expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("relative-field"))).updated).toBe(0);
			const { rows } = await sql<{
				hero: string;
				attachment: string;
			}>`SELECT hero, attachment FROM ec_posts WHERE id = 'relative-field'`.execute(ctx.db);
			expect(rows[0].hero).toBe(value);
			expect(rows[0].attachment).toBe(value);
		},
	);

	it.each([oldUrl, newUrl])(
		"does not replace explicit third-party image/file values with source %s",
		async (src) => {
			if (dialect === "postgres") {
				await sql`ALTER TABLE ec_posts ALTER COLUMN hero TYPE json USING hero::json`.execute(
					ctx.db,
				);
				await sql`ALTER TABLE ec_posts ALTER COLUMN attachment TYPE json USING attachment::json`.execute(
					ctx.db,
				);
			}
			await new MediaRepository(ctx.db).create({
				filename: "hero.jpg",
				mimeType: "image/jpeg",
				storageKey: "imported/hero.jpg",
				width: 1200,
				height: 800,
			});
			const value = JSON.stringify({
				provider: "cloudflare-images",
				id: "approved-image",
				src,
				caption: "Entry caption",
			});
			await sql`INSERT INTO ec_posts (id, slug, status, hero, attachment) VALUES ('provider-fields', 'provider-fields', 'published', ${value}, ${value})`.execute(
				ctx.db,
			);
			expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("provider-fields"))).updated).toBe(0);
			const { rows } = await sql<{
				hero: unknown;
				attachment: unknown;
			}>`SELECT hero, attachment FROM ec_posts WHERE id = 'provider-fields'`.execute(ctx.db);
			expect(decode(rows[0].hero)).toEqual(JSON.parse(value));
			expect(decode(rows[0].attachment)).toEqual(JSON.parse(value));
		},
	);

	it("still hydrates legacy external-url media fields", async () => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 1200,
			height: 800,
		});
		const value = JSON.stringify({ provider: "external-url", id: "", src: oldUrl });
		await sql`INSERT INTO ec_posts (id, slug, hero) VALUES ('legacy-provider', 'legacy-provider', ${value})`.execute(
			ctx.db,
		);
		expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("legacy-provider"))).updated).toBe(1);
		const { rows } = await sql<{
			hero: unknown;
		}>`SELECT hero FROM ec_posts WHERE id = 'legacy-provider'`.execute(ctx.db);
		expect(decode(rows[0].hero)).toMatchObject({
			provider: "local",
			id: item.id,
			width: 1200,
			height: 800,
		});
	});

	it("preserves an explicit featured-image filename when hydrating local media", async () => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "library-name.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 1200,
			height: 800,
		});
		await sql`INSERT INTO ec_posts (id, slug, hero)
			VALUES ('explicit-filename', 'explicit-filename', ${JSON.stringify({
				...media,
				filename: "entry-name.jpg",
			})})`.execute(ctx.db);

		const result = await rewriteUrls(ctx.db, urlMap, scopeForPost("explicit-filename"));
		expect(result.errors).toEqual([]);
		const { rows } = await sql<{
			hero: unknown;
		}>`SELECT hero FROM ec_posts WHERE id = 'explicit-filename'`.execute(ctx.db);
		expect(decode(rows[0].hero)).toMatchObject({
			provider: "local",
			id: item.id,
			filename: "entry-name.jpg",
			width: 1200,
			height: 800,
		});
	});

	it.each(["external", "external-url"])(
		"hydrates %s blocks but leaves third-party image references untouched",
		async (provider) => {
			const item = await new MediaRepository(ctx.db).create({
				filename: "hero.jpg",
				mimeType: "image/jpeg",
				storageKey: "imported/hero.jpg",
				width: 1200,
				height: 800,
			});
			const thirdParty = {
				_type: "image",
				asset: { provider: "cloudflare-images", _ref: item.id, url: oldUrl },
			};
			await sql`INSERT INTO ec_posts (id, slug, body) VALUES ('providers', 'providers', ${JSON.stringify(
				[
					{
						_type: "image",
						asset: { provider, _ref: oldUrl, url: oldUrl },
						alt: "Imported alt",
					},
					thirdParty,
				],
			)})`.execute(ctx.db);
			await rewriteUrls(ctx.db, urlMap, scopeForPost("providers"));
			const { rows } = await sql<{
				body: unknown;
			}>`SELECT body FROM ec_posts WHERE id = 'providers'`.execute(ctx.db);
			expect(decode(rows[0].body)).toEqual([
				{
					_type: "image",
					asset: { provider: "local", _ref: item.id, url: newUrl },
					alt: "Imported alt",
					width: 1200,
					height: 800,
				},
				thirdParty,
			]);
		},
	);

	it.each(["external", "external-url"])(
		"still rewrites %s image URLs when no local media row is available",
		async (provider) => {
			await sql`INSERT INTO ec_posts (id, slug, body) VALUES ('external-fallback', 'external-fallback', ${JSON.stringify(
				[{ _type: "image", asset: { provider, url: oldUrl, _ref: oldUrl } }],
			)})`.execute(ctx.db);
			await rewriteUrls(ctx.db, urlMap, scopeForPost("external-fallback"));
			const { rows } = await sql<{
				body: unknown;
			}>`SELECT body FROM ec_posts WHERE id = 'external-fallback'`.execute(ctx.db);
			expect(decode(rows[0].body)).toEqual([
				{ _type: "image", asset: { provider, url: newUrl, _ref: newUrl } },
			]);
		},
	);

	it("hydrates more than one SQL batch of imported media references", async () => {
		const entries = Array.from({ length: 51 }, (_, index) => {
			const old = `https://wordpress.example/wp-content/uploads/image-${index}.jpg`;
			const storageKey = `imported/image-${index}.jpg`;
			return { old, target: `/_emdash/api/media/file/${storageKey}`, storageKey };
		});
		const imported = await Promise.all(
			entries.map(({ storageKey }, index) =>
				new MediaRepository(ctx.db).create({
					filename: `image-${index}.jpg`,
					mimeType: "image/jpeg",
					storageKey,
					width: index + 1,
					height: index + 2,
				}),
			),
		);
		const body = entries.map(({ old }) => ({ _type: "image", asset: { url: old } }));
		await sql`INSERT INTO ec_posts (id, slug, body)
			VALUES ('batch', 'batch', ${JSON.stringify(body)})`.execute(ctx.db);

		const result = await rewriteUrls(
			ctx.db,
			Object.fromEntries(entries.map(({ old, target }) => [old, target])),
			scopeForPost("batch"),
		);
		expect(result.errors).toEqual([]);
		const { rows } = await sql<{
			body: string;
		}>`SELECT body FROM ec_posts WHERE id = 'batch'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual(
			entries.map((entry, index) => ({
				_type: "image",
				asset: { _ref: imported[index].id, url: entry.target },
				width: index + 1,
				height: index + 2,
			})),
		);
	});

	it("does not invent metadata and preserves failed or unmatched image URLs", async () => {
		const noMetadataOld = "https://wordpress.example/uploads/no-metadata.jpg";
		const noMetadataTarget = "/_emdash/api/media/file/imported/no-metadata.jpg";
		const missingTargetOld = "https://wordpress.example/uploads/missing-target.jpg";
		const failedOld = "https://wordpress.example/uploads/failed.jpg";
		const unmatched = "https://wordpress.example/uploads/unmatched.jpg";
		const item = await new MediaRepository(ctx.db).create({
			filename: "no-metadata.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/no-metadata.jpg",
		});
		await sql`INSERT INTO ec_posts (id, slug, body, hero)
			VALUES ('edge', 'edge', ${JSON.stringify([
				{ _type: "image", asset: { url: noMetadataOld } },
				{ _type: "image", asset: { url: failedOld } },
				{ _type: "image", asset: { url: unmatched } },
			])}, ${JSON.stringify({ provider: "external", id: "", src: missingTargetOld })})`.execute(
			ctx.db,
		);

		await rewriteUrls(
			ctx.db,
			{
				[noMetadataOld]: noMetadataTarget,
				[missingTargetOld]: "/_emdash/api/media/file/imported/missing-target.jpg",
			},
			scopeForPost("edge"),
		);
		const { rows } = await sql<{
			body: string;
			hero: string;
		}>`SELECT body, hero FROM ec_posts WHERE id = 'edge'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual([
			{ _type: "image", asset: { _ref: item.id, url: noMetadataTarget } },
			{ _type: "image", asset: { url: failedOld } },
			{ _type: "image", asset: { url: unmatched } },
		]);
		expect(decode(rows[0].hero)).toEqual({
			provider: "external",
			id: "",
			src: "/_emdash/api/media/file/imported/missing-target.jpg",
		});
	});

	it.each([
		"https://images.example.com/explicit-crop.jpg",
		"/_emdash/api/media/file/another-rendition.jpg",
	])("does not replace an unmatched explicit rendition %s based on its media ID", async (url) => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 1200,
			height: 800,
		});
		const body = [
			{ _type: "image", asset: { provider: "local", _ref: item.id, url }, width: 300, height: 200 },
		];
		await sql`INSERT INTO ec_posts (id, slug, status, body) VALUES ('rendition', 'rendition', 'published', ${JSON.stringify(body)})`.execute(
			ctx.db,
		);
		expect(await rewriteUrls(ctx.db, urlMap, scopeForPost("rendition"))).toEqual({
			updated: 0,
			byCollection: {},
			urlsRewritten: 0,
			errors: [],
		});
		const { rows } = await sql<{
			body: unknown;
		}>`SELECT body FROM ec_posts WHERE id = 'rendition'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual(body);
	});

	it.each([
		{ src: "https://images.example.com/explicit-crop.jpg" },
		{ src: "/_emdash/api/media/file/another-rendition.jpg" },
		{ meta: { storageKey: "another-rendition.jpg" } },
		{
			src: "https://images.example.com/explicit-crop.jpg",
			meta: { storageKey: "imported/hero.jpg" },
		},
		{ url: "https://images.example.com/explicit-crop.jpg", src: newUrl },
	])("respects renderer-supported explicit rendition $src $meta", async (rendition) => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 1200,
			height: 800,
		});
		const body = [
			{
				_type: "image",
				asset: { provider: "local", _ref: item.id, ...rendition },
				width: 300,
				height: 200,
			},
		];
		await sql`INSERT INTO ec_posts (id, slug, status, body) VALUES ('renderer-rendition', 'renderer-rendition', 'published', ${JSON.stringify(body)})`.execute(
			ctx.db,
		);
		expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("renderer-rendition"))).updated).toBe(0);
		const { rows } = await sql<{
			body: unknown;
		}>`SELECT body FROM ec_posts WHERE id = 'renderer-rendition'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual(body);
	});

	it.each([{ src: newUrl }, { meta: { storageKey: "imported/hero.jpg" } }])(
		"keeps existing local renditions unchanged for $src $meta",
		async (rendition) => {
			await new MediaRepository(ctx.db).create({
				filename: "hero.jpg",
				mimeType: "image/jpeg",
				storageKey: "imported/hero.jpg",
				width: 1200,
				height: 800,
			});
			const body = [
				{ _type: "image", asset: { provider: "local", _ref: "old-wp-id", ...rendition } },
			];
			await sql`INSERT INTO ec_posts (id, slug, body) VALUES ('matching-source', 'matching-source', ${JSON.stringify(body)})`.execute(
				ctx.db,
			);
			expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("matching-source"))).errors).toEqual(
				[],
			);
			const { rows } = await sql<{
				body: unknown;
			}>`SELECT body FROM ec_posts WHERE id = 'matching-source'`.execute(ctx.db);
			expect(decode(rows[0].body)).toEqual(body);
		},
	);

	it.each([
		"https://cdn.example.org/notice-300x200.png",
		"https://cdn.example.org/notice.png?rendition=other",
	])("does not heuristically match an alternate source %s", async (src) => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "notice.png",
			mimeType: "image/png",
			storageKey: "imported/hero.jpg",
			width: 1200,
			height: 800,
		});
		const body = [
			{ _type: "image", asset: { provider: "local", _ref: item.id, src }, width: 300, height: 200 },
		];
		await sql`INSERT INTO ec_posts (id, slug, status, body) VALUES ('separate-source', 'separate-source', 'published', ${JSON.stringify(body)})`.execute(
			ctx.db,
		);
		expect(
			(
				await rewriteUrls(
					ctx.db,
					{ "https://cdn.example.org/notice.png": newUrl },
					scopeForPost("separate-source"),
				)
			).updated,
		).toBe(0);
		const { rows } = await sql<{
			body: unknown;
		}>`SELECT body FROM ec_posts WHERE id = 'separate-source'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual(body);
	});

	it.each([{ src: oldUrl }, { _ref: oldUrl }])(
		"does not localize a pre-existing external alternate source $src $_ref",
		async (source) => {
			const item = await new MediaRepository(ctx.db).create({
				filename: "hero.jpg",
				mimeType: "image/jpeg",
				storageKey: "imported/hero.jpg",
				width: 1200,
				height: 800,
			});
			const body = [
				{
					_type: "image",
					asset: { provider: "local", _ref: item.id, ...source },
					width: 300,
					height: 200,
				},
			];
			await sql`INSERT INTO ec_posts (id, slug, status, body) VALUES ('existing-external', 'existing-external', 'published', ${JSON.stringify(body)})`.execute(
				ctx.db,
			);
			expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("existing-external"))).updated).toBe(
				0,
			);
			const { rows } = await sql<{
				body: unknown;
			}>`SELECT body FROM ec_posts WHERE id = 'existing-external'`.execute(ctx.db);
			expect(decode(rows[0].body)).toEqual(body);
		},
	);

	it("does not treat an explicit relative rendition URL as an ID-only reference", async () => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/hero.jpg",
			width: 1200,
			height: 800,
		});
		const body = [{ _type: "image", asset: { provider: "local", _ref: item.id, src: item.id } }];
		await sql`INSERT INTO ec_posts (id, slug, status, body) VALUES ('relative-source', 'relative-source', 'published', ${JSON.stringify(body)})`.execute(
			ctx.db,
		);
		expect((await rewriteUrls(ctx.db, urlMap, scopeForPost("relative-source"))).updated).toBe(0);
		const { rows } = await sql<{
			body: unknown;
		}>`SELECT body FROM ec_posts WHERE id = 'relative-source'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual(body);
	});

	it("leaves ID-only inline references unchanged when the file is reused", async () => {
		const item = await new MediaRepository(ctx.db).create({
			filename: "id-only.jpg",
			mimeType: "image/jpeg",
			storageKey: "imported/id-only.jpg",
			width: 640,
			height: 480,
			blurhash: "blur",
			dominantColor: "#123456",
		});
		await sql`INSERT INTO ec_posts (id, slug, body)
			VALUES ('id-only', 'id-only', ${JSON.stringify([{ _type: "image", asset: { _ref: item.id } }])})`.execute(
			ctx.db,
		);
		await rewriteUrls(
			ctx.db,
			{ ["https://wordpress.example/id-only.jpg"]: "/_emdash/api/media/file/imported/id-only.jpg" },
			scopeForPost("id-only"),
		);
		const { rows } = await sql<{
			body: string;
		}>`SELECT body FROM ec_posts WHERE id = 'id-only'`.execute(ctx.db);
		expect(decode(rows[0].body)).toEqual([{ _type: "image", asset: { _ref: item.id } }]);
	});

	if (dialect === "postgres") {
		it("also rewrites media fields stored in JSON columns", async () => {
			await sql`ALTER TABLE ec_posts ALTER COLUMN hero TYPE json USING hero::json`.execute(ctx.db);
			await sql`ALTER TABLE ec_posts ALTER COLUMN attachment TYPE json USING attachment::json`.execute(
				ctx.db,
			);
			await insertEntry();
			await expectRewritten();
		});
	}

	it("leaves null, non-array, unmatched and deleted content untouched", async () => {
		await sql`INSERT INTO ec_posts (id, slug, body, hero, attachment)
			VALUES ('nulls', 'nulls', NULL, NULL, NULL),
				('nonarray', 'nonarray', ${JSON.stringify({ url: oldUrl })}, ${JSON.stringify({ provider: "local", id: "unmatched" })}, NULL)`.execute(
			ctx.db,
		);
		await insertEntry("deleted");
		await sql`UPDATE ec_posts SET deleted_at = '2026-01-01T00:00:00Z' WHERE id = 'deleted'`.execute(
			ctx.db,
		);
		const before = await sql`SELECT * FROM ec_posts ORDER BY id`.execute(ctx.db);
		expect(await rewriteUrls(ctx.db, urlMap)).toEqual({
			updated: 0,
			byCollection: {},
			urlsRewritten: 0,
			errors: [],
		});
		expect((await sql`SELECT * FROM ec_posts ORDER BY id`.execute(ctx.db)).rows).toEqual(
			before.rows,
		);
	});

	if (dialect === "sqlite") {
		it("keeps the string fallback for malformed Portable Text and legacy bare media URLs", async () => {
			await sql`INSERT INTO ec_posts (id, slug, body, hero)
				VALUES ('legacy', 'legacy', ${`<img src="${oldUrl}">`}, ${oldUrl})`.execute(ctx.db);
			const result = await rewriteUrls(ctx.db, urlMap);
			expect(result.updated).toBe(1);
			expect(result.urlsRewritten).toBe(2);
			expect(result.errors).toEqual([]);
			const { rows } = await sql<{
				body: string;
				hero: string;
			}>`SELECT body, hero FROM ec_posts WHERE id = 'legacy'`.execute(ctx.db);
			expect(rows[0].body).toBe(`<img src="${newUrl}">`);
			expect(decode(rows[0].hero)).toEqual({ ...media, src: newUrl });
		});
	}
});
