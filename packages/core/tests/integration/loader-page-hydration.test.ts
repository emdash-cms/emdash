/**
 * Regression coverage for bounded hydration in a sorted single-table page.
 */

import { DatabaseSync } from "node:sqlite";

import { Kysely, SqliteDialect, sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runMigrations } from "../../src/database/migrations/runner.js";
import { BylineRepository } from "../../src/database/repositories/byline.js";
import { TaxonomyRepository } from "../../src/database/repositories/taxonomy.js";
import { decodeCursor } from "../../src/database/repositories/types.js";
import type { Database as DatabaseSchema } from "../../src/database/types.js";
import {
	emdashLoader,
	FOLDED_BYLINES,
	FOLDED_TERMS,
	type CollectionFilter,
	type OrderBySpec,
} from "../../src/loader.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";

const ROWS = 20_000;
const PAGE_SIZE = 24;

interface FoldCounts {
	term: number;
	credit: number;
}

interface CapturedQuery {
	sql: string;
	parameters: readonly unknown[];
}

const counts: FoldCounts = { term: 0, credit: 0 };
let sqlite: DatabaseSync;
let db: Kysely<DatabaseSchema>;
let captured: CapturedQuery[];

beforeEach(async () => {
	captured = [];
	sqlite = new DatabaseSync(":memory:");
	// Count one assignment per post for each hydration invocation; keep json_object built in.
	sqlite.aggregate("json_group_array", {
		start: () => [] as unknown[],
		step: (state, value) => {
			const parsed = JSON.parse(String(value));
			if (parsed.name !== undefined) counts.term++;
			if (parsed.roleLabel !== undefined) counts.credit++;
			state.push(parsed);
			return state;
		},
		result: JSON.stringify,
	});

	db = new Kysely<DatabaseSchema>({
		dialect: new SqliteDialect({
			database: {
				close: () => sqlite.close(),
				prepare(statementSql) {
					const statement = sqlite.prepare(statementSql);
					return {
						reader: statement.columns().length > 0,
						all: (parameters) => statement.all(...parameters),
						run: (parameters) => statement.run(...parameters),
						iterate: (parameters) => statement.iterate(...parameters),
					};
				},
			},
		}),
		log(event) {
			if (event.level === "query") {
				captured.push({ sql: event.query.sql, parameters: event.query.parameters });
			}
		},
	});

	await runMigrations(db);
	const registry = new SchemaRegistry(db);
	await registry.createCollection({ slug: "post", label: "Posts", labelSingular: "Post" });
	await registry.createField("post", { slug: "title", label: "Title", type: "string" });
	await registry.createField("post", { slug: "category", label: "Category", type: "string" });

	await sql`
		WITH RECURSIVE numbers(n) AS (
			SELECT 0
			UNION ALL SELECT n + 1 FROM numbers WHERE n < ${ROWS - 1}
		)
		INSERT INTO ec_post (id, slug, status, title, category, locale, translation_group)
		SELECT
			printf('post-%05d', n),
			printf('post-%05d', n),
			'published',
			printf('Title %05d', ${ROWS - 1} - n),
			'match',
			'en',
			printf('post-%05d', n)
		FROM numbers
	`.execute(db);

	const taxonomies = new TaxonomyRepository(db);
	const term = await taxonomies.create({ name: "tag", slug: "news", label: "News", locale: "en" });
	const bylines = new BylineRepository(db);
	const byline = await bylines.create({ displayName: "Ada Lovelace", slug: "ada" });

	await sql`
		INSERT INTO content_taxonomies (collection, entry_id, taxonomy_id)
		SELECT 'post', translation_group, ${term.translationGroup} FROM ec_post
	`.execute(db);
	await sql`
		INSERT INTO _emdash_content_bylines
			(id, collection_slug, content_id, byline_id, sort_order, role_label, created_at)
		SELECT
			printf('credit-%05d', row_number() OVER (ORDER BY id)),
			'post', id, ${byline.translationGroup}, 0, 'Author', datetime('now')
		FROM ec_post
	`.execute(db);
	await sql`
		UPDATE ec_post SET primary_byline_id = ${byline.translationGroup}
	`.execute(db);
});

afterEach(async () => {
	await db.destroy();
});

type PageCase = {
	name: string;
	orderBy: OrderBySpec;
	limit?: number;
	offset?: number;
	where?: CollectionFilter["where"];
};

