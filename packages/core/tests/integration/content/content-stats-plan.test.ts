/**
 * The dashboard statistics query must be index-only on SQLite/D1. Keep this
 * separate from the dialect-value tests because EXPLAIN QUERY PLAN is SQLite
 * specific.
 */

import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { runMigrations } from "../../../src/database/migrations/runner.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database as DatabaseSchema } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";

interface CapturedQuery {
	sql: string;
	parameters: readonly unknown[];
}

let sqlite: Database;
let db: Kysely<DatabaseSchema>;
let repo: ContentRepository;
let captured: CapturedQuery[];

beforeEach(async () => {
	captured = [];
	sqlite = new Database(":memory:");
	db = new Kysely<DatabaseSchema>({
		dialect: new SqliteDialect({ database: sqlite }),
		log(event) {
			if (event.level === "query") {
				captured.push({ sql: event.query.sql, parameters: event.query.parameters });
			}
		},
	});

	await runMigrations(db);
	await new SchemaRegistry(db).createCollection({
		slug: "posts",
		label: "Posts",
		labelSingular: "Post",
	});
	repo = new ContentRepository(db);
});

afterEach(async () => {
	await db.destroy();
});

function bindable(value: unknown): unknown {
	if (typeof value === "boolean") return value ? 1 : 0;
	if (value instanceof Date) return value.toISOString();
	return value === undefined ? null : value;
}

it("uses covering indexes for every ec_posts access without a temp b-tree", async () => {
	captured = [];
	await repo.getStats("posts", new Date("2025-01-15T12:00:00.000Z"));

	const queries = captured.filter((query) => query.sql.includes("ec_posts"));
	expect(queries, "getStats should emit a query against ec_posts").not.toHaveLength(0);

	const plan = queries.flatMap((query) =>
		(
			sqlite.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.parameters.map(bindable)) as {
				detail: string;
			}[]
		).map((row) => row.detail),
	);
	const accesses = plan.filter((detail) => detail.includes("ec_posts"));

	expect(accesses).not.toHaveLength(0);
	for (const access of accesses) {
		expect(access).toMatch(/USING COVERING INDEX/);
	}
	expect(plan.join("\n")).not.toMatch(/TEMP B-TREE/i);
});
