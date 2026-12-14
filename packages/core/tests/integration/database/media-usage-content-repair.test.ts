import { sql } from "kysely";
import { ulid } from "ulidx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { MediaUsageRepository } from "../../../src/database/repositories/media-usage.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import { validateIdentifier } from "../../../src/database/validate.js";
import { installMediaUsageCaptureTriggers } from "../../../src/media/usage/capture-triggers.js";
import {
	CONTENT_MEDIA_USAGE_ADAPTER_ID,
	CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
} from "../../../src/media/usage/content-refresh.js";
import {
	repairContentMediaUsageAll,
	repairContentMediaUsageCollection,
	scanContentMediaUsageCollection,
} from "../../../src/media/usage/content-repair.js";
import {
	buildContentMediaUsageSourceKey,
	type MediaUsageContentSourceVariant,
} from "../../../src/media/usage/source-key.js";
import { createRequestMetrics, runWithContext } from "../../../src/request-context.js";
import { BlockTypeRegistry } from "../../../src/schema/block-type-registry.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("content media usage repair", (dialect) => {
	let ctx: DialectTestContext;
	let registry: SchemaRegistry;
	let usageRepo: MediaUsageRepository;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		registry = new SchemaRegistry(ctx.db);
		usageRepo = new MediaUsageRepository(ctx.db);

		await registry.createCollection({ slug: "posts", label: "Posts" });
		await registry.createField("posts", { slug: "title", label: "Title", type: "string" });
		await registry.createField("posts", { slug: "hero", label: "Hero", type: "image" });
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("does not impose a D1 request budget on databases without a request query limit", async () => {
		await insertPost(ctx, {
			slug: "unlimited-repair",
			status: "published",
			data: { hero: { id: "unlimited-media", provider: "local" } },
		});
		const metrics = createRequestMetrics(performance.now());
		metrics.dbCount = 2_000;

		const result = await runWithContext({ editMode: false, metrics }, () =>
			repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" }),
		);

		expect(result.status).toBe("complete");
		expect(await usageRepo.findCurrentUsageByMediaId("unlimited-media")).toHaveLength(1);
	});

	it("scans collection content IDs in deterministic order", async () => {
		const later = await insertPost(ctx, {
			id: "post_z",
			slug: "later",
			status: "published",
			data: { title: "Later" },
		});
		const earlier = await insertPost(ctx, {
			id: "post_a",
			slug: "earlier",
			status: "published",
			data: { title: "Earlier" },
		});

		const scan = await scanContentMediaUsageCollection(ctx.db, "posts");

		expect(scan).toEqual({ collectionSlug: "posts", contentIds: [earlier.id, later.id] });
	});

	it("repairs collection sources and finalizes complete coverage", async () => {
		const first = await insertPost(ctx, {
			slug: "first-post",
			status: "published",
			data: {
				title: "First Post",
				hero: { id: "media-first", provider: "local", mimeType: "image/webp" },
			},
		});
		const second = await insertPost(ctx, {
			slug: "second-post",
			status: "published",
			data: {
				title: "Second Post",
				hero: { id: "media-second", provider: "local", mimeType: "image/webp" },
			},
		});

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				scope: {
					adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
					scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
					scopeKey: "posts",
				},
				status: "complete",
				indexedSourceCount: 2,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
				lastErrorCode: null,
				completedAt: expect.any(String),
			}),
		);
		expect(await usageRepo.findSource(sourceKey(first.id, "columns"))).toEqual(
			expect.objectContaining({ contentTitle: "First Post", sourceCompleteness: "complete" }),
		);
		expect(await usageRepo.findSource(sourceKey(second.id, "columns"))).toEqual(
			expect.objectContaining({ contentTitle: "Second Post", sourceCompleteness: "complete" }),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-first")).toHaveLength(1);
		expect(await usageRepo.findCurrentUsageByMediaId("media-second")).toHaveLength(1);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "posts",
			}),
		).toEqual(
			expect.objectContaining({
				status: "complete",
				cursor: null,
				indexedSourceCount: 2,
				failedSourceCount: 0,
				lastErrorCode: null,
			}),
		);
	});

	it("indexes rich text media named by its file URL", async () => {
		await new OptionsRepository(ctx.db).set("site:url", "https://content.example.test");
		await registry.createField("posts", { slug: "body", label: "Body", type: "portableText" });
		await registry.createField("posts", { slug: "download", label: "Download", type: "string" });
		await registry.createField("posts", { slug: "source", label: "Source", type: "url" });
		const media = new MediaRepository(ctx.db);
		const image = await media.create({
			filename: "slash-menu.png",
			mimeType: "image/png",
			storageKey: "01K0MARKDOWNIMAGE.png",
		});
		const video = await media.create({
			filename: "demo.mp4",
			mimeType: "video/mp4",
			storageKey: "01K0EDITORVIDEO.mp4",
		});
		const pdf = await media.create({
			filename: "linked.pdf",
			mimeType: "application/pdf",
			storageKey: "01K0LINKEDPDF.pdf",
		});
		const htmlImage = await media.create({
			filename: "html-image.png",
			mimeType: "image/png",
			storageKey: "01K0HTMLIMAGE.png",
		});
		const htmlPdf = await media.create({
			filename: "html-document.pdf",
			mimeType: "application/pdf",
			storageKey: "01K0HTMLPDF.pdf",
		});
		const post = await insertPost(ctx, {
			slug: "release-notes",
			status: "published",
			data: { title: "Release notes" },
		});
		await sql`
			UPDATE ec_posts
			SET download = ${"https://content.example.test/_emdash/api/media/file/01K0LINKEDPDF.pdf"},
				source = ${"https://content.example.test/_emdash/api/media/file/01K0EDITORVIDEO.mp4"},
				body = ${JSON.stringify([
					{
						_type: "image",
						_key: "markdown",
						alt: "Slash menu",
						asset: {
							url: "https://content.example.test/_emdash/api/media/file/01K0MARKDOWNIMAGE.png",
						},
					},
					{
						_type: "video",
						_key: "editor",
						asset: {
							_ref: "https://content.example.test/_emdash/api/media/file/01K0EDITORVIDEO.mp4",
							url: "https://content.example.test/_emdash/api/media/file/01K0EDITORVIDEO.mp4",
						},
					},
					{
						_type: "image",
						_key: "missing",
						asset: { url: "/_emdash/api/media/file/01K0DELETED.png" },
					},
					{
						_type: "htmlBlock",
						_key: "html-links",
						html: '<a href="https://content.example.test/_emdash/api/media/file/01K0HTMLPDF.pdf"><img src="https://content.example.test/_emdash/api/media/file/01K0HTMLIMAGE.png"></a>',
					},
					{
						_type: "block",
						_key: "linked",
						children: [{ _type: "span", text: "Download PDF" }],
						markDefs: [
							{
								_type: "link",
								_key: "pdf-link",
								href: "https://content.example.test/_emdash/api/media/file/01K0LINKEDPDF.pdf",
							},
						],
					},
				])}
			WHERE id = ${post.id}
		`.execute(ctx.db);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result.status).toBe("complete");
		expect(await usageRepo.findCurrentUsageByMediaId(image.id)).toEqual([
			{
				source: expect.objectContaining({ contentId: post.id }),
				occurrence: expect.objectContaining({
					fieldPath: "body[0].asset.url",
					referenceType: "portable_text_image",
					mediaId: image.id,
					provider: "local",
					providerAssetId: image.id,
				}),
			},
		]);
		expect(await usageRepo.findCurrentUsageByMediaId(video.id)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					occurrence: expect.objectContaining({
						fieldPath: "body[1].asset._ref",
						referenceType: "portable_text_video",
						mediaId: video.id,
					}),
				}),
			]),
		);
		expect(await usageRepo.findCurrentUsageByMediaId(pdf.id)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					occurrence: expect.objectContaining({
						fieldPath: "download",
						referenceType: "link",
						mediaId: pdf.id,
					}),
				}),
				expect.objectContaining({
					occurrence: expect.objectContaining({
						fieldPath: "body[4].markDefs[0].href",
						referenceType: "link",
						mediaId: pdf.id,
					}),
				}),
			]),
		);
		expect(await usageRepo.findCurrentUsageByMediaId(video.id)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					occurrence: expect.objectContaining({
						fieldPath: "source",
						referenceType: "link",
						mediaId: video.id,
					}),
				}),
			]),
		);
		expect(await usageRepo.findCurrentUsageByMediaId(htmlImage.id)).toEqual([
			expect.objectContaining({
				occurrence: expect.objectContaining({
					fieldPath: "body[3].html",
					occurrenceIndex: 1,
					referenceType: "link",
					mediaId: htmlImage.id,
				}),
			}),
		]);
		expect(await usageRepo.findCurrentUsageByMediaId(htmlPdf.id)).toEqual([
			expect.objectContaining({
				occurrence: expect.objectContaining({
					fieldPath: "body[3].html",
					occurrenceIndex: 0,
					referenceType: "link",
					mediaId: htmlPdf.id,
				}),
			}),
		]);
		const occurrences = await ctx.db
			.selectFrom("_emdash_media_usage")
			.select("field_path")
			.execute();
		expect(occurrences.map((row) => row.field_path).toSorted()).toEqual([
			"body[0].asset.url",
			"body[1].asset._ref",
			"body[3].html",
			"body[3].html",
			"body[4].markDefs[0].href",
			"download",
			"source",
		]);
	});

	it("uses canonical identity and clears only proven work after activation", async () => {
		const item = await insertPost(ctx, {
			id: "post_canonical",
			slug: "canonical-post",
			status: "published",
			data: {
				title: "Before activation",
				hero: { id: "media-canonical", provider: "local", mimeType: "image/webp" },
			},
		});
		const legacySource = await usageRepo.replaceSource(contentSource(item.id, "columns"), [
			occurrence("hero", "media-legacy"),
		]);
		const collectionId = await activateIncrementalRepair(ctx, "posts");
		await sql`UPDATE ec_posts SET title = 'After activation' WHERE id = ${item.id}`.execute(ctx.db);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result.status).toBe("complete");
		expect(await usageRepo.findSource(sourceKey(item.id, "columns"))).toEqual(
			expect.objectContaining({ currentGeneration: legacySource.currentGeneration }),
		);
		expect(
			await usageRepo.findSource(canonicalContentSourceKey(collectionId, item.id, "columns")),
		).toEqual(
			expect.objectContaining({
				collectionId,
				identityVersion: 1,
				contentTitle: "After activation",
			}),
		);
		expect(
			Number(
				(
					await ctx.db
						.selectFrom("_emdash_media_usage_work")
						.select((eb) => eb.fn.countAll<number>().as("count"))
						.where("collection_id", "=", collectionId)
						.executeTakeFirstOrThrow()
				).count,
			),
		).toBe(0);
		expect(
			await ctx.db
				.selectFrom("_emdash_media_usage_index_status")
				.select(["status", "reconciliation_required", "collection_id"])
				.where("collection_id", "=", collectionId)
				.executeTakeFirstOrThrow(),
		).toEqual({ status: "complete", reconciliation_required: 0, collection_id: collectionId });
	});

	it("retains newer work and refuses complete coverage when repair loses its epoch", async () => {
		const collectionId = await activateIncrementalRepair(ctx, "posts");
		await insertPost(ctx, {
			id: "post_epoch_race",
			slug: "epoch-race",
			status: "published",
			data: {
				title: "Before concurrent update",
				hero: { id: "media-first", provider: "local", mimeType: "image/webp" },
			},
		});
		await installConcurrentPostUpdateTrigger(ctx);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "stale",
				lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
				completedAt: null,
			}),
		);
		expect(
			await ctx.db
				.selectFrom("_emdash_media_usage_index_status")
				.select(["status", "reconciliation_required", "change_epoch", "cursor"])
				.where("collection_id", "=", collectionId)
				.executeTakeFirstOrThrow(),
		).toEqual(
			expect.objectContaining({
				status: "stale",
				reconciliation_required: 1,
				change_epoch: expect.toSatisfy((value) => Number(value) === 2),
				cursor: null,
			}),
		);
		expect(
			await ctx.db
				.selectFrom("_emdash_media_usage_work")
				.select(["content_id", "change_epoch"])
				.where("collection_id", "=", collectionId)
				.execute(),
		).toEqual([
			expect.objectContaining({
				content_id: "post_epoch_race",
				change_epoch: expect.toSatisfy((value) => Number(value) === 2),
			}),
		]);
	});

	it("requires reconciliation after a failed active repair of trusted coverage", async () => {
		await registry.createField("posts", {
			slug: "sections",
			label: "Sections",
			type: "repeater",
		});
		await ctx.db
			.updateTable("_emdash_fields")
			.set({ validation: "{" })
			.where("slug", "=", "sections")
			.execute();
		const collectionId = await activateIncrementalRepair(ctx, "posts", {
			status: "complete",
			reconciliationRequired: 0,
		});

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "failed",
				lastErrorCode: "INVALID_REPEATER_VALIDATION",
			}),
		);
		expect(
			await ctx.db
				.selectFrom("_emdash_media_usage_index_status")
				.select(["status", "reconciliation_required"])
				.where("collection_id", "=", collectionId)
				.executeTakeFirstOrThrow(),
		).toEqual({ status: "failed", reconciliation_required: 1 });
	});

	it("repairs empty collection scopes as complete", async () => {
		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: 0,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
				lastErrorCode: null,
			}),
		);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "posts",
			}),
		).toEqual(expect.objectContaining({ status: "complete", indexedSourceCount: 0 }));
	});

	it("repairs stale no-media content rows as complete coverage", async () => {
		const item = await insertPost(ctx, {
			slug: "no-media-post",
			status: "published",
			data: { title: "No Media Post" },
		});
		await usageRepo.upsertIndexStatus({
			adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
			scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
			scopeKey: "posts",
			status: "stale",
			lastErrorCode: "CONTENT_USAGE_STALE",
		});

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				lastErrorCode: null,
			}),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "columns"))).toEqual(
			expect.objectContaining({ sourceCompleteness: "complete", lastErrorCode: null }),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-missing")).toEqual([]);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "posts",
			}),
		).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				lastErrorCode: null,
			}),
		);
	});

	it("does not mark empty collections complete when field discovery fails", async () => {
		await registry.createField("posts", { slug: "sections", label: "Sections", type: "repeater" });
		await ctx.db
			.updateTable("_emdash_fields")
			.set({ validation: "{" })
			.where("slug", "=", "sections")
			.execute();

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "failed",
				lastErrorCode: "INVALID_REPEATER_VALIDATION",
				indexedSourceCount: 0,
			}),
		);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "posts",
			}),
		).toEqual(
			expect.objectContaining({
				status: "failed",
				lastErrorCode: "INVALID_REPEATER_VALIDATION",
			}),
		);
	});

	it("reports invalid blocks validation without replacing trusted usage", async () => {
		const blocks = new BlockTypeRegistry(ctx.db);
		await blocks.createBlockType({
			slug: "feature",
			label: "Feature",
			fields: [{ slug: "image", label: "Image", type: "image" }],
		});
		await registry.createField("posts", {
			slug: "layout",
			label: "Layout",
			type: "blocks",
			validation: { allowedTypes: ["feature"] },
		});
		await ctx.db
			.updateTable("_emdash_fields")
			.set({ validation: "{" })
			.where("slug", "=", "layout")
			.execute();
		await usageRepo.replaceSource(contentSource("existing", "columns"), [
			occurrence("layout.feature.image", "media-protected"),
		]);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({ status: "failed", lastErrorCode: "INVALID_BLOCK_VALIDATION" }),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-protected")).toHaveLength(1);
	});

	it("reports unresolved block definitions without replacing trusted usage", async () => {
		const blocks = new BlockTypeRegistry(ctx.db);
		await blocks.createBlockType({
			slug: "feature",
			label: "Feature",
			fields: [{ slug: "image", label: "Image", type: "image" }],
		});
		await registry.createField("posts", {
			slug: "layout",
			label: "Layout",
			type: "blocks",
			validation: { allowedTypes: ["feature"] },
		});
		await ctx.db
			.updateTable("_emdash_fields")
			.set({ validation: JSON.stringify({ allowedTypes: ["missing"] }) })
			.where("slug", "=", "layout")
			.execute();
		await usageRepo.replaceSource(contentSource("existing", "columns"), [
			occurrence("layout.feature.image", "media-protected"),
		]);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "failed",
				lastErrorCode: "UNSUPPORTED_BLOCK_DEFINITION",
			}),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-protected")).toHaveLength(1);
	});

	it("treats repeater fields with non-array subfields as unsupported during repair", async () => {
		await registry.createField("posts", { slug: "sections", label: "Sections", type: "repeater" });
		await ctx.db
			.updateTable("_emdash_fields")
			.set({ validation: JSON.stringify({ subFields: "not-an-array" }) })
			.where("slug", "=", "sections")
			.execute();
		const item = await insertPost(ctx, {
			slug: "unsupported-repeater-post",
			status: "published",
			data: { title: "Unsupported Repeater Post" },
		});
		await sql`
			UPDATE ${sql.ref("ec_posts")}
			SET sections = ${JSON.stringify([{ image: { id: "media-repeater", provider: "local" } }])}
			WHERE id = ${item.id}
		`.execute(ctx.db);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				lastErrorCode: null,
			}),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "columns"))).toEqual(
			expect.objectContaining({ sourceCompleteness: "complete" }),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-repeater")).toEqual([]);
	});

	it("indexes valid columns when draft source repair fails", async () => {
		const item = await insertPost(ctx, {
			id: "post_failed_source",
			slug: "failed-source-post",
			status: "published",
			data: {
				title: "Failed Source Post",
				hero: { id: "media-unindexed", provider: "local", mimeType: "image/webp" },
			},
		});
		await ctx.db
			.insertInto("revisions")
			.values({
				id: "mismatched_revision",
				collection: "pages",
				entry_id: item.id,
				data: JSON.stringify({ hero: { id: "media-draft", provider: "local" } }),
			})
			.execute();
		await sql`
			UPDATE ${sql.ref("ec_posts")}
			SET draft_revision_id = ${"mismatched_revision"}
			WHERE id = ${item.id}
		`.execute(ctx.db);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 1,
				failedSourceCount: 1,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
				lastErrorCode: "DRAFT_REVISION_MISMATCH",
			}),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "columns"))).toEqual(
			expect.objectContaining({ sourceCompleteness: "complete" }),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "draft_overlay"))).toEqual(
			expect.objectContaining({
				sourceCompleteness: "failed",
				lastErrorCode: "DRAFT_REVISION_MISMATCH",
			}),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-unindexed")).toHaveLength(1);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "posts",
			}),
		).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 1,
				failedSourceCount: 1,
				lastErrorCode: "DRAFT_REVISION_MISMATCH",
			}),
		);
	});

	it("indexes valid columns when draft revision is missing", async () => {
		const item = await insertPost(ctx, {
			id: "post_missing_draft_revision",
			slug: "missing-draft-revision-post",
			status: "published",
			data: {
				title: "Missing Draft Revision Post",
				hero: { id: "media-missing-draft", provider: "local", mimeType: "image/webp" },
			},
		});
		await setMissingDraftRevision(ctx, item.id, "missing_revision");

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 1,
				failedSourceCount: 1,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
				lastErrorCode: "DRAFT_REVISION_NOT_FOUND",
			}),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "columns"))).toEqual(
			expect.objectContaining({ sourceCompleteness: "complete" }),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "draft_overlay"))).toEqual(
			expect.objectContaining({
				sourceCompleteness: "failed",
				lastErrorCode: "DRAFT_REVISION_NOT_FOUND",
			}),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-missing-draft")).toHaveLength(1);
	});

	it("keeps draft failures without trusted source progress failed", async () => {
		const item = await insertPost(ctx, {
			id: "post_conflict",
			slug: "failed-conflicted-source-post",
			status: "published",
			data: {
				title: "Failed Conflicted Source Post",
				hero: { id: "media-repair", provider: "local", mimeType: "image/webp" },
			},
		});
		await ctx.db
			.insertInto("revisions")
			.values({
				id: "mismatched_revision",
				collection: "pages",
				entry_id: item.id,
				data: JSON.stringify({ hero: { id: "media-draft", provider: "local" } }),
			})
			.execute();
		await sql`
			UPDATE ${sql.ref("ec_posts")}
			SET draft_revision_id = ${"mismatched_revision"}
			WHERE id = ${item.id}
		`.execute(ctx.db);
		await installFresherColumnsSourceDuringRepairTrigger(ctx);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "failed",
				indexedSourceCount: 0,
				failedSourceCount: 1,
				skippedSourceCount: 1,
				deletedSourceCount: 0,
				lastErrorCode: "DRAFT_REVISION_MISMATCH",
			}),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "columns"))).toEqual(
			expect.objectContaining({
				currentGeneration: "trigger_columns_generation",
				contentTitle: "Runtime Fresh Columns",
				sourceFingerprint: "runtime-fresher-columns",
			}),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "draft_overlay"))).toEqual(
			expect.objectContaining({
				sourceCompleteness: "failed",
				lastErrorCode: "DRAFT_REVISION_MISMATCH",
			}),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-fresher-columns")).toHaveLength(1);
		expect(await usageRepo.findCurrentUsageByMediaId("media-repair")).toHaveLength(0);
	});

	it("scans deleted content rows during repair", async () => {
		const deletedAt = "2026-01-01T00:00:00.000Z";
		const item = await insertPost(ctx, {
			slug: "trash-post",
			status: "published",
			deletedAt,
			data: {
				title: "Trash Post",
				hero: { id: "media-trash", provider: "local", mimeType: "image/webp" },
			},
		});

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result.status).toBe("complete");
		expect(result.indexedSourceCount).toBe(1);
		expect(await usageRepo.findSource(sourceKey(item.id, "columns"))).toEqual(
			expect.objectContaining({ contentDeletedAt: deletedAt }),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-trash")).toHaveLength(1);
	});

	it("does not finalize complete when content IDs change during repair", async () => {
		await insertPost(ctx, {
			id: "post_existing",
			slug: "existing-post",
			status: "published",
			data: {
				title: "Existing Post",
				hero: { id: "media-first", provider: "local", mimeType: "image/webp" },
			},
		});
		await installConcurrentPostInsertTrigger(ctx);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 1,
				skippedSourceCount: 1,
				lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
			}),
		);
		expect(await usageRepo.findSource(sourceKey("post_concurrent", "columns"))).toBeNull();
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "posts",
			}),
		).toEqual(
			expect.objectContaining({
				status: "partial",
				lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
			}),
		);
	});

	it("treats content deleted during repair as a skipped conflict", async () => {
		await insertPost(ctx, {
			id: "post_a",
			slug: "first-post",
			status: "published",
			data: {
				title: "First Post",
				hero: { id: "media-first", provider: "local", mimeType: "image/webp" },
			},
		});
		await insertPost(ctx, {
			id: "post_deleted",
			slug: "deleted-during-repair",
			status: "published",
			data: {
				title: "Deleted During Repair",
				hero: { id: "media-deleted", provider: "local", mimeType: "image/webp" },
			},
		});
		await installConcurrentPostDeleteTrigger(ctx);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		// Both posts are read in one batch, so the delete lands after `post_deleted` was
		// read: repair writes its source, then the orphan pass removes it again.
		expect(result).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 2,
				failedSourceCount: 0,
				skippedSourceCount: 1,
				deletedSourceCount: 1,
				lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
			}),
		);
		expect(await usageRepo.findSource(sourceKey("post_a", "columns"))).not.toBeNull();
		expect(await usageRepo.findSource(sourceKey("post_deleted", "columns"))).toBeNull();
		expect(await usageRepo.findCurrentUsageByMediaId("media-first")).toHaveLength(1);
		expect(await usageRepo.findCurrentUsageByMediaId("media-deleted")).toEqual([]);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "posts",
			}),
		).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 2,
				failedSourceCount: 0,
				lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
			}),
		);
	});

	it("treats content deleted before its batch is read as a skipped conflict", async () => {
		await insertPost(ctx, {
			id: "post_a",
			slug: "first-post",
			status: "published",
			data: {
				title: "First Post",
				hero: { id: "media-first", provider: "local", mimeType: "image/webp" },
			},
		});
		// 50 more posts fill the first batch, so `post_deleted` is read in the second.
		for (let index = 0; index < 50; index++) {
			await insertPost(ctx, {
				id: `post_b${String(index).padStart(2, "0")}`,
				slug: `filler-post-${index}`,
				status: "published",
				data: { title: `Filler ${index}` },
			});
		}
		await insertPost(ctx, {
			id: "post_deleted",
			slug: "deleted-during-repair",
			status: "published",
			data: {
				title: "Deleted During Repair",
				hero: { id: "media-deleted", provider: "local", mimeType: "image/webp" },
			},
		});
		await installConcurrentPostDeleteTrigger(ctx);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 51,
				failedSourceCount: 0,
				skippedSourceCount: 1,
				deletedSourceCount: 0,
				lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
			}),
		);
		expect(await usageRepo.findSource(sourceKey("post_deleted", "columns"))).toBeNull();
		expect(await usageRepo.findCurrentUsageByMediaId("media-deleted")).toEqual([]);
	});

	it("repairs a collection larger than one read batch and leaves unchanged sources untouched", async () => {
		const total = 120;
		for (let index = 0; index < total; index++) {
			await insertPost(ctx, {
				id: `post_${String(index).padStart(3, "0")}`,
				slug: `batched-post-${index}`,
				status: "published",
				data: {
					title: `Post ${index}`,
					hero: { id: `media-batched-${index}`, provider: "local", mimeType: "image/webp" },
				},
			});
		}

		const first = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });
		const generationsAfterFirst = await currentGenerations(ctx);
		const second = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(first).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: total,
				skippedSourceCount: 0,
			}),
		);
		expect(second).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: total,
				skippedSourceCount: 0,
			}),
		);
		expect(generationsAfterFirst.size).toBe(total);
		expect(await currentGenerations(ctx)).toEqual(generationsAfterFirst);
		expect(await usageRepo.findCurrentUsageByMediaId("media-batched-119")).toHaveLength(1);
	});

	it("confirms unchanged canonical sources as a batch and still replaces changed ones", async () => {
		const total = 120;
		for (let index = 0; index < total; index++) {
			await insertPost(ctx, {
				id: `post_${String(index).padStart(3, "0")}`,
				slug: `canonical-batched-${index}`,
				status: "published",
				data: {
					title: `Post ${index}`,
					hero: { id: `media-canonical-${index}`, provider: "local", mimeType: "image/webp" },
				},
			});
		}
		const collectionId = await activateIncrementalRepair(ctx, "posts");
		const first = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });
		const generationsAfterFirst = await currentGenerations(ctx);
		for (const index of [7, 100]) {
			await sql`
				UPDATE ec_posts
				SET hero = ${serializeFieldValue({ id: `media-replaced-${index}`, provider: "local" })}
				WHERE id = ${`post_${String(index).padStart(3, "0")}`}
			`.execute(ctx.db);
		}

		const second = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });
		const generationsAfterSecond = await currentGenerations(ctx);

		expect(first).toEqual(
			expect.objectContaining({ status: "complete", indexedSourceCount: total }),
		);
		expect(second).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: total,
				skippedSourceCount: 0,
			}),
		);
		expect(generationsAfterFirst.size).toBe(total);
		const changed = [...generationsAfterSecond]
			.filter(([key, generation]) => generationsAfterFirst.get(key) !== generation)
			.map(([key]) => key)
			.toSorted();
		expect(changed).toEqual(
			["post_007", "post_100"]
				.map((id) => canonicalContentSourceKey(collectionId, id, "columns"))
				.toSorted(),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-canonical-100")).toEqual([]);
		expect(await usageRepo.findCurrentUsageByMediaId("media-replaced-100")).toHaveLength(1);
	});

	it("reports skipped-only repair source conflicts as partial", async () => {
		await insertPost(ctx, {
			id: "post_conflict",
			slug: "conflicted-post",
			status: "published",
			data: {
				title: "Conflicted Post",
				hero: { id: "media-repair", provider: "local", mimeType: "image/webp" },
			},
		});
		await installFresherColumnsSourceDuringRepairTrigger(ctx);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 0,
				failedSourceCount: 0,
				skippedSourceCount: 1,
				deletedSourceCount: 0,
				lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
			}),
		);
		expect(await usageRepo.findSource(sourceKey("post_conflict", "columns"))).toEqual(
			expect.objectContaining({
				currentGeneration: "trigger_columns_generation",
				contentTitle: "Runtime Fresh Columns",
				sourceFingerprint: "runtime-fresher-columns",
			}),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-fresher-columns")).toHaveLength(1);
		expect(await usageRepo.findCurrentUsageByMediaId("media-repair")).toHaveLength(0);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "posts",
			}),
		).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 0,
				failedSourceCount: 0,
				lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
			}),
		);
	});

	it("does not delete stale observed draft sources that become fresher during repair", async () => {
		const item = await insertPost(ctx, {
			id: "post_draft_conflict",
			slug: "draft-conflict-post",
			status: "published",
			data: {
				title: "Draft Conflict Post",
				hero: { id: "media-columns", provider: "local", mimeType: "image/webp" },
			},
		});
		await usageRepo.replaceSource(contentSource(item.id, "draft_overlay"), [
			occurrence("hero", "media-stale-draft"),
		]);
		await installFresherDraftSourceDuringRepairTrigger(ctx);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				skippedSourceCount: 1,
				deletedSourceCount: 0,
				lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
			}),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "draft_overlay"))).toEqual(
			expect.objectContaining({
				currentGeneration: "trigger_draft_generation",
				contentTitle: "Runtime Fresh Draft",
				sourceFingerprint: "runtime-fresher-draft",
			}),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-columns")).toHaveLength(1);
		expect(await usageRepo.findCurrentUsageByMediaId("media-fresher-draft")).toHaveLength(1);
		expect(await usageRepo.findCurrentUsageByMediaId("media-stale-draft")).toHaveLength(0);
	});

	it("returns the winning stale error when final status CAS loses", async () => {
		await insertPost(ctx, {
			slug: "stale-status-post",
			status: "published",
			data: {
				title: "Stale Status Post",
				hero: { id: "media-stale-status", provider: "local", mimeType: "image/webp" },
			},
		});
		await installStaleStatusTrigger(ctx);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "stale",
				lastErrorCode: "CONTENT_USAGE_STALE",
				completedAt: null,
			}),
		);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "posts",
			}),
		).toEqual(expect.objectContaining({ status: "stale", lastErrorCode: "CONTENT_USAGE_STALE" }));
	});

	it("deletes observed draft and orphan sources that repair proves absent", async () => {
		const item = await insertPost(ctx, {
			slug: "columns-only-post",
			status: "published",
			data: {
				title: "Columns Only",
				hero: { id: "media-live", provider: "local", mimeType: "image/webp" },
			},
		});
		await usageRepo.replaceSource(contentSource(item.id, "draft_overlay"), [
			occurrence("hero", "media-stale-draft"),
		]);
		await usageRepo.replaceSource(contentSource("missing-post", "columns"), [
			occurrence("hero", "media-orphan"),
		]);

		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "posts" });

		expect(result).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: 1,
				deletedSourceCount: 2,
			}),
		);
		expect(await usageRepo.findSource(sourceKey(item.id, "columns"))).not.toBeNull();
		expect(await usageRepo.findSource(sourceKey(item.id, "draft_overlay"))).toBeNull();
		expect(await usageRepo.findSource(sourceKey("missing-post", "columns"))).toBeNull();
		expect(await usageRepo.findCurrentUsageByMediaId("media-stale-draft")).toEqual([]);
		expect(await usageRepo.findCurrentUsageByMediaId("media-orphan")).toEqual([]);
	});

	it("returns failed without writing status for missing collections", async () => {
		const result = await repairContentMediaUsageCollection(ctx.db, { collectionSlug: "missing" });

		expect(result).toEqual(
			expect.objectContaining({
				scope: {
					adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
					scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
					scopeKey: "missing",
				},
				status: "failed",
				lastErrorCode: "COLLECTION_NOT_FOUND",
				indexedSourceCount: 0,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
			}),
		);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "missing",
			}),
		).toBeNull();
	});
});