function unboundedListQueryPlan(): string {
	const query = captured.find(
		(candidate) =>
			/from "ec_post"/i.test(candidate.sql) && candidate.sql.includes('AS "_emdash_terms"'),
	);
	expect(query, "expected the loader to emit the unbounded hydrated list query").toBeDefined();
	const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${query!.sql}`).all(...query!.parameters) as {
		detail: string;
	}[];
	return rows.map((row) => row.detail).join("\n");
}

const cases: PageCase[] = [
	{ name: "ascending", orderBy: { title: "asc" }, limit: PAGE_SIZE, offset: 0 },
	{ name: "descending", orderBy: { title: "desc" }, limit: PAGE_SIZE, offset: 0 },
	{
		name: "two sort keys",
		orderBy: { category: "asc", title: "desc" },
		limit: PAGE_SIZE,
		offset: 0,
	},
	{ name: "deep offset", orderBy: { title: "asc" }, limit: PAGE_SIZE, offset: 10_000 },
	{ name: "bare offset", orderBy: { title: "asc" }, offset: 10_000 },
	{ name: "unbounded", orderBy: { title: "asc" } },
	{ name: "empty", orderBy: { title: "asc" }, where: { category: "missing" }, limit: PAGE_SIZE },
	{ name: "partial page", orderBy: { title: "asc" }, offset: ROWS - 10, limit: PAGE_SIZE },
	{ name: "past end", orderBy: { title: "asc" }, offset: ROWS + 1, limit: PAGE_SIZE },
];

describe.each(cases)("$name", ({ name, orderBy, limit, offset, where }) => {
	it("hydrates only rows needed by the page", async () => {
		counts.term = 0;
		counts.credit = 0;
		captured = [];
		const result = await runWithContext({ editMode: false, db }, () =>
			emdashLoader().loadCollection!({
				filter: {
					type: "post",
					where: where ?? { category: "match" },
					orderBy,
					...(limit === undefined ? {} : { limit }),
					...(offset === undefined ? {} : { offset }),
				},
			}),
		);

		if ("error" in result) throw result.error;
		const entries = result.entries;
		if (name === "unbounded") {
			const plan = unboundedListQueryPlan();
			expect(plan.match(/(?:SCAN|SEARCH) ec_post/g)).toHaveLength(1);
			expect(plan.match(/USE TEMP B-TREE FOR ORDER BY/g) ?? []).toHaveLength(1);
		}
		const available = where ? 0 : Math.max(0, ROWS - (offset ?? 0));
		const expectedCount = limit === undefined ? available : Math.min(limit + 1, available);
		const expectedEntries = limit === undefined ? available : Math.min(limit, available);
		expect(counts).toEqual({ term: expectedCount, credit: expectedCount });
		expect(entries).toHaveLength(expectedEntries);
		if (limit !== undefined && expectedEntries < available) {
			expect(result.nextCursor).toEqual(expect.any(String));
		} else {
			expect(result.nextCursor).toBeUndefined();
		}

		if (entries.length > 0) {
			const first = entries[0]!;
			expect(first.data[FOLDED_TERMS]).toEqual([expect.objectContaining({ slug: "news" })]);
			expect(first.data[FOLDED_BYLINES]).toEqual([
				expect.objectContaining({ roleLabel: "Author" }),
			]);
		}

		const ascending = orderBy.title === "asc";
		const start = offset ?? 0;
		const expectedIds = Array.from({ length: entries.length }, (_, index) => {
			const rank = start + index;
			const n = ascending ? ROWS - 1 - rank : rank;
			return `post-${String(n).padStart(5, "0")}`;
		});
		expect(entries.map((entry) => entry.id)).toEqual(expectedIds);

		if (name === "ascending") {
			expect(result.nextCursor).toEqual(expect.any(String));
			const cursor = decodeCursor(result.nextCursor!);
			expect(cursor.id).toBe("post-19976");
			expect(cursor.orderValue).toBe(
				JSON.stringify({ version: 1, field: "title", value: "Title 00023" }),
			);

			counts.term = 0;
			counts.credit = 0;
			const nextResult = await runWithContext({ editMode: false, db }, () =>
				emdashLoader().loadCollection!({
					filter: {
						type: "post",
						where: { category: "match" },
						orderBy,
						limit: PAGE_SIZE,
						cursor: result.nextCursor,
					},
				}),
			);

			if ("error" in nextResult) throw nextResult.error;
			expect(counts).toEqual({ term: PAGE_SIZE + 1, credit: PAGE_SIZE + 1 });
			expect(nextResult.entries).toHaveLength(PAGE_SIZE);
			expect(nextResult.entries.map((entry) => entry.id)).toEqual(
				Array.from({ length: PAGE_SIZE }, (_, index) => {
					const n = ROWS - 1 - PAGE_SIZE - index;
					return `post-${String(n).padStart(5, "0")}`;
				}),
			);
		}
	});
});
