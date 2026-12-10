import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

const workerEnv = vi.hoisted(() => ({}) as Record<string, unknown>);

vi.mock("cloudflare:workers", () => ({
	env: workerEnv,
	// oxlint-disable-next-line typescript/no-extraneous-class -- Workers RPC base class
	RpcTarget: class {},
	// eslint-disable-next-line typescript/no-extraneous-class -- Workers runtime base class
	DurableObject: class {},
	WorkerEntrypoint: class {
		ctx: unknown;
		env: unknown;
		constructor(ctx: unknown, env: unknown) {
			this.ctx = ctx;
			this.env = env;
		}
	},
}));

vi.mock("virtual:emdash/dialect", async () => {
	const d1 = await import("../../src/db/d1.js");
	const doSql = await import("../../src/db/do-sql.js");
	type Config = { binding: string; name?: string; session?: "disabled" | "auto" };
	return {
		createDialect: (config: Config) =>
			config.name ? doSql.createDialect(config) : d1.createDialect(config),
		createRequestScopedDb: (options: {
			config: Config;
			isAuthenticated: boolean;
			isWrite: boolean;
			cookies: { get: () => undefined; set: () => void };
			url: URL;
		}) =>
			options.config.name
				? doSql.createRequestScopedDb(options)
				: d1.createRequestScopedDb(options),
	};
});

import { PluginBridge } from "../../src/sandbox/bridge.js";
import { PluginRuntimeBridge } from "../../src/sandbox/runtime-bridge.js";
import { BRIDGE_TEST_SCHEMA } from "./bridge-test-schema.js";

type Sqlite = DatabaseSync;

function isSQLInputValue(value: unknown): value is SQLInputValue {
	return (
		value === null ||
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "bigint" ||
		ArrayBuffer.isView(value)
	);
}

function sqlParams(values: unknown[]): SQLInputValue[] {
	if (!values.every(isSQLInputValue)) throw new TypeError("invalid SQLite parameter");
	return values;
}

type Statement = {
	params: unknown[];
	bind: (...params: unknown[]) => Statement;
	all: () => Promise<{ results: Record<string, unknown>[]; meta: { changes: number | bigint } }>;
	first: () => Promise<Record<string, unknown> | null>;
	run: () => Promise<{ meta: { changes: number | bigint } }>;
};

function statement(db: Sqlite, query: string): Statement {
	let params: unknown[] = [];
	const bound = () => db.prepare(query);
	return {
		params,
		bind(...values) {
			params = values;
			this.params = values;
			return this;
		},
		async all() {
			const result = bound().all(...sqlParams(params)) as Record<string, unknown>[];
			const changes = Number(db.prepare("SELECT changes() AS changes").get()?.changes ?? 0);
			return { results: result, meta: { changes } };
		},
		async first() {
			return (bound().get(...sqlParams(params)) as Record<string, unknown> | undefined) ?? null;
		},
		async run() {
			const result = bound().run(...sqlParams(params));
			return { meta: { changes: Number(result.changes) } };
		},
	};
}

type D1TestBinding = {
	prepare(query: string): Statement;
	batch(statements: Statement[]): Promise<unknown>;
	withSession(constraint: string): D1TestBinding;
};

type DoTestStub = {
	query(query: string, params?: unknown[], options?: { primary?: boolean }): Promise<unknown>;
	batchQuery(
		items: Array<{ sql: string; params?: unknown[] }>,
		options?: { primary?: boolean },
	): Promise<unknown>;
};

type DoTestNamespace = {
	calls: Array<{ sql: string; primary?: boolean }>;
	stubCount: number;
	idFromName(name: string): string;
	get(): DoTestStub;
};

function isDoTestNamespace(binding: D1TestBinding | DoTestNamespace): binding is DoTestNamespace {
	return "stubCount" in binding;
}

function d1Binding(
	db: Sqlite,
	stats?: { batches: number; statements: number; constraints: string[] },
): D1TestBinding {
	return {
		withSession(constraint) {
			stats?.constraints.push(constraint);
			return this;
		},
		prepare(query: string) {
			return statement(db, query);
		},
		async batch(statements: Statement[]) {
			if (stats) {
				stats.batches++;
				stats.statements += statements.length;
			}
			return Promise.all(statements.map((item) => item.all()));
		},
	};
}

