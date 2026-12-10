import { env } from "cloudflare:test";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import * as migration102 from "../../src/database/migrations/102_content_byline_metadata.js";
import { createMigrator } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { buildBylinePivotQuery } from "../../src/loader.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

const COLLECTION = "byline_pivot_d1";
const TABLE = `ec_${COLLECTION}`;
const SPARSE = "byline-sparse";
const DENSE = "byline-dense";
const DEAD = "byline-dead";

let db: Kysely<Database>;

beforeAll(async () => {
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
	await resetD1Schema(db);
	const { error } = await createMigrator(db).migrateTo("101_verify_setup_owner_email");
	if (error) throw error;
	await new SchemaRegistry(db).createCollection({ slug: COLLECTION, label: "Byline pivot D1" });

	await sql`
		WITH RECURSIVE numbers(n) AS (
			SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 7753
		)
		INSERT INTO ${sql.ref(TABLE)}
			(id, slug, status, created_at, updated_at, published_at, deleted_at, locale, translation_group)
		SELECT
			printf('post-%04d', n), printf('post-%04d', n),
			CASE WHEN n BETWEEN 1001 AND 1066 THEN 'draft' ELSE 'published' END,
			printf('2024-01-%02dT00:00:00Z', ((n - 1) % 28) + 1),
			printf('2024-01-%02dT00:00:00Z', ((n - 1) % 28) + 1),
			printf('2024-01-%02dT00:00:00Z', ((n - 1) % 28) + 1),
			CASE WHEN n >= 1133 THEN '2024-02-01T00:00:00Z' ELSE NULL END,
			CASE WHEN n BETWEEN 1067 AND 1132 THEN 'fr' ELSE 'en' END,
			printf('group-%04d', n)
		FROM numbers
	`.execute(db);
	await sql`
		INSERT INTO _emdash_content_bylines
			(id, collection_slug, content_id, byline_id, sort_order)
		SELECT id, ${COLLECTION}, id,
			CASE WHEN id <= 'post-1000' THEN ${DENSE} ELSE ${DEAD} END, 0
		FROM ${sql.ref(TABLE)}
	`.execute(db);
	await sql`
		INSERT INTO _emdash_content_bylines
			(id, collection_slug, content_id, byline_id, sort_order)
		VALUES ('credit-sparse', ${COLLECTION}, 'post-0001', ${SPARSE}, 0)
	`.execute(db);
	await migration102.up(db);
	await migration102.up(db);
});

afterAll(async () => {
	await db.destroy();
});

async function queryRows(
	byline: string | string[],
	fetchLimit: number,
	orderBy?: Record<string, "asc" | "desc">,
) {
	const query = buildBylinePivotQuery({
		db,
		collection: COLLECTION,
		tableName: TABLE,
		bylineGroups: Array.isArray(byline) ? byline : [byline],
		status: "published",
		locale: "en",
		orderBy,
		cursor: undefined,
		fetchLimit,
		offset: undefined,
	});
	const compiled = query.compile(db);
	return env.DB.prepare(compiled.sql)
		.bind(...compiled.parameters)
		.all();
}

function rowsRead(result: D1Result<unknown>): number {
	return result.meta.rows_read;
}

