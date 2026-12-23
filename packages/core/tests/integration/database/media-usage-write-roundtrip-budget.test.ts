import {
	sql,
	type KyselyPlugin,
	type PluginTransformQueryArgs,
	type PluginTransformResultArgs,
	type QueryResult,
	type RootOperationNode,
	type UnknownRow,
} from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { MediaUsageWorkRepository } from "../../../src/database/repositories/media-usage-work.js";
import { MediaUsageRepository } from "../../../src/database/repositories/media-usage.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import { activateMediaUsageCapture } from "../../../src/media/usage/activation.js";
import { installMediaUsageCaptureTriggers } from "../../../src/media/usage/capture-triggers.js";
import {
	MEDIA_USAGE_WORK_PROCESSING_LIMITS,
	processMediaUsageWorkAfterWrite,
} from "../../../src/media/usage/work-processor.js";
import { createRequestMetrics, runWithContext } from "../../../src/request-context.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { readSiteWriteFence } from "../../../src/transfer/fence.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

function trackQueries(db: DialectTestContext["db"]) {
	const queries: string[] = [];
	const executor = db.getExecutor();
	const plugin: KyselyPlugin = {
		transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
			queries.push(executor.compileQuery(args.node, args.queryId).sql);
			return args.node;
		},
		transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
			return Promise.resolve(args.result);
		},
	};
	return {
		queries,
		db: db.withPlugin(plugin),
	};
}