describeEachDialect("all-content media usage repair", (dialect) => {
	let ctx: DialectTestContext;
	let registry: SchemaRegistry;
	let usageRepo: MediaUsageRepository;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		registry = new SchemaRegistry(ctx.db);
		usageRepo = new MediaUsageRepository(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("repairs all collections in deterministic slug order", async () => {
		await createMediaCollection(registry, "zines", "Zines");
		await createMediaCollection(registry, "articles", "Articles");
		const zine = await insertContentItem(ctx, "zines", {
			slug: "launch-zine",
			status: "published",
			data: {
				title: "Launch Zine",
				hero: { id: "media-zine", provider: "local", mimeType: "image/webp" },
			},
		});
		const article = await insertContentItem(ctx, "articles", {
			slug: "launch-article",
			status: "published",
			data: {
				title: "Launch Article",
				hero: { id: "media-article", provider: "local", mimeType: "image/webp" },
			},
		});

		const result = await repairContentMediaUsageAll(ctx.db);

		expect(result).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: 2,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
			}),
		);
		expect(result.collections.map((collection) => collection.scope.scopeKey)).toEqual([
			"articles",
			"zines",
		]);
		expect(result.collections).toEqual([
			expect.objectContaining({
				scope: expect.objectContaining({
					adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
					scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
					scopeKey: "articles",
				}),
				status: "complete",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
				lastErrorCode: null,
			}),
			expect.objectContaining({
				scope: expect.objectContaining({
					adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
					scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
					scopeKey: "zines",
				}),
				status: "complete",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
				lastErrorCode: null,
			}),
		]);
		expect(
			await usageRepo.findSource(collectionSourceKey("articles", article.id, "columns")),
		).toEqual(
			expect.objectContaining({ contentTitle: "Launch Article", sourceCompleteness: "complete" }),
		);
		expect(await usageRepo.findSource(collectionSourceKey("zines", zine.id, "columns"))).toEqual(
			expect.objectContaining({ contentTitle: "Launch Zine", sourceCompleteness: "complete" }),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-article")).toHaveLength(1);
		expect(await usageRepo.findCurrentUsageByMediaId("media-zine")).toHaveLength(1);
		await expectCollectionStatus(usageRepo, "articles", {
			status: "complete",
			indexedSourceCount: 1,
			failedSourceCount: 0,
			lastErrorCode: null,
		});
		await expectCollectionStatus(usageRepo, "zines", {
			status: "complete",
			indexedSourceCount: 1,
			failedSourceCount: 0,
			lastErrorCode: null,
		});
	});

	it("aggregates complete and failed collection results as partial", async () => {
		await createMediaCollection(registry, "broken", "Broken");
		await createMediaCollection(registry, "zines", "Zines");
		await createInvalidRepeaterField(ctx, registry, "broken");
		const zine = await insertContentItem(ctx, "zines", {
			slug: "launch-zine",
			status: "published",
			data: {
				title: "Launch Zine",
				hero: { id: "media-zine", provider: "local", mimeType: "image/webp" },
			},
		});

		const result = await repairContentMediaUsageAll(ctx.db);

		expect(result).toEqual(
			expect.objectContaining({
				status: "partial",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
			}),
		);
		expect(result.collections.map((collection) => collection.scope.scopeKey)).toEqual([
			"broken",
			"zines",
		]);
		expect(result.collections).toEqual([
			expect.objectContaining({
				scope: expect.objectContaining({
					scopeKey: "broken",
				}),
				status: "failed",
				indexedSourceCount: 0,
				failedSourceCount: 0,
				lastErrorCode: "INVALID_REPEATER_VALIDATION",
			}),
			expect.objectContaining({
				scope: expect.objectContaining({
					scopeKey: "zines",
				}),
				status: "complete",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				lastErrorCode: null,
			}),
		]);
		expect(await usageRepo.findSource(collectionSourceKey("zines", zine.id, "columns"))).toEqual(
			expect.objectContaining({ contentTitle: "Launch Zine", sourceCompleteness: "complete" }),
		);
		expect(await usageRepo.findCurrentUsageByMediaId("media-zine")).toHaveLength(1);
		await expectCollectionStatus(usageRepo, "broken", {
			status: "failed",
			indexedSourceCount: 0,
			failedSourceCount: 0,
			lastErrorCode: "INVALID_REPEATER_VALIDATION",
		});
		await expectCollectionStatus(usageRepo, "zines", {
			status: "complete",
			indexedSourceCount: 1,
			failedSourceCount: 0,
			lastErrorCode: null,
		});
	});

	it("gives stale collection results aggregate precedence", async () => {
		await createMediaCollection(registry, "broken", "Broken");
		await createMediaCollection(registry, "posts", "Posts");
		await createMediaCollection(registry, "zines", "Zines");
		await createInvalidRepeaterField(ctx, registry, "broken");
		await insertContentItem(ctx, "posts", {
			slug: "stale-status-post",
			status: "published",
			data: {
				title: "Stale Status Post",
				hero: { id: "media-stale-status", provider: "local", mimeType: "image/webp" },
			},
		});
		const zine = await insertContentItem(ctx, "zines", {
			slug: "launch-zine",
			status: "published",
			data: {
				title: "Launch Zine",
				hero: { id: "media-zine", provider: "local", mimeType: "image/webp" },
			},
		});
		await setMismatchedDraftRevision(ctx, "zines", zine.id);
		await installStaleStatusTrigger(ctx);

		const result = await repairContentMediaUsageAll(ctx.db);

		expect(result).toEqual(
			expect.objectContaining({
				status: "stale",
				indexedSourceCount: 2,
				failedSourceCount: 1,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
			}),
		);
		expect(result.collections).toEqual([
			expect.objectContaining({
				scope: expect.objectContaining({ scopeKey: "broken" }),
				status: "failed",
				indexedSourceCount: 0,
				lastErrorCode: "INVALID_REPEATER_VALIDATION",
			}),
			expect.objectContaining({
				scope: expect.objectContaining({ scopeKey: "posts" }),
				status: "stale",
				indexedSourceCount: 1,
				lastErrorCode: "CONTENT_USAGE_STALE",
				completedAt: null,
			}),
			expect.objectContaining({
				scope: expect.objectContaining({ scopeKey: "zines" }),
				status: "partial",
				indexedSourceCount: 1,
				failedSourceCount: 1,
				lastErrorCode: "DRAFT_REVISION_MISMATCH",
			}),
		]);
	});

	it("aggregates only failed collection results as failed", async () => {
		await createMediaCollection(registry, "broken", "Broken");
		await createInvalidRepeaterField(ctx, registry, "broken");

		const result = await repairContentMediaUsageAll(ctx.db);

		expect(result).toEqual(
			expect.objectContaining({
				status: "failed",
				indexedSourceCount: 0,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
			}),
		);
		expect(result.collections).toEqual([
			expect.objectContaining({
				scope: expect.objectContaining({ scopeKey: "broken" }),
				status: "failed",
				lastErrorCode: "INVALID_REPEATER_VALIDATION",
			}),
		]);
	});

	it("repairs empty sites as complete without creating status rows", async () => {
		const result = await repairContentMediaUsageAll(ctx.db);

		expect(result).toEqual({
			status: "complete",
			collections: [],
			indexedSourceCount: 0,
			failedSourceCount: 0,
			skippedSourceCount: 0,
			deletedSourceCount: 0,
		});
		expect(
			await ctx.db.selectFrom("_emdash_media_usage_index_status").select("adapter_id").execute(),
		).toHaveLength(0);
	});

	it("fails when final collection reconciliation cannot verify current collections", async () => {
		await createMediaCollection(registry, "articles", "Articles");
		const article = await insertContentItem(ctx, "articles", {
			slug: "launch-article",
			status: "published",
			data: {
				title: "Launch Article",
				hero: { id: "media-article", provider: "local", mimeType: "image/webp" },
			},
		});
		const selectFrom = ctx.db.selectFrom.bind(ctx.db) as typeof ctx.db.selectFrom;
		let collectionSelects = 0;
		const selectFromSpy = vi.spyOn(ctx.db, "selectFrom").mockImplementation(((table: string) => {
			if (table === "_emdash_collections") {
				collectionSelects++;
				if (collectionSelects > 4) {
					throw new Error("collection reconciliation unavailable");
				}
			}
			return selectFrom(table as never);
		}) as typeof ctx.db.selectFrom);
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(repairContentMediaUsageAll(ctx.db)).rejects.toThrow(
				"collection reconciliation unavailable",
			);
			expect(consoleError).toHaveBeenCalledWith(
				"[media-usage] Failed to reconcile all-content repair collections:",
				expect.any(Error),
			);
		} finally {
			selectFromSpy.mockRestore();
			consoleError.mockRestore();
		}

		expect(collectionSelects).toBe(6);
		expect(
			await usageRepo.findSource(collectionSourceKey("articles", article.id, "columns")),
		).toEqual(expect.objectContaining({ contentTitle: "Launch Article" }));
		await expectCollectionStatus(usageRepo, "articles", {
			status: "complete",
			indexedSourceCount: 1,
			failedSourceCount: 0,
			lastErrorCode: null,
		});
	});

	it("excludes listed collections deleted before their repair result", async () => {
		await createMediaCollection(registry, "articles", "Articles");
		await createMediaCollection(registry, "doomed", "Doomed");
		const article = await insertContentItem(ctx, "articles", {
			slug: "launch-article",
			status: "published",
			data: {
				title: "Launch Article",
				hero: { id: "media-article", provider: "local", mimeType: "image/webp" },
			},
		});
		const doomed = await insertContentItem(ctx, "doomed", {
			slug: "doomed-entry",
			status: "published",
			data: {
				title: "Doomed Entry",
				hero: { id: "media-doomed", provider: "local", mimeType: "image/webp" },
			},
		});
		await installDoomedCollectionDeleteTrigger(ctx);

		const result = await repairContentMediaUsageAll(ctx.db);

		expect(result).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
			}),
		);
		expect(result.collections).toEqual([
			expect.objectContaining({
				scope: expect.objectContaining({ scopeKey: "articles" }),
				status: "complete",
				indexedSourceCount: 1,
			}),
		]);
		expect(
			await usageRepo.findSource(collectionSourceKey("articles", article.id, "columns")),
		).toEqual(expect.objectContaining({ contentTitle: "Launch Article" }));
		expect(
			await usageRepo.findSource(collectionSourceKey("doomed", doomed.id, "columns")),
		).toBeNull();
		expect(await usageRepo.findCurrentUsageByMediaId("media-doomed")).toEqual([]);
		expect(
			await ctx.db
				.selectFrom("_emdash_collections")
				.select("id")
				.where("slug", "=", "doomed")
				.executeTakeFirst(),
		).toBeUndefined();
	});

	it("excludes listed collections deleted after indexing from aggregate counts", async () => {
		await createMediaCollection(registry, "articles", "Articles");
		await createMediaCollection(registry, "vanishing", "Vanishing");
		const article = await insertContentItem(ctx, "articles", {
			slug: "launch-article",
			status: "published",
			data: {
				title: "Launch Article",
				hero: { id: "media-article", provider: "local", mimeType: "image/webp" },
			},
		});
		const vanishing = await insertContentItem(ctx, "vanishing", {
			slug: "vanishing-entry",
			status: "published",
			data: {
				title: "Vanishing Entry",
				hero: { id: "media-vanishing", provider: "local", mimeType: "image/webp" },
			},
		});
		await installVanishingCollectionDeleteTrigger(ctx);

		const result = await repairContentMediaUsageAll(ctx.db);

		expect(result).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
			}),
		);
		expect(result.collections).toEqual([
			expect.objectContaining({
				scope: expect.objectContaining({ scopeKey: "articles" }),
				status: "complete",
				indexedSourceCount: 1,
			}),
		]);
		expect(
			await usageRepo.findSource(collectionSourceKey("articles", article.id, "columns")),
		).toEqual(expect.objectContaining({ contentTitle: "Launch Article" }));
		expect(
			await usageRepo.findSource(collectionSourceKey("vanishing", vanishing.id, "columns")),
		).toEqual(expect.objectContaining({ contentTitle: "Vanishing Entry" }));
		expect(await usageRepo.findCurrentUsageByMediaId("media-vanishing")).toHaveLength(1);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "vanishing",
			}),
		).toBeNull();
		expect(
			await ctx.db
				.selectFrom("_emdash_collections")
				.select("id")
				.where("slug", "=", "vanishing")
				.executeTakeFirst(),
		).toBeUndefined();
	});

	it("excludes listed collections recreated with the same slug and a new ID", async () => {
		await createMediaCollection(registry, "articles", "Articles");
		await createMediaCollection(registry, "recreated", "Recreated");
		const originalRecreatedId = await getCollectionId(ctx, "recreated");
		const article = await insertContentItem(ctx, "articles", {
			slug: "launch-article",
			status: "published",
			data: {
				title: "Launch Article",
				hero: { id: "media-article", provider: "local", mimeType: "image/webp" },
			},
		});
		const recreated = await insertContentItem(ctx, "recreated", {
			slug: "recreated-entry",
			status: "published",
			data: {
				title: "Recreated Entry",
				hero: { id: "media-recreated", provider: "local", mimeType: "image/webp" },
			},
		});
		await installRecreatedCollectionRecreateTrigger(ctx);

		const result = await repairContentMediaUsageAll(ctx.db);

		expect(result).toEqual(
			expect.objectContaining({
				status: "complete",
				indexedSourceCount: 1,
				failedSourceCount: 0,
				skippedSourceCount: 0,
				deletedSourceCount: 0,
			}),
		);
		expect(result.collections).toEqual([
			expect.objectContaining({
				scope: expect.objectContaining({ scopeKey: "articles" }),
				status: "complete",
				indexedSourceCount: 1,
			}),
		]);
		expect(await getCollectionId(ctx, "recreated")).not.toBe(originalRecreatedId);
		expect(
			await usageRepo.findSource(collectionSourceKey("articles", article.id, "columns")),
		).toEqual(expect.objectContaining({ contentTitle: "Launch Article" }));
		expect(
			await usageRepo.findSource(collectionSourceKey("recreated", recreated.id, "columns")),
		).toEqual(expect.objectContaining({ contentTitle: "Recreated Entry" }));
		expect(await usageRepo.findCurrentUsageByMediaId("media-recreated")).toHaveLength(1);
		expect(
			await usageRepo.findIndexStatus({
				adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
				scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
				scopeKey: "recreated",
			}),
		).toBeNull();
	});
});

