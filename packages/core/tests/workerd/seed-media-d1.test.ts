import { env } from "cloudflare:test";
import { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { MediaRepository } from "../../src/database/repositories/media.js";
import type { Database } from "../../src/database/types.js";
import { applySeed } from "../../src/seed/apply.js";
import type { SeedFile } from "../../src/seed/types.js";
import { createMemoryStorage } from "../utils/transfer/memory-storage.js";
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
});

afterAll(async () => {
	await db.destroy();
});

describe("seed local media on D1", () => {
	it("uses embedded media bytes without a filesystem and stores a usable content reference", async () => {
		const bytes = Uint8Array.from([0, 1, 2, 3, 255]);
		const storage = createMemoryStorage();
		const seed: SeedFile = {
			version: "1",
			collections: [
				{
					slug: "posts",
					label: "Posts",
					fields: [{ slug: "hero", label: "Hero", type: "image" }],
				},
			],
			content: {
				posts: [
					{
						id: "seed-post",
						slug: "seed-post",
						data: { hero: { $media: { file: "hero.png", filename: "hero.png" } } },
					},
				],
			},
		};

		const result = await applySeed(db, seed, {
			includeContent: true,
			mediaBasePath: "/path-that-does-not-exist",
			mediaFiles: { "hero.png": Buffer.from(bytes).toString("base64") },
			storage,
		});

		expect(result.media.created).toBe(1);
		expect(result.content.created).toBe(1);
		const media = await new MediaRepository(db).findMany({ limit: 10 });
		expect(media.items).toHaveLength(1);
		const uploaded = storage.files.get(media.items[0]!.storageKey);
		expect(uploaded?.body).toEqual(bytes);

		const post = await new ContentRepository(db).findBySlug("posts", "seed-post", "en");
		expect(post?.data.hero).toMatchObject({ id: media.items[0]!.id, provider: "local" });
	});
});
