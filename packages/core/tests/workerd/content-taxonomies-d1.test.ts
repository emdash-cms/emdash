import { env } from "cloudflare:test";
import { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { handleContentCreate } from "../../src/api/handlers/content.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { TaxonomyRepository } from "../../src/database/repositories/taxonomy.js";
import type { Database } from "../../src/database/types.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

let db: Kysely<Database>;

beforeAll(() => {
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
});

beforeEach(async () => {
	await resetD1Schema(db);
	await runMigrations(db);
	const registry = new SchemaRegistry(db);
	await registry.createCollection({ slug: "entries", label: "Entries" });
	await registry.createField("entries", { slug: "title", label: "Title", type: "string" });
	await new TaxonomyRepository(db).create({ name: "tag", slug: "ai", label: "AI", locale: "en" });
});

afterAll(async () => {
	await db.destroy();
});

it("creates nothing on D1 when one of the entry's terms doesn't exist", async () => {
	const result = await handleContentCreate(db, "entries", {
		data: { title: "Hello" },
		taxonomies: { tag: ["ai", "gone"] },
	});
	expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
	expect((await new ContentRepository(db).findMany("entries")).items).toEqual([]);
});
