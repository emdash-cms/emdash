import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("ContentRepository lookups by a slug in several locales", (dialect) => {
	let ctx: DialectTestContext;
	let repo: ContentRepository;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		repo = new ContentRepository(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function entry(locale: string, trashed = false) {
		const item = await repo.create({
			type: "post",
			slug: "shared",
			locale,
			data: { title: locale },
		});
		if (trashed) {
			await sql`UPDATE ec_post SET deleted_at = ${new Date().toISOString()} WHERE id = ${item.id}`.execute(
				ctx.db,
			);
		}
		return item.id;
	}

	it("restores a trashed entry by slug without refusing the slug", async () => {
		const de = await entry("de", true);
		await entry("fr", true);
		await entry("en");

		const restored = await repo.restore("post", "shared");

		expect(restored?.id).toBe(de);
	});

	it("returns a trashed entry before a live one when trashed entries are included", async () => {
		await entry("en");
		const de = await entry("de", true);

		expect((await repo.findByIdOrSlugIncludingTrashed("post", "shared"))?.id).toBe(de);
		expect((await repo.findByIdOrSlug("post", "shared"))?.id).not.toBe(de);
	});
});
