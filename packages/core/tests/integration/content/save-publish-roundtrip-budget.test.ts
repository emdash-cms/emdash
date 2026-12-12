import type {
	Kysely,
	KyselyPlugin,
	PluginTransformQueryArgs,
	PluginTransformResultArgs,
	QueryResult,
	RootOperationNode,
	UnknownRow,
} from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
	handleContentGet,
	handleContentPublish,
	handleContentSchedule,
	handleContentUnpublish,
} from "../../../src/api/handlers/content.js";
import {
	ContentDatetimeNormalizer,
	seedDatetimeContext,
	type DatetimeContextCache,
} from "../../../src/database/content-datetime.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import { RevisionRepository } from "../../../src/database/repositories/revision.js";
import type { Database } from "../../../src/database/types.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { runWithContext } from "../../../src/request-context.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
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

function isSelectFromCollections(sql: string): boolean {
	return isSelect(sql) && /\bfrom\s+"?_emdash_collections"?\b/i.test(sql);
}

function isSelect(sql: string): boolean {
	return sql.trimStart().toUpperCase().startsWith("SELECT");
}

function isUpdate(sql: string): boolean {
	return sql.trimStart().toUpperCase().startsWith("UPDATE");
}

describeEachDialect("save and publish round-trip query reductions", (dialect) => {
	let ctx: DialectTestContext;
	let recorder: SqlRecorderPlugin;
	let tracedDb: Kysely<Database>;
	let runtime: EmDashRuntime;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		const registry = new SchemaRegistry(ctx.db);
		await registry.updateCollection("post", { hasSeo: true, supports: ["revisions"] });
		await registry.createField("post", {
			slug: "event_at",
			label: "Event At",
			type: "datetime",
		});
		recorder = new SqlRecorderPlugin(ctx.db);
		tracedDb = ctx.db.withPlugin(recorder);
		runtime = createTestRuntime(tracedDb);
	});

	afterEach(async () => {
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

	it("does not reuse SEO settings from a rolled-back scheduling attempt", async () => {
		const { id, rev } = await createPublishedPostWithDraftAndSeo();
		await runWithContext({ editMode: false }, async () => {
			await expect(
				ctx.db.transaction().execute(async (trx) => {
					await trx
						.updateTable("_emdash_collections")
						.set({ has_seo: 0, supports: JSON.stringify(["revisions", "no-scheduling"]) })
						.where("slug", "=", "post")
						.execute();
					const result = await handleContentSchedule(
						trx,
						"post",
						id,
						"2099-06-01T12:00:00.000Z",
						new Date(),
						rev,
					);
					if (result.success) throw new Error("Scheduling unexpectedly succeeded");
					throw new Error(result.error.message);
				}),
			).rejects.toThrow("Scheduling is disabled");

			const read = await handleContentGet(ctx.db, "post", id);
			if (!read.success) throw new Error(read.error.message);
			expect(read.data.item.seo?.title).toBe("SEO Title");
		});
	});

	it("hydrates SEO without a second settings query outside a request", async () => {
		const { id, rev } = await createPublishedPostWithDraftAndSeo();
		recorder.reset();
		const result = await handleContentPublish(tracedDb, "post", id, { _rev: rev });
		if (!result.success) throw new Error(result.error.message);
		expect(result.data.item.seo?.title).toBe("SEO Title");
		expect(
			recorder.queries.filter(
				(sql) => isSelectFromCollections(sql) && /select\s+"?has_seo/i.test(sql),
			),
		).toHaveLength(0);
	});

	it("keeps timezones separate when a request writes to two databases", async () => {
		const other = await setupForDialect(dialect);
		try {
			await new OptionsRepository(ctx.db).set("site:timezone", "UTC");
			await new OptionsRepository(other.db).set("site:timezone", "America/Argentina/Buenos_Aires");
			const wallTime = "2026-12-12T09:00:00";
			await runWithContext({ editMode: false }, async () => {
				const utc = new ContentDatetimeNormalizer(ctx.db);
				expect(await utc.normalizeValue("post", wallTime)).toBe("2026-12-12T09:00:00.000Z");

				const fields: DatetimeContextCache = new Map();
				seedDatetimeContext(fields, "event", []);
				const seeded = new ContentDatetimeNormalizer(other.db, fields);
				expect(await seeded.normalizeValue("event", wallTime)).toBe("2026-12-12T12:00:00.000Z");
				const unseeded = new ContentDatetimeNormalizer(other.db);
				expect(await unseeded.normalizeValue("post", wallTime)).toBe("2026-12-12T12:00:00.000Z");
			});
		} finally {
			await teardownForDialect(other);
		}
	});

	it("avoids a timezone lookup for a rejected draft that has no revision to normalize", async () => {
		const created = await runtime.handleContentCreate("post", {
			slug: "invalid-save",
			data: { title: "Published" },
			status: "published",
		});
		if (!created.success) throw new Error(created.error.message);
		recorder.reset();
		const saved = await runtime.handleContentUpdate("post", created.data.item.id, {
			_rev: created.data._rev,
			data: { event_at: "not a date" },
			skipRevision: true,
		});
		expect(saved.success).toBe(false);
		expect(
			recorder.queries.filter((sql) => isSelect(sql) && sql.includes('"options"')),
		).toHaveLength(0);
	});

	it("RevisionRepository.create() returns createdAt via RETURNING without re-reading revisions", async () => {
		const { id } = await createPublishedPostWithDraftAndSeo();
		const revisionRepo = new RevisionRepository(tracedDb);

		recorder.reset();
		const created = await revisionRepo.create({
			collection: "post",
			entryId: id,
			data: {
				title: "Direct Revision",
				event_at: "2026-11-04T10:00:00+02:00",
				omitted: undefined,
			},
		});

		expect(created.id).toBeTruthy();
		expect(created.createdAt).toBeTruthy();
		expect(created.data).toEqual({
			title: "Direct Revision",
			event_at: "2026-11-04T08:00:00.000Z",
		});
		expect("omitted" in created.data).toBe(false);
		expect(recorder.queries.some((sql) => isSelect(sql) && sql.includes("revisions"))).toBe(false);
	});

	it("draft-only saves skip post-write ec_* and has_seo re-reads and reuse fields for datetime normalization", async () => {
		const { id, rev } = await createPublishedPostWithDraftAndSeo();

		const saved = await runWithContext({ editMode: false }, () => {
			recorder.reset();
			return runtime.handleContentUpdate("post", id, {
				data: { title: "Updated Draft", event_at: "2026-11-04T10:00:00+02:00" },
				_rev: rev,
				skipRevision: true,
			});
		});

		expect(saved.success).toBe(true);
		if (!saved.success) return;
		expect(saved.data.item.data).toMatchObject({
			title: "Updated Draft",
			event_at: "2026-11-04T08:00:00.000Z",
		});
		expect(saved.data.item.liveData).toMatchObject({ title: "Live Title" });
		expect(saved.data.item.seo?.title).toBe("SEO Title");
		expect(saved.data._rev).not.toBe(rev);

		const postSelects = recorder.queries.filter((sql) => isSelect(sql) && sql.includes("ec_post"));
		expect(postSelects).toHaveLength(1);

		expect(
			recorder.queries.some(
				(sql) => isSelectFromCollections(sql) && /select\s+"?has_seo"?/i.test(sql),
			),
		).toBe(false);
		expect(
			recorder.queries.some(
				(sql) => isSelect(sql) && /\bfrom\s+"?_emdash_fields"?\s+as\s+"?field"?/i.test(sql),
			),
		).toBe(false);

		const noop = await runWithContext({ editMode: false }, () => {
			recorder.reset();
			return runtime.handleContentUpdate("post", id, {
				data: { title: "Updated Draft", event_at: "2026-11-04T08:00:00.000Z" },
				_rev: saved.data._rev,
				skipRevision: true,
			});
		});
		expect(noop.success).toBe(true);
		if (!noop.success) return;
		expect(noop.data.item.seo?.title).toBe("SEO Title");
		expect(noop.data._rev).toBe(saved.data._rev);
		expect(recorder.queries.filter((sql) => isSelect(sql) && sql.includes("ec_post"))).toHaveLength(
			1,
		);
	});

	it("handleContentPublish reuses collection config and draft revision, skips _emdash_relations, and uses RETURNING *", async () => {
		const { id, rev } = await createPublishedPostWithDraftAndSeo("old-slug");
		const renamed = await runtime.handleContentUpdate("post", id, {
			data: { title: "Renamed Draft" },
			slug: "new-slug",
			_rev: rev,
		});
		if (!renamed.success) throw new Error(renamed.error.message);

		const published = await runWithContext({ editMode: false }, () => {
			recorder.reset();
			return handleContentPublish(tracedDb, "post", id, { _rev: renamed.data._rev });
		});

		expect(published.success).toBe(true);
		if (!published.success) return;
		expect(published.data.item.slug).toBe("new-slug");
		expect(published.data.item.data.title).toBe("Renamed Draft");
		expect(published.data.item.seo?.title).toBe("SEO Title");

		const revisionSelects = recorder.queries.filter(
			(sql) => isSelect(sql) && sql.includes("revisions"),
		);
		expect(revisionSelects).toHaveLength(1);

		const collectionSelects = recorder.queries.filter(isSelectFromCollections);
		expect(collectionSelects).toHaveLength(1);

		expect(recorder.queries.some((sql) => sql.includes("_emdash_relations"))).toBe(false);

		const lastPostUpdate = recorder.queries.findLastIndex(
			(sql) => isUpdate(sql) && sql.includes("ec_post"),
		);
		expect(lastPostUpdate).toBeGreaterThan(-1);
		expect(recorder.queries[lastPostUpdate]).toMatch(/\bRETURNING\s+\*/i);
		expect(
			recorder.queries
				.slice(lastPostUpdate + 1)
				.some((sql) => isSelect(sql) && sql.includes("ec_post") && /select\s+\*/i.test(sql)),
		).toBe(false);
	});

	it("handleContentSchedule and handleContentUnpublish use RETURNING * and reuse has_seo from publish config", async () => {
		const { id, rev } = await createPublishedPostWithDraftAndSeo();

		const scheduled = await runWithContext({ editMode: false }, () => {
			recorder.reset();
			return handleContentSchedule(
				tracedDb,
				"post",
				id,
				"2099-06-01T12:00:00.000Z",
				new Date(),
				rev,
			);
		});
		expect(scheduled.success).toBe(true);
		if (!scheduled.success) return;
		expect(scheduled.data.item.seo?.title).toBe("SEO Title");
		expect(recorder.queries.filter(isSelectFromCollections)).toHaveLength(1);
		const lastScheduleUpdate = recorder.queries.findLastIndex(
			(sql) => isUpdate(sql) && sql.includes("ec_post"),
		);
		expect(lastScheduleUpdate).toBeGreaterThan(-1);
		expect(
			recorder.queries
				.slice(lastScheduleUpdate + 1)
				.some((sql) => isSelect(sql) && sql.includes("ec_post")),
		).toBe(false);

		const unpublished = await runWithContext({ editMode: false }, () => {
			recorder.reset();
			return handleContentUnpublish(tracedDb, "post", id, { _rev: scheduled.data._rev });
		});
		expect(unpublished.success).toBe(true);
		if (!unpublished.success) return;
		expect(unpublished.data.item.status).toBe("draft");
		expect(unpublished.data.item.seo?.title).toBe("SEO Title");
		expect(recorder.queries.filter(isSelectFromCollections)).toHaveLength(1);
		const lastUnpublishUpdate = recorder.queries.findLastIndex(
			(sql) => isUpdate(sql) && sql.includes("ec_post"),
		);
		expect(lastUnpublishUpdate).toBeGreaterThan(-1);
		expect(
			recorder.queries
				.slice(lastUnpublishUpdate + 1)
				.some((sql) => isSelect(sql) && sql.includes("ec_post")),
		).toBe(false);
	});
});