interface TestPostInput {
	id?: string;
	slug: string;
	status: string;
	deletedAt?: string | null;
	data: Record<string, unknown>;
}

interface TestPost {
	id: string;
}

async function createMediaCollection(
	registry: SchemaRegistry,
	slug: string,
	label: string,
): Promise<void> {
	await registry.createCollection({ slug, label });
	await registry.createField(slug, { slug: "title", label: "Title", type: "string" });
	await registry.createField(slug, { slug: "hero", label: "Hero", type: "image" });
}

async function getCollectionId(ctx: DialectTestContext, collectionSlug: string): Promise<string> {
	const row = await ctx.db
		.selectFrom("_emdash_collections")
		.select("id")
		.where("slug", "=", collectionSlug)
		.executeTakeFirst();
	if (!row) throw new Error(`Collection ${collectionSlug} was not found`);
	return row.id;
}

async function createInvalidRepeaterField(
	ctx: DialectTestContext,
	registry: SchemaRegistry,
	collectionSlug: string,
): Promise<void> {
	await registry.createField(collectionSlug, {
		slug: "sections",
		label: "Sections",
		type: "repeater",
	});
	await ctx.db
		.updateTable("_emdash_fields")
		.set({ validation: "{" })
		.where("slug", "=", "sections")
		.where(
			"collection_id",
			"=",
			ctx.db.selectFrom("_emdash_collections").select("id").where("slug", "=", collectionSlug),
		)
		.execute();
}