describe("byline pivot query on D1", () => {
	it("bounds a sparse byline to the pivot rather than walking the collection", async () => {
		const result = await queryRows(SPARSE, 14, { published_at: "desc" });

		expect(result.results).toHaveLength(1);
		expect(rowsRead(result)).toBeLessThan(100);
	});

	it("keeps dense byline reads bounded for both page sizes", async () => {
		const page14 = await queryRows(DENSE, 14, { published_at: "desc" });
		const page28 = await queryRows(DENSE, 28, { published_at: "desc" });

		expect(page14.results).toHaveLength(14);
		expect(page28.results).toHaveLength(28);
		expect(rowsRead(page14)).toBeLessThan(100);
		expect(rowsRead(page28)).toBeLessThan(200);
	});

	it("does not return all-nonlive credits and uses the created_at asc shape", async () => {
		const result = await queryRows(DEAD, 14, { created_at: "asc" });

		expect(result.results).toHaveLength(0);
		expect(rowsRead(result)).toBeLessThan(100);
	});

	it("loads fifty distinct requested bylines within D1 bind and row-read budgets", async () => {
		try {
			await db
				.insertInto("_emdash_content_bylines")
				.values([
					{
						id: "many-1",
						collection_slug: COLLECTION,
						content_id: "post-0003",
						byline_id: "many",
						sort_order: 0,
						role_label: null,
					},
					{
						id: "many-2",
						collection_slug: COLLECTION,
						content_id: "post-0004",
						byline_id: "many",
						sort_order: 0,
						role_label: null,
					},
					{
						id: "many-overlap",
						collection_slug: COLLECTION,
						content_id: "post-0003",
						byline_id: "many-overlap",
						sort_order: 1,
						role_label: null,
					},
					{
						id: "many-unstamped",
						collection_slug: COLLECTION,
						content_id: "post-0005",
						byline_id: "many-unstamped",
						sort_order: 0,
						role_label: null,
					},
				])
				.execute();
			await db
				.updateTable("_emdash_content_bylines")
				.set({ content_status: null })
				.where("id", "=", "many-unstamped")
				.execute();
			const groups = [
				"many",
				"many-overlap",
				"many-unstamped",
				...Array.from({ length: 47 }, (_, i) => `missing-${i}`),
			];
			for (const orderBy of [undefined, { published_at: "asc" }, { updated_at: "desc" }] as const) {
				const result = await queryRows(groups, 10, orderBy);
				expect(rowsRead(result)).toBeLessThan(500);
				expect(result.results.map((row) => row.id).toSorted()).toEqual([
					"post-0003",
					"post-0004",
					"post-0005",
				]);
			}
		} finally {
			await db
				.deleteFrom("_emdash_content_bylines")
				.where("id", "in", ["many-1", "many-2", "many-overlap", "many-unstamped"])
				.execute();
		}
	});

	it("keeps other collections writable after the old raw-drop cleanup path", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "legacy_drop", label: "Legacy drop" });
		await sql`
			INSERT INTO ec_legacy_drop
				(id, slug, status, created_at, updated_at, published_at, deleted_at, locale, translation_group)
			VALUES ('legacy-entry', 'legacy-entry', 'published', '2024-01-01T00:00:00Z',
				'2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z', NULL, 'en', 'legacy-entry')
		`.execute(db);
		await sql`
			INSERT INTO _emdash_content_bylines
				(id, collection_slug, content_id, byline_id, sort_order)
			VALUES ('legacy-credit', 'legacy_drop', 'legacy-entry', 'legacy-byline', 0)
		`.execute(db);

		await sql`DROP TABLE ec_legacy_drop`.execute(db);
		await db
			.deleteFrom("_emdash_content_bylines")
			.where("collection_slug", "=", "legacy_drop")
			.execute();
		await db.deleteFrom("_emdash_collections").where("slug", "=", "legacy_drop").execute();

		await registry.createCollection({ slug: "survivor", label: "Survivor" });
		await registry.createField("survivor", { slug: "headline", label: "Headline", type: "text" });
		await sql`
			INSERT INTO ec_survivor
				(id, slug, status, created_at, updated_at, published_at, deleted_at, locale, translation_group, headline)
			VALUES ('survivor-entry', 'survivor-entry', 'published', '2024-01-01T00:00:00Z',
				'2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z', NULL, 'en', 'survivor-entry', 'Survivor')
		`.execute(db);
		await sql`
			INSERT INTO _emdash_content_bylines
				(id, collection_slug, content_id, byline_id, sort_order)
			VALUES ('survivor-credit', 'survivor', 'survivor-entry', 'survivor-byline', 0)
		`.execute(db);
		const credit = await db
			.selectFrom("_emdash_content_bylines")
			.select("content_status")
			.where("id", "=", "survivor-credit")
			.executeTakeFirstOrThrow();
		expect(credit.content_status).toBe("published");
	});

	it("keeps other collections writable after a lost DROP TABLE response", async () => {
		await new SchemaRegistry(db).createCollection({ slug: "dropme", label: "Drop me" });
		const executor = db.getExecutor();
		let dropId: object | undefined;
		const interrupted = db.withPlugin({
			transformQuery(args) {
				if (
					executor
						.compileQuery(args.node, args.queryId)
						.sql.includes('DROP TABLE IF EXISTS "ec_dropme"')
				) {
					dropId = args.queryId;
				}
				return args.node;
			},
			async transformResult(args) {
				if (args.queryId === dropId) throw new Error("lost drop response");
				return args.result;
			},
		});
		await expect(
			new SchemaRegistry(interrupted).deleteCollection("dropme", { force: true }),
		).rejects.toThrow("lost drop response");
		await sql`
			INSERT INTO _emdash_content_bylines
				(id, collection_slug, content_id, byline_id, sort_order)
			VALUES ('after-interrupted-drop', ${COLLECTION}, 'post-0002', 'another-byline', 0)
		`.execute(db);
		const credit = await db
			.selectFrom("_emdash_content_bylines")
			.select("content_status")
			.where("id", "=", "after-interrupted-drop")
			.executeTakeFirstOrThrow();
		expect(credit.content_status).toBe("published");
	});
});
