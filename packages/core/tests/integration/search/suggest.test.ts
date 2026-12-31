import type { Kysely } from "kysely";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { FTSManager } from "../../../src/search/fts-manager.js";
import { getSuggestions, searchWithDb } from "../../../src/search/query.js";
import { createPageFixture, createPostFixture } from "../../utils/fixtures.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

describe("getSuggestions (Integration)", () => {
	let db: Kysely<Database>;
	let repo: ContentRepository;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		repo = new ContentRepository(db);

		const registry = new SchemaRegistry(db);
		const ftsManager = new FTSManager(db);
		await registry.updateField("post", "title", { searchable: true });
		await ftsManager.enableSearch("post");

		await repo.create(
			createPostFixture({
				slug: "designing-things",
				status: "published",
				data: { title: "Designing things" },
			}),
		);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		setI18nConfig(null);
		await teardownTestDatabase(db);
	});

	it("returns matching suggestions for a plain prefix query", async () => {
		const suggestions = await getSuggestions(db, "des", {
			collections: ["post"],
		});

		expect(suggestions).toHaveLength(1);
		expect(suggestions[0]).toMatchObject({
			collection: "post",
			slug: "designing-things",
			title: "Designing things",
		});
	});

	it("does not return draft content", async () => {
		await repo.create(
			createPostFixture({
				slug: "designing-secret-things",
				status: "draft",
				data: { title: "Designing secret things" },
			}),
		);

		const suggestions = await getSuggestions(db, "des", {
			collections: ["post"],
		});

		expect(suggestions).toHaveLength(1);
		expect(suggestions[0]?.title).toBe("Designing things");
	});

	it("returns empty array for a non-matching query", async () => {
		const suggestions = await getSuggestions(db, "zzz", {
			collections: ["post"],
		});

		expect(suggestions).toEqual([]);
	});

	it("searches using the configured locale casing", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "zh-TW"] });
		await repo.create(
			createPostFixture({
				slug: "taiwan-design",
				status: "published",
				locale: "zh-TW",
				data: { title: "Taiwan design" },
			}),
		);

		const results = await searchWithDb(db, "Taiwan", {
			collections: ["post"],
			locale: "zh-tw",
		});

		expect(results.items.map((item) => item.slug)).toEqual(["taiwan-design"]);
	});

	it("suggests using the configured locale casing", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "zh-TW"] });
		await repo.create(
			createPostFixture({
				slug: "taiwan-design",
				status: "published",
				locale: "zh-TW",
				data: { title: "Taiwan design" },
			}),
		);

		const suggestions = await getSuggestions(db, "Tai", {
			collections: ["post"],
			locale: "zh-tw",
		});

		expect(suggestions.map((suggestion) => suggestion.slug)).toEqual(["taiwan-design"]);
	});

	it("deduplicates options.collections while preserving first-occurrence order", async () => {
		const registry = new SchemaRegistry(db);
		const ftsManager = new FTSManager(db);
		await registry.updateField("page", "title", { searchable: true });
		await ftsManager.enableSearch("page");
		await repo.create(
			createPageFixture({
				slug: "designing-pages",
				status: "published",
				data: { title: "Designing pages" },
			}),
		);

		const suggestions = await getSuggestions(db, "des", {
			collections: ["page", "post", "page"],
			limit: 5,
		});

		expect(suggestions.map((s) => `${s.collection}:${s.slug}`)).toEqual([
			"page:designing-pages",
			"post:designing-things",
		]);
	});

	it("clamps non-positive limits instead of issuing SQLite LIMIT 0 or LIMIT -1", async () => {
		await repo.create(
			createPostFixture({
				slug: "designing-systems",
				status: "published",
				data: { title: "Designing systems" },
			}),
		);
		const executeQuery = vi.spyOn(db.getExecutor(), "executeQuery");

		for (const limit of [0, -1]) {
			executeQuery.mockClear();
			const suggestions = await getSuggestions(db, "des", {
				collections: ["post"],
				limit,
			});
			expect(suggestions).toHaveLength(1);
			const limitParams = executeQuery.mock.calls
				.filter(([q]) => /\bLIMIT\s+\?/i.test(q.sql))
				.flatMap(([q]) => q.parameters.filter((p): p is number => typeof p === "number"));
			expect(limitParams.every((p) => p >= 1)).toBe(true);
		}
	});
});