async function setMismatchedDraftRevision(
	ctx: DialectTestContext,
	collectionSlug: string,
	contentId: string,
): Promise<void> {
	validateIdentifier(collectionSlug, "test collection slug");
	const revisionId = `mismatched_revision_${collectionSlug}`;
	await ctx.db
		.insertInto("revisions")
		.values({
			id: revisionId,
			collection: "mismatched_collection",
			entry_id: contentId,
			data: JSON.stringify({ hero: { id: "media-draft", provider: "local" } }),
		})
		.execute();
	await sql`
		UPDATE ${sql.ref(`ec_${collectionSlug}`)}
		SET draft_revision_id = ${revisionId}
		WHERE id = ${contentId}
	`.execute(ctx.db);
}

async function currentGenerations(ctx: DialectTestContext): Promise<Map<string, string>> {
	const rows = await ctx.db
		.selectFrom("_emdash_media_usage_sources")
		.select(["source_key", "current_generation"])
		.where("source_type", "=", "content")
		.execute();
	return new Map(rows.map((row) => [row.source_key, row.current_generation]));
}

async function insertPost(ctx: DialectTestContext, input: TestPostInput): Promise<TestPost> {
	return insertContentItem(ctx, "posts", input);
}

async function insertContentItem(
	ctx: DialectTestContext,
	collectionSlug: string,
	input: TestPostInput,
): Promise<TestPost> {
	validateIdentifier(collectionSlug, "test collection slug");
	const id = input.id ?? ulid();
	const now = new Date().toISOString();
	const tableName = `ec_${collectionSlug}`;
	await sql`
		INSERT INTO ${sql.ref(tableName)} (
			id,
			slug,
			status,
			created_at,
			updated_at,
			deleted_at,
			version,
			locale,
			translation_group,
			title,
			hero
		) VALUES (
			${id},
			${input.slug},
			${input.status},
			${now},
			${now},
			${input.deletedAt ?? null},
			${1},
			${"en"},
			${id},
			${serializeFieldValue(input.data.title)},
			${serializeFieldValue(input.data.hero)}
		)
	`.execute(ctx.db);

	return { id };
}

