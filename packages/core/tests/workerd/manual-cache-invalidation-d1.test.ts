import { env } from "cloudflare:test";
import { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { handleContentCreate } from "../../src/api/index.js";
import { handleManualCacheInvalidate } from "../../src/cache/manual-invalidation.js";
import type { RouteCache } from "../../src/cache/route-cache.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { setI18nConfig } from "../../src/i18n/config.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

const COLLECTION = "cache_limit_d1";

let db: Kysely<Database>;
const createdEntries: Array<{ id: string; slug: string; locale: string }> = [];

beforeAll(async () => {
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
	await resetD1Schema(db);
	await runMigrations(db);

	setI18nConfig({
		defaultLocale: "en",
		locales: ["en", "de", "fr", "it", "es"],
		localeAliases: {
			"en-US": "en",
			"de-CH": "de",
			"fr-CH": "fr",
			"it-CH": "it",
			"es-ES": "es",
		},
	});

	const registry = new SchemaRegistry(db);
	await registry.createCollection({ slug: COLLECTION, label: "Cache Limit D1" });
	await registry.createField(COLLECTION, { slug: "title", label: "Title", type: "string" });

	const locales = ["en", "de", "fr", "it", "es"] as const;
	for (let i = 0; i < 100; i++) {
		const locale = locales[i % locales.length]!;
		const slug = `d1-item-${String(i).padStart(3, "0")}`;
		// oxlint-disable-next-line no-await-in-loop -- deterministic fixture setup
		const result = await handleContentCreate(db, COLLECTION, {
			slug,
			locale,
			data: { title: `Item ${i}` },
			status: "published",
		});
		if (!result.success || !result.data) {
			throw new Error(`Failed to create entry ${i}`);
		}
		createdEntries.push({ id: result.data.item.id, slug, locale });
	}
});

afterAll(async () => {
	setI18nConfig(null);
	await db.destroy();
});

describe("manual cache invalidation on D1 bind limit", () => {
	it("resolves 100 entry targets across multiple locales and aliases without exceeding D1's 100-parameter limit", async () => {
		const calls: Array<{ tags?: string[]; path?: string }> = [];
		const cache: RouteCache = {
			enabled: true,
			async invalidate(target) {
				calls.push(target);
			},
		};

		// Mix 50 slug targets and 50 locale-scoped ID targets across 5 locales (10 locale candidates total)
		const entries = createdEntries.map((item, idx) =>
			idx < 50
				? { collection: COLLECTION, id: item.slug, locale: item.locale }
				: { collection: COLLECTION, id: item.id, locale: item.locale },
		);

		const res = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries },
			actorId: "admin-d1",
		});

		expect(res.success).toBe(true);
		if (!res.success) return;
		expect(res.data.routeCache).toBe("invalidated");
		expect(res.data.tags).toHaveLength(101);
		expect(res.data.tags[0]).toBe(COLLECTION);
		for (const item of createdEntries) {
			expect(res.data.tags).toContain(item.id);
		}
		expect(calls).toHaveLength(2);
		expect(calls[0]?.tags).toHaveLength(100);
		expect(calls[1]?.tags).toHaveLength(1);
	});
});
