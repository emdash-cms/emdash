import { env } from "cloudflare:test";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { down, up } from "../../src/database/migrations/102_comments_content_order_index.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { CommentRepository } from "../../src/database/repositories/comment.js";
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
			if (event.level === "query")
				captured.push({ sql: event.query.sql, parameters: event.query.parameters });
		},
	});
	await resetD1Schema(db);
	await runMigrations(db);

	const rows = Array.from({ length: 1125 }, (_, index) =>
		commentRow(`unrelated-${index}`, "other-post", index),
	);
	rows.push(
		commentRow("other-collection-target", "target-post", 1999, "approved", "page"),
		commentRow("target-1", "target-post", 2000),
		commentRow("target-2", "target-post", 2000),
		commentRow("target-3", "target-post", 2001),
		commentRow("pending-target", "target-post", 2002, "pending"),
	);
	for (let offset = 0; offset < rows.length; offset += 5) {
		await db
			.insertInto("_emdash_comments")
			.values(rows.slice(offset, offset + 5))
			.execute();
	}
});

afterEach(async () => {
	await db.destroy();
});

describe.each([false, true])("comments content order index (ANALYZE: %s)", (analyze) => {
	beforeEach(async () => {
		if (analyze) await env.DB.prepare("ANALYZE").run();
	});

	it("bounds empty and small content reads and preserves ordered filtered pagination", async () => {
		const repository = new CommentRepository(db);
		const empty = await repository.findByContent("post", "missing-post", {
			status: "approved",
			limit: 10,
		});
		expect(empty.items).toEqual([]);
		const emptyQuery = capturedQuery();

		const first = await repository.findByContent("post", "target-post", {
			status: "approved",
			limit: 2,
		});
		expect(first.items.map((comment) => comment.id)).toEqual(["target-1", "target-2"]);
		expect(first.nextCursor).toBeDefined();
		const targetQuery = capturedQuery();

		const second = await repository.findByContent("post", "target-post", {
			status: "approved",
			limit: 2,
			cursor: first.nextCursor,
		});
		expect(second.items.map((comment) => comment.id)).toEqual(["target-3"]);
		const cursorQuery = capturedQuery();

		await down(db);
		const emptyBefore = await execute(emptyQuery);
		const targetBefore = await execute(targetQuery);
		await up(db);
		if (analyze) await env.DB.prepare("ANALYZE").run();
		const emptyAfter = await execute(emptyQuery);
		const targetAfter = await execute(targetQuery);

		expect(emptyAfter.results).toEqual(emptyBefore.results);
		expect(targetAfter.results).toEqual(targetBefore.results);
		expect(emptyAfter.meta.rows_read).toBeLessThan(20);
		expect(targetAfter.meta.rows_read).toBeLessThan(20);
		if (!analyze) {
			expect(emptyBefore.meta.rows_read).toBeGreaterThan(1000);
			expect(targetBefore.meta.rows_read).toBeGreaterThan(targetAfter.meta.rows_read!);
		}
		for (const query of [emptyQuery, targetQuery, cursorQuery]) {
			const plan = await explain(query);
			expect(plan).toContain(
				"SEARCH _emdash_comments USING INDEX idx_comments_content_order (collection=? AND content_id=? AND status=?",
			);
			expect(plan).not.toContain("TEMP B-TREE");
			expect((await execute(query)).meta.rows_read).toBeLessThan(20);
		}
	});
});

function commentRow(
	id: string,
	contentId: string,
	index: number,
	status = "approved",
	collection = "post",
) {
	const timestamp = `2024-01-01T00:00:${String(index % 60).padStart(2, "0")}.000Z`;
	return {
		id,
		collection,
		content_id: contentId,
		parent_id: null,
		author_name: id,
		author_email: `${id}@example.com`,
		author_user_id: null,
		body: id,
		status,
		ip_hash: null,
		user_agent: null,
		moderation_metadata: null,
		created_at: timestamp,
		updated_at: timestamp,
	};
}

function bindable(parameter: unknown): unknown {
	if (typeof parameter === "boolean") return parameter ? 1 : 0;
	return parameter === undefined ? null : parameter;
}

function capturedQuery(): CapturedQuery {
	const queries = captured.filter(
		(query) =>
			query.sql.includes('from "_emdash_comments"') && query.sql.includes('order by "created_at"'),
	);
	expect(queries).toHaveLength(1);
	captured = [];
	return queries[0]!;
}

async function execute(query: CapturedQuery) {
	return env.DB.prepare(query.sql)
		.bind(...query.parameters.map(bindable))
		.all();
}

async function explain(query: CapturedQuery): Promise<string> {
	const result = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
		.bind(...query.parameters.map(bindable))
		.all<{ detail: string }>();
	return result.results.map((row) => row.detail).join("\n");
}
