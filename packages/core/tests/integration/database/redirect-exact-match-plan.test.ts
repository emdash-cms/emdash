import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { createMigrator, runMigrations } from "../../../src/database/migrations/runner.js";
import { RedirectRepository } from "../../../src/database/repositories/redirect.js";
import type { Database as DatabaseSchema } from "../../../src/database/types.js";

let sqlite: Database;
let db: Kysely<DatabaseSchema>;
let captured: { sql: string; parameters: readonly unknown[] }[];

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
	const { error } = await createMigrator(db).migrateTo("080_content_translation_locale_unique");
	if (error) throw error;
	// Seed before installing write guards; every redirect has a terminal destination.
	sqlite.exec(`
		WITH RECURSIVE numbers(n) AS (
			SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 9200
		)
		INSERT INTO _emdash_redirects (id, source, destination, enabled)
		SELECT 'redirect-' || n, '/redirect-' || n, '/destination', CASE WHEN n <= 9184 THEN 1 ELSE 0 END
		FROM numbers;
	`);
	await runMigrations(db);
	expect(
		sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'sqlite_stat1'").all(),
	).toEqual([]);
});

afterEach(async () => {
	await db.destroy();
});

it("indexes the parameterized exact-match statement with a limit without ANALYZE", () => {
	const plan = sqlite
		.prepare(
			'EXPLAIN QUERY PLAN select * from "_emdash_redirects" where "source" = ? and "enabled" = ? and "is_pattern" = ? limit ?',
		)
		.all("/missing", 1, 0, 1) as { detail: string }[];
	expect(plan.map((row) => row.detail).join("\n")).toContain(
		"SEARCH _emdash_redirects USING INDEX idx_redirects_source_enabled (source=? AND enabled=?)",
	);
});

it("searches by source and enabled without ANALYZE for exact hits and misses", async () => {
	const repo = new RedirectRepository(db);
	for (const path of ["/missing", "/missing/", "/redirect-1"]) {
		captured = [];
		await repo.findExactMatch(path);
		const queries = captured.filter((query) => query.sql.includes('from "_emdash_redirects"'));
		expect(queries).toHaveLength(1);
		const query = queries[0]!;
		const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.parameters) as {
			detail: string;
		}[];
		expect(plan.map((row) => row.detail).join("\n")).toContain(
			"SEARCH _emdash_redirects USING INDEX idx_redirects_source_enabled (source=? AND enabled=?)",
		);
	}
});
