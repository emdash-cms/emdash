import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SqliteDialect } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { waitForDeferredTasks } from "../../../src/deferred-tasks.js";
import { EmDashRuntime, type RuntimeDependencies } from "../../../src/emdash-runtime.js";
import { definePlugin, definePluginRoute } from "../../../src/plugins/define-plugin.js";
import { PluginStateRepository } from "../../../src/plugins/state.js";
import type { PluginContext } from "../../../src/plugins/types.js";
import { runWithContext } from "../../../src/request-context.js";
import { getSiteSettings, invalidateSiteSettingsCache } from "../../../src/settings/index.js";

const pluginId = "refreshable-plugin";
const runtimes: EmDashRuntime[] = [];
const paths: string[] = [];

function databasePath() {
	const path = join(tmpdir(), `emdash-plugin-refresh-${randomUUID()}.db`);
	paths.push(path);
	return path;
}

function deps(
	path: string,
	entrypoint: string,
	handlers: { activate: number; deactivate: number },
	database?: Database,
): RuntimeDependencies {
	return {
		config: { database: { entrypoint, config: {}, type: "sqlite" } },
		plugins: [
			definePlugin({
				id: pluginId,
				version: "1.0.0",
				capabilities: ["media:read"],
				routes: {
					health: definePluginRoute({ public: true, handler: async () => ({ ok: true }) }),
				},
				hooks: {
					"media:afterUpload": async () => {},
					"plugin:activate": async (_event, _ctx: PluginContext) => {
						handlers.activate++;
					},
					"plugin:deactivate": async (_event, _ctx: PluginContext) => {
						handlers.deactivate++;
					},
				},
			}),
		],
		createDialect: () => new SqliteDialect({ database: database ?? new Database(path) }),
		createStorage: null,
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
	};
}

async function route(runtime: EmDashRuntime) {
	return runtime.handlePluginApiRoute(
		pluginId,
		"GET",
		"health",
		new Request("https://example.test/health"),
	);
}

async function mediaHook(runtime: EmDashRuntime) {
	return runtime.hooks.runMediaAfterUpload({
		id: "media-1",
		filename: "file.txt",
		mimeType: "text/plain",
		size: 1,
		url: "https://example.test/file.txt",
		createdAt: new Date().toISOString(),
	});
}

afterEach(async () => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	for (const runtime of runtimes.splice(0)) {
		await runtime.shutdown();
		await runtime.db.destroy();
	}
	await Promise.all(paths.splice(0).map((path) => rm(path, { force: true })));
});

