import { afterEach, beforeEach, expect, it } from "vitest";

import { handleDashboardStats } from "../../../src/api/handlers/dashboard.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

type Field = { slug: string; label: string; type: "string" };

async function createCollection(
	ctx: DialectTestContext,
	fields: Field[],
	titleField?: string,
): Promise<void> {
	const registry = new SchemaRegistry(ctx.db);
	await registry.createCollection({ slug: "posts", label: "Posts", labelSingular: "Post" });
	for (const field of fields) await registry.createField("posts", field);
	if (titleField !== undefined) await registry.updateCollection("posts", { titleField });
}

async function createPublishedEntry(
	ctx: DialectTestContext,
	data: Record<string, unknown>,
	slug: string | null,
	id = "entry-1",
): Promise<void> {
	const content = new ContentRepository(ctx.db);
	await content.create({ type: "posts", id, slug, data, status: "published" });
}

async function recentTitle(ctx: DialectTestContext) {
	const result = await handleDashboardStats(ctx.db, {
		includeDrafts: false,
		includeMediaCount: false,
		includeUserCount: false,
	});
	if (!result.success) throw new Error(result.error.message);
	return result.data.recentItems[0]?.title;
}

describeEachDialect("dashboard recent item title fields", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("uses the configured titleField when the collection has no title field", async () => {
		await createCollection(ctx, [{ slug: "name", label: "Name", type: "string" }], "name");
		await createPublishedEntry(ctx, { name: "The actual name" }, "different-slug");

		expect(await recentTitle(ctx)).toBe("The actual name");
	});

	it("gives the configured titleField precedence over a title field", async () => {
		await createCollection(
			ctx,
			[
				{ slug: "name", label: "Name", type: "string" },
				{ slug: "title", label: "Title", type: "string" },
			],
			"name",
		);
		await createPublishedEntry(
			ctx,
			{ name: "Configured name", title: "Conventional title" },
			"different-slug",
		);

		expect(await recentTitle(ctx)).toBe("Configured name");
	});

	it("uses title by default when no titleField is configured", async () => {
		await createCollection(ctx, [{ slug: "title", label: "Title", type: "string" }]);
		await createPublishedEntry(ctx, { title: "Default title" }, "different-slug");

		expect(await recentTitle(ctx)).toBe("Default title");
	});

	it("falls back from a null selected title to the slug and then the id", async () => {
		await createCollection(
			ctx,
			[
				{ slug: "name", label: "Name", type: "string" },
				{ slug: "title", label: "Title", type: "string" },
			],
			"name",
		);
		await createPublishedEntry(
			ctx,
			{ name: "Initial name", title: "Unused title" },
			"fallback-slug",
		);

		await ctx.db.updateTable("ec_posts").set({ name: null }).where("id", "=", "entry-1").execute();
		expect(await recentTitle(ctx)).toBe("fallback-slug");

		await ctx.db.updateTable("ec_posts").set({ slug: null }).where("id", "=", "entry-1").execute();
		expect(await recentTitle(ctx)).toBe("entry-1");
	});

	it("falls back to the slug when no title field exists", async () => {
		await createCollection(ctx, [{ slug: "summary", label: "Summary", type: "string" }]);
		await createPublishedEntry(ctx, { summary: "Not the item title" }, "fallback-slug");

		expect(await recentTitle(ctx)).toBe("fallback-slug");
	});
});
