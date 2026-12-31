import { env } from "cloudflare:workers";
import { Kysely, sql, type CompiledQuery } from "kysely";
import { afterAll, beforeAll, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { emdashLoader, encodeSortCursor } from "../../src/loader.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { resetD1Schema } from "./d1-schema.js";

const queries: CompiledQuery[] = [];
const db = new Kysely<Database>({
	dialect: new RawBindingD1Dialect({ database: env.DB }),
	log(event) {
		if (event.level === "query") queries.push(event.query);
	},
});
const key = (n: number) => String(n).padStart(26, "0");

beforeAll(async () => {
	await resetD1Schema(db);
	await runMigrations(db);
	await new SchemaRegistry(db).createCollection({ slug: "stories", label: "Stories" });
	for (let start = 1; start <= 2000; start += 250) {
		await sql`WITH RECURSIVE seq(i) AS (
			VALUES(CAST(${start} AS INTEGER)) UNION ALL SELECT i+1 FROM seq WHERE i<${start + 249}
		)
		INSERT INTO ec_stories(id, slug, status, locale, translation_group, created_at)
		SELECT printf('%026d',i), 'story-'||i, 'published', CASE WHEN i%2=0 THEN 'en' ELSE 'fr' END,
			printf('%026d',i), datetime(1700000000+i/8,'unixepoch') FROM seq`.execute(db);
	}
	await env.DB.prepare("PRAGMA optimize").run();
});
afterAll(async () => {
	await db.destroy();
});

it.each([
	["default", undefined, 404],
	["desc", "en", 404],
	["asc", "en", 1604],
	["asc", undefined, 1604],
] as const)(
	"seeks into a deep %s page for locale %s across equal creation times",
	async (direction, locale, start) => {
		const date = new Date(1700000000000 + Math.floor(start / 8) * 1000)
			.toISOString()
			.slice(0, 19)
			.replace("T", " ");
		const cursor = encodeSortCursor("created_at", date, key(start));
		const orderBy = direction === "default" ? undefined : { created_at: direction };
		queries.length = 0;
		const result = await runWithContext({ db, editMode: false }, () =>
			emdashLoader().loadCollection({
				collection: "_emdash",
				filter: { type: "stories", orderBy, limit: 20, cursor, locale },
			}),
		);
		if ("error" in result) throw result.error;
		const step = (direction === "asc" ? 1 : -1) * (locale ? 2 : 1);
		expect(result.entries.map((entry) => entry.data.id)).toEqual(
			Array.from({ length: 20 }, (_, i) => key(start + step * (i + 1))),
		);
		expect(result.nextCursor).toBeTruthy();
		expect(queries).toHaveLength(1);
		const [query] = queries;
		if (!query) throw new Error("Missing archive query");
		const { meta } = await env.DB.prepare(query.sql)
			.bind(...query.parameters)
			.all();
		expect(meta.rows_read).toBeLessThan(100);
	},
);
