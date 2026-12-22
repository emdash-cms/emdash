import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { down, up } from "../../../src/database/migrations/102_comments_content_order_index.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("comments content order index migration", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		await ctx.db
			.insertInto("_emdash_comments")
			.values([
				commentRow("comment-a", "post-a", "2024-01-01T00:00:00.000Z"),
				commentRow("comment-b", "post-b", "2024-01-01T00:01:00.000Z"),
			])
			.execute();
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("preserves comments, is idempotent, and resumes after creating the new index", async () => {
		const before = await ctx.db.selectFrom("_emdash_comments").selectAll().orderBy("id").execute();

		await down(ctx.db);
		await up(ctx.db);
		await up(ctx.db);
		expect(await indexNames(ctx)).toContain("idx_comments_content_order");
		expect(await indexNames(ctx)).not.toContain("idx_comments_content");

		const after = await ctx.db.selectFrom("_emdash_comments").selectAll().orderBy("id").execute();
		expect(after).toEqual(before);

		await down(ctx.db);
		await ctx.db.schema
			.createIndex("idx_comments_content_order")
			.on("_emdash_comments")
			.columns(["collection", "content_id", "status", "created_at", "id"])
			.execute();
		await up(ctx.db);
		expect(await indexNames(ctx)).toContain("idx_comments_content_order");
		expect(await indexNames(ctx)).not.toContain("idx_comments_content");

		await down(ctx.db);
		expect(await indexNames(ctx)).toContain("idx_comments_content");
		expect(await indexNames(ctx)).not.toContain("idx_comments_content_order");
		expect(
			await ctx.db.selectFrom("_emdash_comments").select("id").orderBy("id").execute(),
		).toHaveLength(2);
	});
});

function commentRow(id: string, contentId: string, timestamp: string) {
	return {
		id,
		collection: "post",
		content_id: contentId,
		parent_id: null,
		author_name: id,
		author_email: `${id}@example.com`,
		author_user_id: null,
		body: id,
		status: "approved",
		ip_hash: null,
		user_agent: null,
		moderation_metadata: null,
		created_at: timestamp,
		updated_at: timestamp,
	};
}

async function indexNames(ctx: DialectTestContext): Promise<string[]> {
	if (ctx.dialect === "sqlite") {
		const result = await sql<{ name: string }>`
			SELECT name FROM sqlite_master WHERE type = 'index'
		`.execute(ctx.db);
		return result.rows.map((row) => row.name).toSorted();
	}

	const result = await sql<{ name: string }>`
		SELECT indexname AS name FROM pg_indexes WHERE schemaname = current_schema()
	`.execute(ctx.db);
	return result.rows.map((row) => row.name).toSorted();
}
