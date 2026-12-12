import type { Kysely } from "kysely";
import { sql } from "kysely";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import { encodeCursor } from "../../../src/database/repositories/types.js";
import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { FTSManager } from "../../../src/search/fts-manager.js";
import { searchCollection, searchWithDb } from "../../../src/search/query.js";
import { createPageFixture, createPostFixture } from "../../utils/fixtures.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

/**
 * `search()` / `searchCollection()` advertise keyset pagination via
 * `options.cursor` and `SearchResponse.nextCursor`. These tests pin that the
 * advertised contract actually works: a cursor walks disjoint pages that cover
 * every match exactly once, and the cursor stops at the end.
 */
describe("search pagination", () => {
	let db: Kysely<Database>;
	let repo: ContentRepository;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		repo = new ContentRepository(db);

		const registry = new SchemaRegistry(db);
		const ftsManager = new FTSManager(db);
		await registry.updateField("post", "title", { searchable: true });
		await ftsManager.enableSearch("post");

		// Five published posts that all match the query "report".
		for (let i = 1; i <= 5; i++) {
			await repo.create(
				createPostFixture({
					slug: `report-${i}`,
					status: "published",
					data: { title: `Quarterly report number ${i}` },
				}),
			);
		}
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	it("returns a nextCursor when more results exist beyond the limit", async () => {
		const page = await searchWithDb(db, "report", { collections: ["post"], limit: 2 });

		expect(page.items).toHaveLength(2);
		expect(page.nextCursor).toBeTruthy();
	});

	it("omits nextCursor on the final page", async () => {
		const page = await searchWithDb(db, "report", { collections: ["post"], limit: 10 });

		expect(page.items).toHaveLength(5);
		expect(page.nextCursor).toBeUndefined();
	});

	it("walks disjoint pages covering every match exactly once", async () => {
		const seen: string[] = [];
		let cursor: string | undefined;
		let guard = 0;

		do {
			const page: { items: { id: string }[]; nextCursor?: string } = await searchWithDb(
				db,
				"report",
				{ collections: ["post"], limit: 2, cursor },
			);
			expect(page.items.length).toBeLessThanOrEqual(2);
			seen.push(...page.items.map((r) => r.id));
			cursor = page.nextCursor;
		} while (cursor && ++guard < 10);

		expect(seen).toHaveLength(5);
		expect(new Set(seen).size).toBe(5);
	});

	it("rejects a malformed cursor instead of silently restarting", async () => {
		await expect(
			searchWithDb(db, "report", { collections: ["post"], limit: 2, cursor: "not-a-cursor" }),
		).rejects.toThrow(/Invalid pagination cursor/);
	});

	it("rejects a cursor from another endpoint even if its orderValue is numeric", async () => {
		const foreignCursor = encodeCursor("1", "content-list");

		await expect(
			searchWithDb(db, "report", { collections: ["post"], limit: 2, cursor: foreignCursor }),
		).rejects.toThrow(/Invalid pagination cursor/);
	});

	it("rejects a cursor whose offset exceeds the max search offset", async () => {
		const hugeCursor = encodeCursor("999999999", "search");

		await expect(
			searchWithDb(db, "report", { collections: ["post"], limit: 2, cursor: hugeCursor }),
		).rejects.toThrow(/Invalid pagination cursor/);
	});

	it("paginates a single-collection search the same way", async () => {
		const seen: string[] = [];
		let cursor: string | undefined;
		let guard = 0;

		do {
			const page = await searchCollection(db, "post", "report", { limit: 2, cursor });
			seen.push(...page.items.map((r) => r.id));
			cursor = page.nextCursor;
		} while (cursor && ++guard < 10);

		expect(new Set(seen).size).toBe(5);
	});

	it("deduplicates options.collections while preserving first-occurrence order", async () => {
		const registry = new SchemaRegistry(db);
		const ftsManager = new FTSManager(db);
		await registry.updateField("page", "title", { searchable: true });
		await ftsManager.enableSearch("page");
		await repo.create(
			createPageFixture({
				slug: "report-page",
				status: "published",
				data: { title: "Quarterly report overview" },
			}),
		);

		const single = await searchWithDb(db, "report", {
			collections: ["post", "page"],
			limit: 20,
		});
		const duplicated = await searchWithDb(db, "report", {
			collections: ["post", "page", "post", "page"],
			limit: 20,
		});

		expect(duplicated).toEqual(single);
		expect(duplicated.items).toHaveLength(6);
		expect(duplicated.nextCursor).toBeUndefined();
	});

	it("clamps non-positive limits so pagination advances and never issues negative SQL LIMIT", async () => {
		const executeQuery = vi.spyOn(db.getExecutor(), "executeQuery");

		for (const limit of [0, -2]) {
			executeQuery.mockClear();
			const multiPage1 = await searchWithDb(db, "report", { collections: ["post"], limit });
			expect(multiPage1.items).toHaveLength(1);
			expect(multiPage1.nextCursor).toBeTruthy();
			const multiPage2 = await searchWithDb(db, "report", {
				collections: ["post"],
				limit,
				cursor: multiPage1.nextCursor,
			});
			expect(multiPage2.items).toHaveLength(1);
			expect(multiPage2.items[0]?.id).not.toBe(multiPage1.items[0]?.id);

			const singlePage1 = await searchCollection(db, "post", "report", { limit });
			expect(singlePage1.items).toHaveLength(1);
			expect(singlePage1.nextCursor).toBeTruthy();
			const singlePage2 = await searchCollection(db, "post", "report", {
				limit,
				cursor: singlePage1.nextCursor,
			});
			expect(singlePage2.items).toHaveLength(1);
			expect(singlePage2.items[0]?.id).not.toBe(singlePage1.items[0]?.id);

			const limitParams = executeQuery.mock.calls
				.filter(([q]) => /\bLIMIT\s+\?/i.test(q.sql))
				.flatMap(([q]) => q.parameters.filter((p): p is number => typeof p === "number"));
			expect(limitParams.every((p) => p >= 1)).toBe(true);
		}
	});

	it("omits nextCursor when the next offset would exceed MAX_SEARCH_OFFSET", async () => {
		const ftsManager = new FTSManager(db);
		await ftsManager.disableSearch("post");
		await sql`
			WITH RECURSIVE cnt(x) AS (
				SELECT 1
				UNION ALL
				SELECT x + 1 FROM cnt WHERE x < 10002
			)
			INSERT INTO ec_post (id, slug, status, locale, title, created_at, updated_at, published_at)
			SELECT
				printf('01ARZ3NDEKTSV4RRFFQ69%05d', x),
				'bulk-' || x,
				'published',
				'en',
				'overflow entry ' || x,
				'2026-01-01T00:00:00Z',
				'2026-01-01T00:00:00Z',
				'2026-01-01T00:00:00Z'
			FROM cnt
		`.execute(db);
		await ftsManager.enableSearch("post");

		const atCapCursor = encodeCursor("9998", "search");
		const crossingCursor = encodeCursor("9999", "search");

		const multiAtCap = await searchWithDb(db, "overflow", {
			collections: ["post"],
			cursor: atCapCursor,
			limit: 2,
		});
		expect(multiAtCap.items).toHaveLength(2);
		expect(multiAtCap.nextCursor).toBeTruthy();
		const multiFinal = await searchWithDb(db, "overflow", {
			collections: ["post"],
			cursor: multiAtCap.nextCursor,
			limit: 2,
		});
		expect(multiFinal.items).toHaveLength(2);
		expect(multiFinal.nextCursor).toBeUndefined();

		const multiCrossing = await searchWithDb(db, "overflow", {
			collections: ["post"],
			cursor: crossingCursor,
			limit: 2,
		});
		expect(multiCrossing.items).toHaveLength(2);
		expect(multiCrossing.nextCursor).toBeUndefined();

		const singleAtCap = await searchCollection(db, "post", "overflow", {
			cursor: atCapCursor,
			limit: 2,
		});
		expect(singleAtCap.items).toHaveLength(2);
		expect(singleAtCap.nextCursor).toBeTruthy();
		const singleFinal = await searchCollection(db, "post", "overflow", {
			cursor: singleAtCap.nextCursor,
			limit: 2,
		});
		expect(singleFinal.items).toHaveLength(2);
		expect(singleFinal.nextCursor).toBeUndefined();

		const singleCrossing = await searchCollection(db, "post", "overflow", {
			cursor: crossingCursor,
			limit: 2,
		});
		expect(singleCrossing.items).toHaveLength(2);
		expect(singleCrossing.nextCursor).toBeUndefined();
	});
});
