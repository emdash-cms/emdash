import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { NodeSqliteCompatDatabase as SqliteDatabase } from "#node-sqlite";

import { handleSitemapData } from "../../../src/api/handlers/seo.js";
import { runMigrations } from "../../../src/database/migrations/runner.js";
import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";

let sqlite: SqliteDatabase;
let db: Kysely<Database>;
let queries: { sql: string; parameters: readonly unknown[] }[];

beforeEach(async () => {
	queries = [];
	sqlite = new SqliteDatabase(":memory:");
	db = new Kysely<Database>({
		dialect: new SqliteDialect({ database: sqlite }),
		log(event) {
			if (event.level === "query") queries.push(event.query);
		},
	});
	await runMigrations(db);
	await new SchemaRegistry(db).createCollection({
		slug: "post",
		label: "Posts",
		labelSingular: "Post",
		hasSeo: true,
	});

	const insert = sqlite.prepare(`INSERT INTO ec_post (id, slug, status, locale, translation_group)
		VALUES (?, ?, 'published', ?, ?)`);
	sqlite.exec("BEGIN");
	for (let i = 0; i < 30000; i++) {
		const id = String(i).padStart(5, "0");
		insert.run(
			id,
			`post-${id}`,
			i === 29999 ? "fr" : i === 1 ? "de" : "en",
			i === 29999 || i === 1 ? "group-0" : `group-${i}`,
		);
	}
	sqlite.exec("COMMIT");
	queries = [];
});

afterEach(async () => {
	await db.destroy();
});

it.each([false, true])(
	"seeks off-page siblings instead of scanning the collection (ANALYZE: %s)",
	async (analyze) => {
		if (analyze) sqlite.exec("ANALYZE");
		for (const [page, expectedSiblings] of [
			[1, ["29999"]],
			[15, ["00000", "00001"]],
		] as const) {
			queries = [];
			const result = await handleSitemapData(db, "post", { page, pageSize: 2000 });
			expect(result.success).toBe(true);
			const collection = result.data!.collections[0];
			expect(collection.entries).toHaveLength(2000);
			expect(new Set(collection.entries.map((entry) => entry.id)).size).toBe(2000);
			expect(collection.entries[0].id).toBe(page === 1 ? "00000" : "28000");
			expect(collection.entries.at(-1)!.id).toBe(page === 1 ? "01999" : "29999");
			expect(collection.translations.map((entry) => entry.id)).toEqual(expectedSiblings);

			// Page selection still walks the ordered collection; only the sibling read-back is bounded.
			expect(contentAccess().at(-1)).toMatch(
				/SEARCH c USING INDEX .*\(deleted_at=\? AND translation_group=\?\)/,
			);
		}
	},
);

it("does not read the collection back when off-page translations are disabled", async () => {
	const result = await handleSitemapData(db, "post", { pageSize: 2, includeTranslations: false });
	expect(result.success).toBe(true);
	expect(result.data!.collections[0].entries.map((entry) => entry.id)).toEqual(["00000", "00001"]);
	expect(result.data!.collections[0].translations).toEqual([]);
	expect(contentAccess()).toHaveLength(1);
});

function contentAccess(): string[] {
	const contentQueries = queries.filter((query) => query.sql.includes("WITH page AS"));
	expect(contentQueries).toHaveLength(1);
	const query = contentQueries[0];
	const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.parameters) as {
		detail: string;
	}[];
	return plan.map((row) => row.detail).filter((detail) => /(?:SCAN|SEARCH) c\b/.test(detail));
}