async function expectCollectionStatus(
	usageRepo: MediaUsageRepository,
	scopeKey: string,
	expected: {
		status: string;
		indexedSourceCount: number;
		failedSourceCount: number;
		lastErrorCode: string | null;
	},
): Promise<void> {
	expect(
		await usageRepo.findIndexStatus({
			adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
			scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
			scopeKey,
		}),
	).toEqual(expect.objectContaining({ ...expected, cursor: null }));
}

function contentSource(
	contentId: string,
	variant: MediaUsageContentSourceVariant,
): Parameters<MediaUsageRepository["replaceSource"]>[0] {
	return {
		sourceKey: sourceKey(contentId, variant),
		sourceType: "content",
		collectionSlug: "posts",
		contentId,
		sourceVariant: variant,
		locale: "en",
		translationGroup: `tg-${contentId}`,
		contentSlug: contentId,
		contentTitle: contentId,
		contentStatus: "published",
		contentScheduledAt: null,
		contentDeletedAt: null,
		revisionId: null,
	};
}

async function setMissingDraftRevision(
	ctx: DialectTestContext,
	contentId: string,
	revisionId: string,
): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			ALTER TABLE ${sql.ref("ec_posts")}
			DROP CONSTRAINT IF EXISTS ec_posts_draft_revision_id_fkey
		`.execute(ctx.db);
	} else {
		await sql`PRAGMA foreign_keys = OFF`.execute(ctx.db);
	}

	await sql`
		UPDATE ${sql.ref("ec_posts")}
		SET draft_revision_id = ${revisionId}
		WHERE id = ${contentId}
	`.execute(ctx.db);
}

function occurrence(
	fieldSlug: string,
	mediaId: string,
): Parameters<MediaUsageRepository["replaceSource"]>[1][number] {
	return {
		fieldSlug,
		fieldPath: fieldSlug,
		occurrenceIndex: 0,
		referenceType: "image_field",
		mediaId,
		provider: "local",
		providerAssetId: mediaId,
		mediaKind: "image",
		mimeType: null,
	};
}

function sourceKey(contentId: string, sourceVariant: MediaUsageContentSourceVariant): string {
	return collectionSourceKey("posts", contentId, sourceVariant);
}

function collectionSourceKey(
	collectionSlug: string,
	contentId: string,
	sourceVariant: MediaUsageContentSourceVariant,
): string {
	return buildContentMediaUsageSourceKey({
		collectionSlug,
		contentId,
		sourceVariant,
	});
}

function canonicalContentSourceKey(
	collectionId: string,
	contentId: string,
	sourceVariant: MediaUsageContentSourceVariant,
): string {
	return buildContentMediaUsageSourceKey({
		collectionId,
		collectionSlug: "posts",
		contentId,
		sourceVariant,
	});
}

async function activateIncrementalRepair(
	ctx: DialectTestContext,
	collectionSlug: string,
	options: { status?: string; reconciliationRequired?: number } = {},
): Promise<string> {
	const collectionId = await getCollectionId(ctx, collectionSlug);
	await ctx.db
		.updateTable("_emdash_media_usage_index_status")
		.set({
			collection_id: collectionId,
			status: options.status ?? "stale",
			reconciliation_required: options.reconciliationRequired ?? 1,
			capture_state: "installing",
		})
		.where("adapter_id", "=", CONTENT_MEDIA_USAGE_ADAPTER_ID)
		.where("scope_type", "=", CONTENT_MEDIA_USAGE_COLLECTION_SCOPE)
		.where("scope_key", "=", collectionSlug)
		.execute();
	await installMediaUsageCaptureTriggers(ctx.db, { collectionId, collectionSlug });
	await ctx.db
		.updateTable("_emdash_media_usage_index_status")
		.set({ capture_state: "active" })
		.where("collection_id", "=", collectionId)
		.execute();
	await ctx.db
		.updateTable("_emdash_media_usage_activation")
		.set({ state: "active", activated_at: "2026-08-06T00:00:00.000Z" })
		.where("task_key", "=", "incremental_capture")
		.execute();
	return collectionId;
}

async function installConcurrentPostUpdateTrigger(ctx: DialectTestContext): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			CREATE FUNCTION media_usage_update_concurrent_post()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				IF NEW.media_id = 'media-first' THEN
					UPDATE ec_posts
					SET title = 'Concurrent update'
					WHERE id = 'post_epoch_race';
				END IF;
				RETURN NEW;
			END;
			$$
		`.execute(ctx.db);
		await sql`
			CREATE TRIGGER media_usage_update_concurrent_post
			AFTER INSERT ON _emdash_media_usage
			FOR EACH ROW
			EXECUTE FUNCTION media_usage_update_concurrent_post()
		`.execute(ctx.db);
		return;
	}

	await sql`
		CREATE TRIGGER media_usage_update_concurrent_post
		AFTER INSERT ON _emdash_media_usage
		WHEN NEW.media_id = 'media-first'
		BEGIN
			UPDATE ec_posts
			SET title = 'Concurrent update'
			WHERE id = 'post_epoch_race';
		END
	`.execute(ctx.db);
}