describeEachDialect("media usage write round-trip budget", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("avoids redundant activation, recovery, claim, schema, site-origin, and epoch queries on steady-state writes", async () => {
		const fixture = await createActiveFixture(ctx, "posts");
		await insertEntry(ctx, fixture, "entry-1", "media-1", "https://external.example.com/guide");
		expect((await processMediaUsageWorkAfterWrite(ctx.db, "posts", "entry-1")).outcome).toBe(
			"completed",
		);

		await sql`
			UPDATE ${sql.ref(fixture.tableName)}
			SET title = 'Updated title', version = version + 1, updated_at = '2026-01-02T00:00:00.000Z'
			WHERE id = 'entry-1'
		`.execute(ctx.db);

		const recorder = trackQueries(ctx.db);
		const outcome = await runWithContext(
			{ editMode: false, metrics: createRequestMetrics(performance.now()) },
			async () => {
				const fence = await readSiteWriteFence(recorder.db);
				expect(fence.error).toBeNull();
				recorder.queries.length = 0;
				return processMediaUsageWorkAfterWrite(recorder.db, "posts", "entry-1");
			},
		);
		expect(outcome).toEqual({ outcome: "completed", claimed: true });

		const normalized = recorder.queries.map((query) => query.replace(/\s+/g, " ").trim());
		expect(
			normalized.filter((query) => query.includes("_emdash_media_usage_activation")),
		).toHaveLength(0);
		expect(normalized.filter((query) => query.includes("incremental-finalize:"))).toHaveLength(1);
		expect(
			normalized.filter(
				(query) => /^select\b/i.test(query) && query.includes("_emdash_media_usage_work"),
			),
		).toHaveLength(0);
		expect(
			normalized.filter(
				(query) =>
					query.includes("_emdash_collections") &&
					/^select\b/i.test(query) &&
					!query.includes("ec_posts"),
			),
		).toHaveLength(1);
		expect(normalized.filter((query) => /\bfrom\s+"?options"?\b/i.test(query))).toHaveLength(0);
		expect(
			normalized.filter(
				(query) =>
					/^select\b/i.test(query) &&
					query.includes("_emdash_media_usage_index_status") &&
					!/\bfor\s+update\b/i.test(query),
			),
		).toHaveLength(0);
		if (dialect === "sqlite") {
			expect(normalized).toHaveLength(11);
		}
		expect(await findCoverageStatus(ctx.db, fixture.collectionId)).toEqual(
			expect.objectContaining({ status: "complete", cursor: null }),
		);
	});

	it("lazily loads site origin when an absolute internal media URL is present", async () => {
		const fixture = await createActiveFixture(ctx, "posts");
		await new OptionsRepository(ctx.db).set("site:url", "https://blog.example.com");
		await ctx.db
			.insertInto("media")
			.values({
				id: "media-doc",
				filename: "doc.pdf",
				mime_type: "application/pdf",
				size: 128,
				storage_key: "doc.pdf",
			})
			.execute();
		await insertEntry(
			ctx,
			fixture,
			"entry-abs",
			null,
			"https://blog.example.com/_emdash/api/media/file/doc.pdf",
		);

		const recorder = trackQueries(ctx.db);
		const result = await processMediaUsageWorkAfterWrite(recorder.db, "posts", "entry-abs");
		expect(result.outcome).toBe("completed");

		expect(
			recorder.queries.filter((query) => /\bfrom\s+"?options"?\b/i.test(query)).length,
		).toBeGreaterThanOrEqual(1);
		const usages = await ctx.db
			.selectFrom("_emdash_media_usage")
			.select(["media_id", "field_slug", "reference_type"])
			.where("media_id", "=", "media-doc")
			.execute();
		expect(usages).toEqual([
			{ media_id: "media-doc", field_slug: "website", reference_type: "link" },
		]);
	});

	it("skips post-delete source lookup when clearing a draft overlay on publish", async () => {
		const fixture = await createActiveFixture(ctx, "posts");
		await ctx.db
			.insertInto("revisions")
			.values({
				id: "rev-draft-1",
				collection: "posts",
				entry_id: "entry-pub",
				data: JSON.stringify({
					title: "Draft version",
					hero: { id: "media-draft", provider: "local", mimeType: "image/webp" },
				}),
				kind: "manual",
			})
			.execute();
		await insertEntry(ctx, fixture, "entry-pub", "media-live", "", "rev-draft-1");
		expect((await processMediaUsageWorkAfterWrite(ctx.db, "posts", "entry-pub")).outcome).toBe(
			"completed",
		);

		await sql`
			UPDATE ${sql.ref(fixture.tableName)}
			SET draft_revision_id = NULL,
				live_revision_id = 'rev-draft-1',
				hero = ${JSON.stringify({ id: "media-draft", provider: "local", mimeType: "image/webp" })},
				version = version + 1,
				updated_at = '2026-01-03T00:00:00.000Z'
			WHERE id = 'entry-pub'
		`.execute(ctx.db);

		const recorder = trackQueries(ctx.db);
		const result = await runWithContext(
			{ editMode: false, metrics: createRequestMetrics(performance.now()) },
			async () => {
				const fence = await readSiteWriteFence(recorder.db);
				expect(fence.error).toBeNull();
				recorder.queries.length = 0;
				return processMediaUsageWorkAfterWrite(recorder.db, "posts", "entry-pub");
			},
		);
		expect(result.outcome).toBe("completed");

		const deleteSourceIndex = recorder.queries.findIndex((query) =>
			/delete\s+from\s+"?_emdash_media_usage_sources"?/i.test(query),
		);
		expect(deleteSourceIndex).toBeGreaterThanOrEqual(0);
		const sourceReadsAfterDelete = recorder.queries
			.slice(deleteSourceIndex + 1)
			.filter((query) => /select\b.*_emdash_media_usage_sources/is.test(query));
		expect(sourceReadsAfterDelete).toHaveLength(0);
		if (dialect === "sqlite") {
			expect(recorder.queries).toHaveLength(15);
		}

		const remainingSources = await ctx.db
			.selectFrom("_emdash_media_usage_sources")
			.select("source_variant")
			.where("content_id", "=", "entry-pub")
			.execute();
		expect(remainingSources).toEqual([{ source_variant: "columns" }]);
	});

	it("preserves not_due and claim_lost outcomes when claimWorkForContent misses", async () => {
		const fixture = await createActiveFixture(ctx, "posts");
		expect(await processMediaUsageWorkAfterWrite(ctx.db, "posts", "missing-entry")).toEqual({
			outcome: "not_due",
			claimed: false,
		});

		await insertEntry(ctx, fixture, "entry-leased", "media-1");
		const repo = new MediaUsageWorkRepository(ctx.db);
		const claimed = await repo.claimWorkForContent({
			collectionSlug: "posts",
			contentId: "entry-leased",
			leaseDurationSeconds: MEDIA_USAGE_WORK_PROCESSING_LIMITS.leaseDurationSeconds,
		});
		expect(claimed).not.toBeNull();

		expect(await processMediaUsageWorkAfterWrite(ctx.db, "posts", "entry-leased")).toEqual({
			outcome: "claim_lost",
			claimed: false,
		});
	});

	it("falls back in recordIncrementalSuccess when change_epoch advances concurrently", async () => {
		const fixture = await createActiveFixture(ctx, "posts");
		await insertEntry(ctx, fixture, "entry-race", "media-1");
		const usage = new MediaUsageRepository(ctx.db);
		const prepared = await usage.prepareIncrementalFinalization({
			collectionId: fixture.collectionId,
			collectionSlug: "posts",
		});
		expect(prepared.outcome).toBe("marked");
		if (prepared.outcome !== "marked") return;

		await ctx.db
			.updateTable("_emdash_media_usage_index_status")
			.set({ change_epoch: sql`change_epoch + 1` })
			.where("collection_id", "=", fixture.collectionId)
			.execute();

		const recorded = await usage.recordIncrementalSuccess({
			collectionId: fixture.collectionId,
			collectionSlug: "posts",
			expectedChangeEpoch: prepared.changeEpoch,
		});
		expect(recorded).toBe(true);
		expect(await findCoverageStatus(ctx.db, fixture.collectionId)).toEqual(
			expect.objectContaining({
				status: "stale",
				last_incremental_success_at: expect.any(String),
			}),
		);
	});

	it("scopes request-cached activation state to each database instance", async () => {
		const other = await setupForDialect(dialect);
		try {
			const fixture = await createActiveFixture(ctx, "posts");
			await insertEntry(ctx, fixture, "entry-db-iso", "media-iso");

			await runWithContext({ editMode: false }, async () => {
				expect((await readSiteWriteFence(ctx.db)).error).toBeNull();
				expect(await processMediaUsageWorkAfterWrite(other.db, "posts", "entry-db-iso")).toEqual({
					outcome: "inactive",
					claimed: false,
				});
				expect(await processMediaUsageWorkAfterWrite(ctx.db, "posts", "entry-db-iso")).toEqual({
					outcome: "completed",
					claimed: true,
				});
			});
		} finally {
			await teardownForDialect(other);
		}
	});

	it.each(["the same request", "another request"])(
		"processes the write when capture is activated by %s after the initial check",
		async (source) => {
			const registry = new SchemaRegistry(ctx.db);
			await registry.createCollection({ slug: "posts", label: "Posts" });
			await registry.createField("posts", { slug: "title", label: "Title", type: "string" });
			await registry.createField("posts", { slug: "website", label: "Website", type: "url" });
			await registry.createField("posts", { slug: "hero", label: "Hero", type: "image" });

			async function activate() {
				let result = await activateMediaUsageCapture(ctx.db, { writersDrained: true });
				for (let step = 0; step < 3 && result.outcome === "activating"; step++) {
					result = await activateMediaUsageCapture(ctx.db, { writersDrained: true });
				}
				expect(result.outcome).toBe("active");
			}

			await runWithContext({ editMode: false }, async () => {
				expect((await readSiteWriteFence(ctx.db)).error).toBeNull();
				expect(await processMediaUsageWorkAfterWrite(ctx.db, "posts", "before")).toEqual({
					outcome: "inactive",
					claimed: false,
				});
				if (source === "another request") {
					await runWithContext({ editMode: false }, activate);
				} else {
					await activate();
				}

				await insertEntry(ctx, { tableName: "ec_posts" }, "after", "media-act");
				expect(await processMediaUsageWorkAfterWrite(ctx.db, "posts", "after")).toEqual({
					outcome: "completed",
					claimed: true,
				});
			});
		},
	);
});

