import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	WorkerEntrypoint: class {
		ctx: unknown;
		env: unknown;
		constructor(ctx: unknown, env: unknown) {
			this.ctx = ctx;
			this.env = env;
		}
	},
}));

import { PluginBridge } from "../../src/sandbox/bridge.js";

type SqlValue = string | number | null;
type BoundStatement = {
	run: () => Promise<{ meta: { changes: number } }>;
	execute: () => { meta: { changes: number } };
};

type D1Stats = { requests: number; batchSizes: number[] };

function sqliteD1(db: DatabaseSync, stats: D1Stats) {
	return {
		prepare(sql: string) {
			return {
				bind(...params: SqlValue[]): BoundStatement {
					const execute = () => ({
						meta: { changes: Number(db.prepare(sql).run(...params).changes) },
					});
					return {
						execute,
						run: async () => {
							stats.requests++;
							return execute();
						},
					};
				},
			};
		},
		async batch(statements: BoundStatement[]) {
			stats.requests++;
			stats.batchSizes.push(statements.length);
			db.exec("BEGIN");
			try {
				for (const statement of statements) statement.execute();
				db.exec("COMMIT");
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
		},
	};
}

function makeBridge(
	db: DatabaseSync,
	stats: D1Stats,
	storageCollections = ["records"],
	pluginId = "plugin-a",
) {
	return new PluginBridge(
		{
			props: {
				pluginId,
				pluginVersion: "1.0.0",
				capabilities: [],
				allowedHosts: [],
				storageCollections,
				siteInfo: undefined,
			},
		} as never,
		{ DB: sqliteD1(db, stats) } as never,
	);
}

function items(count: number, offset = 0) {
	return Array.from({ length: count }, (_, index): { id: string; data: unknown } => ({
		id: `id-${offset + index}`,
		data: { index: offset + index },
	}));
}

function rows(db: DatabaseSync) {
	return db
		.prepare(
			"SELECT plugin_id, collection, id, data, revision FROM _plugin_storage ORDER BY plugin_id, collection, id",
		)
		.all() as Array<{
		plugin_id: string;
		collection: string;
		id: string;
		data: string;
		revision: string;
	}>;
}

describe("PluginBridge storagePutMany", () => {
	let db: DatabaseSync;
	let stats: D1Stats;

	beforeEach(() => {
		db = new DatabaseSync(":memory:");
		db.exec(
			"CREATE TABLE _plugin_storage (plugin_id TEXT NOT NULL, collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, revision TEXT NOT NULL, created_at TEXT, updated_at TEXT, PRIMARY KEY (plugin_id, collection, id))",
		);
		stats = { requests: 0, batchSizes: [] };
	});

	afterEach(() => db.close());

	it.each([
		{ count: 144, requests: 2 },
		{ count: 201, requests: 3 },
	])("writes $count rows in batches", async ({ count, requests }) => {
		await makeBridge(db, stats).storagePutMany("records", items(count));

		expect(stats.requests).toBeLessThanOrEqual(requests);
		expect(stats.batchSizes.every((size) => size <= 100)).toBe(true);
		const stored = rows(db);
		expect(stored).toHaveLength(count);
		for (const item of items(count)) {
			const row = stored.find((entry) => entry.id === item.id)!;
			expect(JSON.parse(row.data)).toEqual(item.data);
			expect(row.plugin_id).toBe("plugin-a");
			expect(row.collection).toBe("records");
			expect(row.revision).not.toBe("");
		}
		expect(new Set(stored.map((row) => row.revision)).size).toBe(count);
	});

	it("does not make a request for an empty declared collection", async () => {
		await makeBridge(db, stats).storagePutMany("records", []);

		expect(stats.requests).toBe(0);
	});

	it("rejects an undeclared collection before writing, including when empty", async () => {
		const bridge = makeBridge(db, stats, []);

		await expect(bridge.storagePutMany("missing", [])).rejects.toThrow(
			"Storage collection not declared: missing",
		);
		await expect(bridge.storagePutMany("missing", items(1))).rejects.toThrow(
			"Storage collection not declared: missing",
		);
		expect(stats.requests).toBe(0);
		expect(rows(db)).toEqual([]);
	});

	it("refreshes revisions on upsert without changing other plugin collections", async () => {
		const bridge = makeBridge(db, stats);
		await bridge.storagePutMany("records", [
			{ id: "same", data: { version: 1 } },
			{ id: "another", data: { version: 1 } },
		]);
		const firstRows = rows(db).filter(
			(row) => row.plugin_id === "plugin-a" && row.collection === "records",
		);
		const first = firstRows.find((row) => row.id === "same");
		db.prepare(
			"INSERT INTO _plugin_storage (plugin_id, collection, id, data, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
		).run("other", "records", "same", '{"untouched":true}', "other-revision", "now");
		db.prepare(
			"INSERT INTO _plugin_storage (plugin_id, collection, id, data, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
		).run("plugin-a", "other", "same", '{"untouched":true}', "collection-revision", "now");

		const untouched = rows(db).filter(
			(row) => row.plugin_id === "other" || row.collection === "other",
		);
		await bridge.storagePutMany("records", [
			{ id: "same", data: { version: 2 } },
			{ id: "another", data: { version: 2 } },
		]);
		const updatedRows = rows(db).filter(
			(row) => row.plugin_id === "plugin-a" && row.collection === "records",
		);
		const updated = updatedRows.find((row) => row.id === "same");
		expect(JSON.parse(updated!.data)).toEqual({ version: 2 });
		expect(updated!.revision).not.toBe(first!.revision);
		expect(new Set(updatedRows.map((row) => row.revision)).size).toBe(2);
		expect(
			rows(db).filter((row) => row.plugin_id === "other" || row.collection === "other"),
		).toEqual(untouched);
	});

	it("keeps the last value for duplicate IDs across a batch boundary", async () => {
		const input = items(100);
		input.push({ id: "id-0", data: { final: true } });

		await makeBridge(db, stats).storagePutMany("records", input);

		const row = rows(db).find((entry) => entry.id === "id-0");
		expect(JSON.parse(row!.data)).toEqual({ final: true });
		expect(stats.batchSizes).toEqual([100, 1]);
	});

	it("propagates a failed batch and does not write later chunks", async () => {
		db.exec(
			"CREATE TRIGGER reject_bad_storage BEFORE INSERT ON _plugin_storage WHEN NEW.id = 'fail' BEGIN SELECT RAISE(ABORT, 'rejected storage row'); END",
		);
		const input = [...items(150), { id: "fail", data: { bad: true } }, ...items(50, 200)];

		await expect(makeBridge(db, stats).storagePutMany("records", input)).rejects.toThrow(
			"rejected storage row",
		);
		expect(stats.batchSizes).toEqual([100, 100]);
		expect(
			rows(db)
				.map((row) => row.id)
				.toSorted(),
		).toEqual(
			items(100)
				.map((item) => item.id)
				.toSorted(),
		);
	});
});
