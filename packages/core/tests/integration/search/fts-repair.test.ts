import type { Kysely } from "kysely";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { FTSManager } from "../../../src/search/fts-manager.js";
import { searchWithDb } from "../../../src/search/query.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

describe("FTS repair", () => {
	let db: Kysely<Database>;
	let registry: SchemaRegistry;
	let repo: ContentRepository;
	let ftsManager: FTSManager;
	let gameId: string;

	beforeEach(async () => {
		db = await setupTestDatabase();
		registry = new SchemaRegistry(db);
		repo = new ContentRepository(db);
		ftsManager = new FTSManager(db);

		await registry.createCollection({
			slug: "game",
			label: "Games",
			labelSingular: "Game",
			supports: ["search"],
		});
		await registry.createField("game", {
			slug: "title",
			label: "Title",
			type: "string",
			searchable: true,
		});
		await registry.createField("game", {
			slug: "blurb",
			label: "Blurb",
			type: "text",
			searchable: true,
		});

		const created = await repo.create({
			type: "game",
			slug: "trail-of-cthulhu",
			status: "published",
			publishedAt: new Date().toISOString(),
			data: {
				title: "Trail of Cthulhu",
				blurb: "Investigative horror in the Cthulhu mythos.",
			},
		});
		gameId = created.id;

		await ftsManager.enableSearch("game");
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	it("does not scan content or FTS row counts on a cold search health check", async () => {
		// Each runtime has a fresh isolate-lifetime health cache.
		for (let isolate = 0; isolate < 2; isolate++) {
			const runtime = createTestRuntime(db);
			const executeQuery = vi.spyOn(db.getExecutor(), "executeQuery");
			executeQuery.mockClear();

			await runtime.ensureSearchHealthy();

			const statements = executeQuery.mock.calls.map(([query]) => query.sql);
			expect(statements.length).toBeGreaterThan(0);
			expect(statements.filter((statement) => /count\s*\(/i.test(statement))).toEqual([]);
			const result = await searchWithDb(db, "cthulhu", { collections: ["game"] });
			expect(result.items.map((item) => item.slug)).toEqual(["trail-of-cthulhu"]);
		}
	});

	it("repairs an index left empty by an interrupted rebuild", async () => {
		await ftsManager.dropFtsTable("game");
		await ftsManager.createFtsTable("game", ["title", "blurb"]);

		await createTestRuntime(db).ensureSearchHealthy();

		const repaired = await searchWithDb(db, "cthulhu", { collections: ["game"] });
		expect(repaired.items.map((item) => item.slug)).toEqual(["trail-of-cthulhu"]);
	});

	it("does not rebuild an empty collection on every cold runtime", async () => {
		await repo.delete("game", gameId);
		const executeQuery = vi.spyOn(db.getExecutor(), "executeQuery");

		await createTestRuntime(db).ensureSearchHealthy();

		const statements = executeQuery.mock.calls.map(([query]) => query.sql);
		expect(statements.length).toBeGreaterThan(0);
		expect(
			statements.filter((statement) => /CREATE|DROP|INSERT|count\s*\(/i.test(statement)),
		).toEqual([]);
	});

	it("leaves non-empty row-count drift repair to explicit verification", async () => {
		await repo.create({
			type: "game",
			slug: "another-game",
			status: "published",
			data: { title: "Another game" },
		});
		await sql`DELETE FROM ${sql.ref("_emdash_fts_game")} WHERE id = ${gameId}`.execute(db);

		await createTestRuntime(db).ensureSearchHealthy();
		expect((await searchWithDb(db, "cthulhu", { collections: ["game"] })).items).toEqual([]);

		await expect(ftsManager.verifyAndRepairAll()).resolves.toBe(1);
		const repaired = await searchWithDb(db, "cthulhu", { collections: ["game"] });
		expect(repaired.items.map((item) => item.slug)).toEqual(["trail-of-cthulhu"]);
	});

	it.each(["runtime", "explicit"])(
		"recreates a missing FTS table via %s verification",
		async (mode) => {
			expect(await ftsManager.ftsTableExists("game")).toBe(true);

			await ftsManager.dropFtsTable("game");

			expect(await ftsManager.ftsTableExists("game")).toBe(false);
			expect(
				await searchWithDb(db, "cthulhu", {
					collections: ["game"],
					status: "published",
				}),
			).toEqual({ items: [] });

			if (mode === "runtime") {
				await createTestRuntime(db).ensureSearchHealthy();
			} else {
				await expect(ftsManager.verifyAndRepairAll()).resolves.toBe(1);
			}
			expect(await ftsManager.ftsTableExists("game")).toBe(true);

			const repaired = await searchWithDb(db, "cthulhu", {
				collections: ["game"],
				status: "published",
			});

			expect(repaired.items).toHaveLength(1);
			expect(repaired.items[0]?.slug).toBe("trail-of-cthulhu");
		},
	);

	it("keeps the FTS index in sync after soft delete", async () => {
		await expect(repo.delete("game", gameId)).resolves.toBe(true);
		await expect(ftsManager.verifyAndRepairAll()).resolves.toBe(0);
	});

	it("does not rebuild a healthy index when a write commits during parity verification", async () => {
		const executor = db.getExecutor();
		const originalExecute = executor.executeQuery.bind(executor);
		const countStatements: string[] = [];
		let insertedDuringCheck = false;
		const rebuildSpy = vi.spyOn(ftsManager, "rebuildIndex");

		vi.spyOn(executor, "executeQuery").mockImplementation(async (compiledQuery) => {
			const result = await originalExecute(compiledQuery);
			const sqlText = compiledQuery.sql;
			if (/count\s*\(\*\)/i.test(sqlText)) {
				countStatements.push(sqlText);
				if (
					!insertedDuringCheck &&
					sqlText.includes("ec_game") &&
					!sqlText.includes("_emdash_fts_game_docsize")
				) {
					insertedDuringCheck = true;
					await repo.create({
						type: "game",
						slug: "concurrent-game",
						status: "published",
						data: { title: "Concurrent Game" },
					});
				}
			}
			return result;
		});

		const repaired = await ftsManager.verifyAndRepairIndex("game");

		expect(countStatements).toHaveLength(1);
		expect(repaired).toBe(false);
		expect(rebuildSpy).not.toHaveBeenCalled();
	});

	it("returns false without rebuilding when a collection has row-count drift but no searchable fields", async () => {
		await sql`DELETE FROM ${sql.ref("_emdash_fts_game")} WHERE id = ${gameId}`.execute(db);
		await db.updateTable("_emdash_fields").set({ searchable: 0 }).execute();
		const rebuildSpy = vi.spyOn(ftsManager, "rebuildIndex");

		const repaired = await ftsManager.verifyAndRepairIndex("game");

		expect(repaired).toBe(false);
		expect(rebuildSpy).not.toHaveBeenCalled();
	});

	it("does not allow concurrent verification to resurrect an FTS table during disableSearch", async () => {
		const executor = db.getExecutor();
		const originalExecute = executor.executeQuery.bind(executor);
		let verifiedDuringDisable = false;
		let repairResult = false;

		vi.spyOn(executor, "executeQuery").mockImplementation(async (compiledQuery) => {
			const result = await originalExecute(compiledQuery);
			if (
				!verifiedDuringDisable &&
				/DROP\s+TABLE\s+IF\s+EXISTS\s+"_emdash_fts_game"/i.test(compiledQuery.sql)
			) {
				verifiedDuringDisable = true;
				repairResult = await ftsManager.verifyAndRepairIndex("game");
			}
			return result;
		});

		await ftsManager.disableSearch("game");

		expect(verifiedDuringDisable).toBe(true);
		expect(repairResult).toBe(false);
		expect(await ftsManager.getSearchConfig("game")).toMatchObject({ enabled: false });
		expect(await ftsManager.ftsTableExists("game")).toBe(false);
		const triggers = await sql<{ name: string }>`
			SELECT name FROM sqlite_master
			WHERE type = 'trigger' AND name LIKE '_emdash_fts_game_%'
		`.execute(db);
		expect(triggers.rows).toEqual([]);
	});

	it("does not resurrect an FTS table when disableSearch runs after verifyAndRepairIndex reads config", async () => {
		const executor = db.getExecutor();
		const originalExecute = executor.executeQuery.bind(executor);
		let disabledAfterInitialConfigRead = false;

		vi.spyOn(executor, "executeQuery").mockImplementation(async (compiledQuery) => {
			const result = await originalExecute(compiledQuery);
			if (
				!disabledAfterInitialConfigRead &&
				compiledQuery.sql.includes("_emdash_collections") &&
				compiledQuery.sql.includes("search_config") &&
				/^\s*select\b/i.test(compiledQuery.sql)
			) {
				disabledAfterInitialConfigRead = true;
				await ftsManager.disableSearch("game");
			}
			return result;
		});

		const repaired = await ftsManager.verifyAndRepairIndex("game");

		expect(disabledAfterInitialConfigRead).toBe(true);
		expect(repaired).toBe(false);
		expect(await ftsManager.getSearchConfig("game")).toMatchObject({ enabled: false });
		expect(await ftsManager.ftsTableExists("game")).toBe(false);
		const triggers = await sql<{ name: string }>`
			SELECT name FROM sqlite_master
			WHERE type = 'trigger' AND name LIKE '_emdash_fts_game_%'
		`.execute(db);
		expect(triggers.rows).toEqual([]);
	});

	it("drops a newly rebuilt FTS table if search is disabled mid-rebuild", async () => {
		await ftsManager.dropFtsTable("game");
		const originalRebuild = ftsManager.rebuildIndex.bind(ftsManager);
		vi.spyOn(ftsManager, "rebuildIndex").mockImplementation(async (...args) => {
			await originalRebuild(...args);
			await ftsManager.setSearchConfig("game", { enabled: false });
		});

		const repaired = await ftsManager.verifyAndRepairIndex("game");

		expect(repaired).toBe(false);
		expect(await ftsManager.getSearchConfig("game")).toMatchObject({ enabled: false });
		expect(await ftsManager.ftsTableExists("game")).toBe(false);
		const triggers = await sql<{ name: string }>`
			SELECT name FROM sqlite_master
			WHERE type = 'trigger' AND name LIKE '_emdash_fts_game_%'
		`.execute(db);
		expect(triggers.rows).toEqual([]);
	});

	it("restores previous search_config if dropFtsTable fails during disableSearch", async () => {
		await ftsManager.enableSearch("game", { weights: { title: 5 }, tokenize: "unicode61" });
		vi.spyOn(ftsManager, "dropFtsTable").mockRejectedValueOnce(new Error("drop failed"));

		await expect(ftsManager.disableSearch("game")).rejects.toThrow("drop failed");

		expect(await ftsManager.getSearchConfig("game")).toEqual({
			enabled: true,
			weights: { title: 5 },
			tokenize: "unicode61",
		});
		expect(await ftsManager.ftsTableExists("game")).toBe(true);
	});
});
