import { afterEach, beforeEach, expect, it } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const NOW = "2025-01-15T12:00:00.000Z";

async function insertPost(
	ctx: DialectTestContext,
	values: {
		id: string;
		status: string;
		locale?: string;
		scheduledAt?: string | null;
		deletedAt?: string | null;
	},
): Promise<void> {
	await ctx.db
		.insertInto("ec_posts" as never)
		.values({
			id: values.id,
			status: values.status,
			locale: values.locale ?? "en",
			scheduled_at: values.scheduledAt ?? null,
			deleted_at: values.deletedAt ?? null,
		} as never)
		.execute();
}

describeEachDialect("ContentRepository.getStats", (dialect) => {
	let ctx: DialectTestContext;
	let repo: ContentRepository;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		await new SchemaRegistry(ctx.db).createCollection({
			slug: "posts",
			label: "Posts",
			labelSingular: "Post",
		});
		repo = new ContentRepository(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("returns zeroes for an empty collection", async () => {
		expect(await repo.getStats("posts", new Date(NOW))).toEqual({
			total: 0,
			published: 0,
			draft: 0,
			scheduled: 0,
			overdueScheduled: 0,
		});
	});

	it("returns zeroes when every entry is trashed", async () => {
		await insertPost(ctx, {
			id: "trashed",
			status: "draft",
			scheduledAt: NOW,
			deletedAt: NOW,
		});

		expect(await repo.getStats("posts", new Date(NOW))).toEqual({
			total: 0,
			published: 0,
			draft: 0,
			scheduled: 0,
			overdueScheduled: 0,
		});
	});

	it("counts statuses and schedules independently across locales", async () => {
		await insertPost(ctx, { id: "published", status: "published" });
		await insertPost(ctx, { id: "draft", status: "draft" });
		await insertPost(ctx, { id: "other", status: "archived" });
		await insertPost(ctx, {
			id: "future-draft",
			status: "draft",
			scheduledAt: "2025-01-15T12:00:01.000Z",
		});
		await insertPost(ctx, {
			id: "past-published",
			status: "published",
			scheduledAt: "2025-01-15T11:59:59.000Z",
		});
		await insertPost(ctx, {
			id: "at-now-draft",
			status: "draft",
			scheduledAt: NOW,
		});
		await insertPost(ctx, { id: "translated", status: "published", locale: "fr" });
		await insertPost(ctx, {
			id: "deleted",
			status: "published",
			scheduledAt: "2020-01-01T00:00:00.000Z",
			deletedAt: NOW,
		});

		expect(await repo.getStats("posts", new Date(NOW))).toEqual({
			total: 7,
			published: 3,
			draft: 3,
			scheduled: 3,
			overdueScheduled: 2,
		});
	});
});