async function installConcurrentPostInsertTrigger(ctx: DialectTestContext): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			CREATE FUNCTION media_usage_insert_concurrent_post()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				IF NEW.media_id = 'media-first' THEN
					INSERT INTO ec_posts (
						id,
						slug,
						status,
						created_at,
						updated_at,
						version,
						locale,
						translation_group,
						title,
						hero
					) VALUES (
						'post_concurrent',
						'concurrent-post',
						'published',
						'2026-01-01T00:00:00.000Z',
						'2026-01-01T00:00:00.000Z',
						1,
						'en',
						'post_concurrent',
						'Concurrent Post',
						'{"id":"media-concurrent","provider":"local","mimeType":"image/webp"}'
					)
					ON CONFLICT (id) DO NOTHING;
				END IF;
				RETURN NEW;
			END;
			$$
		`.execute(ctx.db);
		await sql`
			CREATE TRIGGER media_usage_insert_concurrent_post
			AFTER INSERT ON _emdash_media_usage
			FOR EACH ROW
			EXECUTE FUNCTION media_usage_insert_concurrent_post()
		`.execute(ctx.db);
		return;
	}

	await sql`
		CREATE TRIGGER media_usage_insert_concurrent_post
		AFTER INSERT ON _emdash_media_usage
		WHEN NEW.media_id = 'media-first'
		BEGIN
			INSERT OR IGNORE INTO ec_posts (
				id,
				slug,
				status,
				created_at,
				updated_at,
				version,
				locale,
				translation_group,
				title,
				hero
			) VALUES (
				'post_concurrent',
				'concurrent-post',
				'published',
				'2026-01-01T00:00:00.000Z',
				'2026-01-01T00:00:00.000Z',
				1,
				'en',
				'post_concurrent',
				'Concurrent Post',
				'{"id":"media-concurrent","provider":"local","mimeType":"image/webp"}'
			);
		END
	`.execute(ctx.db);
}

async function installConcurrentPostDeleteTrigger(ctx: DialectTestContext): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			CREATE FUNCTION media_usage_delete_concurrent_post()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				IF NEW.media_id = 'media-first' THEN
					DELETE FROM ec_posts WHERE id = 'post_deleted';
				END IF;
				RETURN NEW;
			END;
			$$
		`.execute(ctx.db);
		await sql`
			CREATE TRIGGER media_usage_delete_concurrent_post
			AFTER INSERT ON _emdash_media_usage
			FOR EACH ROW
			EXECUTE FUNCTION media_usage_delete_concurrent_post()
		`.execute(ctx.db);
		return;
	}

	await sql`
		CREATE TRIGGER media_usage_delete_concurrent_post
		AFTER INSERT ON _emdash_media_usage
		WHEN NEW.media_id = 'media-first'
		BEGIN
			DELETE FROM ec_posts WHERE id = 'post_deleted';
		END
	`.execute(ctx.db);
}

