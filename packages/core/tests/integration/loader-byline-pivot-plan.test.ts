/**
 * Query-plan shape of the byline-driven collection listing.
 *
 * A byline-only filter must seek the byline pivot rather than walk the
 * collection table and probe an EXISTS for every content row. These checks use
 * the real loader query and SQLite's stats-blind planner, which matches D1's
 * plan shape.
 */

import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { runMigrations } from "../../src/database/migrations/runner.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import type { Database as DatabaseSchema } from "../../src/database/types.js";
import { emdashLoader } from "../../src/loader.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";

interface CapturedQuery {
	sql: string;
	parameters: readonly unknown[];
}

let sqlite: Database;
let db: Kysely<DatabaseSchema>;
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

	// No ANALYZE: D1 does not maintain sqlite_stat1, so this exercises the
	// planner decision that matters in production.
	await runMigrations(db);
	const registry = new SchemaRegistry(db);
	await registry.createCollection({ slug: "post", label: "Posts", labelSingular: "Post" });

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- schema vs Database type
	const content = new ContentRepository(db as any);
	const post = await content.create({
		type: "post",
		slug: "credited-post",
		data: {},
		status: "published",
		locale: "en",
	});
	await db
		.insertInto("_emdash_content_bylines" as never)
		.values({
			id: "credit-1",
			collection_slug: "post",
			content_id: post.id,
			byline_id: "writer",
			sort_order: 0,
		} as never)
		.execute();
});

afterEach(async () => {
	await db.destroy();
});

function bindable(value: unknown): unknown {
	if (typeof value === "boolean") return value ? 1 : 0;
	if (value instanceof Date) return value.toISOString();
	if (value === undefined) return null;
	return value;
}

async function load(options: {
	locale?: string;
	orderBy: Record<string, string>;
	bylineGroups?: string[];
}) {
	const { bylineGroups = ["writer"], ...filter } = options;
	captured = [];
	const result = await runWithContext({ editMode: false, db }, () =>
		emdashLoader().loadCollection!({
			filter: {
				type: "post",
				where: { byline: bylineGroups },
				status: "published",
				limit: 13,
				...filter,
			} as never,
		}),
	);
	if (result.error) throw result.error;
	expect(result.entries).toHaveLength(1);

	const query = captured.findLast(
		(candidate) =>
			candidate.sql.includes("ec_post") && candidate.sql.includes("_emdash_content_bylines"),
	);
	expect(query, "expected a byline-filtered collection query").toBeDefined();
	const plan = sqlite
		.prepare(`EXPLAIN QUERY PLAN ${query!.sql}`)
		.all(...query!.parameters.map(bindable)) as { detail: string }[];
	return plan.map((row) => row.detail).join("\n");
}

function candidatePlan(plan: string, name: "indexed" | "unstamped"): string {
	const start = plan.indexOf(`CO-ROUTINE ${name}\n`);
	expect(start, `expected a separate ${name} candidate plan`).toBeGreaterThanOrEqual(0);
	const end = plan.indexOf(`\nSCAN ${name}`, start);
	expect(end, `expected to find the ${name} output scan`).toBeGreaterThan(start);
	return plan.slice(start, end);
}

it("seeks the byline pivot with the locale-aware published_at index", async () => {
	const plan = await load({ locale: "en", orderBy: { published_at: "desc" } });
	const indexed = candidatePlan(plan, "indexed");

	expect(indexed).toContain("SEARCH cb USING COVERING INDEX idx_content_bylines_loc_pub");
	expect(indexed).toMatch(/SEARCH r USING INDEX .*\(id=\?\)/);
	expect(indexed).not.toContain("SCAN r");
	expect(indexed).not.toContain("USE TEMP B-TREE FOR ORDER BY");
});

it("uses the non-locale created_at index when locale is omitted", async () => {
	const plan = await load({ orderBy: { created_at: "asc" } });
	const indexed = candidatePlan(plan, "indexed");

	expect(indexed).toContain("SEARCH cb USING COVERING INDEX idx_content_bylines_crt");
	expect(indexed).toMatch(/SEARCH r USING INDEX .*\(id=\?\)/);
	expect(indexed).not.toContain("SCAN r");
	expect(indexed).not.toContain("USE TEMP B-TREE FOR ORDER BY");
});

it.each([
	{ name: "one group", groups: ["writer"] },
	{ name: "multiple groups", groups: ["writer", "another"] },
	{
		name: "JSON-bound groups",
		groups: ["writer", ...Array.from({ length: 49 }, (_, i) => `missing-${i}`)],
	},
])("seeks both candidate sets by byline for $name", async ({ groups }) => {
	const plan = await load({
		locale: "en",
		orderBy: { published_at: "desc" },
		bylineGroups: groups,
	});
	for (const name of ["indexed", "unstamped"] as const) {
		const candidate = candidatePlan(plan, name);
		expect(candidate).toMatch(
			/SEARCH cb USING .*INDEX idx_content_bylines_.*\(byline_id=\? AND collection_slug=\? AND content_deleted_at=\? AND content_status=\?(?: AND content_locale=\?)?\)/,
		);
		expect(candidate).not.toContain("SCAN cb");
		expect(candidate).not.toContain("SCAN r");
		expect(candidate).toMatch(/SEARCH r USING INDEX .*\(id=\?\)/);
	}
});