function doNamespace(db: Sqlite): DoTestNamespace {
	const calls: Array<{ sql: string; primary?: boolean }> = [];
	let stubs = 0;
	return {
		calls,
		get stubCount() {
			return stubs;
		},
		idFromName: () => "plugin-db",
		get() {
			stubs++;
			return {
				async query(query: string, params: unknown[] = [], options?: { primary?: boolean }) {
					calls.push({ sql: query, primary: options?.primary });
					const result = db.prepare(query);
					const values = sqlParams(params);
					if (result.columns().length > 0) {
						return { rows: result.all(...values), changes: undefined };
					}
					return { rows: [], changes: Number(result.run(...values).changes), bookmark: "b" };
				},
				async batchQuery(
					items: Array<{ sql: string; params?: unknown[] }>,
					options?: { primary?: boolean },
				) {
					return Promise.all(items.map((item) => this.query(item.sql, item.params ?? [], options)));
				},
			};
		},
	};
}

function schema(db: Sqlite) {
	db.exec(BRIDGE_TEST_SCHEMA);
}

function props(database: unknown) {
	return {
		props: {
			pluginId: "adapter-test",
			pluginVersion: "1.0.0",
			capabilities: [
				"content:read",
				"content:write",
				"media:read",
				"media:write",
				"media:metadata:write",
			],
			allowedHosts: [],
			storageCollections: ["items"],
			database,
		},
	};
}

function makeBridge(database: unknown, env: unknown) {
	return new PluginBridge(props(database) as never, env as never);
}

afterEach(() => {
	for (const key of Object.keys(workerEnv)) delete workerEnv[key];
});

