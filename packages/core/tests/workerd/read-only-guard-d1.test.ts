import { env } from "cloudflare:test";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { listTableColumns, listTablesLike } from "../../src/database/dialect-helpers.js";
import { createMigrator, runMigrations } from "../../src/database/migrations/runner.js";
import { isReadOnlyGuardError, readOnlyGuardKind } from "../../src/database/read-only-guard.js";
import type { Database } from "../../src/database/types.js";
import { READ_ONLY_BYPASS_OPTION, READ_ONLY_OPTION } from "../../src/read-only.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { readSiteWriteFence } from "../../src/transfer/fence.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

const SQLITE_TRIGGER_EVENT = /\bBEFORE\s+(INSERT|UPDATE|DELETE)(?:\s+OF\s+([\s\S]+?))?\s+ON\s/i;

let db: Kysely<Database>;

beforeAll(() => {
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
});

beforeEach(async () => {
	await resetD1Schema(db);
	await runMigrations(db);
	await new SchemaRegistry(db).createCollection({ slug: "posts", label: "Posts" });
	await sql`INSERT INTO ec_posts (id, slug) VALUES ('post-1', 'one')`.execute(db);
});

afterAll(async () => {
	await db.destroy();
});

async function freeze(): Promise<void> {
	await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, '{}')`.execute(db);
}

async function refusal(write: Promise<unknown>): Promise<unknown> {
	return write.then(
		() => null,
		(error: unknown) => error,
	);
}

describe("read-only guard triggers on D1", () => {
	it("guards exactly the guarded tables", async () => {
		const tables = await listTablesLike(db, "%");
		const rows = await sql<{ table_name: string; name: string; definition: string }>`
			SELECT tbl_name AS table_name, name, sql AS definition
			FROM sqlite_master
			WHERE type = 'trigger' AND substr(name, 1, 17) = 'emdash_read_only_'
		`.execute(db);
		const actual: Record<string, Record<string, string>> = {};
		for (const row of rows.rows) {
			const match = SQLITE_TRIGGER_EVENT.exec(row.definition);
			const columns = match?.[2]
				?.split(",")
				.map((column) => column.trim().replaceAll('"', ""))
				.toSorted();
			actual[row.table_name] = {
				...actual[row.table_name],
				[row.name]: `${match?.[1]?.toLowerCase()}${columns ? ` of ${columns.join(",")}` : ""}`,
			};
		}

		const expected: Record<string, Record<string, string>> = {};
		for (const table of tables) {
			const kind = readOnlyGuardKind(table);
			if (!kind) continue;
			const updateOf =
				kind === "redirects"
					? ` of ${(await listTableColumns(db, table))
							.map((column) => column.name)
							.filter((column) => column !== "hits" && column !== "last_hit_at")
							.toSorted()
							.join(",")}`
					: "";
			expected[table] = {
				[`emdash_read_only_${table}_insert`]: "insert",
				[`emdash_read_only_${table}_update`]: `update${updateOf}`,
				[`emdash_read_only_${table}_delete`]: "delete",
			};
		}

		expect(actual).toEqual(expected);
		expect(actual).toHaveProperty(["ec_posts"]);
		expect(actual).toHaveProperty(["options"]);
	});

	it("refuses a write with an error the matcher recognises", async () => {
		await freeze();

		const error = await refusal(sql`UPDATE ec_posts SET slug = 'two'`.execute(db));

		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toBe(
			"D1_ERROR: EMDASH_SITE_READ_ONLY: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)",
		);
		expect(isReadOnlyGuardError(error)).toBe(true);
	});

	it("reports read-only mode from the site write fence", async () => {
		await sql`
			INSERT INTO options (name, value)
			VALUES (${READ_ONLY_OPTION}, ${JSON.stringify({ message: "Backing up", enabledAt: "2026-12-17T10:00:00.000Z" })})
		`.execute(db);

		const status = await readSiteWriteFence(db);

		expect(status.error).toEqual({
			code: "SITE_READ_ONLY",
			message: "This site is read-only",
			status: 503,
			readOnly: { message: "Backing up", enabledAt: "2026-12-17T10:00:00.000Z" },
		});
	});

	it("lets the migration runner write guarded tables while frozen", async () => {
		await freeze();
		const registered = await createMigrator(db).getMigrations();

		const { applied } = await runMigrations(db, {
			migrations: {
				...Object.fromEntries(registered.map((info) => [info.name, info.migration])),
				"999_update_posts": {
					async up(migrationDb) {
						await sql`UPDATE ec_posts SET slug = 'migrated'`.execute(migrationDb);
					},
				},
			},
		});

		expect(applied).toEqual(["999_update_posts"]);
		const posts = await sql<{ slug: string }>`SELECT slug FROM ec_posts`.execute(db);
		expect(posts.rows).toEqual([{ slug: "migrated" }]);
		const bypass = await sql`SELECT 1 FROM options WHERE name = ${READ_ONLY_BYPASS_OPTION}`.execute(
			db,
		);
		expect(bypass.rows).toEqual([]);
		expect(isReadOnlyGuardError(await refusal(sql`DELETE FROM ec_posts`.execute(db)))).toBe(true);
	});
});