async function installStaleStatusTrigger(ctx: DialectTestContext): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			CREATE FUNCTION media_usage_mark_status_stale()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				UPDATE _emdash_media_usage_index_status
				SET status = 'stale',
					last_error_code = 'CONTENT_USAGE_STALE',
					updated_at = '2026-01-01T00:00:01.000Z'
				WHERE adapter_id = 'content-media'
				AND scope_type = 'collection'
				AND scope_key = 'posts';
				RETURN NEW;
			END;
			$$
		`.execute(ctx.db);
		await sql`
			CREATE TRIGGER media_usage_mark_status_stale
			AFTER INSERT ON _emdash_media_usage
			FOR EACH ROW
			EXECUTE FUNCTION media_usage_mark_status_stale()
		`.execute(ctx.db);
		return;
	}

	await sql`
		CREATE TRIGGER media_usage_mark_status_stale
		AFTER INSERT ON _emdash_media_usage
		BEGIN
			UPDATE _emdash_media_usage_index_status
			SET status = 'stale',
				last_error_code = 'CONTENT_USAGE_STALE',
				updated_at = '2026-01-01T00:00:01.000Z'
			WHERE adapter_id = 'content-media'
			AND scope_type = 'collection'
			AND scope_key = 'posts';
		END
	`.execute(ctx.db);
}

async function installDoomedCollectionDeleteTrigger(ctx: DialectTestContext): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			CREATE FUNCTION media_usage_delete_doomed_collection()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				IF NEW.media_id = 'media-article' THEN
					DELETE FROM _emdash_collections WHERE slug = 'doomed';
				END IF;
				RETURN NEW;
			END;
			$$
		`.execute(ctx.db);
		await sql`
			CREATE TRIGGER media_usage_delete_doomed_collection
			AFTER INSERT ON _emdash_media_usage
			FOR EACH ROW
			EXECUTE FUNCTION media_usage_delete_doomed_collection()
		`.execute(ctx.db);
		return;
	}

	await sql`
		CREATE TRIGGER media_usage_delete_doomed_collection
		AFTER INSERT ON _emdash_media_usage
		WHEN NEW.media_id = 'media-article'
		BEGIN
			DELETE FROM _emdash_collections WHERE slug = 'doomed';
		END
	`.execute(ctx.db);
}

async function installVanishingCollectionDeleteTrigger(ctx: DialectTestContext): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			CREATE FUNCTION media_usage_delete_vanishing_collection()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				IF NEW.media_id = 'media-vanishing' THEN
					DELETE FROM _emdash_collections WHERE slug = 'vanishing';
				END IF;
				RETURN NEW;
			END;
			$$
		`.execute(ctx.db);
		await sql`
			CREATE TRIGGER media_usage_delete_vanishing_collection
			AFTER INSERT ON _emdash_media_usage
			FOR EACH ROW
			EXECUTE FUNCTION media_usage_delete_vanishing_collection()
		`.execute(ctx.db);
		return;
	}

	await sql`
		CREATE TRIGGER media_usage_delete_vanishing_collection
		AFTER INSERT ON _emdash_media_usage
		WHEN NEW.media_id = 'media-vanishing'
		BEGIN
			DELETE FROM _emdash_collections WHERE slug = 'vanishing';
		END
	`.execute(ctx.db);
}

async function installRecreatedCollectionRecreateTrigger(ctx: DialectTestContext): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			CREATE FUNCTION media_usage_recreate_collection()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				IF NEW.media_id = 'media-recreated' THEN
					DELETE FROM _emdash_collections WHERE slug = 'recreated';
					INSERT INTO _emdash_collections (
						id,
						slug,
						label,
						supports,
						source,
						has_seo,
						comments_enabled,
						url_pattern
					) VALUES (
						'collection_recreated_new',
						'recreated',
						'Recreated New',
						'["drafts","revisions"]',
						'manual',
						0,
						0,
						NULL
					);
				END IF;
				RETURN NEW;
			END;
			$$
		`.execute(ctx.db);
		await sql`
			CREATE TRIGGER media_usage_recreate_collection
			AFTER INSERT ON _emdash_media_usage
			FOR EACH ROW
			EXECUTE FUNCTION media_usage_recreate_collection()
		`.execute(ctx.db);
		return;
	}

	await sql`
		CREATE TRIGGER media_usage_recreate_collection
		AFTER INSERT ON _emdash_media_usage
		WHEN NEW.media_id = 'media-recreated'
		BEGIN
			DELETE FROM _emdash_collections WHERE slug = 'recreated';
			INSERT INTO _emdash_collections (
				id,
				slug,
				label,
				supports,
				source,
				has_seo,
				comments_enabled,
				url_pattern
			) VALUES (
				'collection_recreated_new',
				'recreated',
				'Recreated New',
				'["drafts","revisions"]',
				'manual',
				0,
				0,
				NULL
			);
		END
	`.execute(ctx.db);
}