describe("PluginBridge configured database adapters", () => {
	it.each([
		["d1", "@emdash-cms/cloudflare/db/d1", "disabled"],
		["d1-session", "@emdash-cms/cloudflare/db/d1", "auto"],
		["do-sql", "@emdash-cms/cloudflare/db/do-sql", "disabled"],
	] as const)("uses the host database for %s storage and KV", async (kind, entrypoint, session) => {
		const db = new DatabaseSync(":memory:");
		schema(db);
		const decoy = {
			prepare: () => {
				throw new Error("decoy DB was accessed");
			},
		};
		const batchStats = { batches: 0, statements: 0, constraints: [] as string[] };
		const binding = kind === "do-sql" ? doNamespace(db) : d1Binding(db, batchStats);
		const config =
			kind === "do-sql"
				? { binding: "SITE_DATABASE", name: "site", session }
				: { binding: "SITE_DATABASE", session };
		const descriptor = { entrypoint, config, type: "sqlite" as const };
		workerEnv.SITE_DATABASE = binding;
		workerEnv.DB = decoy;
		const bridge = makeBridge(descriptor, { DB: decoy, SITE_DATABASE: binding });

		await bridge.storagePut("items", "one", { answer: 42 });
		expect(await bridge.storageGet("items", "one")).toEqual({ answer: 42 });
		const stored = db.prepare("SELECT data FROM _plugin_storage WHERE id = 'one'").get() as {
			data: string;
		};
		expect(JSON.parse(stored.data)).toEqual({ answer: 42 });

		await bridge.kvSet("colour", "blue");
		expect(await bridge.kvGet("colour")).toBe("blue");
		const versioned = await bridge.kvGetVersioned("colour");
		expect(versioned).toMatchObject({ value: "blue" });
		if (
			!versioned ||
			typeof versioned !== "object" ||
			!("revision" in versioned) ||
			typeof versioned.revision !== "string"
		) {
			throw new Error("KV version is missing a revision");
		}
		const changed = await bridge.kvCompareAndSet("colour", versioned.revision, "green");
		expect(changed).toMatchObject({ applied: true });
		expect(await bridge.kvGet("colour")).toBe("green");
		const current = await bridge.kvGetVersioned("colour");
		if (
			!current ||
			typeof current !== "object" ||
			!("revision" in current) ||
			typeof current.revision !== "string"
		) {
			throw new Error("current KV version is missing a revision");
		}
		expect(await bridge.kvCompareAndDelete("colour", current.revision)).toMatchObject({
			applied: true,
		});
		expect(await bridge.kvGet("colour")).toBeNull();

		await bridge.storagePutMany("items", [
			{ id: "many-one", data: { value: 1 } },
			{ id: "many-two", data: { value: 2 } },
		]);
		expect(
			db.prepare("SELECT COUNT(*) AS count FROM _plugin_storage WHERE id LIKE 'many-%'").get()
				?.count,
		).toBe(2);
		if (kind !== "do-sql") {
			expect(batchStats.batches).toBe(1);
			expect(batchStats.statements).toBe(2);
		}

		await bridge.storagePut("items", "cas", { value: 1 });
		const storedVersion = await bridge.storageGetVersioned("items", "cas");
		expect(storedVersion).not.toBeNull();
		if (
			!storedVersion ||
			typeof storedVersion !== "object" ||
			!("revision" in storedVersion) ||
			typeof storedVersion.revision !== "string"
		) {
			throw new Error("storage version is missing a revision");
		}
		expect(await bridge.storageCompareAndSet("items", "cas", "stale", { value: 2 })).toMatchObject({
			applied: false,
		});
		const updated = await bridge.storageCompareAndSet("items", "cas", storedVersion.revision, {
			value: 2,
		});
		expect(updated).toMatchObject({ applied: true });
		expect(await bridge.storageGet("items", "cas")).toEqual({ value: 2 });
		expect(await bridge.storageCompareAndDelete("items", "cas", "stale")).toMatchObject({
			applied: false,
		});
		if (
			!updated ||
			typeof updated !== "object" ||
			!("revision" in updated) ||
			typeof updated.revision !== "string"
		)
			throw new Error("storage CAS unexpectedly failed");
		expect(await bridge.storageCompareAndDelete("items", "cas", updated.revision)).toMatchObject({
			applied: true,
		});
		expect(await bridge.storageGet("items", "cas")).toBeNull();
		expect(await bridge.storageDelete("items", "missing")).toBe(false);

		await bridge.settingsSet("timezone", "UTC");
		expect(await bridge.settingsGet("timezone")).toBe("UTC");
		const setting = await bridge.settingsGetVersioned("timezone");
		expect(setting).toMatchObject({ value: "UTC" });
		expect(await bridge.settingsCompareAndSet("timezone", "stale", "PST")).toMatchObject({
			applied: false,
		});
		if (
			!setting ||
			typeof setting !== "object" ||
			!("revision" in setting) ||
			typeof setting.revision !== "string"
		) {
			throw new Error("setting version is missing a revision");
		}
		expect(await bridge.settingsCompareAndSet("timezone", setting.revision, "PST")).toMatchObject({
			applied: true,
		});
		expect(await bridge.settingsGet("timezone")).toBe("PST");
		expect(await bridge.settingsDelete("timezone")).toBe(true);
		expect(await bridge.settingsGet("timezone")).toBeNull();

		const contentId = "host-content";
		db.prepare(
			"INSERT INTO ec_posts (id, slug, status, created_at, updated_at, version, locale, title) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		).run(
			contentId,
			"bonjour",
			"draft",
			new Date().toISOString(),
			new Date().toISOString(),
			1,
			"en",
			"Bonjour",
		);
		expect(await bridge.contentGet("posts", contentId)).toMatchObject({
			id: contentId,
			data: { title: "Bonjour" },
			locale: "en",
		});
		db.exec("DROP TABLE _emdash_collections");
		expect(await bridge.contentGet("posts", contentId)).toMatchObject({
			data: { title: "Bonjour" },
		});

		db.prepare(
			"INSERT INTO media (id, filename, mime_type, size, storage_key, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		).run("image", "test.png", "image/png", 10, "test.png", "ready", new Date().toISOString());
		expect(await bridge.mediaGet("image")).toMatchObject({ id: "image", filename: "test.png" });
		await bridge.mediaUpdateMetadata("image", { alt: "A test image" });
		expect(db.prepare("SELECT alt FROM media WHERE id = 'image'").get()?.alt).toBe("A test image");
		expect(await bridge.mediaDelete("image")).toBe(true);
		expect(await bridge.mediaGet("image")).toBeNull();

		db.prepare(
			"INSERT INTO media (id, storage_key, mime_type) VALUES ('runtime-image', 'runtime.png', 'image/png')",
		).run();
		const runtimeBridge = new PluginRuntimeBridge(
			"adapter-test",
			["media:write"],
			"invocation",
			{ DB: decoy, SITE_DATABASE: binding } as never,
			{ database: descriptor },
		);
		expect(await runtimeBridge.mediaDelete("runtime-image")).toBe(true);
		expect(db.prepare("SELECT id FROM media WHERE id = 'runtime-image'").get()).toBeUndefined();

		if (kind === "d1-session") {
			expect(batchStats.constraints.length).toBeGreaterThan(1);
			expect(batchStats.constraints.every((constraint) => constraint === "first-primary")).toBe(
				true,
			);
		}

		if (isDoTestNamespace(binding)) {
			expect(binding.stubCount).toBeGreaterThan(1);
			expect(
				binding.calls
					.filter((call) => /^(select|pragma)/i.test(call.sql.trim()))
					.every((call) => call.primary === true),
			).toBe(true);
		}
		db.close();
	});
});
