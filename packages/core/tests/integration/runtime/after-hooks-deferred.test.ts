/**
 * afterDelete / afterUnpublish hooks must be deferred through `after()`.
 *
 * On Cloudflare Workers, a promise that isn't handed to the host's
 * lifetime extender (`waitUntil`, which `after()` wraps) is canceled the
 * moment the HTTP response is returned. `afterSave` and `afterPublish`
 * already defer their hook dispatch through `after()`; `afterDelete` and
 * `afterUnpublish` historically did not — they fired the hook promise and
 * forgot it. A plugin doing real I/O in those hooks (storage cleanup,
 * search-index removal) would have that work killed mid-flight, which on
 * Workers can wedge the plugin-storage backend and hang every subsequent
 * request in the isolate.
 *
 * These tests pin the contract: deleting or unpublishing content schedules
 * the hook work via `after()` instead of running it inline-and-abandoned.
 */

import { randomUUID } from "node:crypto";

import { SqliteDialect } from "kysely";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

// Capture-only stub for `after()`: record the deferred task without running
// it, so a test can assert the work was scheduled (not abandoned) and then
// flush it deliberately. Mirrors how Workers holds the promise via waitUntil.
const { deferred } = vi.hoisted(() => ({ deferred: [] as Array<() => void | Promise<void>> }));
vi.mock("../../../src/after.js", () => ({
	after: (fn: () => void | Promise<void>) => {
		deferred.push(fn);
	},
}));

import { ContentRepository } from "../../../src/database/repositories/content.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import type { RuntimeDependencies } from "../../../src/emdash-runtime.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import type {
	ContentAfterDeleteHandler,
	ContentBeforeDeleteHandler,
	ContentAfterPublishHandler,
	ContentAfterRestoreHandler,
	ContentAfterScheduleHandler,
	ContentAfterUnpublishHandler,
	ContentAfterUnscheduleHandler,
} from "../../../src/plugins/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";

const beforeDeleteHandler = vi.fn<ContentBeforeDeleteHandler>(async () => true);
const afterDeleteHandler = vi.fn<ContentAfterDeleteHandler>(async () => {});
const afterPublishHandler = vi.fn<ContentAfterPublishHandler>(async () => {});
const afterRestoreHandler = vi.fn<ContentAfterRestoreHandler>(async () => {});
const afterScheduleHandler = vi.fn<ContentAfterScheduleHandler>(async () => {});
const afterUnpublishHandler = vi.fn<ContentAfterUnpublishHandler>(async () => {});
const afterUnscheduleHandler = vi.fn<ContentAfterUnscheduleHandler>(async () => {});

function createDeps(sqlite: Database): RuntimeDependencies {
	return {
		config: {
			database: {
				entrypoint: `test-after-hooks-${randomUUID()}`,
				config: {},
				type: "sqlite",
			},
		},
		plugins: [
			definePlugin({
				id: "lifecycle-watcher",
				version: "1.0.0",
				// afterDelete / afterUnpublish are read-only notifications: they
				// require content:read to register.
				capabilities: ["content:read"],
				hooks: {
					"content:beforeDelete": { handler: beforeDeleteHandler },
					"content:afterDelete": { handler: afterDeleteHandler },
					"content:afterPublish": { handler: afterPublishHandler },
					"content:afterRestore": { handler: afterRestoreHandler },
					"content:afterSchedule": { handler: afterScheduleHandler },
					"content:afterUnpublish": { handler: afterUnpublishHandler },
					"content:afterUnschedule": { handler: afterUnscheduleHandler },
				},
			}),
		],
		createDialect: () => new SqliteDialect({ database: sqlite }),
		createStorage: null,
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
	};
}

/** Let any synchronous fire-and-forget microtasks settle. */
const drainMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Run everything the runtime handed to `after()`, like waitUntil would. */
async function flushDeferred(): Promise<void> {
	const tasks = deferred.splice(0);
	for (const task of tasks) await task();
}

