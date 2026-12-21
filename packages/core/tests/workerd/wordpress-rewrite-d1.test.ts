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

it.each([false, true])(
	"counts committed D1 rewrites and reports concurrent saves (scoped=%s)",
	async (scoped) => {
		const db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
		try {
			await runMigrations(db);
			const collection = scoped ? "scoped_posts" : "posts";
			const table = `ec_${collection}`;
			const registry = new SchemaRegistry(db);
			await registry.createCollection({ slug: collection, label: "Posts" });
			await registry.createField(collection, { slug: "excerpt", label: "Excerpt", type: "text" });
			const source = "https://wordpress.example/photo.jpg";
			await sql`INSERT INTO ${sql.ref(table)} (id,slug,excerpt) VALUES ('a','a',${source}), ('b','b',${source})`.execute(
				db,
			);
			const importedEntries = scoped
				? new Map([
						[`${collection}:a`, 1],
						[`${collection}:b`, 1],
					])
				: undefined;
			const result = await rewriteUrls(
				db,
				{ [source]: "/photo.jpg" },
				{ collections: [collection], importedEntries },
				async () => {
					await sql`UPDATE ${sql.ref(table)} SET excerpt='editor text',version=version+1 WHERE id='b'`.execute(
						db,
					);
					return true;
				},
			);
			expect(result).toEqual({
				updated: 1,
				urlsRewritten: 1,
				byCollection: { [collection]: 1 },
				errors: [expect.objectContaining({ id: "b", error: expect.stringContaining("changed") })],
			});
			if (importedEntries) expect(importedEntries).toEqual(new Map([[`${collection}:a`, 2]]));
			const { rows } = await sql`SELECT excerpt FROM ${sql.ref(table)} ORDER BY id`.execute(db);
			expect(rows).toEqual([{ excerpt: "/photo.jpg" }, { excerpt: "editor text" }]);
		} finally {
			await db.destroy();
		}
	},
);
