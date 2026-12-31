import { env } from "cloudflare:test";
import { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { resolveEntry } from "../../src/content/entry-ref.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { ContentAmbiguousLocaleError } from "../../src/database/repositories/types.js";
import type { Database } from "../../src/database/types.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { listColumns, resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

/** D1 caps a result set at 100 columns; the collection fills every one of them. */
const D1_COLUMN_LIMIT = 100;
const COLLECTION = "wide_ref_d1";

let db: Kysely<Database>;
let repo: ContentRepository;

beforeAll(async () => {
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
	await resetD1Schema(db);
	await runMigrations(db);

	const registry = new SchemaRegistry(db);
	await registry.createCollection({ slug: COLLECTION, label: "Wide refs" });
	const systemColumns = (await listColumns(db, `ec_${COLLECTION}`)).length;
	for (let i = 1; i <= D1_COLUMN_LIMIT - systemColumns; i++) {
		await registry.createField(COLLECTION, {
			slug: `field_${i}`,
			label: `Field ${i}`,
			type: "string",
		});
	}
	repo = new ContentRepository(db);
});

afterAll(async () => {
	await db.destroy();
});

function write(identifier: string, locale?: string) {
	return resolveEntry(repo, COLLECTION, identifier, { locale, access: "write" });
}

describe("write lookups by slug on a collection at D1's column limit", () => {
	it("builds the collection at the limit", async () => {
		expect(await listColumns(db, `ec_${COLLECTION}`)).toHaveLength(D1_COLUMN_LIMIT);
	});

	it("resolves a slug held by one entry", async () => {
		const entry = await repo.create({ type: COLLECTION, slug: "solo", data: {} });

		expect((await write("solo"))?.id).toBe(entry.id);
	});

	it("refuses a slug held in two locales and resolves each with its locale", async () => {
		await repo.create({ type: COLLECTION, slug: "shared", data: {}, locale: "en" });
		const fr = await repo.create({ type: COLLECTION, slug: "shared", data: {}, locale: "fr" });

		await expect(write("shared")).rejects.toBeInstanceOf(ContentAmbiguousLocaleError);
		expect((await write("shared", "fr"))?.id).toBe(fr.id);
	});

	it("resolves a trashed entry by slug", async () => {
		const entry = await repo.create({ type: COLLECTION, slug: "binned", data: {} });
		await repo.delete(COLLECTION, entry.id);

		const found = await resolveEntry(repo, COLLECTION, "binned", {
			access: "write",
			includeTrashed: true,
		});

		expect(found?.id).toBe(entry.id);
	});
});