describe("runtime defers lifecycle hooks through after()", () => {
	let runtime: EmDashRuntime;
	let repo: ContentRepository;

	beforeEach(async () => {
		deferred.length = 0;
		beforeDeleteHandler.mockReset().mockResolvedValue(true);
		afterDeleteHandler.mockClear();
		afterPublishHandler.mockClear();
		afterRestoreHandler.mockClear();
		afterScheduleHandler.mockClear();
		afterUnpublishHandler.mockClear();
		afterUnscheduleHandler.mockClear();

		const sqlite = new Database(":memory:");
		runtime = await EmDashRuntime.create(createDeps(sqlite));

		const registry = new SchemaRegistry(runtime.db);
		await registry.createCollection({ slug: "post", label: "Posts", labelSingular: "Post" });
		await registry.createField("post", { slug: "title", label: "Title", type: "string" });

		repo = new ContentRepository(runtime.db);

		// Drop any boot-time deferred work so each test observes only its own.
		deferred.length = 0;
	});

	afterEach(async () => {
		await runtime.stopCron();
	});

	it("attributes a blocked delete without sending an afterDelete notification", async () => {
		const item = await repo.create({ type: "post", data: { title: "Keep me" } });
		const actor = { id: "deleting-user", role: 30, source: "api" as const };
		beforeDeleteHandler.mockResolvedValueOnce(false);

		const result = await runtime.handleContentDelete("post", item.id, { actor });
		expect(result).toMatchObject({ success: false, error: { code: "DELETE_BLOCKED" } });
		await flushDeferred();
		expect(beforeDeleteHandler.mock.calls[0]?.[0]).toMatchObject({
			id: item.id,
			actor,
			permanent: false,
		});
		expect(afterDeleteHandler).not.toHaveBeenCalled();
		expect((await runtime.handleContentGet("post", item.id)).success).toBe(true);
	});

	it("runs beforeDelete for a sandboxed plugin's delete, but sends no afterDelete notification", async () => {
		const item = await repo.create({ type: "post", data: { title: "Plugin delete" } });

		await expect(runtime.pluginContentDelete("sandboxed-writer", "post", item.id)).resolves.toBe(
			true,
		);
		await flushDeferred();

		expect(beforeDeleteHandler).toHaveBeenCalledTimes(1);
		expect(afterDeleteHandler).not.toHaveBeenCalled();
		expect((await runtime.handleContentGet("post", item.id)).success).toBe(false);
	});

	it("lets a beforeDelete hook stop a sandboxed plugin's delete", async () => {
		const item = await repo.create({ type: "post", data: { title: "Keep me" } });
		beforeDeleteHandler.mockResolvedValueOnce(false);
		const invalidate = vi.fn(async () => {});
		runtime.setPluginContentCacheInvalidator(invalidate);

		await expect(
			runtime.pluginContentDelete("sandboxed-writer", "post", item.id),
		).rejects.toMatchObject({ code: "DELETE_BLOCKED" });
		expect(invalidate).not.toHaveBeenCalled();
		expect((await runtime.handleContentGet("post", item.id)).success).toBe(true);
	});

	it("passes the actor through all content state-change hooks", async () => {
		const item = await repo.create({
			type: "post",
			slug: "lifecycle",
			data: { title: "Lifecycle" },
		});
		const actor = { id: "actor-1", role: 30, source: "api" as const };

		const published = await runtime.handleContentPublish("post", item.id, { actor });
		expect(published.success).toBe(true);
		await flushDeferred();
		expect(afterPublishHandler.mock.calls[0]?.[0]).toEqual(
			expect.objectContaining({
				actor,
				collection: "post",
				content: expect.objectContaining({ id: item.id }),
			}),
		);

		const unpublished = await runtime.handleContentUnpublish("post", item.id, { actor });
		expect(unpublished.success).toBe(true);
		await flushDeferred();
		expect(afterUnpublishHandler.mock.calls[0]?.[0]).toEqual(
			expect.objectContaining({
				actor,
				collection: "post",
				content: expect.objectContaining({ id: item.id }),
			}),
		);

		const scheduledAt = new Date(Date.now() + 86_400_000).toISOString();
		const scheduled = await runtime.handleContentSchedule("post", item.id, scheduledAt, { actor });
		expect(scheduled.success).toBe(true);
		await flushDeferred();
		expect(afterScheduleHandler.mock.calls[0]?.[0]).toEqual(
			expect.objectContaining({
				actor,
				collection: "post",
				content: expect.objectContaining({ id: item.id }),
			}),
		);

		const unscheduled = await runtime.handleContentUnschedule("post", item.id, { actor });
		expect(unscheduled.success).toBe(true);
		await flushDeferred();
		expect(afterUnscheduleHandler.mock.calls[0]?.[0]).toEqual(
			expect.objectContaining({
				actor,
				collection: "post",
				content: expect.objectContaining({ id: item.id }),
			}),
		);

		const trashed = await runtime.handleContentDelete("post", item.id, { actor });
		expect(trashed.success).toBe(true);
		await flushDeferred();

		const restored = await runtime.handleContentRestore("post", item.id, { actor });
		expect(restored.success).toBe(true);
		await flushDeferred();
		expect(afterRestoreHandler.mock.calls[0]?.[0]).toEqual(
			expect.objectContaining({
				actor,
				collection: "post",
				content: expect.objectContaining({ id: item.id }),
			}),
		);
	});

	it("leaves the actor absent for internal transitions", async () => {
		const item = await repo.create({
			type: "post",
			slug: "internal",
			data: { title: "Internal" },
		});

		const result = await runtime.handleContentPublish("post", item.id);
		expect(result.success).toBe(true);
		await flushDeferred();

		expect(afterPublishHandler.mock.calls[0]?.[0]).toEqual(
			expect.objectContaining({ collection: "post" }),
		);
		expect(afterPublishHandler.mock.calls[0]?.[0]?.actor).toBeUndefined();
	});

	it("schedules the afterDelete hook via after() on soft delete", async () => {
		const item = await repo.create({ type: "post", data: { title: "Doomed" } });

		deferred.length = 0;
		const result = await runtime.handleContentDelete("post", item.id);
		expect(result.success).toBe(true);

		// If the dispatch were fire-and-forget, the handler would have run by
		// now. Correct behavior defers it, so it has NOT run yet...
		await drainMicrotasks();
		expect(afterDeleteHandler).not.toHaveBeenCalled();
		expect(deferred.length).toBeGreaterThan(0);

		// ...and running what was handed to after() (as waitUntil would) fires it.
		await flushDeferred();
		expect(afterDeleteHandler).toHaveBeenCalledTimes(1);
	});

	it("schedules the afterUnpublish hook via after() on unpublish", async () => {
		const item = await repo.create({
			type: "post",
			slug: "live-then-gone",
			data: { title: "Live then gone" },
		});
		const published = await runtime.handleContentPublish("post", item.id);
		expect(published.success).toBe(true);

		// Clear the afterPublish deferral so we observe only the unpublish.
		deferred.length = 0;
		afterUnpublishHandler.mockClear();

		const result = await runtime.handleContentUnpublish("post", item.id);
		expect(result.success).toBe(true);

		await drainMicrotasks();
		expect(afterUnpublishHandler).not.toHaveBeenCalled();
		expect(deferred.length).toBeGreaterThan(0);

		await flushDeferred();
		expect(afterUnpublishHandler).toHaveBeenCalledTimes(1);
	});
});
