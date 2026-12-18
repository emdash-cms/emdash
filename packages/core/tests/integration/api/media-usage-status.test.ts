import { sql } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
	handleMediaUsageCollectionReindex,
	handleMediaUsageCollectionRetry,
	handleMediaUsageProgressAdvance,
	handleMediaUsageStatus,
} from "../../../src/api/handlers/media-usage.js";
import { injectCoreRoutes } from "../../../src/astro/integration/routes.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import * as maintenanceEngine from "../../../src/media/usage/maintenance-engine.js";
import {
	clearMediaUsageStepFailure,
	recordMediaUsageStepFailure,
} from "../../../src/media/usage/step-failure.js";
import { CONTENT_SOURCE_SCHEMA_VERSION } from "../../../src/media/usage/types.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const NOW = "2026-11-30T12:00:00.000Z";

it("registers the status, re-index and retry routes", () => {
	const patterns: string[] = [];
	injectCoreRoutes((route) => patterns.push(route.pattern));
	expect(patterns).toEqual(
		expect.arrayContaining([
			"/_emdash/api/admin/media-usage/status",
			"/_emdash/api/admin/media-usage/collections/[slug]/reindex",
			"/_emdash/api/admin/media-usage/collections/[slug]/retry",
		]),
	);
});

describeEachDialect("media usage status", (dialect) => {
	let ctx: DialectTestContext | undefined;
	let collectionIds: Record<string, string>;
	let postIds: string[];

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		const content = new ContentRepository(ctx.db);
		postIds = [];
		for (const slug of ["one", "two", "three", "four"]) {
			const post = await content.create({ type: "post", slug, status: "draft", data: {} });
			postIds.push(post.id);
		}
		await content.create({ type: "page", slug: "about", status: "draft", data: {} });

		const collections = await ctx.db
			.selectFrom("_emdash_collections")
			.select(["id", "slug"])
			.execute();
		collectionIds = Object.fromEntries(collections.map(({ id, slug }) => [slug, id]));
		for (const collection of collections) {
			await ctx.db
				.updateTable("_emdash_media_usage_index_status")
				.set({
					collection_id: collection.id,
					capture_state: "active",
					status: "complete",
					schema_version: CONTENT_SOURCE_SCHEMA_VERSION,
					reconciliation_required: 0,
					completed_at: NOW,
				})
				.where("adapter_id", "=", "content-media")
				.where("scope_type", "=", "collection")
				.where("scope_key", "=", collection.slug)
				.execute();
		}
		await ctx.db
			.updateTable("_emdash_media_usage_activation")
			.set({ state: "active" })
			.where("task_key", "=", "incremental_capture")
			.execute();
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownForDialect(ctx);
		ctx = undefined;
	});

	async function queueWork(contentId: string, state: "pending" | "failed", errorCode?: string) {
		await ctx!.db
			.insertInto("_emdash_media_usage_work")
			.values({
				collection_id: collectionIds.post!,
				collection_slug: "post",
				content_id: contentId,
				change_epoch: 1,
				state,
				next_attempt_at: NOW,
				last_error_code: errorCode ?? null,
				updated_at: NOW,
			})
			.execute();
	}

	async function readStatus() {
		const result = await handleMediaUsageStatus(ctx!.db);
		if (!result.success) throw new Error(result.error.code);
		return result.data;
	}

	it("reports ready collections with their entry counts", async () => {
		const status = await readStatus();
		expect(status.collections).toEqual([
			{ slug: "page", entries: 1, indexed: 1, state: "ready", completedAt: NOW, error: null },
			{ slug: "post", entries: 4, indexed: 4, state: "ready", completedAt: NOW, error: null },
		]);
		expect(status.deletedCollections).toEqual([]);
		expect(status.lastFailure).toBeNull();
	});

	it("counts entries with queued work as not yet indexed", async () => {
		await queueWork(postIds[0]!, "pending");
		await queueWork(postIds[1]!, "pending");

		const post = (await readStatus()).collections.find(({ slug }) => slug === "post");
		expect(post).toMatchObject({ state: "indexing", entries: 4, indexed: 2, error: null });
	});

	it("waits for a re-check that hasn't started", async () => {
		await handleMediaUsageCollectionReindex(ctx!.db, "post");

		const post = (await readStatus()).collections.find(({ slug }) => slug === "post");
		expect(post).toMatchObject({ state: "waiting", entries: 4, indexed: 0, error: null });
	});

	it("reports a collection with failed entries and why", async () => {
		await queueWork(postIds[0]!, "failed", "MEDIA_USAGE_MEMORY_LIMIT");

		const post = (await readStatus()).collections.find(({ slug }) => slug === "post");
		expect(post).toMatchObject({
			state: "failed",
			error: { code: "MEDIA_USAGE_MEMORY_LIMIT", occurredAt: NOW, retryAt: null },
		});
	});

	it("lists deleted collections still being cleaned up", async () => {
		await ctx!.db
			.insertInto("_emdash_media_usage_collection_deletions")
			.values({
				collection_id: "deleted-collection",
				collection_slug: "announcements",
				force_delete: 1,
				state: "failed",
				phase: "work",
				next_attempt_at: NOW,
				last_error_code: "MEDIA_USAGE_COLLECTION_DELETION_FAILED",
				updated_at: NOW,
			})
			.execute();

		expect((await readStatus()).deletedCollections).toEqual([
			{
				collectionId: "deleted-collection",
				slug: "announcements",
				state: "failed",
				error: {
					code: "MEDIA_USAGE_COLLECTION_DELETION_FAILED",
					occurredAt: NOW,
					retryAt: null,
				},
			},
		]);
	});

	it("keeps a failed step visible until a later step succeeds", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(maintenanceEngine, "runMediaUsageMaintenanceStep").mockRejectedValueOnce(
			new Error("worker ran out of memory"),
		);

		const failed = await handleMediaUsageProgressAdvance(ctx!.db);
		expect(failed.success).toBe(false);
		const errorId = failed.success ? null : (failed.error.details as { errorId: string }).errorId;
		expect((await readStatus()).lastFailure).toMatchObject({
			code: "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
			errorId,
		});

		const next = await handleMediaUsageProgressAdvance(ctx!.db);
		expect(next.success).toBe(true);
		expect((await readStatus()).lastFailure).toBeNull();
	});

	it("clears a recorded failure on demand", async () => {
		await recordMediaUsageStepFailure(
			ctx!.db,
			"MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
			new Error("boom"),
		);
		await clearMediaUsageStepFailure(ctx!.db);
		expect((await readStatus()).lastFailure).toBeNull();
	});

	it("retries a failed collection by re-checking it and clearing its failed entries", async () => {
		await queueWork(postIds[0]!, "failed", "MEDIA_USAGE_MEMORY_LIMIT");
		await queueWork(postIds[1]!, "pending");

		const result = await handleMediaUsageCollectionRetry(ctx!.db, "post");
		expect(result).toEqual({ success: true, data: { slug: "post" } });

		const work = await ctx!.db
			.selectFrom("_emdash_media_usage_work")
			.select(["content_id", "state"])
			.execute();
		expect(work).toEqual([{ content_id: postIds[1], state: "pending" }]);
		const post = (await readStatus()).collections.find(({ slug }) => slug === "post");
		expect(post?.state).toBe("indexing");
		const status = await ctx!.db
			.selectFrom("_emdash_media_usage_index_status")
			.select(["reconciliation_required"])
			.where("scope_key", "=", "post")
			.executeTakeFirstOrThrow();
		expect(Number(status.reconciliation_required)).toBe(1);
	});

	it("refuses collection actions for an unknown collection or inactive capture", async () => {
		const missing = await handleMediaUsageCollectionReindex(ctx!.db, "missing");
		expect(missing).toMatchObject({ success: false, error: { code: "NOT_FOUND" } });

		await ctx!.db
			.updateTable("_emdash_media_usage_index_status")
			.set({ capture_state: "deleting" })
			.where("scope_key", "=", "post")
			.execute();
		const inactive = await handleMediaUsageCollectionRetry(ctx!.db, "post");
		expect(inactive).toMatchObject({
			success: false,
			error: { code: "MEDIA_USAGE_PROGRESS_NOT_ACTIVE" },
		});
	});

	it("reports only the last failed step while tracking is not on", async () => {
		await ctx!.db
			.updateTable("_emdash_media_usage_activation")
			.set({ state: "expanded" })
			.where("task_key", "=", "incremental_capture")
			.execute();
		const errorId = await recordMediaUsageStepFailure(
			ctx!.db,
			"MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
			new Error("D1_ERROR: too many SQL variables near 'secret title'"),
		);

		expect(await readStatus()).toEqual({
			collections: [],
			deletedCollections: [],
			lastFailure: {
				code: "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR",
				occurredAt: expect.any(String),
				errorId,
				cause: "D1_ERROR",
			},
		});
	});

	it("re-indexes a failed collection and clears its failed entries", async () => {
		await queueWork(postIds[0]!, "failed", "MEDIA_USAGE_PROCESSING_FAILED");

		expect(await handleMediaUsageCollectionReindex(ctx!.db, "post")).toEqual({
			success: true,
			data: { slug: "post" },
		});

		expect(
			await ctx!.db.selectFrom("_emdash_media_usage_work").select("content_id").execute(),
		).toEqual([]);
		const post = (await readStatus()).collections.find(({ slug }) => slug === "post");
		expect(post?.state).not.toBe("failed");
	});

	it("still reports other collections when one collection's table is missing", async () => {
		await sql`DROP TABLE ec_page`.execute(ctx!.db);

		const collections = (await readStatus()).collections;

		expect(collections.find(({ slug }) => slug === "post")).toMatchObject({ entries: 4 });
		expect(collections.find(({ slug }) => slug === "page")).toMatchObject({ entries: 0 });
	});
});