async function createActiveFixture(ctx: DialectTestContext, slug: string) {
	const registry = new SchemaRegistry(ctx.db);
	const collection = await registry.createCollection({
		slug,
		label: slug,
	});
	await registry.createField(slug, { slug: "title", label: "Title", type: "string" });
	await registry.createField(slug, { slug: "website", label: "Website", type: "url" });
	await registry.createField(slug, { slug: "hero", label: "Hero", type: "image" });
	const now = new Date().toISOString();
	await ctx.db
		.insertInto("_emdash_media_usage_index_status")
		.values({
			adapter_id: "content-media",
			scope_type: "collection",
			scope_key: slug,
			collection_id: collection.id,
			status: "complete",
			schema_version: 2,
			capture_state: "installing",
			reconciliation_required: 0,
			change_epoch: 1,
			completed_at: now,
			updated_at: now,
		})
		.onConflict((conflict) =>
			conflict.columns(["adapter_id", "scope_type", "scope_key"]).doUpdateSet({
				collection_id: collection.id,
				status: "complete",
				schema_version: 2,
				capture_state: "installing",
				reconciliation_required: 0,
				change_epoch: 1,
				completed_at: now,
				updated_at: now,
			}),
		)
		.execute();
	await installMediaUsageCaptureTriggers(ctx.db, {
		collectionId: collection.id,
		collectionSlug: slug,
	});
	await ctx.db
		.updateTable("_emdash_media_usage_index_status")
		.set({ capture_state: "active" })
		.where("collection_id", "=", collection.id)
		.execute();
	await ctx.db
		.updateTable("_emdash_media_usage_activation")
		.set({ state: "active", activated_at: now, updated_at: now })
		.where("task_key", "=", "incremental_capture")
		.execute();
	return {
		collectionId: collection.id,
		collectionSlug: slug,
		tableName: `ec_${slug}`,
	};
}

async function insertEntry(
	ctx: DialectTestContext,
	fixture: { tableName: string },
	id: string,
	mediaId: string | null,
	website = "",
	draftRevisionId: string | null = null,
) {
	const hero = mediaId
		? JSON.stringify({ id: mediaId, provider: "local", mimeType: "image/webp" })
		: null;
	await sql`
		INSERT INTO ${sql.ref(fixture.tableName)} (
			id, slug, status, locale, title, website, hero, draft_revision_id,
			version, created_at, updated_at
		) VALUES (
			${id}, ${id}, 'published', 'en', ${`Title ${id}`}, ${website}, ${hero}, ${draftRevisionId},
			1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
		)
	`.execute(ctx.db);
}

async function findCoverageStatus(db: DialectTestContext["db"], collectionId: string) {
	return db
		.selectFrom("_emdash_media_usage_index_status")
		.select([
			"status",
			"cursor",
			"reconciliation_required",
			"last_incremental_success_at",
			"last_error_code",
		])
		.where("adapter_id", "=", "content-media")
		.where("scope_type", "=", "collection")
		.where("collection_id", "=", collectionId)
		.executeTakeFirst();
}
