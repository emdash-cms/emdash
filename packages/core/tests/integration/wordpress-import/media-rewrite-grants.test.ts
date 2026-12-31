import type { APIContext } from "astro";
import type { Kysely, KyselyPlugin, QueryId } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { POST } from "../../../src/astro/routes/api/import/wordpress/rewrite-urls.js";
import { resolveSecretsCached } from "../../../src/config/secrets.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import type { Database } from "../../../src/database/types.js";
import {
	signCreatedEntries,
	readCreatedEntries,
} from "../../../src/import/wordpress-rewrite-scope.js";
import { generatePreviewToken } from "../../../src/preview/tokens.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const actor = { id: "importer", email: "importer@example.com", name: "Importer", role: 50 };
const source = "https://wordpress.example/uploads/photo.jpg";
const storageKey = "01MEDIA-photo.jpg";
const REWRITE_BATCH_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_REWRITE_BATCH_ID = "22222222-2222-4222-8222-222222222222";

function requestContext(db: Kysely<Database>, body: unknown): APIContext {
	const request = new Request("http://localhost/_emdash/api/import/wordpress/rewrite-urls", {
		method: "POST",
		headers: { "content-type": "application/json", "x-emdash-request": "1" },
		body: JSON.stringify(body),
	});
	return {
		request,
		url: new URL(request.url),
		params: {},
		locals: { emdash: { db }, user: actor },
	} as unknown as APIContext;
}

async function addPost(
	db: Kysely<Database>,
	portableText: unknown,
	slug: string,
	fields: Record<string, unknown> = {},
) {
	const runtime = createTestRuntime(db);
	const result = await runtime.handleContentCreate("posts", {
		slug,
		data: { body: portableText, ...fields },
	});
	expect(result.success).toBe(true);
	if (!result.success) throw new Error(result.error.message);
	return result.data.item;
}

const image = (overrides: Record<string, unknown> = {}) => ({
	_type: "image",
	width: 256,
	height: 256,
	blurhash: "old-placeholder",
	asset: { provider: "external", _ref: "oldWPsource", url: source, filename: "old.jpg" },
	...overrides,
});

function firstImage(value: unknown): unknown {
	const decoded = typeof value === "string" ? JSON.parse(value) : value;
	return Array.isArray(decoded) ? decoded[0] : undefined;
}

