import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ContentRepository } from "../../src/database/repositories/content.js";
import { getEmDashCollection, getEmDashEntry } from "../../src/query.js";
import { runWithContext } from "../../src/request-context.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../utils/test-db.js";

vi.mock("astro:content", () => ({
	getLiveCollection: vi.fn(),
	getLiveEntry: vi.fn(),
}));

import { getLiveCollection, getLiveEntry } from "astro:content";

const hydrationReads = [
	{ name: "Portable Text fields", table: "_emdash_fields", column: "type", editMode: true },
	{ name: "bylines", table: "_emdash_bylines", column: "bio", editMode: false },
	{ name: "terms", table: "taxonomies", column: "label", editMode: false },
] as const;

describeEachDialect("query hydration errors", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		const post = await new ContentRepository(ctx.db).create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			locale: "en",
		});
		const entry = {
			id: post.slug,
			data: { id: post.id, title: "Hello", status: "published", locale: "en" },
		};
		vi.mocked(getLiveEntry).mockResolvedValue({ entry, cacheHint: {} } as never);
		vi.mocked(getLiveCollection).mockResolvedValue({ entries: [entry], cacheHint: {} } as never);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
		vi.mocked(getLiveEntry).mockReset();
		vi.mocked(getLiveCollection).mockReset();
	});

	for (const mode of ["entry", "collection"] as const) {
		function read(editMode: boolean) {
			return runWithContext({ editMode, db: ctx.db }, () =>
				mode === "entry"
					? getEmDashEntry("post", "hello", { locale: "en" })
					: getEmDashCollection("post", { locale: "en" }),
			);
		}

		for (const { name, table, column, editMode } of hydrationReads) {
			it(`${mode}: rejects instead of returning incomplete data when ${name} cannot be read`, async () => {
				// A real missing-column error exercises the failure path without being
				// mistaken for the supported pre-migration missing-table fallback.
				await ctx.db.schema.alterTable(table).dropColumn(column).execute();

				await expect(read(editMode)).rejects.toThrow(/no such column|column .* does not exist/i);
			});

			it(`${mode}: still renders before the ${name} table exists`, async () => {
				const drop = ctx.db.schema.dropTable(table);
				await (dialect === "postgres" ? drop.cascade() : drop).execute();

				const result = await read(editMode);
				expect(result.error).toBeUndefined();
				if ("entries" in result) {
					expect(result.entries).toHaveLength(1);
					expect(result.entries[0].data.title).toBe("Hello");
				} else {
					expect(result.entry?.data.title).toBe("Hello");
				}
			});
		}
	}
});
