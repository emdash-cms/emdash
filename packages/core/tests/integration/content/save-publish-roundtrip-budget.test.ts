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
	handleContentPublish,
	handleContentSchedule,
	handleContentUnpublish,
} from "../../../src/api/handlers/content.js";
import { RevisionRepository } from "../../../src/database/repositories/revision.js";
import type { Database } from "../../../src/database/types.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { runWithContext } from "../../../src/request-context.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import {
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

		const saved = await runWithContext(new Request("http://localhost/_emdash/api/test"), () => {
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

		// Only the initial entry lookup reads ec_post; staging uses RETURNING and
		// hydrates the response directly without re-reading ec_post.
		const postSelects = recorder.queries.filter((sql) => isSelect(sql) && sql.includes("ec_post"));
		expect(postSelects).toHaveLength(1);

		// No separate has_seo lookup and no _emdash_fields JOIN from ContentDatetimeNormalizer.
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

		// No-op draft save also preserves hydrated SEO and skips post-write ec_post re-read.
		const noop = await runWithContext(new Request("http://localhost/_emdash/api/test"), () => {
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

		const published = await runWithContext(new Request("http://localhost/_emdash/api/test"), () => {
			recorder.reset();
			return handleContentPublish(tracedDb, "post", id, { _rev: renamed.data._rev });
		});

		expect(published.success).toBe(true);
		if (!published.success) return;
		expect(published.data.item.slug).toBe("new-slug");
		expect(published.data.item.data.title).toBe("Renamed Draft");
		expect(published.data.item.seo?.title).toBe("SEO Title");

		// Draft revision is read once in handleContentPublish and reused by repo.publish().
		const revisionSelects = recorder.queries.filter(
			(sql) => isSelect(sql) && sql.includes("revisions"),
		);
		expect(revisionSelects).toHaveLength(1);

		// Collection config is read once (supports, routable, url_pattern, has_seo).
		const collectionSelects = recorder.queries.filter(isSelectFromCollections);
		expect(collectionSelects).toHaveLength(1);

		// No _emdash_relations query when the collection has no reference fields.
		expect(recorder.queries.some((sql) => sql.includes("_emdash_relations"))).toBe(false);

		// UPDATE uses RETURNING * directly instead of a follow-up findById read.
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

		const scheduled = await runWithContext(new Request("http://localhost/_emdash/api/test"), () => {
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

		const unpublished = await runWithContext(
			new Request("http://localhost/_emdash/api/test"),
			() => {
				recorder.reset();
				return handleContentUnpublish(tracedDb, "post", id, { _rev: scheduled.data._rev });
			},
		);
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
