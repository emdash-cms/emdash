import { env } from "cloudflare:test";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { activateMediaUsageCapture } from "../../src/media/usage/activation.js";
import { beginMediaUsageDeactivation } from "../../src/media/usage/deactivation.js";
import { runMediaUsageMaintenanceStep } from "../../src/media/usage/maintenance-engine.js";
import { SchemaRegistry } from "../../src/schema/registry.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

let db: Kysely<Database>;

beforeAll(async () => {
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
	await runMigrations(db);
	const registry = new SchemaRegistry(db);
	await registry.createCollection({ slug: "d1_articles", label: "Articles" });
	await registry.createField("d1_articles", { slug: "hero", label: "Hero", type: "image" });
});

afterAll(async () => {
	await db.destroy();
});

it("turns tracking off on D1 without failing writes and removes its records", async () => {
	await activateMediaUsageCapture(db, { writersDrained: true });
	await drainMaintenance();
	await insertEntry("entry-1", "media-1");
	await drainMaintenance();
	expect(await count(sql`SELECT COUNT(*) AS count FROM _emdash_media_usage_sources`)).toBe(1);

	await expect(beginMediaUsageDeactivation(db)).resolves.toEqual({ outcome: "deactivating" });
	await insertEntry("entry-2", "media-2");
	await drainMaintenance();
	await insertEntry("entry-3", "media-3");

	const activation = await db
		.selectFrom("_emdash_media_usage_activation")
		.select("state")
		.executeTakeFirstOrThrow();
	expect(activation.state).toBe("expanded");
	expect(
		await count(sql`
			SELECT COUNT(*) AS count FROM sqlite_master
			WHERE type = 'trigger' AND substr(name, 1, 10) = 'emdash_mu_'
		`),
	).toBe(0);
	expect(await count(sql`SELECT COUNT(*) AS count FROM _emdash_media_usage_work`)).toBe(0);
	expect(await count(sql`SELECT COUNT(*) AS count FROM _emdash_media_usage_sources`)).toBe(0);
	expect(await count(sql`SELECT COUNT(*) AS count FROM _emdash_media_usage`)).toBe(0);
});

async function drainMaintenance(): Promise<void> {
	for (let step = 0; step < 50; step++) {
		if ((await runMediaUsageMaintenanceStep(db)).state !== "progress") return;
	}
	throw new Error("Media usage maintenance did not settle");
}

async function insertEntry(contentId: string, mediaId: string): Promise<void> {
	await sql`
		INSERT INTO ec_d1_articles (id, slug, status, hero)
		VALUES (
			${contentId},
			${contentId},
			'published',
			${JSON.stringify({ id: mediaId, provider: "local", mimeType: "image/webp" })}
		)
	`.execute(db);
}

async function count(query: ReturnType<typeof sql<{ count: number }>>): Promise<number> {
	const result = await query.execute(db);
	return Number(result.rows[0]?.count ?? 0);
}