describeEachDialect("WordPress media rewrite grants", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({ slug: "posts", label: "Posts" });
		await registry.createField("posts", { slug: "body", label: "Body", type: "portableText" });
		await registry.createField("posts", {
			slug: "featured_image",
			label: "Featured image",
			type: "image",
		});
		await registry.createField("posts", { slug: "attachment", label: "Attachment", type: "file" });
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("issues one-day actor-bound grants and rejects tampering, other actors, ordinary preview tokens, and expiry", async () => {
		const { db } = ctx;
		const grant = (
			await signCreatedEntries(db, actor.id, new Map([["posts:post-1", 3]]), REWRITE_BATCH_ID)
		)[0]!;
		const verified = await readCreatedEntries(db, actor.id, [grant], REWRITE_BATCH_ID);
		expect(verified.rejected).toBe(0);
		expect(verified.entries).toEqual(new Map([["posts:post-1", 3]]));
		const [grantPayload, grantSignature] = grant.split(".");
		const tampered = `${grantPayload}.${grantSignature![0] === "A" ? "B" : "A"}${grantSignature!.slice(1)}`;
		const tamperedResult = await readCreatedEntries(db, actor.id, [tampered], REWRITE_BATCH_ID);
		expect(tamperedResult.rejected).toBe(1);
		expect(
			(await readCreatedEntries(db, "another-actor", [grant], REWRITE_BATCH_ID)).rejected,
		).toBe(1);

		const { previewSecret } = await resolveSecretsCached(db);
		const ordinary = await generatePreviewToken({
			contentId: "posts:post-1",
			expiresIn: "1d",
			secret: previewSecret,
		});
		expect((await readCreatedEntries(db, actor.id, [ordinary], REWRITE_BATCH_ID)).rejected).toBe(1);
		const expired = await generatePreviewToken({
			contentId: JSON.stringify({ actorId: actor.id, entries: [["posts:post-1", 3]] }),
			expiresIn: -1,
			secret: `emdash:wordpress-rewrite:v1:${previewSecret}`,
		});
		expect((await readCreatedEntries(db, actor.id, [expired], REWRITE_BATCH_ID)).rejected).toBe(1);
		const emptyScope = await readCreatedEntries(db, actor.id, [], REWRITE_BATCH_ID);
		expect(emptyScope.rejected).toBe(0);
		expect(emptyScope.entries).toEqual(new Map());
	});

	it.each(["-scaled", "-e1505746021385"])(
		"limits %s aliases to unchanged granted entries across both rewrite passes",
		async (suffix) => {
			const { db } = ctx;
			const original = source + "?size=large";
			const local = "/_emdash/api/media/file/" + storageKey;
			const urlMap = { [source.replace(".jpg", suffix + ".jpg")]: local };
			const create = (slug: string) =>
				addPost(
					db,
					[image({ asset: { provider: "external", url: original, _ref: original } })],
					slug,
				);
			const existing = await create("existing");
			const edited = await create("edited");
			const fresh = await create("fresh");
			const rewriteTokens = await signCreatedEntries(
				db,
				actor.id,
				new Map([
					["posts:" + fresh.id, fresh.version],
					["posts:" + edited.id, edited.version],
				]),
				REWRITE_BATCH_ID,
			);
			await db
				.updateTable("ec_posts")
				.set({ version: edited.version + 1 })
				.where("id", "=", edited.id)
				.execute();
			const scoped = { rewriteBatchId: REWRITE_BATCH_ID, rewriteTokens };
			for (const options of [{ ...scoped, metadataOnly: true }, {}, scoped]) {
				const response = await POST(requestContext(db, { urlMap, ...options }));
				expect(response.status).toBe(200);
				const rows = await db.selectFrom("ec_posts").select(["id", "body", "version"]).execute();
				const row = (id: string) => rows.find((item) => item.id === id)!;
				expect(firstImage(row(fresh.id).body)).toMatchObject({ asset: { url: local } });
				expect(firstImage(row(edited.id).body)).toMatchObject({ asset: { url: original } });
				expect(firstImage(row(existing.id).body)).toMatchObject({ asset: { url: original } });
				expect(row(existing.id).version).toBe(existing.version);
			}
		},
	);

	it("hydrates only the row and version authorized by the grant", async () => {
		const { db } = ctx;
		const media = await new MediaRepository(db).create({
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			size: 10,
			width: 32,
			height: 32,
			blurhash: "fresh-placeholder",
			dominantColor: "#123456",
			storageKey,
			status: "ready",
		});
		const old = await addPost(db, [image({ caption: "customcaption" })], "old", {
			featured_image: { provider: "external", id: "", src: source, filename: "old.jpg" },
			attachment: { provider: "external", id: "", src: source, filename: "old.jpg" },
		});
		await createTestRuntime(db).handleContentPublish("posts", old.id);
		const fresh = await addPost(
			db,
			[
				image({
					width: undefined,
					height: undefined,
					blurhash: undefined,
					asset: { provider: "external", _ref: source, url: source },
				}),
			],
			"fresh",
			{
				featured_image: { provider: "external", id: "", src: source },
				attachment: { provider: "external", id: "", src: source },
			},
		);
		const grant = (
			await signCreatedEntries(
				db,
				actor.id,
				new Map([["posts:" + fresh.id, fresh.version]]),
				REWRITE_BATCH_ID,
			)
		)[0]!;
		const response = await POST(
			requestContext(db, {
				urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` },
				rewriteTokens: [grant],
				rewriteBatchId: REWRITE_BATCH_ID,
			}),
		);
		expect(response.status).toBe(200);
		const refreshedTokens = (await response.json()).data.rewriteTokens as string[];

		const rows = await db
			.selectFrom("ec_posts")
			.select(["id", "version", "body", "featured_image", "attachment"])
			.execute();
		const oldRow = rows.find((row) => row.id === old.id)!;
		const freshRow = rows.find((row) => row.id === fresh.id)!;
		const oldImage = firstImage(oldRow.body);
		const freshImage = firstImage(freshRow.body);
		expect(oldImage).toMatchObject({
			width: 256,
			height: 256,
			blurhash: "old-placeholder",
			caption: "customcaption",
		});
		expect(oldImage).toMatchObject({
			asset: {
				provider: "external",
				_ref: `/_emdash/api/media/file/${storageKey}`,
				url: `/_emdash/api/media/file/${storageKey}`,
				filename: "old.jpg",
			},
		});
		expect(freshImage).toMatchObject({
			width: 32,
			height: 32,
			blurhash: "fresh-placeholder",
			dominantColor: "#123456",
		});
		expect(freshImage).toMatchObject({
			asset: { provider: "local", _ref: media.id, url: `/_emdash/api/media/file/${storageKey}` },
		});
		const oldFeatured =
			typeof oldRow.featured_image === "string"
				? JSON.parse(oldRow.featured_image)
				: oldRow.featured_image;
		const oldAttachment =
			typeof oldRow.attachment === "string" ? JSON.parse(oldRow.attachment) : oldRow.attachment;
		const freshFeatured =
			typeof freshRow.featured_image === "string"
				? JSON.parse(freshRow.featured_image)
				: freshRow.featured_image;
		const freshAttachment =
			typeof freshRow.attachment === "string"
				? JSON.parse(freshRow.attachment)
				: freshRow.attachment;
		expect(oldFeatured).toMatchObject({
			provider: "external",
			src: `/_emdash/api/media/file/${storageKey}`,
			filename: "old.jpg",
		});
		expect(oldAttachment).toMatchObject({
			provider: "external",
			src: `/_emdash/api/media/file/${storageKey}`,
			filename: "old.jpg",
		});
		expect(freshFeatured).toMatchObject({
			provider: "local",
			id: media.id,
			width: 32,
			height: 32,
			blurhash: "fresh-placeholder",
		});
		expect(freshFeatured).not.toHaveProperty("filename");
		expect(freshFeatured).not.toHaveProperty("alt");
		expect(freshFeatured).not.toHaveProperty("caption");
		expect(freshAttachment).toMatchObject({
			provider: "local",
			id: media.id,
			width: 32,
			height: 32,
			blurhash: "fresh-placeholder",
		});
		expect(freshAttachment).not.toHaveProperty("alt");
		expect(freshAttachment).not.toHaveProperty("caption");

		await db
			.updateTable("ec_posts")
			.set({
				version: 3,
				body: JSON.stringify([
					image({
						width: undefined,
						height: undefined,
						blurhash: undefined,
						asset: { provider: "external", _ref: source, url: source },
					}),
				]),
			})
			.where("id", "=", fresh.id)
			.execute();
		const staleGrantResponse = await POST(
			requestContext(db, {
				urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` },
				rewriteTokens: refreshedTokens,
				rewriteBatchId: REWRITE_BATCH_ID,
			}),
		);
		expect(staleGrantResponse.status).toBe(200);
		const staleResult = (await staleGrantResponse.json()).data;
		expect(
			(
				await readCreatedEntries(db, actor.id, staleResult.rewriteTokens, REWRITE_BATCH_ID)
			).entries.has(`posts:${fresh.id}`),
		).toBe(false);
		const edited = await db
			.selectFrom("ec_posts")
			.select("body")
			.where("id", "=", fresh.id)
			.executeTakeFirstOrThrow();
		expect(firstImage(edited.body)).not.toHaveProperty("width");
	});

	it("does not overwrite an edit that lands after the grant snapshot", async () => {
		const { db: originalDb } = ctx;
		const post = await addPost(
			originalDb,
			[image({ width: undefined, height: undefined, blurhash: undefined })],
			"concurrent",
		);
		const grant = (
			await signCreatedEntries(
				originalDb,
				actor.id,
				new Map([["posts:" + post.id, 1]]),
				REWRITE_BATCH_ID,
			)
		)[0]!;
		const editorBody = JSON.stringify([{ _type: "block", children: [{ text: "Editor choice" }] }]);
		let selectedPost = false;
		const selectedQueries = new Set<QueryId>();
		const interleave: KyselyPlugin = {
			transformQuery({ node, queryId }) {
				const isPostsSelect =
					node.kind === "SelectQueryNode" &&
					JSON.stringify(node.from?.froms ?? []).includes("ec_posts");
				const sqlText = originalDb.getExecutor().compileQuery(node, queryId).sql;
				if (isPostsSelect || /\bFROM\s+["`]?(?:main\.)?ec_posts["`]?/i.test(sqlText)) {
					selectedQueries.add(queryId);
				}
				return node;
			},
			async transformResult({ queryId, result }) {
				if (!selectedPost && selectedQueries.has(queryId)) {
					selectedPost = true;
					await originalDb
						.updateTable("ec_posts")
						.set({ version: 2, body: editorBody })
						.where("id", "=", post.id)
						.execute();
				}
				return result;
			},
		};
		const response = await POST(
			requestContext(originalDb.withPlugin(interleave), {
				urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` },
				rewriteTokens: [grant],
				rewriteBatchId: REWRITE_BATCH_ID,
			}),
		);
		expect(response.status).toBe(200);
		const raceResult = (await response.json()).data;
		expect(raceResult.updated).toBe(0);
		expect(raceResult.errors).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					collection: "posts",
					id: post.id,
					error: expect.stringContaining("changed while rewriting"),
				}),
			]),
		);
		expect(selectedPost).toBe(true);

		const row = await originalDb
			.selectFrom("ec_posts")
			.select(["version", "body"])
			.where("id", "=", post.id)
			.executeTakeFirstOrThrow();
		expect(row.version).toBe(2);
		expect(typeof row.body === "string" ? JSON.parse(row.body) : row.body).toEqual(
			JSON.parse(editorBody),
		);
	});

	it("rewrites URLs without metadata when no grants are supplied", async () => {
		const { db } = ctx;
		const post = await addPost(
			db,
			[image({ width: undefined, height: undefined, blurhash: undefined })],
			"no-grants",
		);
		const response = await POST(
			requestContext(db, { urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` } }),
		);
		expect(response.status).toBe(200);
		const row = await db
			.selectFrom("ec_posts")
			.select("body")
			.where("id", "=", post.id)
			.executeTakeFirstOrThrow();
		expect(firstImage(row.body)).toMatchObject({
			asset: {
				provider: "external",
				_ref: `/_emdash/api/media/file/${storageKey}`,
				url: `/_emdash/api/media/file/${storageKey}`,
			},
		});
		expect(firstImage(row.body)).not.toHaveProperty("width");
	});

	it("metadataOnly hydrates sequential grant batches without touching ungranted rows", async () => {
		const { db } = ctx;
		const media = await new MediaRepository(db).create({
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			size: 10,
			width: 32,
			height: 32,
			blurhash: "fresh-placeholder",
			storageKey,
			status: "ready",
		});
		const old = await addPost(db, [image()], "metadata-old");
		const a = await addPost(
			db,
			[image({ width: undefined, height: undefined, blurhash: undefined })],
			"metadata-a",
		);
		const b = await addPost(
			db,
			[image({ width: undefined, height: undefined, blurhash: undefined })],
			"metadata-b",
		);
		const beforeB = await db
			.selectFrom("ec_posts")
			.select(["body", "featured_image", "attachment"])
			.where("id", "=", b.id)
			.executeTakeFirstOrThrow();
		const beforeOld = await db
			.selectFrom("ec_posts")
			.select(["body", "featured_image", "attachment"])
			.where("id", "=", old.id)
			.executeTakeFirstOrThrow();
		const grantA = (
			await signCreatedEntries(
				db,
				actor.id,
				new Map([["posts:" + a.id, a.version]]),
				REWRITE_BATCH_ID,
			)
		)[0]!;
		const grantB = (
			await signCreatedEntries(
				db,
				actor.id,
				new Map([["posts:" + b.id, b.version]]),
				OTHER_REWRITE_BATCH_ID,
			)
		)[0]!;

		const firstResponse = await POST(
			requestContext(db, {
				urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` },
				rewriteTokens: [grantA],
				rewriteBatchId: REWRITE_BATCH_ID,
				metadataOnly: true,
			}),
		);
		expect(firstResponse.status).toBe(200);
		const firstResult = (await firstResponse.json()).data;
		expect(firstResult.rewriteTokens).toBeDefined();
		const afterA = await db
			.selectFrom("ec_posts")
			.select(["body", "featured_image", "attachment"])
			.where("id", "=", a.id)
			.executeTakeFirstOrThrow();
		expect(firstImage(afterA.body)).toMatchObject({
			width: media.width,
			height: media.height,
			asset: { provider: "local", _ref: media.id },
		});
		expect(
			await db
				.selectFrom("ec_posts")
				.select(["body", "featured_image", "attachment"])
				.where("id", "=", b.id)
				.executeTakeFirstOrThrow(),
		).toEqual(beforeB);
		expect(
			await db
				.selectFrom("ec_posts")
				.select(["body", "featured_image", "attachment"])
				.where("id", "=", old.id)
				.executeTakeFirstOrThrow(),
		).toEqual(beforeOld);

		const secondResponse = await POST(
			requestContext(db, {
				urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` },
				rewriteTokens: [...firstResult.rewriteTokens, grantB],
				rewriteBatchId: REWRITE_BATCH_ID,
				metadataOnly: true,
			}),
		);
		expect(secondResponse.status).toBe(200);
		expect((await secondResponse.clone().json()).data.errors).toHaveLength(1);
		const afterB = await db
			.selectFrom("ec_posts")
			.select("body")
			.where("id", "=", b.id)
			.executeTakeFirstOrThrow();
		expect(firstImage(afterB.body)).toMatchObject({
			asset: {
				provider: "external",
				_ref: "oldWPsource",
			},
		});
		expect(firstImage(afterB.body)).not.toHaveProperty("width");

		const legacyResponse = await POST(
			requestContext(db, { urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` } }),
		);
		expect(legacyResponse.status).toBe(200);
		const afterOld = await db
			.selectFrom("ec_posts")
			.select("body")
			.where("id", "=", old.id)
			.executeTakeFirstOrThrow();
		expect(firstImage(afterOld.body)).toMatchObject({
			width: 256,
			height: 256,
			blurhash: "old-placeholder",
			asset: {
				provider: "external",
				_ref: `/_emdash/api/media/file/${storageKey}`,
				url: `/_emdash/api/media/file/${storageKey}`,
			},
		});
		expect(firstImage(afterOld.body)).not.toHaveProperty("asset.id");
	});

	it("hydrates valid grants while ignoring expired grants and still rewriting their URLs", async () => {
		const { db } = ctx;
		const media = await new MediaRepository(db).create({
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			size: 10,
			width: 32,
			height: 32,
			blurhash: "fresh-placeholder",
			storageKey,
			status: "ready",
		});
		const validPost = await addPost(
			db,
			[image({ width: undefined, height: undefined, blurhash: undefined })],
			"valid-expiry",
		);
		const expiredPost = await addPost(
			db,
			[image({ width: undefined, height: undefined, blurhash: undefined })],
			"expired-expiry",
		);
		const validGrant = (
			await signCreatedEntries(
				db,
				actor.id,
				new Map([[`posts:${validPost.id}`, validPost.version]]),
				REWRITE_BATCH_ID,
			)
		)[0]!;
		const { previewSecret } = await resolveSecretsCached(db);
		const expiredGrant = await generatePreviewToken({
			contentId: `posts:${expiredPost.id}:${expiredPost.version}`,
			expiresIn: -1,
			secret: `emdash:wordpress-rewrite:v1:${previewSecret}`,
		});
		const response = await POST(
			requestContext(db, {
				urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` },
				rewriteTokens: [validGrant, expiredGrant],
				rewriteBatchId: REWRITE_BATCH_ID,
			}),
		);
		expect(response.status).toBe(200);
		const result = (await response.json()).data;
		expect(result.errors).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ error: expect.stringContaining("invalid or expired") }),
			]),
		);
		const rows = await db
			.selectFrom("ec_posts")
			.select(["id", "body"])
			.where("id", "in", [validPost.id, expiredPost.id])
			.execute();
		expect(firstImage(rows.find((row) => row.id === validPost.id)!.body)).toMatchObject({
			width: media.width,
			asset: { provider: "local", _ref: media.id },
		});
		expect(firstImage(rows.find((row) => row.id === expiredPost.id)!.body)).toMatchObject({
			asset: {
				provider: "external",
				_ref: `/_emdash/api/media/file/${storageKey}`,
				url: `/_emdash/api/media/file/${storageKey}`,
			},
		});
		expect(firstImage(rows.find((row) => row.id === expiredPost.id)!.body)).not.toHaveProperty(
			"width",
		);
	});

	it("does not hydrate a row when a grant names another collection", async () => {
		const { db } = ctx;
		const post = await addPost(
			db,
			[image({ width: undefined, height: undefined, blurhash: undefined })],
			"wrong-collection",
		);
		const grant = (
			await signCreatedEntries(
				db,
				actor.id,
				new Map([["other:" + post.id, post.version]]),
				REWRITE_BATCH_ID,
			)
		)[0]!;
		const response = await POST(
			requestContext(db, {
				urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` },
				rewriteTokens: [grant],
				rewriteBatchId: REWRITE_BATCH_ID,
			}),
		);
		expect(response.status).toBe(200);
		const row = await db
			.selectFrom("ec_posts")
			.select("body")
			.where("id", "=", post.id)
			.executeTakeFirstOrThrow();
		expect(firstImage(row.body)).toMatchObject({
			asset: { provider: "external", _ref: `/_emdash/api/media/file/${storageKey}` },
		});
		expect(firstImage(row.body)).not.toHaveProperty("width");
	});

	it("soft-rejects an invalid grant while keeping URL-only rewriting available", async () => {
		const { db } = ctx;
		await new MediaRepository(db).create({
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			size: 10,
			width: 32,
			height: 32,
			blurhash: "fresh-placeholder",
			storageKey,
			status: "ready",
		});
		const post = await addPost(
			db,
			[image({ width: undefined, height: undefined, blurhash: undefined })],
			"invalid",
		);
		const response = await POST(
			requestContext(db, {
				urlMap: { [source]: `/_emdash/api/media/file/${storageKey}` },
				rewriteTokens: ["not-a-grant"],
				rewriteBatchId: REWRITE_BATCH_ID,
			}),
		);
		expect(response.status).toBe(200);
		const result = (await response.json()).data;
		expect(result.errors).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					error: expect.stringContaining("invalid or expired"),
				}),
			]),
		);
		const row = await db
			.selectFrom("ec_posts")
			.select("body")
			.where("id", "=", post.id)
			.executeTakeFirstOrThrow();
		expect(firstImage(row.body)).toMatchObject({
			asset: {
				provider: "external",
				_ref: `/_emdash/api/media/file/${storageKey}`,
				url: `/_emdash/api/media/file/${storageKey}`,
			},
		});
		expect(firstImage(row.body)).not.toHaveProperty("width");
		expect(firstImage(row.body)).not.toHaveProperty("height");
		expect(firstImage(row.body)).not.toHaveProperty("blurhash");
	});
});
