import { env } from "cloudflare:test";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import {
	down as removeRedirectIndex,
	up as addRedirectIndex,
} from "../../src/database/migrations/102_redirects_source_enabled.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { RedirectRepository } from "../../src/database/repositories/redirect.js";
import type { Database } from "../../src/database/types.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

interface CapturedQuery {
	sql: string;
	parameters: readonly unknown[];
}

let db: Kysely<Database>;
let captured: CapturedQuery[];

beforeEach(async () => {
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

	const redirects = Array.from({ length: 120 }, (_, index) => ({
		id: `unrelated-${index}`,
		source: `/unrelated-${index}`,
		destination: `/destination-${index}`,
		type: 301,
		is_pattern: 0,
		enabled: 1,
		hits: 0,
		auto: 0,
	}));
	for (let offset = 0; offset < redirects.length; offset += 10) {
		await db
			.insertInto("_emdash_redirects")
			.values(redirects.slice(offset, offset + 10))
			.execute();
	}
	await db
		.insertInto("_emdash_redirects")
		.values({
			id: "exact-hit",
			source: "/exact-hit",
			destination: "/destination",
			type: 302,
			is_pattern: 0,
			enabled: 1,
			hits: 0,
			auto: 0,
		})
		.execute();
});

afterEach(async () => {
	await db.destroy();
});

describe("redirect exact-match index on D1", () => {
	it("uses source and enabled without ANALYZE, and avoids the enabled-only scan", async () => {
		const stats = await env.DB.prepare(
			"SELECT name FROM sqlite_master WHERE name = 'sqlite_stat1'",
		).all();
		expect(stats.results).toHaveLength(0);

		const repo = new RedirectRepository(db);
		for (const [path, expectedId] of [
			["/not-found", null],
			["/exact-hit", "exact-hit"],
		] as const) {
			captured = [];
			const result = await repo.findExactMatch(path);
			expect(result?.id ?? null).toBe(expectedId);

			const query = capturedQuery();
			const after = await execute(query);
			expect(after.results.map((row) => row.id)).toEqual(expectedId ? [expectedId] : []);
			expect(after.meta.rows_read).toEqual(expect.any(Number));

			const plan = await explain(query);
			expect(plan).toContain(
				"SEARCH _emdash_redirects USING INDEX idx_redirects_source_enabled (source=? AND enabled=?)",
			);
			expect(plan).not.toContain("idx_redirects_enabled");

			await removeRedirectIndex(db);
			const before = await execute(query);
			expect(before.meta.rows_read).toEqual(expect.any(Number));
			expect(after.meta.rows_read!).toBeLessThan(before.meta.rows_read!);
			await addRedirectIndex(db);
		}
	});
});

function capturedQuery(): CapturedQuery {
	const queries = captured.filter(
		(query) =>
			query.sql.includes('from "_emdash_redirects"') &&
			query.sql.includes('"source"') &&
			query.sql.includes('"enabled"') &&
			query.sql.includes('"is_pattern"'),
	);
	expect(queries).toHaveLength(1);
	return queries[0]!;
}

function bindable(parameter: unknown): unknown {
	if (typeof parameter === "boolean") return parameter ? 1 : 0;
	if (parameter instanceof Date) return parameter.toISOString();
	return parameter === undefined ? null : parameter;
}

async function execute(query: CapturedQuery) {
	return env.DB.prepare(query.sql)
		.bind(...query.parameters.map(bindable))
		.all<{ id: string }>();
}

async function explain(query: CapturedQuery): Promise<string> {
	const result = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
		.bind(...query.parameters.map(bindable))
		.all<{ detail: string }>();
	return result.results.map((row) => row.detail).join("\n");
}
