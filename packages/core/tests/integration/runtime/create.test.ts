/**
 * EmDashRuntime.create() — cold-boot initialization
 *
 * Exercises the full static create() path end-to-end against a real
 * in-memory SQLite database: migrations, the parallelized plugin-state +
 * site-info reads, pipeline creation, batched exclusive hook resolution,
 * and cron init. Asserts that the per-phase timing instrumentation still
 * records every phase individually after parallelization.
 */

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DialectAdapter } from "kysely";
import { Kysely, sql, SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import {
	getBylineFieldDefs,
	primeBylineFieldsVersion,
	resetBylineFieldDefsCacheForTests,
} from "../../../src/bylines/field-defs-cache.js";
import { DEFAULT_COMMENT_MODERATOR_PLUGIN_ID } from "../../../src/comments/moderator.js";
import { LockingSqliteAdapter } from "../../../src/database/migration-lock.js";
import {
	isMigrationRequiredError,
	PendingMigrationsError,
} from "../../../src/database/migrations/policy.js";
import {
	createMigrator,
	getExactMigrationStatus,
	MIGRATION_NAMES,
	MigrationLockHeldError,
	MigrationRowLimitError,
	runMigrations,
} from "../../../src/database/migrations/runner.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database as EmDashDatabase } from "../../../src/database/types.js";
import { waitForDeferredTasks } from "../../../src/deferred-tasks.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import type { RuntimeDependencies } from "../../../src/emdash-runtime.js";
import { getI18nConfig, setI18nConfig } from "../../../src/i18n/config.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import type { ContentBeforeSaveHandler } from "../../../src/plugins/types.js";
import { runWithContext } from "../../../src/request-context.js";
import type { RuntimeRoomHost } from "../../../src/rooms/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";

class LockingSqliteDialect extends SqliteDialect {
	override createAdapter(): DialectAdapter {
		return new LockingSqliteAdapter();
	}
}

function createDeps(): RuntimeDependencies {
	return {
		config: {
			database: {
				// Unique entrypoint per test so the module-level dbCache in
				// emdash-runtime.ts never serves a stale instance across tests.
				entrypoint: `test-runtime-create-${randomUUID()}`,
				config: {},
				type: "sqlite",
			},
		},
		plugins: [
			definePlugin({
				id: "test-exclusive-provider",
				version: "1.0.0",
				capabilities: ["content:write", "content:read"],
				hooks: {
					"content:beforeSave": {
						exclusive: true,
						handler: vi.fn() as unknown as ContentBeforeSaveHandler,
					},
				},
			}),
		],
		createDialect: () => new SqliteDialect({ database: new Database(":memory:") }),
		createStorage: null,
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
	};
}

describe("EmDashRuntime.create — cold boot", () => {
	it("does not re-enter native save hooks for content created inside a save hook", async () => {
		const deps = createDeps();
		deps.plugins = [
			definePlugin({
				id: "nested-create",
				version: "1.0.0",
				capabilities: ["content:write"],
				hooks: {
					"content:beforeSave": async (event, ctx) => {
						if (event.content.createCompanion === true) {
							if (!ctx.content?.create) throw new Error("Content write access unavailable");
							await ctx.content.create("posts", { title: "Companion" });
						}
						const content = { ...event.content };
						delete content.createCompanion;
						return { ...content, title: `${String(event.content.title)} [native]` };
					},
				},
			}),
		];
		const runtime = await EmDashRuntime.create(deps);
		try {
			await new SchemaRegistry(runtime.db).createCollection({ slug: "posts", label: "Posts" });
			await new SchemaRegistry(runtime.db).createField("posts", {
				slug: "title",
				label: "Title",
				type: "string",
			});
			const result = await runtime.handleContentCreate("posts", {
				data: { title: "Original", createCompanion: true },
			});
			expect(result).toMatchObject({
				success: true,
				data: { item: { data: { title: "Original [native]" } } },
			});
			const items = await new ContentRepository(runtime.db).findMany("posts", { limit: 10 });
			expect(items.items).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ data: { title: "Original [native]" } }),
					expect.objectContaining({ data: { title: "Companion" } }),
				]),
			);
		} finally {
			await runtime.shutdown();
		}
	});

	it("initializes end-to-end and records each phase's own timing", async () => {
		const timings: Array<{ name: string; dur: number; desc?: string }> = [];
		const runtime = await EmDashRuntime.create(createDeps(), timings);

		try {
			// Every phase records its own entry exactly once.
			const names = timings.map((t) => t.name);
			for (const expected of [
				"rt.db",
				"rt.seedcheck",
				"rt.plugins",
				"rt.site",
				"rt.hookselections",
				"rt.sandbox",
				"rt.hooks",
				"rt.cron",
			]) {
				expect(names.filter((n) => n === expected)).toHaveLength(1);
			}
			// rt.market / rt.registry are not configured — no phantom phases.
			expect(names).not.toContain("rt.market");
			expect(names).not.toContain("rt.registry");
			for (const t of timings) {
				expect(t.dur).toBeGreaterThanOrEqual(0);
				expect(Number.isFinite(t.dur)).toBe(true);
			}

			// Exclusive hooks resolved: sole providers auto-selected, both in
			// memory and persisted to the options table.
			expect(runtime.hooks.getExclusiveSelection("content:beforeSave")).toBe(
				"test-exclusive-provider",
			);
			expect(runtime.hooks.getExclusiveSelection("comment:moderate")).toBe(
				DEFAULT_COMMENT_MODERATOR_PLUGIN_ID,
			);

			const row = await runtime.db
				.selectFrom("options")
				.select("value")
				.where("name", "=", "emdash:exclusive_hook:content:beforeSave")
				.executeTakeFirst();
			expect(row).toBeDefined();
			expect(JSON.parse(row!.value)).toBe("test-exclusive-provider");
		} finally {
			await runtime.stopCron();
		}
	});

	it("builds the room host with the new runtime, drops idle rooms hourly and shuts them down", async () => {
		const host = {
			issueToken: vi.fn(),
			isOpen: vi.fn(),
			save: vi.fn(),
			release: vi.fn(),
			notify: vi.fn(),
			forgetTokens: vi.fn(),
			expireIdle: vi.fn(async () => {}),
			shutdown: vi.fn(async () => {}),
			activate: vi.fn(),
		} satisfies RuntimeRoomHost;
		const deps = createDeps();
		deps.createRoomHost = vi.fn(() => host);
		let now = new Date("2026-11-04T12:30:00Z");
		deps.now = () => now;
		const runtime = await EmDashRuntime.create(deps);
		try {
			expect(deps.createRoomHost).toHaveBeenCalledWith(runtime);
			expect(runtime.rooms).toBe(host);
			expect(host.activate).not.toHaveBeenCalled();

			await runtime.runScheduledTasks();
			expect(host.expireIdle).not.toHaveBeenCalled();
			now = new Date("2026-11-04T13:00:00Z");
			await runtime.runScheduledTasks();
			expect(host.expireIdle).toHaveBeenCalledOnce();
		} finally {
			await runtime.shutdown();
		}
		expect(host.shutdown).toHaveBeenCalledOnce();
	});

	it("leaves stale cron locks to scheduled maintenance instead of writing on cold start", async () => {
		const path = join(tmpdir(), `emdash-cron-cold-${randomUUID()}.db`);
		const fileDeps = () => {
			const deps = createDeps();
			deps.createDialect = () => new SqliteDialect({ database: new Database(path) });
			return deps;
		};
		const readStatus = (runtime: EmDashRuntime) =>
			runtime.db
				.selectFrom("_emdash_cron_tasks")
				.select(["status", "locked_at"])
				.where("id", "=", "stale")
				.executeTakeFirstOrThrow();
		try {
			const first = await EmDashRuntime.create(fileDeps());
			await first.db
				.insertInto("_emdash_cron_tasks")
				.values({
					id: "stale",
					plugin_id: "missing-plugin",
					task_name: "crashed",
					schedule: "@daily",
					next_run_at: "2100-01-01T00:00:00.000Z",
					status: "running",
					locked_at: "2000-01-01T00:00:00.000Z",
				})
				.execute();
			await first.shutdown();

			const cold = await EmDashRuntime.create(fileDeps());
			try {
				await waitForDeferredTasks();
				expect(await readStatus(cold)).toEqual({
					status: "running",
					locked_at: "2000-01-01T00:00:00.000Z",
				});

				await cold.runScheduledTasks();
				expect(await readStatus(cold)).toEqual({ status: "idle", locked_at: null });
			} finally {
				await cold.shutdown();
			}
		} finally {
			await rm(path, { force: true });
		}
	});

	it("creates a runtime without a timings array (backwards compatible)", async () => {
		const runtime = await EmDashRuntime.create(createDeps());
		try {
			expect(runtime.hooks.getExclusiveSelection("content:beforeSave")).toBe(
				"test-exclusive-provider",
			);
		} finally {
			await runtime.stopCron();
		}
	});

	it("runs the MCP route of a built plugin when the sandbox is bypassed", async () => {
		const deps = createDeps();
		deps.plugins = [];
		deps.sandboxBypassed = true;
		deps.sandboxedPluginEntries = [
			{
				id: "bypassed-mcp",
				version: "1.0.0",
				options: {},
				code: `export default {
					routes: {
						echo: {
							permission: "content:read",
							methods: ["POST"],
							handler: async ({ input }) => ({ echoed: input.value }),
						},
					},
				};`,
				capabilities: ["content:read"],
				allowedHosts: [],
				storage: {},
				routes: [
					{
						name: "echo",
						permission: "content:read",
						methods: ["POST"],
					},
				],
				mcp: {
					tools: [
						{
							name: "echo",
							description: "Echo a value.",
							route: "echo",
							permission: "content:read",
							destructive: false,
							inputSchema: z.toJSONSchema(z.object({ value: z.string() }), {
								target: "draft-7",
							}),
							outputSchema: z.toJSONSchema(z.object({ echoed: z.string() }), {
								target: "draft-7",
							}),
						},
					],
				},
			},
		];

		const runtime = await EmDashRuntime.create(deps);
		try {
			const plugin = runtime.configuredPlugins.find(({ id }) => id === "bypassed-mcp");
			const tool = plugin?.mcp?.tools.echo;
			expect(tool?.input.safeParse({ value: "hello" }).success).toBe(true);
			expect(tool?.input.safeParse({ value: 42 }).success).toBe(false);

			const result = await runtime.handlePluginApiRoute(
				"bypassed-mcp",
				"POST",
				"/echo",
				new Request("http://test.local/_emdash/api/plugins/bypassed-mcp/echo", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ value: "hello" }),
				}),
			);
			expect(result).toEqual({ success: true, status: 200, data: { echoed: "hello" } });
		} finally {
			await runtime.shutdown();
		}
	});

	it("repairs historical locale casing from runtime configuration", async () => {
		const previousI18nConfig = getI18nConfig();
		setI18nConfig({ defaultLocale: "zh-TW", locales: ["en", "zh-TW"] });
		const sqlite = new Database(":memory:");
		const setupDb = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: sqlite }),
		});
		await runMigrations(setupDb);
		await sql`
			CREATE TABLE ec_post (
				id TEXT PRIMARY KEY,
				slug TEXT NOT NULL,
				locale TEXT NOT NULL,
				UNIQUE (slug, locale)
			)
		`.execute(setupDb);
		await sql`INSERT INTO ec_post (id, slug, locale) VALUES ('post-1', 'guide', 'zh-tw')`.execute(
			setupDb,
		);
		await new OptionsRepository(setupDb).set("emdash:setup_complete", true);

		const deps = createDeps();
		deps.createDialect = () => new SqliteDialect({ database: sqlite });
		const timings: Array<{ name: string; dur: number; desc?: string }> = [];
		const runtime = await EmDashRuntime.create(deps, timings);

		try {
			const row = await sql<{ locale: string }>`SELECT locale FROM ec_post`.execute(runtime.db);
			expect(row.rows[0]?.locale).toBe("zh-TW");
			expect(await new OptionsRepository(runtime.db).get("emdash:repair_locale_casing")).toBe(
				"1:en,zh-TW",
			);
			expect(timings.map((timing) => timing.name)).toContain("rt.locale");
		} finally {
			await runtime.stopCron();
			await setupDb.destroy();
			setI18nConfig(previousI18nConfig);
		}
	});

	it("repairs casing after configuration changes to a simple lowercase locale", async () => {
		const previousI18nConfig = getI18nConfig();
		setI18nConfig({ defaultLocale: "en", locales: ["en"] });
		const sqlite = new Database(":memory:");
		const setupDb = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: sqlite }),
		});
		await runMigrations(setupDb);
		await sql`
			CREATE TABLE ec_post (
				id TEXT PRIMARY KEY,
				slug TEXT NOT NULL,
				locale TEXT NOT NULL,
				UNIQUE (slug, locale)
			)
		`.execute(setupDb);
		await sql`INSERT INTO ec_post (id, slug, locale) VALUES ('post-1', 'guide', 'EN')`.execute(
			setupDb,
		);
		const options = new OptionsRepository(setupDb);
		await options.set("emdash:setup_complete", true);
		await options.set("emdash:repair_locale_casing", "1:EN");

		const deps = createDeps();
		deps.createDialect = () => new SqliteDialect({ database: sqlite });
		const runtime = await EmDashRuntime.create(deps);

		try {
			const row = await sql<{ locale: string }>`SELECT locale FROM ec_post`.execute(runtime.db);
			expect(row.rows[0]?.locale).toBe("en");
			expect(await new OptionsRepository(runtime.db).get("emdash:repair_locale_casing")).toBe(
				"1:en",
			);
		} finally {
			await runtime.stopCron();
			await setupDb.destroy();
			setI18nConfig(previousI18nConfig);
		}
	});

	it("warns about historical taxonomy locales when the operator manifest is built", async () => {
		const previousI18nConfig = getI18nConfig();
		setI18nConfig(null);
		const sqlite = new Database(":memory:");
		const setupDb = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: sqlite }),
		});
		await runMigrations(setupDb);
		await new OptionsRepository(setupDb).set("emdash:setup_complete", true);
		setI18nConfig({ defaultLocale: "ja", locales: ["ja"] });

		const deps = createDeps();
		deps.createDialect = () => new SqliteDialect({ database: sqlite });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const runtime = await EmDashRuntime.create(deps);

		try {
			expect(warn).not.toHaveBeenCalled();
			await runtime.getManifest();
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining("Taxonomy rows use locales outside the configured locales (ja)"),
			);
			expect(warn).toHaveBeenCalledWith(expect.stringContaining("definitions: en"));
		} finally {
			warn.mockRestore();
			await runtime.stopCron();
			await setupDb.destroy();
			setI18nConfig(previousI18nConfig);
		}
	});

	it("passes normalized site information to the sandbox runner", async () => {
		const sqlite = new Database(":memory:");
		const setupDb = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: sqlite }),
		});
		await runMigrations(setupDb);
		const options = new OptionsRepository(setupDb);
		await options.set("emdash:setup_complete", true);
		await options.set("emdash:site_title", "Example Site");
		await options.set("emdash:site_url", "https://example.com/");
		await options.set("emdash:locale", "nl");

		const runner = {
			isAvailable: () => true,
			isHealthy: () => true,
			load: vi.fn(),
			setEmailSend: vi.fn(),
			terminateAll: vi.fn(),
		};
		const createSandboxRunner = vi.fn(() => runner as never);
		const deps: RuntimeDependencies = {
			...createDeps(),
			createDialect: () => new SqliteDialect({ database: sqlite }),
			sandboxEnabled: true,
			createSandboxRunner,
		};

		const runtime = await EmDashRuntime.create(deps);
		try {
			expect(createSandboxRunner).toHaveBeenCalledWith(
				expect.objectContaining({
					siteInfo: {
						name: "Example Site",
						url: "https://example.com",
						locale: "nl",
						trailingSlash: "ignore",
					},
				}),
			);
		} finally {
			await runtime.stopCron();
			await setupDb.destroy();
		}
	});

	// The init read phase feeds plugin enablement: a plugin marked inactive in
	// _plugin_state must be excluded from the pipeline, so its exclusive hook is
	// never auto-selected. A shared DB seeds the _plugin_state row before
	// create() reads it.
	it("excludes a plugin disabled in _plugin_state from the initial pipeline", async () => {
		const sqlite = new Database(":memory:");
		const setupDb = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: sqlite }),
		});
		await runMigrations(setupDb);
		await setupDb
			.insertInto("_plugin_state")
			.values({ plugin_id: "test-exclusive-provider", version: "1.0.0", status: "inactive" })
			.execute();
		// Mark setup complete so create() doesn't attempt the (test-unavailable)
		// virtual seed module; keeps the run focused on the plugin-state read.
		await setupDb
			.insertInto("options")
			.values({ name: "emdash:setup_complete", value: "true" })
			.execute();

		const deps: RuntimeDependencies = {
			...createDeps(),
			createDialect: () => new SqliteDialect({ database: sqlite }),
		};
		const runtime = await EmDashRuntime.create(deps);
		try {
			// Disabled provider is not in the pipeline -> no candidate -> unselected.
			expect(runtime.hooks.getExclusiveSelection("content:beforeSave")).toBeUndefined();
			// The always-enabled built-in moderator is unaffected.
			expect(runtime.hooks.getExclusiveSelection("comment:moderate")).toBe(
				DEFAULT_COMMENT_MODERATOR_PLUGIN_ID,
			);
		} finally {
			await runtime.stopCron();
			await setupDb.destroy();
		}
	});

	it.each([
		{
			sandboxBypassed: false,
			mode: "sandboxed",
			manifests: [
				"marketplace/market-active/1.2.0/manifest.json",
				"registry/from-registry/2.0.0/manifest.json",
			],
		},
		{
			sandboxBypassed: true,
			mode: "in-process",
			manifests: ["marketplace/market-active/1.2.0/manifest.json"],
		},
	])(
		"loads $mode installed plugins from the plugin states read once at cold start",
		async ({ sandboxBypassed, manifests }) => {
			const sqlite = new Database(":memory:");
			const setupDb = new Kysely<EmDashDatabase>({
				dialect: new SqliteDialect({ database: sqlite }),
			});
			await runMigrations(setupDb);
			await setupDb
				.insertInto("_plugin_state")
				.values([
					{
						plugin_id: "market-active",
						version: "1.0.0",
						marketplace_version: "1.2.0",
						status: "active",
						source: "marketplace",
					},
					{
						plugin_id: "market-inactive",
						version: "1.0.0",
						status: "inactive",
						source: "marketplace",
					},
					{ plugin_id: "from-registry", version: "2.0.0", status: "active", source: "registry" },
				])
				.execute();
			await setupDb
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();

			const pluginStateStatements: string[] = [];
			const prepare = sqlite.prepare.bind(sqlite);
			sqlite.prepare = ((statement: string) => {
				if (statement.includes("_plugin_state")) pluginStateStatements.push(statement);
				return prepare(statement);
			}) as typeof sqlite.prepare;

			const download = vi.fn(() => Promise.reject(new Error("not found")));
			const runner = {
				isAvailable: () => true,
				isHealthy: () => true,
				load: vi.fn(),
				setEmailSend: vi.fn(),
				terminateAll: vi.fn(),
			};
			const base = createDeps();
			const deps: RuntimeDependencies = {
				...base,
				config: {
					...base.config,
					marketplace: "https://marketplace.example.com",
					registry: "https://registry.example.com",
					storage: { entrypoint: `test-storage-${randomUUID()}`, config: {} },
				},
				createDialect: () => new SqliteDialect({ database: sqlite }),
				createStorage: () => ({ download }) as never,
				sandboxEnabled: true,
				sandboxBypassed,
				createSandboxRunner: () => runner as never,
			};

			const runtime = await EmDashRuntime.create(deps);
			try {
				expect(download.mock.calls.map(([key]) => key)).toEqual(expect.arrayContaining(manifests));
				expect(download).toHaveBeenCalledTimes(manifests.length);
				expect(
					pluginStateStatements.filter((s) => s.trimStart().toLowerCase().startsWith("select")),
				).toHaveLength(1);
			} finally {
				await runtime.stopCron();
				await setupDb.destroy();
			}
		},
	);

	// When a coalescing dialect is provided, the cold-start read phase must run
	// on it (one batched round trip), not the singleton. Prove the routing: the
	// coalescing db marks the provider inactive while the singleton leaves it
	// enabled, so reading from the coalescing db excludes the provider and
	// leaves its exclusive hook unselected.
	it("routes the cold-start read phase through createCoalescingDialect", async () => {
		const singletonSqlite = new Database(":memory:");
		const singletonSetup = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: singletonSqlite }),
		});
		await runMigrations(singletonSetup);
		await singletonSetup
			.insertInto("options")
			.values({ name: "emdash:setup_complete", value: "true" })
			.execute();

		const coalescingSqlite = new Database(":memory:");
		const coalescingSetup = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: coalescingSqlite }),
		});
		await runMigrations(coalescingSetup);
		await coalescingSetup
			.insertInto("_plugin_state")
			.values({ plugin_id: "test-exclusive-provider", version: "1.0.0", status: "inactive" })
			.execute();
		await coalescingSetup
			.insertInto("options")
			.values({ name: "emdash:setup_complete", value: "true" })
			.execute();

		let coalescingCalls = 0;
		const deps: RuntimeDependencies = {
			...createDeps(),
			createDialect: () => new SqliteDialect({ database: singletonSqlite }),
			createCoalescingDialect: () => {
				coalescingCalls += 1;
				return new SqliteDialect({ database: coalescingSqlite });
			},
		};
		const runtime = await EmDashRuntime.create(deps);
		try {
			// The read phase built exactly one coalescing connection...
			expect(coalescingCalls).toBe(1);
			// ...and read plugin state from it (provider inactive there), so the
			// provider is excluded and its exclusive hook is unselected. Reading
			// from the singleton (provider enabled) would have selected it.
			expect(runtime.hooks.getExclusiveSelection("content:beforeSave")).toBeUndefined();
		} finally {
			await runtime.stopCron();
			// create() destroys the read connection, which closes coalescingSqlite;
			// the setup handles may already be closed.
			try {
				await singletonSetup.destroy();
			} catch {
				// already closed
			}
			try {
				await coalescingSetup.destroy();
			} catch {
				// already closed
			}
		}
	});

	it("resolves exclusive hooks from selections read in the cold-start batch", async () => {
		const provider = (id: string) =>
			definePlugin({
				id,
				version: "1.0.0",
				capabilities: ["content:write", "content:read"],
				hooks: {
					"content:beforeSave": {
						exclusive: true,
						handler: vi.fn() as unknown as ContentBeforeSaveHandler,
					},
				},
			});
		const migratedDb = async (selection: string) => {
			const sqlite = new Database(":memory:");
			const setup = new Kysely<EmDashDatabase>({
				dialect: new SqliteDialect({ database: sqlite }),
			});
			await runMigrations(setup);
			await setup
				.insertInto("options")
				.values([
					{ name: "emdash:setup_complete", value: "true" },
					{
						name: "emdash:exclusive_hook:content:beforeSave",
						value: JSON.stringify(selection),
					},
				])
				.execute();
			return { sqlite, setup };
		};
		const singleton = await migratedDb("provider-a");
		const coalescing = await migratedDb("provider-b");

		const runtime = await EmDashRuntime.create({
			...createDeps(),
			plugins: [provider("provider-a"), provider("provider-b")],
			createDialect: () => new SqliteDialect({ database: singleton.sqlite }),
			createCoalescingDialect: () => new SqliteDialect({ database: coalescing.sqlite }),
		});
		try {
			expect(runtime.hooks.getExclusiveSelection("content:beforeSave")).toBe("provider-b");
		} finally {
			await runtime.stopCron();
			for (const handle of [singleton.setup, coalescing.setup]) {
				try {
					await handle.destroy();
				} catch {
					// already closed
				}
			}
		}
	});

	// In auto mode the latest-migration check rides in the cold-start batch on
	// the coalescing connection, so a migrated database pays no separate
	// migration round trip on the singleton.
	describe("migration check folded into the cold-start batch", () => {
		const MIGRATION_CHECK_SQL = /from "_emdash_migrations"/i;

		// One in-memory database behind both connections. create() destroys the
		// coalescing connection, which would close it, so close is stubbed.
		const sharedDatabase = () => {
			const sqlite = new Database(":memory:");
			vi.spyOn(sqlite, "close").mockImplementation(() => {});
			return sqlite;
		};

		// Records the SQL each connection prepares. Kysely's SqliteDialect calls
		// prepare() on the database it was given, so wrapping the handle per
		// connection tells the two apart.
		const recordingHandle = (sqlite: Database, log: string[]) =>
			new Proxy(sqlite, {
				get(target, prop, receiver) {
					if (prop === "prepare") {
						return (sqlText: string) => {
							log.push(sqlText);
							return target.prepare(sqlText);
						};
					}
					const value: unknown = Reflect.get(target, prop, receiver);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});

		it("skips the singleton's migration check on a migrated database", async () => {
			const sqlite = sharedDatabase();
			await runMigrations(
				new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: sqlite }) }),
			);
			await new OptionsRepository(
				new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: sqlite }) }),
			).set("emdash:setup_complete", true);

			const singletonSql: string[] = [];
			const coalescingSql: string[] = [];
			const timings: Array<{ name: string; dur: number; desc?: string }> = [];
			const runtime = await EmDashRuntime.create(
				{
					...createDeps(),
					createDialect: () =>
						new SqliteDialect({ database: recordingHandle(sqlite, singletonSql) }),
					createCoalescingDialect: () =>
						new SqliteDialect({ database: recordingHandle(sqlite, coalescingSql) }),
				},
				timings,
			);
			try {
				expect(coalescingSql.filter((s) => MIGRATION_CHECK_SQL.test(s))).toHaveLength(1);
				const migrationCheck = coalescingSql.find((s) => MIGRATION_CHECK_SQL.test(s))!;
				expect(migrationCheck).not.toMatch(/count\s*\(/i);
				expect(migrationCheck).toMatch(/where\s+name\s*=\s*\?/i);
				expect(singletonSql.filter((s) => MIGRATION_CHECK_SQL.test(s))).toHaveLength(0);
				// The cold-start reads ran once, in the batch with the migration check.
				expect(timings.filter((t) => t.name === "rt.plugins")).toHaveLength(1);
				expect(timings.filter((t) => t.name === "rt.seedcheck")).toHaveLength(1);
			} finally {
				await runtime.stopCron();
			}
		});

		it("migrates a fresh database, then repeats the cold-start reads", async () => {
			const sqlite = sharedDatabase();
			const timings: Array<{ name: string; dur: number; desc?: string }> = [];
			const runtime = await EmDashRuntime.create(
				{
					...createDeps(),
					createDialect: () => new SqliteDialect({ database: sqlite }),
					createCoalescingDialect: () => new SqliteDialect({ database: sqlite }),
				},
				timings,
			);
			try {
				const applied = await sql<{ count: number }>`
					SELECT COUNT(*) AS count FROM _emdash_migrations
				`.execute(runtime.db);
				expect(Number(applied.rows[0]?.count)).toBe(MIGRATION_NAMES.length);
				// The first pass ran before the tables existed; the reads ran again
				// once the policy had migrated.
				expect(timings.filter((t) => t.name === "rt.plugins")).toHaveLength(2);
				expect(timings.filter((t) => t.name === "rt.seedcheck")).toHaveLength(2);
			} finally {
				await runtime.stopCron();
			}
		});

		it("falls back to the singleton's migration check when the latest-migration read fails", async () => {
			const sqlite = sharedDatabase();
			await runMigrations(
				new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: sqlite }) }),
			);
			const singletonSql: string[] = [];
			const failingCheck = new Proxy(sqlite, {
				get(target, prop, receiver) {
					if (prop === "prepare") {
						return (sqlText: string) => {
							if (MIGRATION_CHECK_SQL.test(sqlText)) throw new Error("connection reset");
							return target.prepare(sqlText);
						};
					}
					const value: unknown = Reflect.get(target, prop, receiver);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const timings: Array<{ name: string; dur: number; desc?: string }> = [];
			const runtime = await EmDashRuntime.create(
				{
					...createDeps(),
					createDialect: () =>
						new SqliteDialect({ database: recordingHandle(sqlite, singletonSql) }),
					createCoalescingDialect: () => new SqliteDialect({ database: failingCheck }),
				},
				timings,
			);
			try {
				expect(singletonSql.filter((s) => MIGRATION_CHECK_SQL.test(s))).toHaveLength(1);
				expect(timings.filter((t) => t.name === "rt.plugins")).toHaveLength(2);
			} finally {
				await runtime.stopCron();
			}
		});

		it("leaves check mode's exact status check on the singleton", async () => {
			const sqlite = sharedDatabase();
			await runMigrations(
				new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: sqlite }) }),
			);
			const singletonSql: string[] = [];
			const coalescingSql: string[] = [];
			const runtime = await EmDashRuntime.create({
				...createDeps(),
				migrationMode: "check",
				createDialect: () => new SqliteDialect({ database: recordingHandle(sqlite, singletonSql) }),
				createCoalescingDialect: () =>
					new SqliteDialect({ database: recordingHandle(sqlite, coalescingSql) }),
			});
			try {
				expect(singletonSql.some((s) => MIGRATION_CHECK_SQL.test(s))).toBe(true);
				expect(coalescingSql.some((s) => MIGRATION_CHECK_SQL.test(s))).toBe(false);
			} finally {
				await runtime.stopCron();
			}
		});

		it("touches neither connection while backing off after a failed migration", async () => {
			// Leave a real pending migration, then reject its bookkeeping write.
			const sqlite = sharedDatabase();
			const setupDb = new Kysely<EmDashDatabase>({
				dialect: new SqliteDialect({ database: sqlite }),
			});
			await createMigrator(setupDb).migrateTo(MIGRATION_NAMES.at(-2)!);
			await sql`
				CREATE TRIGGER fail_migration BEFORE INSERT ON _emdash_migrations
				BEGIN SELECT RAISE(ABORT, 'migration bookkeeping unavailable'); END
			`.execute(setupDb);

			const singletonSql: string[] = [];
			const coalescingSql: string[] = [];
			const deps: RuntimeDependencies = {
				...createDeps(),
				createDialect: () => new SqliteDialect({ database: recordingHandle(sqlite, singletonSql) }),
				createCoalescingDialect: () =>
					new SqliteDialect({ database: recordingHandle(sqlite, coalescingSql) }),
			};

			await expect(EmDashRuntime.create(deps)).rejects.toThrow(/Migration failed/i);
			singletonSql.length = 0;
			coalescingSql.length = 0;

			await expect(EmDashRuntime.create(deps)).rejects.toThrow(/backing off/i);
			expect(singletonSql).toEqual([]);
			expect(coalescingSql).toEqual([]);
		});

		it("skips the migration check when the database is already cached", async () => {
			const sqlite = sharedDatabase();
			await runMigrations(
				new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: sqlite }) }),
			);
			const coalescingSql: string[] = [];
			const deps: RuntimeDependencies = {
				...createDeps(),
				createDialect: () => new SqliteDialect({ database: sqlite }),
				createCoalescingDialect: () =>
					new SqliteDialect({ database: recordingHandle(sqlite, coalescingSql) }),
			};

			const first = await EmDashRuntime.create(deps);
			await first.stopCron();
			coalescingSql.length = 0;

			const timings: Array<{ name: string; dur: number; desc?: string }> = [];
			const second = await EmDashRuntime.create(deps, timings);
			try {
				expect(coalescingSql.filter((s) => MIGRATION_CHECK_SQL.test(s))).toHaveLength(0);
				// The cold-start reads still ran once, on the coalescing connection.
				expect(timings.filter((t) => t.name === "rt.plugins")).toHaveLength(1);
				expect(coalescingSql.length).toBeGreaterThan(0);
			} finally {
				await second.stopCron();
			}
		});

		it("re-reads from the primary singleton when folded reads hit a lagging replica", async () => {
			const primarySqlite = sharedDatabase();
			const primarySetup = new Kysely<EmDashDatabase>({
				dialect: new SqliteDialect({ database: primarySqlite }),
			});
			await runMigrations(primarySetup);
			await primarySetup
				.insertInto("_plugin_state")
				.values({ plugin_id: "test-exclusive-provider", version: "1.0.0", status: "inactive" })
				.execute();
			await primarySetup
				.insertInto("options")
				.values({ name: "emdash:setup_complete", value: "true" })
				.execute();

			const laggingReplica = sharedDatabase();
			const runtime = await EmDashRuntime.create({
				...createDeps(),
				createDialect: () => new SqliteDialect({ database: primarySqlite }),
				createCoalescingDialect: () => new SqliteDialect({ database: laggingReplica }),
			});
			try {
				expect(runtime.hooks.getExclusiveSelection("content:beforeSave")).toBeUndefined();
			} finally {
				await runtime.stopCron();
			}
		});

		it("primes the byline field-definitions cache during cold-start reads", async () => {
			resetBylineFieldDefsCacheForTests();
			const sqlite = sharedDatabase();
			await runMigrations(
				new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: sqlite }) }),
			);
			const coalescingSql: string[] = [];
			const postInitSql: string[] = [];
			const deps: RuntimeDependencies = {
				...createDeps(),
				createDialect: () => new SqliteDialect({ database: sqlite }),
				createCoalescingDialect: () =>
					new SqliteDialect({ database: recordingHandle(sqlite, coalescingSql) }),
			};

			const runtime = await EmDashRuntime.create(deps);
			try {
				expect(coalescingSql.some((s) => s.includes("_emdash_byline_fields"))).toBe(true);
				const readDb = new Kysely<EmDashDatabase>({
					dialect: new SqliteDialect({ database: recordingHandle(sqlite, postInitSql) }),
				});
				await runWithContext({ editMode: false }, async () => {
					primeBylineFieldsVersion(0);
					expect(await getBylineFieldDefs(readDb)).toEqual([]);
				});
				expect(postInitSql).toEqual([]);
			} finally {
				resetBylineFieldDefsCacheForTests();
				await runtime.stopCron();
			}
		});

		it("treats a missing byline fields table as non-fatal during manual-mode priming", async () => {
			resetBylineFieldDefsCacheForTests();
			const sqlite = sharedDatabase();
			const setupDb = new Kysely<EmDashDatabase>({
				dialect: new SqliteDialect({ database: sqlite }),
			});
			await runMigrations(setupDb);
			await new OptionsRepository(setupDb).set("emdash:setup_complete", true);
			await sql`DROP TABLE _emdash_byline_fields`.execute(setupDb);
			const coalescingSql: string[] = [];

			const runtime = await EmDashRuntime.create({
				...createDeps(),
				migrationMode: "manual",
				createDialect: () => new SqliteDialect({ database: sqlite }),
				createCoalescingDialect: () =>
					new SqliteDialect({ database: recordingHandle(sqlite, coalescingSql) }),
			});
			try {
				expect(coalescingSql.some((s) => s.includes("_emdash_byline_fields"))).toBe(true);
			} finally {
				resetBylineFieldDefsCacheForTests();
				await runtime.stopCron();
			}
		});

		it("skips eager byline field-definitions priming when no coalescing dialect is configured", async () => {
			resetBylineFieldDefsCacheForTests();
			const sqlite = sharedDatabase();
			await runMigrations(
				new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: sqlite }) }),
			);
			const singletonSql: string[] = [];
			const runtime = await EmDashRuntime.create({
				...createDeps(),
				createDialect: () => new SqliteDialect({ database: recordingHandle(sqlite, singletonSql) }),
				createCoalescingDialect: undefined,
			});
			try {
				expect(singletonSql.some((s) => s.includes("_emdash_byline_fields"))).toBe(false);
			} finally {
				resetBylineFieldDefsCacheForTests();
				await runtime.stopCron();
			}
		});
	});

	// A failed migration must not be retried on every create() call: on
	// Workers each request in a warm isolate re-enters create(), and without
	// a backoff every request re-runs the failing migration against the
	// database (#1744). The failure is remembered per database entrypoint
	// and re-attempts are skipped for a backoff window.
	it("backs off after a migration failure instead of retrying immediately", async () => {
		// A database whose pending migration cannot record its completion.
		const sqlite = new Database(":memory:");
		const setupDb = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: sqlite }),
		});
		await createMigrator(setupDb).migrateTo(MIGRATION_NAMES.at(-2)!);
		await sql`
			CREATE TRIGGER fail_migration BEFORE INSERT ON _emdash_migrations
			BEGIN SELECT RAISE(ABORT, 'migration bookkeeping unavailable'); END
		`.execute(setupDb);

		let dialectCalls = 0;
		const deps: RuntimeDependencies = {
			...createDeps(),
			createDialect: () => {
				dialectCalls += 1;
				return new SqliteDialect({ database: sqlite });
			},
		};

		await expect(EmDashRuntime.create(deps)).rejects.toThrow(/Migration failed/i);
		expect(dialectCalls).toBe(1);

		// An immediate retry (same entrypoint → same failure record) must
		// fail fast without building a new connection or touching the db.
		await expect(EmDashRuntime.create(deps)).rejects.toThrow(/backing off/i);
		expect(dialectCalls).toBe(1);
	});

	it("backs off behind a migration lock that was left long ago", async () => {
		const sqlite = new Database(":memory:");
		const setupDb = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: sqlite }),
		});
		await runMigrations(setupDb);
		await sql`DELETE FROM _emdash_migrations WHERE name = ${MIGRATION_NAMES.at(-1)}`.execute(
			setupDb,
		);
		await sql`UPDATE _emdash_migrations_lock SET is_locked = ${Date.now() - 10 * 60_000}`.execute(
			setupDb,
		);

		let dialectCalls = 0;
		const deps: RuntimeDependencies = {
			...createDeps(),
			createDialect: () => {
				dialectCalls += 1;
				return new LockingSqliteDialect({ database: sqlite });
			},
		};

		await expect(EmDashRuntime.create(deps)).rejects.toBeInstanceOf(MigrationLockHeldError);
		const backedOff = EmDashRuntime.create(deps);
		await expect(backedOff).rejects.toThrow(/backing off/i);
		await expect(backedOff).rejects.toSatisfy(isMigrationRequiredError);
		expect(dialectCalls).toBe(1);
	});

	describe("a datetime migration over the Worker row limit", () => {
		const ROWS = 5_001;
		let path = "";

		beforeEach(async () => {
			path = join(tmpdir(), `emdash-row-limit-${randomUUID()}.db`);
			const sqlite = new Database(path);
			const setupDb = new Kysely<EmDashDatabase>({
				dialect: new SqliteDialect({ database: sqlite }),
			});
			const { error } = await createMigrator(setupDb).migrateTo("078_menu_item_translation_groups");
			if (error) throw error;
			await new SchemaRegistry(setupDb).createCollection({ slug: "posts", label: "Posts" });
			await sql`
				WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${ROWS})
				INSERT INTO ec_posts (id, slug, status, created_at, updated_at, version, locale, translation_group)
				SELECT 'post-' || i, 'post-' || i, 'draft', '2012-09-12T18:00:00', '2012-09-12T18:00:00', 1, 'en', 'post-' || i
				FROM n
			`.execute(setupDb);
			await setupDb.destroy();
		});

		afterEach(async () => {
			vi.unstubAllEnvs();
			vi.unstubAllGlobals();
			await rm(path, { force: true });
		});

		async function pendingMigrations(): Promise<string[]> {
			const db = new Kysely<EmDashDatabase>({
				dialect: new SqliteDialect({ database: new Database(path) }),
			});
			try {
				return (await getExactMigrationStatus(db)).pending;
			} finally {
				await db.destroy();
			}
		}

		it("is left pending on a deployed Worker and answered as waiting for migrations", async () => {
			let dialectCalls = 0;
			const deps: RuntimeDependencies = {
				...createDeps(),
				createDialect: () => {
					dialectCalls += 1;
					return new SqliteDialect({ database: new Database(path) });
				},
			};
			vi.stubEnv("DEV", false);
			vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });

			await expect(EmDashRuntime.create(deps)).rejects.toBeInstanceOf(MigrationRowLimitError);
			const backedOff: unknown = await EmDashRuntime.create(deps).catch((error: unknown) => error);

			expect(isMigrationRequiredError(backedOff)).toBe(true);
			expect(dialectCalls).toBe(1);
			expect((await pendingMigrations())[0]).toBe("079_datetime_normalization");
		});

		it("is applied at startup outside a Worker", async () => {
			const deps: RuntimeDependencies = {
				...createDeps(),
				createDialect: () => new SqliteDialect({ database: new Database(path) }),
			};
			vi.stubEnv("DEV", false);

			const runtime = await EmDashRuntime.create(deps);
			await runtime.stopCron();

			expect(await pendingMigrations()).toEqual([]);
		}, 60_000);
	});

	it("retries immediately after an error reading migration state", async () => {
		const unavailable = new Database(":memory:");
		unavailable.close();
		const healthy = new Database(":memory:");
		await runMigrations(
			new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: healthy }) }),
		);

		let dialectCalls = 0;
		const deps: RuntimeDependencies = {
			...createDeps(),
			createDialect: () => {
				dialectCalls += 1;
				return new SqliteDialect({ database: dialectCalls === 1 ? unavailable : healthy });
			},
		};

		await expect(EmDashRuntime.create(deps)).rejects.toThrow();
		await expect(EmDashRuntime.create(deps)).resolves.toBeInstanceOf(EmDashRuntime);
		expect(dialectCalls).toBe(2);
	});

	it("rechecks pending migrations without entering migration-failure backoff", async () => {
		let dialectCalls = 0;
		const deps: RuntimeDependencies = {
			...createDeps(),
			migrationMode: "check",
			createDialect: () => {
				dialectCalls += 1;
				return new SqliteDialect({ database: new Database(":memory:") });
			},
		};

		await expect(EmDashRuntime.create(deps)).rejects.toBeInstanceOf(PendingMigrationsError);
		await expect(EmDashRuntime.create(deps)).rejects.toBeInstanceOf(PendingMigrationsError);
		expect(dialectCalls).toBe(2);
	});

	it("rejects an empty database in manual migration mode", async () => {
		const deps: RuntimeDependencies = {
			...createDeps(),
			migrationMode: "manual",
		};

		await expect(EmDashRuntime.create(deps)).rejects.toThrow(/no such table/i);
	});

	// A per-request isolated db (playground / DO preview) must never be
	// auto-seeded. With an isolated, empty, not-set-up db, a broken guard would
	// run the gate (rt.seedcheck appears) and attempt a seed; assert neither
	// happens.
	it("does not run the auto-seed gate for an isolated request db", async () => {
		const sqlite = new Database(":memory:");
		const isolated = new Kysely<EmDashDatabase>({
			dialect: new SqliteDialect({ database: sqlite }),
		});
		await runMigrations(isolated);
		// Sentinel: mark the configured provider inactive ONLY in the isolated
		// db. If create() reads plugin state from this db (proving it honored
		// ctx.db), the provider is excluded and its exclusive hook is unselected.
		// If it silently used a different db, the provider would be selected and
		// the assertion below would fail — so this proves the routing, which a
		// bare "collections still 0" check cannot.
		await isolated
			.insertInto("_plugin_state")
			.values({ plugin_id: "test-exclusive-provider", version: "1.0.0", status: "inactive" })
			.execute();
		// Empty + not set up: this is exactly the state that WOULD seed on the
		// configured-singleton path. The guard must skip it for an isolated db.
		const before = await isolated
			.selectFrom("_emdash_collections")
			.select((eb) => eb.fn.countAll<number>().as("count"))
			.executeTakeFirstOrThrow();
		expect(before.count).toBe(0);

		const timings: Array<{ name: string; dur: number; desc?: string }> = [];
		const runtime = await runWithContext(
			{ editMode: false, db: isolated, dbIsIsolated: true },
			() => EmDashRuntime.create(createDeps(), timings),
		);
		try {
			// create() read plugin state from the ISOLATED db (honored ctx.db):
			// the sentinel inactive row excluded the provider from the pipeline.
			expect(runtime.hooks.getExclusiveSelection("content:beforeSave")).toBeUndefined();
			// Guard skipped the gate entirely: no rt.seedcheck phase.
			expect(timings.map((t) => t.name)).not.toContain("rt.seedcheck");
			// And nothing was seeded onto the borrowed db.
			const after = await isolated
				.selectFrom("_emdash_collections")
				.select((eb) => eb.fn.countAll<number>().as("count"))
				.executeTakeFirstOrThrow();
			expect(after.count).toBe(0);
		} finally {
			await runtime.stopCron();
			await isolated.destroy();
		}
	});
});
