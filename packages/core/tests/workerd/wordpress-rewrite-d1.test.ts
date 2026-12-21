import { env } from "cloudflare:test";
import { Kysely, sql } from "kysely";
import { expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { rewriteUrls } from "../../src/astro/routes/api/import/wordpress/rewrite-urls.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { SchemaRegistry } from "../../src/schema/registry.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

it("counts only committed WordPress rewrites when an editor saves during a D1 batch", async () => {
	const db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
	try {
		await runMigrations(db);
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "posts", label: "Posts" });
		await registry.createField("posts", { slug: "excerpt", label: "Excerpt", type: "text" });
		const source = "https://wordpress.example/photo.jpg";
		await sql`INSERT INTO ec_posts (id,slug,excerpt) VALUES ('a','a',${source}), ('b','b',${source})`.execute(
			db,
		);
		const result = await rewriteUrls(db, { [source]: "/photo.jpg" }, {}, async () => {
			await sql`UPDATE ec_posts SET excerpt='editor text',version=version+1 WHERE id='b'`.execute(
				db,
			);
			return true;
		});
		expect(result).toEqual({
			updated: 1,
			urlsRewritten: 1,
			byCollection: { posts: 1 },
			errors: [],
		});
		const { rows } = await sql`SELECT excerpt FROM ec_posts ORDER BY id`.execute(db);
		expect(rows).toEqual([{ excerpt: "/photo.jpg" }, { excerpt: "editor text" }]);
	} finally {
		await db.destroy();
	}
});
