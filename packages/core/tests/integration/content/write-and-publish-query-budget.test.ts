import type {
	Kysely,
	KyselyPlugin,
	PluginTransformQueryArgs,
	PluginTransformResultArgs,
	QueryResult,
	RootOperationNode,
	UnknownRow,
} from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import type { ContentPolicyEvent } from "../../../src/plugins/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import {
	asInlineTransaction,
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

class SqlRecorderPlugin implements KyselyPlugin {
	readonly queries: string[] = [];

	constructor(private readonly baseDb: Kysely<Database>) {}

	reset() {
		this.queries.length = 0;
	}

	transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
		const compiled = this.baseDb.getExecutor().compileQuery(args.node, args.queryId);
		this.queries.push(compiled.sql);
		return args.node;
	}

	transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
		return Promise.resolve(args.result);
	}
}

describeEachDialect("lightweight write and publish lookups", (dialect) => {
	let ctx: DialectTestContext;
	let recorder: SqlRecorderPlugin;
	let tracedDb: Kysely<Database>;
	let runtime: EmDashRuntime;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		const registry = new SchemaRegistry(ctx.db);
		await registry.updateCollection("post", { hasSeo: true, supports: ["revisions"] });
		recorder = new SqlRecorderPlugin(ctx.db);
		tracedDb = ctx.db.withPlugin(recorder);
		runtime = createTestRuntime(tracedDb);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownForDialect(ctx);
	});

	async function createPublishedPostWithDraftAndSeo(slug = "sample-post") {
		const created = await runtime.handleContentCreate("post", {
			slug,
			data: { title: "Live Title" },
			seo: { title: "SEO Title", description: "SEO Desc" },
			status: "draft",
		});
		if (!created.success) throw new Error(created.error.message);
		const published = await runtime.handleContentPublish("post", created.data.item.id);
		if (!published.success) throw new Error(published.error.message);
		const draft = await runtime.handleContentUpdate("post", created.data.item.id, {
			data: { title: "Draft Title" },
			_rev: published.data._rev,
		});
		if (!draft.success) throw new Error(draft.error.message);
		return { id: created.data.item.id, rev: draft.data._rev! };
	}

	it("handleContentGetForWrite skips SEO, bylines, and draft-revision hydration", async () => {
		const { id, rev } = await createPublishedPostWithDraftAndSeo();

		recorder.reset();
		const result = await runtime.handleContentGetForWrite("post", id);

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.item.id).toBe(id);
		expect(result.data.item.status).toBe("published");
		expect(result.data._rev).toBe(rev);
		expect(recorder.queries).toHaveLength(1);
		expect(recorder.queries[0]).toContain("ec_post");
		expect(recorder.queries.some((sql) => sql.includes("_emdash_seo"))).toBe(false);
		expect(recorder.queries.some((sql) => sql.includes("_emdash_content_bylines"))).toBe(false);
		expect(recorder.queries.some((sql) => sql.includes("_emdash_bylines"))).toBe(false);
		expect(recorder.queries.some((sql) => sql.includes("revisions"))).toBe(false);

		// Standard handleContentGet still hydrates SEO and overlays the pending draft.
		const full = await runtime.handleContentGet("post", id);
		expect(full.success).toBe(true);
		if (!full.success) return;
		expect(full.data.item.data.title).toBe("Draft Title");
		expect(full.data.item.seo?.title).toBe("SEO Title");
	});

	it("handleContentGetForWrite preserves includeTrashed and AMBIGUOUS_LOCALE checks", async () => {
		const repo = new ContentRepository(ctx.db);
		const en = await repo.create({
			type: "post",
			slug: "shared-slug",
			locale: "en",
			status: "draft",
			data: { title: "English" },
		});
		await repo.create({
			type: "post",
			slug: "shared-slug",
			locale: "es",
			status: "draft",
			data: { title: "Espanol" },
		});

		const ambiguous = await runtime.handleContentGetForWrite("post", "shared-slug");
		expect(ambiguous).toMatchObject({ success: false, error: { code: "AMBIGUOUS_LOCALE" } });

		const deleted = await runtime.handleContentDelete("post", en.id);
		expect(deleted.success).toBe(true);
		recorder.reset();
		const trashed = await runtime.handleContentGetForWrite("post", en.id, undefined, {
			includeTrashed: true,
		});
		expect(trashed.success).toBe(true);
		if (!trashed.success) return;
		expect(trashed.data.item.id).toBe(en.id);
		expect(recorder.queries.some((sql) => sql.includes("_emdash_seo"))).toBe(false);
		expect(recorder.queries.some((sql) => sql.includes("_emdash_content_bylines"))).toBe(false);
		expect(recorder.queries.some((sql) => sql.includes("revisions"))).toBe(false);
	});

	it("publish without policy hooks skips policy pre-read and duplicate pre-publish lookup", async () => {
		const { id, rev } = await createPublishedPostWithDraftAndSeo();

		recorder.reset();
		const published = await runtime.handleContentPublish("post", id, { _rev: rev });

		expect(published.success).toBe(true);
		if (!published.success) return;
		expect(published.data.item.data.title).toBe("Draft Title");
		expect(published.data.item.seo?.title).toBe("SEO Title");
		expect(published.data._rev).not.toBe(rev);

		// No byline queries (no policy hook needed hydration) and only one SEO read
		// (for the response payload, not an extra policy pre-read).
		expect(recorder.queries.some((sql) => sql.includes("_emdash_content_bylines"))).toBe(false);
		expect(recorder.queries.some((sql) => sql.includes("_emdash_bylines"))).toBe(false);
		expect(recorder.queries.filter((sql) => sql.includes("_emdash_seo"))).toHaveLength(1);

		const write = recorder.queries.findIndex(
			(sql) => /^\s*update\b/i.test(sql) && sql.includes("ec_post"),
		);
		expect(write).toBeGreaterThan(-1);
		const prepublishReads = recorder.queries
			.slice(0, write)
			.filter((sql) => /^\s*select\b/i.test(sql) && sql.includes("ec_post"));
		expect(prepublishReads.length).toBeLessThanOrEqual(2);
	});

	it("rejects a differently encoded version even when it parses to the current revision", async () => {
		const { id, rev } = await createPublishedPostWithDraftAndSeo();
		const alternate = btoa(`0${atob(rev)}`);
		const conflict = { success: false, error: { code: "CONFLICT" } };

		expect(await runtime.handleContentPublish("post", id, { _rev: alternate })).toMatchObject(
			conflict,
		);
		expect(await runtime.handleContentUnpublish("post", id, { _rev: alternate })).toMatchObject(
			conflict,
		);
		expect(
			await runtime.handleContentSchedule("post", id, "2099-01-01T00:00:00.000Z", {
				_rev: alternate,
			}),
		).toMatchObject(conflict);
	});

	it("preserves NOT_FOUND and CONFLICT semantics on publish, unpublish, and schedule without policy hooks", async () => {
		const { id, rev } = await createPublishedPostWithDraftAndSeo();

		expect(await runtime.handleContentPublish("post", "missing-id")).toMatchObject({
			success: false,
			error: { code: "NOT_FOUND" },
		});
		expect(
			await runtime.handleContentPublish("post", "missing-id", { _rev: "not-a-rev" }),
		).toMatchObject({
			success: false,
			error: { code: "NOT_FOUND" },
		});
		expect(await runtime.handleContentUnpublish("post", "missing-id")).toMatchObject({
			success: false,
			error: { code: "NOT_FOUND" },
		});
		expect(
			await runtime.handleContentSchedule("post", "missing-id", "2099-01-01T00:00:00.000Z"),
		).toMatchObject({
			success: false,
			error: { code: "NOT_FOUND" },
		});

		expect(await runtime.handleContentPublish("post", id, { _rev: "not-a-rev" })).toMatchObject({
			success: false,
			error: { code: "CONFLICT" },
		});
		expect(await runtime.handleContentUnpublish("post", id, { _rev: "not-a-rev" })).toMatchObject({
			success: false,
			error: { code: "CONFLICT" },
		});
		expect(
			await runtime.handleContentSchedule("post", id, "2099-01-01T00:00:00.000Z", {
				_rev: "not-a-rev",
			}),
		).toMatchObject({
			success: false,
			error: { code: "CONFLICT" },
		});

		// Valid _rev succeeds on schedule and unpublish.
		const scheduled = await runtime.handleContentSchedule("post", id, "2099-01-01T00:00:00.000Z", {
			_rev: rev,
		});
		expect(scheduled.success).toBe(true);
		if (!scheduled.success) return;
		const unpublished = await runtime.handleContentUnpublish("post", id, {
			_rev: scheduled.data._rev,
		});
		expect(unpublished.success).toBe(true);
	});

	it("still passes hydrated SEO and staged draft data when policy hooks are registered", async () => {
		const seenEvents: ContentPolicyEvent[] = [];
		const policyPlugin = definePlugin({
			id: "policy-inspector",
			version: "1.0.0",
			capabilities: ["hooks.content-policy:register"],
			hooks: {
				"content:beforePublish": (event) => {
					seenEvents.push(event);
					return { cancel: true as const, reason: "Blocked for inspection" };
				},
			},
		});
		const hookRuntime = createTestRuntime(tracedDb, { plugins: [policyPlugin] });
		const { id, rev } = await createPublishedPostWithDraftAndSeo();

		const rejected = await hookRuntime.handleContentPublish("post", id, { _rev: rev });
		expect(rejected).toMatchObject({
			success: false,
			error: { code: "PUBLISH_REJECTED", message: "Blocked for inspection" },
		});
		expect(seenEvents).toHaveLength(1);
		expect(seenEvents[0]?.content.data).toMatchObject({ title: "Draft Title" });
		expect(seenEvents[0]?.content.seo).toMatchObject({ title: "SEO Title" });
	});

	it("scheduled publish without policy hooks skips SEO and byline hydration while preserving NOT_DUE", async () => {
		const created = await runtime.handleContentCreate("post", {
			slug: "scheduled-post",
			data: { title: "Scheduled" },
			seo: { title: "Scheduled SEO" },
			status: "draft",
		});
		if (!created.success) throw new Error(created.error.message);
		const scheduled = await runtime.handleContentSchedule(
			"post",
			created.data.item.id,
			"2099-06-01T12:00:00.000Z",
		);
		if (!scheduled.success) throw new Error(scheduled.error.message);

		recorder.reset();
		const notDue = await runtime.handleContentPublish("post", created.data.item.id, {
			origin: { source: "scheduler" },
			requireScheduledDue: true,
			expectedScheduledAt: "2099-01-01T00:00:00.000Z",
		});

		expect(notDue).toMatchObject({ success: false, error: { code: "NOT_DUE" } });
		expect(recorder.queries.some((sql) => sql.includes("_emdash_seo"))).toBe(false);
		expect(recorder.queries.some((sql) => sql.includes("_emdash_content_bylines"))).toBe(false);
		expect(recorder.queries.some((sql) => sql.includes("_emdash_bylines"))).toBe(false);
	});

	it("preserves a revision fence on revisionless publish when a draft save interleaves before repo.publish()", async () => {
		// Mirror D1's sequential statements on SQLite so the interleaved write can
		// run without blocking on SQLite's single connection.
		const inlineDb = dialect === "sqlite" ? asInlineTransaction(ctx.db) : ctx.db;
		const inlineRuntime = createTestRuntime(inlineDb);
		const created = await inlineRuntime.handleContentCreate("post", {
			slug: "interleaved-publish",
			data: { title: "Live Title" },
			status: "draft",
		});
		if (!created.success) throw new Error(created.error.message);
		const published = await inlineRuntime.handleContentPublish("post", created.data.item.id);
		if (!published.success) throw new Error(published.error.message);
		const draftA = await inlineRuntime.handleContentUpdate("post", created.data.item.id, {
			data: { title: "Draft A" },
			_rev: published.data._rev,
		});
		if (!draftA.success) throw new Error(draftA.error.message);

		const id = created.data.item.id;
		let interleavedSuccess = false;
		const originalPublish = ContentRepository.prototype.publish;
		const spy = vi.spyOn(ContentRepository.prototype, "publish").mockImplementation(async function (
			this: ContentRepository,
			...args
		) {
			spy.mockRestore();
			const draftB = await inlineRuntime.handleContentUpdate("post", id, {
				data: { title: "Draft B" },
			});
			interleavedSuccess = draftB.success;
			return originalPublish.apply(this, args);
		});

		// Omit `_rev` on the no-hooks publish path.
		const raced = await inlineRuntime.handleContentPublish("post", id);

		expect(interleavedSuccess).toBe(true);
		expect(raced).toMatchObject({ success: false, error: { code: "CONFLICT" } });

		const live = await new ContentRepository(ctx.db).findById("post", id);
		expect(live?.data.title).toBe("Live Title");
		const after = await inlineRuntime.handleContentGet("post", id);
		expect(after.success).toBe(true);
		if (!after.success) return;
		expect(after.data.item.data.title).toBe("Draft B");
	});
});
