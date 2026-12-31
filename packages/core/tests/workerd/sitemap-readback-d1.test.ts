import { env } from "cloudflare:test";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { handleSitemapData } from "../../src/api/handlers/seo.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

const COLLECTION = "posts";
const ROW_COUNT = 30_000;
const PAGE_SIZE = 2_000;
const LAST_ID = `post-${String(ROW_COUNT).padStart(5, "0")}`;
const FIRST_ID = "post-00001";

interface CapturedQuery {
	sql: string;
	parameters: readonly unknown[];
}

let db: Kysely<Database>;
let captured: CapturedQuery[];

beforeAll(async () => {
	captured = [];
	db = new Kysely<Database>({
		dialect: new RawBindingD1Dialect({ database: env.DB }),
		log(event) {
			if (event.level === "query") {
				captured.push({ sql: event.query.sql, parameters: event.query.parameters });
			}
		},
	});
	await resetD1Schema(db);
	await runMigrations(db);

	const registry = new SchemaRegistry(db);
	await registry.createCollection({
		slug: COLLECTION,
		label: "Posts",
		labelSingular: "Post",
		hasSeo: true,
	});

	await sql`
		WITH RECURSIVE numbers(n) AS (
			SELECT 1
			UNION ALL
			SELECT n + 1 FROM numbers WHERE n < ${ROW_COUNT}
		)
		INSERT INTO ec_posts
			(id, slug, status, updated_at, published_at, locale, translation_group)
		SELECT
			'post-' || printf('%05d', n),
			'post-' || printf('%05d', n),
			'published',
			'2024-01-01T00:00:00.000Z',
			'2024-01-01T00:00:00.000Z',
			CASE WHEN n = ${ROW_COUNT} THEN 'fr' ELSE 'en' END,
			CASE WHEN n = 1 OR n = ${ROW_COUNT} THEN 'shared-group' ELSE 'group-' || n END
		FROM numbers
	`.execute(db);
});

afterAll(async () => {
	await db.destroy();
});

beforeEach(async () => {
	captured = [];
});

describe.each([false, true])("sitemap sibling read-back (ANALYZE: %s)", (analyze) => {
	beforeEach(async () => {
		if (analyze) await env.DB.prepare("ANALYZE").run();
	});

	it.each([1, 15])("keeps read-back bounded on page %i", async (page) => {
		const withoutTranslations = await runSitemap(page, false);
		const withoutQuery = contentQuerySince(0);
		const withoutRowsRead = await replay(withoutQuery);
		const afterWithout = captured.length;

		const withTranslations = await runSitemap(page, true);
		const withQuery = contentQuerySince(afterWithout);
		const withRowsRead = await replay(withQuery);

		expect(withTranslations.entries).toHaveLength(PAGE_SIZE);
		expect(withTranslations.entries.map((entry) => entry.id)).toEqual(
			withoutTranslations.entries.map((entry) => entry.id),
		);
		expect(withoutTranslations.translations).toEqual([]);
		expect(withTranslations.translations.map((entry) => entry.id)).toEqual([
			page === 1 ? LAST_ID : FIRST_ID,
		]);

		expect(afterWithout).toBe(2);
		expect(captured).toHaveLength(4);
		// Subtract the shared page-selection cost to isolate sibling read-back.
		expect(withRowsRead).toBeGreaterThan(withoutRowsRead);
		expect(withRowsRead - withoutRowsRead).toBeLessThan(PAGE_SIZE * 8);
	});
});

async function runSitemap(page: number, includeTranslations: boolean) {
	const result = await handleSitemapData(db, COLLECTION, {
		page,
		pageSize: PAGE_SIZE,
		includeTranslations,
	});
	if (!result.success) throw new Error(result.error.message);
	const collection = result.data.collections[0];
	if (!collection) throw new Error("sitemap collection was missing");
	return collection;
}

function contentQuerySince(start: number): CapturedQuery {
	const queries = captured.slice(start).filter((query) => query.sql.includes("WITH page"));
	expect(queries).toHaveLength(1);
	return queries[0]!;
}

function bindable(parameter: unknown): unknown {
	if (typeof parameter === "boolean") return parameter ? 1 : 0;
	if (parameter instanceof Date) return parameter.toISOString();
	return parameter === undefined ? null : parameter;
}

async function replay(query: CapturedQuery): Promise<number> {
	const result = await env.DB.prepare(query.sql)
		.bind(...query.parameters.map(bindable))
		.all();
	expect(result.meta.rows_read).toEqual(expect.any(Number));
	return result.meta.rows_read!;
}
