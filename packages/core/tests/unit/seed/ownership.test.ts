import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../../../src/database/types.js";
import { applyExplicitSeed, applySeed } from "../../../src/seed/apply.js";
import {
	AUTO_SEED_COMPLETE_OPTION,
	claimExplicitSeedOwnership,
} from "../../../src/seed/ownership.js";
import type { SeedFile } from "../../../src/seed/types.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

describe("explicit seed ownership", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("claims collection seeds before they are applied", async () => {
		const seed: SeedFile = {
			version: "1",
			collections: [{ slug: "posts", label: "Posts", fields: [] }],
		};

		await claimExplicitSeedOwnership(db, seed);

		await expect(
			db
				.selectFrom("options")
				.select("value")
				.where("name", "=", AUTO_SEED_COMPLETE_OPTION)
				.executeTakeFirst(),
		).resolves.toEqual({ value: "true" });
	});

	it("claims ownership after preflight but before writes can fail", async () => {
		await applySeed(
			db,
			{
				version: "1",
				redirects: [{ source: "/old", destination: "/existing" }],
			},
			{ includeContent: false },
		);

		const seed: SeedFile = {
			version: "1",
			settings: { title: "Partial Site" },
			collections: [{ slug: "posts", label: "Posts", fields: [] }],
			redirects: [{ source: "/old", destination: "/new" }],
		};

		await expect(
			applyExplicitSeed(db, seed, { includeContent: false, onConflict: "error" }),
		).rejects.toThrow(/Conflict: redirect/);

		expect(
			await db
				.selectFrom("_emdash_collections")
				.select("slug")
				.where("slug", "=", "posts")
				.execute(),
		).toEqual([{ slug: "posts" }]);
		expect(
			await db
				.selectFrom("options")
				.select(["name", "value"])
				.where("name", "=", "site:title")
				.execute(),
		).toEqual([{ name: "site:title", value: '"Partial Site"' }]);
		expect(
			await db
				.selectFrom("options")
				.select("value")
				.where("name", "=", AUTO_SEED_COMPLETE_OPTION)
				.executeTakeFirst(),
		).toEqual({ value: "true" });
	});

	it("keeps a settings-only seed eligible for the default schema", async () => {
		await claimExplicitSeedOwnership(db, { version: "1", settings: { title: "Example" } });

		await expect(
			db
				.selectFrom("options")
				.select("value")
				.where("name", "=", AUTO_SEED_COMPLETE_OPTION)
				.executeTakeFirst(),
		).resolves.toBeUndefined();
	});
});