describe("runtime plugin state refresh", () => {
	it("refreshes an independent warm runtime immediately without replaying lifecycle hooks", async () => {
		const path = databasePath();
		const entrypoint = randomUUID();
		const database = new Database(path);
		const writerLifecycle = { activate: 0, deactivate: 0 };
		const readerLifecycle = { activate: 0, deactivate: 0 };
		const writer = await EmDashRuntime.create(deps(path, entrypoint, writerLifecycle, database));
		runtimes.push(writer);
		const reader = await EmDashRuntime.create(deps(path, entrypoint, readerLifecycle, database));
		runtimes.push(reader);

		expect((await route(reader)).success).toBe(true);
		await writer.handlePluginDisable(pluginId);
		expect((await route(reader)).success).toBe(true);

		await reader.ensurePluginStateFresh();
		expect((await route(reader)).success).toBe(false);
		expect(await mediaHook(reader)).toHaveLength(0);
		expect(readerLifecycle.deactivate).toBe(0);
		expect(writerLifecycle.deactivate).toBe(1);

		await writer.handlePluginEnable(pluginId);
		await reader.ensurePluginStateFresh();
		expect((await route(reader)).success).toBe(true);
		expect(await mediaHook(reader)).toHaveLength(1);
		expect(readerLifecycle.activate).toBe(0);
		expect(writerLifecycle.activate).toBe(2);
	}, 15_000);

	it("refreshes the hook pipeline from anonymous settings revalidation", async () => {
		const path = databasePath();
		const entrypoint = randomUUID();
		const database = new Database(path);
		const lifecycle = { activate: 0, deactivate: 0 };
		const runtime = await EmDashRuntime.create(deps(path, entrypoint, lifecycle, database));
		runtimes.push(runtime);
		invalidateSiteSettingsCache();

		let releaseRefresh!: () => void;
		let refreshGate: Promise<void> | undefined;
		let refreshStarted = () => {};
		let refreshReached = Promise.resolve();
		const readSettings = () =>
			runWithContext(
				{
					db: runtime.db,
					editMode: false,
					onPluginStateGeneration: async (generation) => {
						if (refreshGate) refreshStarted();
						if (refreshGate) await refreshGate;
						await runtime.ensurePluginStateFresh({ generation });
					},
				},
				() => getSiteSettings(),
			);

		try {
			await readSettings();
			await waitForDeferredTasks();
			expect((await mediaHook(runtime)).length).toBe(1);

			const state = await new PluginStateRepository(runtime.db).get(pluginId);
			expect(state).not.toBeNull();
			await new PluginStateRepository(runtime.db).disable(pluginId, state!.version);

			const now = Date.now();
			vi.spyOn(Date, "now").mockReturnValue(now + 30_000);
			const gate = new Promise<void>((resolve) => {
				releaseRefresh = resolve;
			});
			refreshGate = gate;
			refreshReached = new Promise<void>((resolve) => {
				refreshStarted = resolve;
			});
			const staleSettings = await readSettings();
			expect(staleSettings).toEqual(await readSettings());
			await refreshReached;
			expect(await mediaHook(runtime)).toHaveLength(1);

			releaseRefresh();
			await waitForDeferredTasks();
			expect(await mediaHook(runtime)).toHaveLength(0);
		} finally {
			releaseRefresh?.();
			await waitForDeferredTasks();
			invalidateSiteSettingsCache();
		}
	}, 15_000);

	it("does not run deactivation twice when refresh observes the committed disable first", async () => {
		const path = databasePath();
		const entrypoint = randomUUID();
		const database = new Database(path);
		const lifecycle = { activate: 0, deactivate: 0 };
		const runtime = await EmDashRuntime.create(deps(path, entrypoint, lifecycle, database));
		runtimes.push(runtime);

		expect((await route(runtime)).success).toBe(true);
		expect(lifecycle.activate).toBe(1);
		const repository = new PluginStateRepository(runtime.db);
		const state = await repository.get(pluginId);
		expect(state).not.toBeNull();
		await repository.disable(pluginId, state!.version);
		const generation = repository.getLastWrittenGeneration();
		expect(generation).toBeDefined();

		await runtime.ensurePluginStateFresh();
		expect((await route(runtime)).success).toBe(false);
		expect(lifecycle.deactivate).toBe(0);
		await runtime.setPluginStatus(pluginId, "inactive", generation);
		expect(lifecycle.deactivate).toBe(1);

		await runtime.refreshPluginState(undefined, generation);
		expect(lifecycle.deactivate).toBe(1);
		expect(await mediaHook(runtime)).toHaveLength(0);
	}, 30_000);

	it("logs and retains the last state on a snapshot read error, then recovers", async () => {
		const path = databasePath();
		const entrypoint = randomUUID();
		const database = new Database(path);
		const writer = await EmDashRuntime.create(
			deps(path, entrypoint, { activate: 0, deactivate: 0 }, database),
		);
		runtimes.push(writer);
		const reader = await EmDashRuntime.create(
			deps(path, entrypoint, { activate: 0, deactivate: 0 }, database),
		);
		runtimes.push(reader);
		const error = vi.spyOn(console, "error").mockImplementation(() => {});

		await writer.handlePluginDisable(pluginId);
		database.exec('ALTER TABLE "_plugin_state" RENAME TO "_plugin_state_unavailable"');
		database.exec(
			'UPDATE "options" SET "value" = \'2\' WHERE "name" = \'emdash:plugins:generation\'',
		);
		await expect(reader.refreshPluginState(pluginId)).rejects.toThrow();
		await reader.ensurePluginStateFresh();
		expect(error).toHaveBeenCalledWith(
			"EmDash: Failed to refresh plugin state; retaining the last applied state:",
			expect.anything(),
		);
		expect((await route(reader)).success).toBe(true);

		database.exec('ALTER TABLE "_plugin_state_unavailable" RENAME TO "_plugin_state"');
		database.exec(
			'UPDATE "options" SET "value" = \'3\' WHERE "name" = \'emdash:plugins:generation\'',
		);
		await reader.ensurePluginStateFresh();
		expect((await route(reader)).success).toBe(false);
	}, 15_000);

	it("throttles signed-in checks but not writes or configured plugin routes", async () => {
		const path = databasePath();
		const entrypoint = randomUUID();
		const database = new Database(path);
		const runtime = await EmDashRuntime.create(
			deps(path, entrypoint, { activate: 0, deactivate: 0 }, database),
		);
		runtimes.push(runtime);
		const optionsQueries = () =>
			vi.mocked(database.prepare).mock.calls.filter(([query]) => query.includes('"options"'))
				.length;
		vi.spyOn(database, "prepare");
		vi.useFakeTimers({ toFake: ["Date"] });

		await runtime.ensurePluginStateFresh({ generation: 0n });
		expect(optionsQueries()).toBe(0);
		await runtime.ensurePluginStateFresh({ throttle: true });
		await runtime.ensurePluginStateFresh({ throttle: true });
		expect(optionsQueries()).toBe(1);
		vi.advanceTimersByTime(1_000);
		await runtime.ensurePluginStateFresh({ throttle: true });
		expect(optionsQueries()).toBe(2);

		await runtime.ensurePluginStateFresh({ throttle: false });
		await runtime.ensurePluginStateFresh({ throttle: false });
		expect(optionsQueries()).toBe(4);

		await runtime.refreshPluginState(pluginId);
		expect((await route(runtime)).success).toBe(true);
		await runtime.refreshPluginState(pluginId);
		expect(optionsQueries()).toBe(6);
	}, 15_000);

	it("does not query sites without plugin sources", async () => {
		const sqlite = new Database(":memory:");
		const runtime = await EmDashRuntime.create({
			config: { database: { entrypoint: randomUUID(), config: {}, type: "sqlite" } },
			plugins: [],
			createDialect: () => new SqliteDialect({ database: sqlite }),
			createStorage: null,
			sandboxEnabled: false,
			sandboxedPluginEntries: [],
			createSandboxRunner: null,
		});
		runtimes.push(runtime);
		const prepare = vi.spyOn(sqlite, "prepare");
		await runtime.ensurePluginStateFresh();
		expect(prepare.mock.calls.some(([query]) => query.includes('"_plugin_state"'))).toBe(false);
	});
});