async function installFresherColumnsSourceDuringRepairTrigger(
	ctx: DialectTestContext,
): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			CREATE FUNCTION media_usage_insert_fresher_columns_source()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				IF NEW.media_id = 'media-repair' THEN
					INSERT INTO _emdash_media_usage_sources (
						source_key,
						source_type,
						collection_slug,
						content_id,
						source_variant,
						locale,
						translation_group,
						content_slug,
						content_title,
						content_status,
						current_generation,
						schema_version,
						source_updated_at,
						source_version,
						source_fingerprint,
						source_completeness,
						last_attempted_at,
						indexed_at,
						created_at,
						updated_at
					) VALUES (
						'content:posts:post_conflict:columns',
						'content',
						'posts',
						'post_conflict',
						'columns',
						'en',
						'post_conflict',
						'runtime-fresh-columns',
						'Runtime Fresh Columns',
						'published',
						'trigger_columns_generation',
						1,
						'2099-01-01T00:00:01.000Z',
						2,
						'runtime-fresher-columns',
						'complete',
						'2099-01-01T00:00:01.000Z',
						'2099-01-01T00:00:01.000Z',
						'2099-01-01T00:00:01.000Z',
						'2099-01-01T00:00:01.000Z'
					)
					ON CONFLICT (source_key) DO NOTHING;

					INSERT INTO _emdash_media_usage (
						id,
						source_key,
						generation,
						field_slug,
						field_path,
						occurrence_index,
						reference_type,
						media_id,
						provider,
						provider_asset_id,
						media_kind,
						mime_type,
						created_at
					) VALUES (
						'usage_trigger_columns',
						'content:posts:post_conflict:columns',
						'trigger_columns_generation',
						'hero',
						'hero',
						0,
						'image_field',
						'media-fresher-columns',
						'local',
						'media-fresher-columns',
						'image',
						'image/webp',
						'2099-01-01T00:00:01.000Z'
					)
					ON CONFLICT (id) DO NOTHING;
				END IF;
				RETURN NEW;
			END;
			$$
		`.execute(ctx.db);
		await sql`
			CREATE TRIGGER media_usage_insert_fresher_columns_source
			AFTER INSERT ON _emdash_media_usage
			FOR EACH ROW
			EXECUTE FUNCTION media_usage_insert_fresher_columns_source()
		`.execute(ctx.db);
		return;
	}

	await sql`
		CREATE TRIGGER media_usage_insert_fresher_columns_source
		AFTER INSERT ON _emdash_media_usage
		WHEN NEW.media_id = 'media-repair'
		BEGIN
			INSERT OR IGNORE INTO _emdash_media_usage_sources (
				source_key,
				source_type,
				collection_slug,
				content_id,
				source_variant,
				locale,
				translation_group,
				content_slug,
				content_title,
				content_status,
				current_generation,
				schema_version,
				source_updated_at,
				source_version,
				source_fingerprint,
				source_completeness,
				last_attempted_at,
				indexed_at,
				created_at,
				updated_at
			) VALUES (
				'content:posts:post_conflict:columns',
				'content',
				'posts',
				'post_conflict',
				'columns',
				'en',
				'post_conflict',
				'runtime-fresh-columns',
				'Runtime Fresh Columns',
				'published',
				'trigger_columns_generation',
				1,
				'2099-01-01T00:00:01.000Z',
				2,
				'runtime-fresher-columns',
				'complete',
				'2099-01-01T00:00:01.000Z',
				'2099-01-01T00:00:01.000Z',
				'2099-01-01T00:00:01.000Z',
				'2099-01-01T00:00:01.000Z'
			);

			INSERT OR IGNORE INTO _emdash_media_usage (
				id,
				source_key,
				generation,
				field_slug,
				field_path,
				occurrence_index,
				reference_type,
				media_id,
				provider,
				provider_asset_id,
				media_kind,
				mime_type,
				created_at
			) VALUES (
				'usage_trigger_columns',
				'content:posts:post_conflict:columns',
				'trigger_columns_generation',
				'hero',
				'hero',
				0,
				'image_field',
				'media-fresher-columns',
				'local',
				'media-fresher-columns',
				'image',
				'image/webp',
				'2099-01-01T00:00:01.000Z'
			);
		END
	`.execute(ctx.db);
}

async function installFresherDraftSourceDuringRepairTrigger(
	ctx: DialectTestContext,
): Promise<void> {
	if (ctx.dialect === "postgres") {
		await sql`
			CREATE FUNCTION media_usage_update_fresher_draft_source()
			RETURNS trigger
			LANGUAGE plpgsql
			AS $$
			BEGIN
				IF NEW.media_id = 'media-columns' THEN
					INSERT INTO _emdash_media_usage (
						id,
						source_key,
						generation,
						field_slug,
						field_path,
						occurrence_index,
						reference_type,
						media_id,
						provider,
						provider_asset_id,
						media_kind,
						mime_type,
						created_at
					) VALUES (
						'usage_trigger_draft',
						'content:posts:post_draft_conflict:draft_overlay',
						'trigger_draft_generation',
						'hero',
						'hero',
						0,
						'image_field',
						'media-fresher-draft',
						'local',
						'media-fresher-draft',
						'image',
						'image/webp',
						'2099-01-01T00:00:01.000Z'
					)
					ON CONFLICT (id) DO NOTHING;

					UPDATE _emdash_media_usage_sources
					SET current_generation = 'trigger_draft_generation',
						source_updated_at = '2099-01-01T00:00:01.000Z',
						source_version = 2,
						source_fingerprint = 'runtime-fresher-draft',
						content_title = 'Runtime Fresh Draft',
						last_attempted_at = '2099-01-01T00:00:01.000Z',
						indexed_at = '2099-01-01T00:00:01.000Z',
						updated_at = '2099-01-01T00:00:01.000Z'
					WHERE source_key = 'content:posts:post_draft_conflict:draft_overlay';
				END IF;
				RETURN NEW;
			END;
			$$
		`.execute(ctx.db);
		await sql`
			CREATE TRIGGER media_usage_update_fresher_draft_source
			AFTER INSERT ON _emdash_media_usage
			FOR EACH ROW
			EXECUTE FUNCTION media_usage_update_fresher_draft_source()
		`.execute(ctx.db);
		return;
	}

	await sql`
		CREATE TRIGGER media_usage_update_fresher_draft_source
		AFTER INSERT ON _emdash_media_usage
		WHEN NEW.media_id = 'media-columns'
		BEGIN
			INSERT OR IGNORE INTO _emdash_media_usage (
				id,
				source_key,
				generation,
				field_slug,
				field_path,
				occurrence_index,
				reference_type,
				media_id,
				provider,
				provider_asset_id,
				media_kind,
				mime_type,
				created_at
			) VALUES (
				'usage_trigger_draft',
				'content:posts:post_draft_conflict:draft_overlay',
				'trigger_draft_generation',
				'hero',
				'hero',
				0,
				'image_field',
				'media-fresher-draft',
				'local',
				'media-fresher-draft',
				'image',
				'image/webp',
				'2099-01-01T00:00:01.000Z'
			);

			UPDATE _emdash_media_usage_sources
			SET current_generation = 'trigger_draft_generation',
				source_updated_at = '2099-01-01T00:00:01.000Z',
				source_version = 2,
				source_fingerprint = 'runtime-fresher-draft',
				content_title = 'Runtime Fresh Draft',
				last_attempted_at = '2099-01-01T00:00:01.000Z',
				indexed_at = '2099-01-01T00:00:01.000Z',
				updated_at = '2099-01-01T00:00:01.000Z'
			WHERE source_key = 'content:posts:post_draft_conflict:draft_overlay';
		END
	`.execute(ctx.db);
}

function serializeFieldValue(value: unknown): unknown {
	if (value === null || value === undefined) return null;
	if (typeof value === "object") return JSON.stringify(value);
	return value;
}
