import { sql, type Kysely, type KyselyPlugin } from "kysely";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { updateBackupSettings } from "../../src/api/handlers/backup.js";
import { handleContentPublish } from "../../src/api/handlers/content.js";
import type { EmDashConfig } from "../../src/astro/integration/runtime.js";
import { runSystemCleanup } from "../../src/cleanup.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { OptionsRepository } from "../../src/database/repositories/options.js";
import { RevisionRepository } from "../../src/database/repositories/revision.js";
import {
	ContentMutationConflictError,
	ScheduledNotDueError,
} from "../../src/database/repositories/types.js";
import type { Database } from "../../src/database/types.js";
import { EmDashRuntime } from "../../src/emdash-runtime.js";
import {
	MAX_CONTENT_POLICY_REASON_LENGTH,
	isScheduledPolicyRejection,
	scheduledPolicyRejectionKey,
	toScheduledRejectionReason,
} from "../../src/plugins/content-policy.js";
import { definePlugin } from "../../src/plugins/define-plugin.js";
import { createHookPipeline } from "../../src/plugins/hooks.js";
import {
	publishDueContent,
	type PublishedRef,
	type ScheduledPublishFn,
} from "../../src/scheduled-publish.js";
import { SCHEDULER_HEARTBEAT_OPTION } from "../../src/scheduler-health.js";
import type { Storage } from "../../src/storage/types.js";
import { createPostFixture, createPageFixture } from "../utils/fixtures.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../utils/test-db.js";

vi.mock("../../src/cleanup.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../src/cleanup.js")>();
	return {
		...actual,
		runSystemCleanup: vi.fn().mockResolvedValue(undefined),
	};
});

function buildRuntime(
	db: Kysely<Database>,
	now?: () => Date,
	sleep?: (ms: number) => Promise<void>,
	plugins: ReturnType<typeof definePlugin>[] = [],
	storage: Storage | null = null,
): EmDashRuntime {
	const config: EmDashConfig = {};
	const pipelineFactoryOptions = { db } as const;
	const hooks = createHookPipeline(plugins, pipelineFactoryOptions);
	const runtimeDeps = {
		config,
		plugins,
		// eslint-disable-next-line typescript/no-explicit-any -- match RuntimeDependencies signature
		createDialect: (() => {
			throw new Error("createDialect not used in this test");
		}) as any,
		createStorage: null,
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
		now,
		sleep,
	};

	return new EmDashRuntime({
		db,
		storage,
		configuredPlugins: plugins,
		sandboxedPlugins: new Map(),
		sandboxedPluginEntries: [],
		hooks,
		enabledPlugins: new Set(plugins.map((plugin) => plugin.id)),
		pluginStates: new Map(),
		config,
		mediaProviders: new Map(),
		mediaProviderEntries: [],
		cronExecutor: null,
		cronScheduler: null,
		emailPipeline: null,
		allPipelinePlugins: plugins,
		pipelineFactoryOptions,
		runtimeDeps,
		pipelineRef: { current: hooks },
	});
}

describe("publishDueContent()", () => {
	let db: Kysely<Database>;
	let repo: ContentRepository;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		repo = new ContentRepository(db);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	it("promotes a scheduled draft whose time has passed", async () => {
		const post = await repo.create(createPostFixture());
		// schedule() rejects past dates, so set the past schedule directly —
		// this is the state a post reaches once its future schedule arrives.
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });

		const published = await publishDueContent(db);

		expect(published).toEqual([{ collection: "post", id: post.id }]);

		const updated = await repo.findById("post", post.id);
		expect(updated?.status).toBe("published");
		expect(updated?.publishedAt).toBeTruthy();
		expect(updated?.scheduledAt).toBeNull();
	});

	it("leaves future-scheduled content untouched", async () => {
		const post = await repo.create(createPostFixture());
		const future = new Date(Date.now() + 86_400_000).toISOString();
		await repo.schedule("post", post.id, future);

		const published = await publishDueContent(db);

		expect(published).toEqual([]);
		const updated = await repo.findById("post", post.id);
		expect(updated?.status).toBe("scheduled");
	});

	it("records the scheduled time as published_at, not the (later) sweep time", async () => {
		const post = await repo.create(createPostFixture());
		// Scheduled for the past; the sweep runs "now", which is later.
		const scheduledFor = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: scheduledFor });

		await publishDueContent(db);

		const updated = await repo.findById("post", post.id);
		// First publication should preserve the intended publish time.
		expect(updated?.publishedAt).toBe(scheduledFor);
	});

	it("routes each publish through the provided callback with requireScheduledDue", async () => {
		const post = await repo.create(createPostFixture());
		const currentTime = new Date("2030-01-02T03:04:06.000Z");
		const scheduledFor = "2030-01-02T03:04:05.000Z";
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: scheduledFor });

		const calls: Array<{ collection: string; id: string; options: unknown }> = [];
		const spy: ScheduledPublishFn = (collection, id, options) => {
			calls.push({ collection, id, options });
			return handleContentPublish(db, collection, id, options);
		};

		const published = await publishDueContent(db, { publish: spy, currentTime });

		expect(published).toEqual([{ collection: "post", id: post.id }]);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.options).toEqual({
			publishedAt: scheduledFor,
			requireScheduledDue: true,
			expectedScheduledAt: scheduledFor,
			currentTime,
		});
	});

	it("skips (without failing) items the publish callback reports as NOT_DUE", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });

		// Simulate the unschedule-during-sweep race: the callback reports the
		// item is no longer due. The sweep must treat this as a quiet skip.
		const published = await publishDueContent(db, {
			publish: async () => ({
				success: false,
				error: { code: "NOT_DUE" },
			}),
		});

		expect(published).toEqual([]);
	});

	it("sweeps every collection and is idempotent across runs", async () => {
		const post = await repo.create(createPostFixture());
		const page = await repo.create(createPageFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		await repo.update("page", page.id, { status: "scheduled", scheduledAt: past });

		const first = await publishDueContent(db);
		expect(first).toHaveLength(2);
		expect(first.map((r) => r.collection).toSorted()).toEqual(["page", "post"]);

		// A second sweep finds nothing — publish cleared scheduled_at.
		const second = await publishDueContent(db);
		expect(second).toEqual([]);
	});

	it("queries no collection one by one when nothing is due", async () => {
		const future = new Date(Date.now() + 86_400_000).toISOString();
		const post = await repo.create(createPostFixture());
		await repo.schedule("post", post.id, future);
		const queries: string[] = [];
		const recorder: KyselyPlugin = {
			transformQuery(args) {
				queries.push(db.getExecutor().compileQuery(args.node, args.queryId).sql);
				return args.node;
			},
			async transformResult(args) {
				return args.result;
			},
		};

		expect(await publishDueContent(db.withPlugin(recorder))).toEqual([]);

		expect(queries.filter((query) => /order by scheduled_at/i.test(query))).toEqual([]);
		expect(queries.filter((query) => /from "options"/i.test(query))).toEqual([]);
		expect(queries).toHaveLength(2);
	});

	it("still publishes when a collection's table is missing", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		await sql`DROP TABLE ec_page`.execute(db);
		vi.spyOn(console, "error").mockImplementation(() => {});

		const published = await publishDueContent(db);

		expect(published).toEqual([{ collection: "post", id: post.id }]);
	});

	it("advances past a bounded window of repeatedly failing entries", async () => {
		const scheduled = [];
		for (let index = 0; index < 3; index++) {
			const item = await repo.create(createPostFixture({ slug: `failing-${index}` }));
			await repo.update("post", item.id, {
				status: "scheduled",
				scheduledAt: new Date(Date.now() - 60_000 + index).toISOString(),
			});
			scheduled.push(item.id);
		}
		const attempts: string[] = [];
		const publish: ScheduledPublishFn = async (_collection, id) => {
			attempts.push(id);
			return { success: false, error: { code: "CONTENT_PUBLISH_ERROR" } };
		};

		await publishDueContent(db, { limit: 2, publish });
		expect(attempts).toEqual(scheduled.slice(0, 2));
		attempts.length = 0;

		await publishDueContent(db, { limit: 2, publish });
		expect(attempts.length).toBeLessThanOrEqual(2);
		expect(attempts).toContain(scheduled[2]);
	});

	it("does not let an older concurrent sweep move the cursor backwards", async () => {
		const scheduled = [];
		for (let index = 0; index < 3; index++) {
			const item = await repo.create(createPostFixture({ slug: `concurrent-${index}` }));
			await repo.update("post", item.id, {
				status: "scheduled",
				scheduledAt: new Date(Date.now() - 60_000 + index).toISOString(),
			});
			scheduled.push(item.id);
		}
		let releaseOldest!: () => void;
		const oldestBlocked = new Promise<void>((resolve) => {
			releaseOldest = resolve;
		});
		let markOldestStarted!: () => void;
		const oldestStarted = new Promise<void>((resolve) => {
			markOldestStarted = resolve;
		});
		const failingResult = { success: false, error: { code: "CONTENT_PUBLISH_ERROR" } };
		const oldSweep = publishDueContent(db, {
			limit: 1,
			publish: async () => {
				markOldestStarted();
				await oldestBlocked;
				return failingResult;
			},
		});
		await oldestStarted;
		await publishDueContent(db, { limit: 1, publish: async () => failingResult });
		await publishDueContent(db, { limit: 1, publish: async () => failingResult });
		releaseOldest();
		await oldSweep;

		expect(
			await new OptionsRepository(db).get("emdash:scheduled-publish-cursor:post"),
		).toMatchObject({ id: scheduled[1] });
	});

	it("bounds promotions per collection per sweep and drains the rest on later sweeps", async () => {
		const past = new Date(Date.now() - 60_000).toISOString();
		for (let i = 0; i < 3; i++) {
			const post = await repo.create(createPostFixture({ slug: `due-${i}` }));
			await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		}

		// limit 2 → first sweep promotes 2, leaves 1 for the next tick.
		const first = await publishDueContent(db, { limit: 2 });
		expect(first).toHaveLength(2);

		const second = await publishDueContent(db, { limit: 2 });
		expect(second).toHaveLength(1);

		const third = await publishDueContent(db, { limit: 2 });
		expect(third).toEqual([]);
	});

	it("invokes onPublished once per non-empty collection batch with only that batch's refs", async () => {
		const past = new Date(Date.now() - 60_000).toISOString();
		const post = await repo.create(createPostFixture());
		const page = await repo.create(createPageFixture());
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		await repo.update("page", page.id, { status: "scheduled", scheduledAt: past });

		const batches: PublishedRef[][] = [];
		const published = await publishDueContent(db, {
			onPublished: async (refs) => {
				batches.push(refs);
			},
		});

		expect(published).toHaveLength(2);
		// One invocation per collection that published something.
		expect(batches).toHaveLength(2);
		// Each batch carries refs for exactly one collection (incremental purge).
		for (const batch of batches) {
			expect(new Set(batch.map((r) => r.collection)).size).toBe(1);
		}
	});

	it("treats an onPublished failure as non-fatal — content still publishes", async () => {
		const past = new Date(Date.now() - 60_000).toISOString();
		const post = await repo.create(createPostFixture());
		const page = await repo.create(createPageFixture());
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		await repo.update("page", page.id, { status: "scheduled", scheduledAt: past });

		const published = await publishDueContent(db, {
			onPublished: async () => {
				throw new Error("invalidate boom");
			},
		});

		// Both still published despite the hook throwing on every batch.
		expect(published).toHaveLength(2);
		expect((await repo.findById("post", post.id))?.status).toBe("published");
		expect((await repo.findById("page", page.id))?.status).toBe("published");
	});
});

describe("EmDashRuntime.runScheduledTasks()", () => {
	let db: Kysely<Database>;
	let repo: ContentRepository;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		repo = new ContentRepository(db);
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	// This is the exact method the Cloudflare scheduled() handler invokes via
	// runScheduledTasks(). It must promote due content and report it.
	it("promotes due content and returns it for cache invalidation", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });

		const runtime = buildRuntime(db);
		const { published } = await runtime.runScheduledTasks();

		expect(published).toEqual([{ collection: "post", id: post.id }]);
		const updated = await repo.findById("post", post.id);
		expect(updated?.status).toBe("published");
	});

	it("records a heartbeat after Cloudflare scheduled maintenance completes", async () => {
		const runtime = buildRuntime(db);
		const options = new OptionsRepository(db);
		const startedAt = Date.now();

		await runtime.runScheduledTasks();

		const heartbeat = await options.get<string>(SCHEDULER_HEARTBEAT_OPTION);
		expect(heartbeat).not.toBeNull();
		expect(Date.parse(heartbeat!)).toBeGreaterThanOrEqual(startedAt);
	});

	it("records the heartbeat before an enabled scheduled backup uploads", async () => {
		await expect(updateBackupSettings(db, { enabled: true, retention: 1 })).resolves.toMatchObject({
			success: true,
		});
		let heartbeatDuringUpload: string | null | undefined;
		const storage: Storage = {
			upload: async ({ key, body }) => {
				if (!(body instanceof Uint8Array)) throw new Error("expected backup bytes");
				heartbeatDuringUpload = await new OptionsRepository(db).get<string>(
					SCHEDULER_HEARTBEAT_OPTION,
				);
				return { key, url: `https://storage.test/${key}`, size: body.byteLength };
			},
			download: async () => {
				throw new Error("download not used");
			},
			delete: async () => {},
			exists: async () => false,
			list: async () => ({ files: [] }),
			getSignedUploadUrl: async () => ({
				url: "https://storage.test/upload",
				method: "PUT",
				headers: {},
				expiresAt: new Date().toISOString(),
			}),
			getPublicUrl: (key) => `https://storage.test/${key}`,
		};

		await buildRuntime(db, undefined, undefined, [], storage).runScheduledTasks();

		expect(heartbeatDuringUpload).toEqual(expect.any(String));
	});

	it("does not fail Cloudflare scheduled maintenance when the heartbeat write fails", async () => {
		await sql`
			CREATE TRIGGER fail_scheduler_heartbeat
			BEFORE INSERT ON options
			WHEN NEW.name = ${sql.lit(SCHEDULER_HEARTBEAT_OPTION)}
			BEGIN
				SELECT RAISE(ABORT, 'heartbeat unavailable');
			END
		`.execute(db);
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(buildRuntime(db).runScheduledTasks()).resolves.toEqual({ published: [] });
		expect(consoleError).toHaveBeenCalledWith(
			"[scheduler] Failed to record heartbeat:",
			expect.anything(),
		);
	});

	it("leaves due content untouched while media usage activation is incomplete", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		await db
			.updateTable("_emdash_media_usage_activation")
			.set({ state: "activating" })
			.where("task_key", "=", "incremental_capture")
			.execute();
		const runtime = buildRuntime(db);
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(runtime.publishScheduled()).rejects.toMatchObject({
				code: "MEDIA_USAGE_ACTIVATION_IN_PROGRESS",
				status: 503,
			});

			await expect(runtime.runScheduledTasks()).resolves.toEqual({ published: [] });
			const unchanged = await repo.findById("post", post.id);
			expect(unchanged?.status).toBe("scheduled");
			expect(unchanged?.scheduledAt).toBe(past);
		} finally {
			consoleError.mockRestore();
		}
	});

	it("runs system cleanup only at the top of the hour", async () => {
		const mockCleanup = vi.mocked(runSystemCleanup);
		mockCleanup.mockClear();

		const runtime = buildRuntime(db, () => new Date("2026-10-04T12:00:00.000Z"));
		await runtime.runScheduledTasks();
		expect(mockCleanup).toHaveBeenCalledTimes(1);

		await buildRuntime(db, () => new Date("2026-10-04T12:15:00.000Z")).runScheduledTasks();
		expect(mockCleanup).toHaveBeenCalledTimes(1);

		await buildRuntime(db, () => new Date("2026-10-04T13:00:00.000Z")).runScheduledTasks();
		expect(mockCleanup).toHaveBeenCalledTimes(2);
	});

	it("records a heartbeat on non-hour ticks without running system cleanup", async () => {
		const mockCleanup = vi.mocked(runSystemCleanup);
		mockCleanup.mockClear();

		const options = new OptionsRepository(db);
		const currentTime = new Date("2026-10-04T12:05:00.000Z");
		const runtime = buildRuntime(db, () => currentTime);

		const { published } = await runtime.runScheduledTasks();
		expect(published).toEqual([]);
		expect(mockCleanup).not.toHaveBeenCalled();

		const heartbeat = await options.get<string>(SCHEDULER_HEARTBEAT_OPTION);
		expect(heartbeat).not.toBeNull();
		expect(Date.parse(heartbeat!)).toBe(currentTime.getTime());
	});
});

describe("EmDashRuntime.runScheduledTasks() with publishUpcomingWithinMs", () => {
	let db: Kysely<Database>;
	let repo: ContentRepository;
	let start: number;
	let elapsed: number;
	const now = () => new Date(start + elapsed);

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		repo = new ContentRepository(db);
		start = Date.now();
		elapsed = 0;
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	async function schedulePost(offsetMs: number) {
		const post = await repo.create(createPostFixture({ slug: `scheduled-${offsetMs}` }));
		const scheduledAt = new Date(start + offsetMs).toISOString();
		await repo.schedule("post", post.id, scheduledAt);
		return { id: post.id, scheduledAt };
	}

	it("publishes content scheduled within the window at its scheduled time", async () => {
		const post = await schedulePost(30_000);
		const statusWhileWaiting: Array<string | undefined> = [];
		const sleep = vi.fn(async (ms: number) => {
			statusWhileWaiting.push((await repo.findById("post", post.id))?.status);
			elapsed += ms;
		});

		const { published } = await buildRuntime(db, now, sleep).runScheduledTasks({
			publishUpcomingWithinMs: 120_000,
		});

		expect(sleep).toHaveBeenCalledTimes(1);
		expect(sleep).toHaveBeenCalledWith(30_000);
		expect(statusWhileWaiting).toEqual(["scheduled"]);
		expect(published).toEqual([{ collection: "post", id: post.id }]);
		const updated = await repo.findById("post", post.id);
		expect(updated?.status).toBe("published");
		expect(updated?.publishedAt).toBe(post.scheduledAt);
	});

	it("waits only when asked, and only for content inside the window", async () => {
		const soon = await schedulePost(30_000);
		const outside = await schedulePost(5 * 60_000);
		const sleep = vi.fn(async (ms: number) => {
			elapsed += ms;
		});

		await expect(buildRuntime(db, now, sleep).runScheduledTasks()).resolves.toEqual({
			published: [],
		});
		elapsed = 60_000;
		await buildRuntime(db, now, sleep).runScheduledTasks({ publishUpcomingWithinMs: 120_000 });

		expect(sleep).not.toHaveBeenCalled();
		expect((await repo.findById("post", soon.id))?.status).toBe("published");
		expect((await repo.findById("post", outside.id))?.status).toBe("scheduled");
	});

	it("does not publish content unscheduled while waiting", async () => {
		const post = await schedulePost(30_000);
		const sleep = vi.fn(async (ms: number) => {
			await repo.unschedule("post", post.id);
			elapsed += ms;
		});

		const { published } = await buildRuntime(db, now, sleep).runScheduledTasks({
			publishUpcomingWithinMs: 120_000,
		});

		expect(published).toEqual([]);
		const updated = await repo.findById("post", post.id);
		expect(updated?.status).toBe("draft");
		expect(updated?.publishedAt).toBeNull();
	});

	it("publishes at the scheduled time while slower maintenance is still running", async () => {
		start = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
		const post = await schedulePost(30_000);
		let finishCleanup: (() => void) | undefined;
		vi.mocked(runSystemCleanup).mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishCleanup = resolve;
				}),
		);
		const sleep = async (ms: number) => {
			elapsed += ms;
		};

		const run = buildRuntime(db, now, sleep).runScheduledTasks({
			publishUpcomingWithinMs: 120_000,
		});

		await vi.waitFor(async () => {
			expect((await repo.findById("post", post.id))?.status).toBe("published");
		});
		expect(finishCleanup).toBeDefined();
		finishCleanup?.();
		await expect(run).resolves.toEqual({ published: [{ collection: "post", id: post.id }] });
	});

	it("ignores a window that is not a finite number", async () => {
		const post = await schedulePost(30_000);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const sleep = vi.fn(async () => {});

		await buildRuntime(db, now, sleep).runScheduledTasks({
			publishUpcomingWithinMs: Number.POSITIVE_INFINITY,
		});

		expect(sleep).not.toHaveBeenCalled();
		expect(errors).not.toHaveBeenCalled();
		expect((await repo.findById("post", post.id))?.status).toBe("scheduled");
	});

	it("skips publication policy hooks for an entry another run already published", async () => {
		const scheduledAt = new Date(Date.now() - 60_000).toISOString();
		const created = await repo.create(createPostFixture({ slug: "already-live" }));
		await repo.update("post", created.id, { status: "scheduled", scheduledAt });
		const policy = vi
			.fn()
			.mockResolvedValueOnce(undefined)
			.mockResolvedValue({ cancel: true as const, reason: "Publishing is paused" });
		const plugin = definePlugin({
			id: "publish-once-policy",
			version: "1.0.0",
			capabilities: ["hooks.content-policy:register"],
			hooks: { "content:beforePublish": policy },
		});
		const runtime = buildRuntime(db, undefined, undefined, [plugin]);
		const publish = () =>
			runtime.handleContentPublish("post", created.id, {
				publishedAt: scheduledAt,
				requireScheduledDue: true,
				expectedScheduledAt: scheduledAt,
				origin: { source: "scheduler" },
			});

		expect(await publish()).toMatchObject({ success: true });
		expect(await publish()).toMatchObject({ success: false, error: { code: "NOT_DUE" } });

		expect(policy).toHaveBeenCalledOnce();
		expect(
			await new OptionsRepository(db).getVersioned(scheduledPolicyRejectionKey("post", created.id)),
		).toBeNull();
		expect((await repo.findById("post", created.id))?.status).toBe("published");
	});

	it("does not publish early when the clock does not reach the scheduled time", async () => {
		const post = await schedulePost(30_000);
		const sleep = vi.fn(async () => {});

		const { published } = await buildRuntime(db, now, sleep).runScheduledTasks({
			publishUpcomingWithinMs: 120_000,
		});

		expect(published).toEqual([]);
		expect(sleep).toHaveBeenCalledTimes(3);
		expect((await repo.findById("post", post.id))?.status).toBe("scheduled");
	});

	it("publishes once without errors when overlapping runs wait for the same time", async () => {
		const post = await schedulePost(30_000);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		let arrived = 0;
		let release!: () => void;
		const barrier = new Promise<void>((resolve) => {
			release = resolve;
		});
		const sleep = async (ms: number) => {
			if (++arrived === 2) {
				elapsed += ms;
				release();
			}
			await barrier;
		};

		const results = await Promise.all([
			buildRuntime(db, now, sleep).runScheduledTasks({ publishUpcomingWithinMs: 120_000 }),
			buildRuntime(db, now, sleep).runScheduledTasks({ publishUpcomingWithinMs: 120_000 }),
		]);

		expect(results.flatMap((result) => result.published)).toEqual([
			{ collection: "post", id: post.id },
		]);
		expect(errors).not.toHaveBeenCalled();
	});
});

describe("ContentRepository.publish() requireDue gate", () => {
	let db: Kysely<Database>;
	let repo: ContentRepository;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		repo = new ContentRepository(db);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	it("publishes a still-due item", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });

		const result = await repo.publish("post", post.id, undefined, true);
		expect(result.status).toBe("published");
	});

	it("refuses to publish an item that was unscheduled (race guard)", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		// Editor unschedules between selection and publish.
		await repo.unschedule("post", post.id);

		await expect(repo.publish("post", post.id, undefined, true)).rejects.toBeInstanceOf(
			ScheduledNotDueError,
		);

		const updated = await repo.findById("post", post.id);
		expect(updated?.status).toBe("draft");
	});

	it("allows only one publisher prepared from the same scheduled snapshot", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		const revisionRepo = new RevisionRepository(db);
		const originalFind = RevisionRepository.prototype.findById;
		let releaseFirst!: () => void;
		let markFirstReady!: () => void;
		const firstReady = new Promise<void>((resolve) => {
			markFirstReady = resolve;
		});
		const firstBlocked = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		let firstCall = true;
		const find = vi
			.spyOn(RevisionRepository.prototype, "findById")
			.mockImplementation(async function (revisionId) {
				const revision = await originalFind.call(this, revisionId);
				if (firstCall) {
					firstCall = false;
					markFirstReady();
					await firstBlocked;
				}
				return revision;
			});

		const firstResult = repo
			.publish("post", post.id, undefined, true, past)
			.catch((error: unknown) => error);
		await firstReady;
		const second = await repo.publish("post", post.id, undefined, true, past);
		releaseFirst();

		expect(second.status).toBe("published");
		expect(await firstResult).toBeInstanceOf(ScheduledNotDueError);
		expect(await revisionRepo.countByEntry("post", post.id)).toBe(1);
		find.mockRestore();
	});

	it("refuses to publish an item rescheduled into the future", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		// Pushed out to the future before the sweep reaches it.
		const future = new Date(Date.now() + 86_400_000).toISOString();
		await repo.update("post", post.id, { scheduledAt: future });

		await expect(repo.publish("post", post.id, undefined, true)).rejects.toBeInstanceOf(
			ScheduledNotDueError,
		);
	});

	it("rejects a schedule changed after sweep selection even when the new time is also due", async () => {
		const post = await repo.create(createPostFixture());
		const selectedSchedule = new Date(Date.now() - 120_000).toISOString();
		const replacementSchedule = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, {
			status: "scheduled",
			scheduledAt: selectedSchedule,
		});
		await repo.update("post", post.id, { scheduledAt: replacementSchedule });

		await expect(
			repo.publish("post", post.id, selectedSchedule, true, selectedSchedule),
		).rejects.toBeInstanceOf(ScheduledNotDueError);

		const after = await repo.findById("post", post.id);
		expect(after?.scheduledAt).toBe(replacementSchedule);
		expect(after?.status).toBe("scheduled");
	});

	it("rejects publication when a draft swap wins during revision preparation", async () => {
		const post = await repo.create(createPostFixture());
		const revisionRepo = new RevisionRepository(db);
		const firstDraft = await revisionRepo.create({
			collection: "post",
			entryId: post.id,
			data: { ...post.data, title: "First draft" },
		});
		await repo.setDraftRevision("post", post.id, firstDraft.id);
		const expected = await repo.findById("post", post.id);
		expect(expected).not.toBeNull();

		const originalFind = RevisionRepository.prototype.findById;
		let releasePublish!: () => void;
		let markPublishReady!: () => void;
		const publishReady = new Promise<void>((resolve) => {
			markPublishReady = resolve;
		});
		const publishBlocked = new Promise<void>((resolve) => {
			releasePublish = resolve;
		});
		const find = vi
			.spyOn(RevisionRepository.prototype, "findById")
			.mockImplementationOnce(async function (revisionId) {
				const revision = await originalFind.call(this, revisionId);
				markPublishReady();
				await publishBlocked;
				return revision;
			});

		const publishResult = repo.publish("post", post.id).catch((error: unknown) => error);
		await publishReady;
		const replacement = await revisionRepo.create({
			collection: "post",
			entryId: post.id,
			data: { ...post.data, title: "Replacement draft" },
		});
		expect(await repo.replaceDraftRevision("post", post.id, replacement.id, expected!)).toBe(true);
		releasePublish();

		expect(await publishResult).toBeInstanceOf(ContentMutationConflictError);
		const after = await repo.findById("post", post.id);
		expect(after?.status).toBe("draft");
		expect(after?.liveRevisionId).toBeNull();
		expect(after?.draftRevisionId).toBe(replacement.id);
		find.mockRestore();
	});

	it("rejects a stale draft swap after publication wins", async () => {
		const post = await repo.create(createPostFixture());
		const revisionRepo = new RevisionRepository(db);
		const staged = await revisionRepo.create({
			collection: "post",
			entryId: post.id,
			data: { ...post.data, title: "Published draft" },
		});
		await repo.setDraftRevision("post", post.id, staged.id);
		const expected = await repo.findById("post", post.id);
		expect(expected).not.toBeNull();
		const losingDraft = await revisionRepo.create({
			collection: "post",
			entryId: post.id,
			data: { ...post.data, title: "Losing draft" },
		});

		const published = await repo.publish("post", post.id);
		const swapped = await repo.replaceDraftRevision("post", post.id, losingDraft.id, expected!);
		const cleaned = await revisionRepo.deleteIfUnreferenced("post", post.id, losingDraft.id);

		expect(swapped).toBe(false);
		expect(cleaned).toBe(true);
		expect(published.liveRevisionId).toBe(staged.id);
		expect(await revisionRepo.findById(losingDraft.id)).toBeNull();
	});

	it("does not publish when the entry is rescheduled during revision preparation", async () => {
		const post = await repo.create(createPostFixture());
		const revisionRepo = new RevisionRepository(db);
		const draft = await revisionRepo.create({
			collection: "post",
			entryId: post.id,
			data: { ...post.data, title: "Prepared draft" },
		});
		await repo.setDraftRevision("post", post.id, draft.id);
		const past = new Date(Date.now() - 60_000).toISOString();
		const future = new Date(Date.now() + 86_400_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		const originalFind = RevisionRepository.prototype.findById;
		const find = vi
			.spyOn(RevisionRepository.prototype, "findById")
			.mockImplementationOnce(async function (revisionId) {
				const revision = await originalFind.call(this, revisionId);
				await repo.update("post", post.id, { scheduledAt: future });
				return revision;
			});

		await expect(repo.publish("post", post.id, undefined, true)).rejects.toBeInstanceOf(
			ScheduledNotDueError,
		);
		find.mockRestore();

		const after = await repo.findById("post", post.id);
		expect(after?.status).toBe("scheduled");
		expect(after?.scheduledAt).toBe(future);
		expect(after?.draftRevisionId).toBe(draft.id);
	});

	it("does not leak staged fields when the promotion statement fails", async () => {
		const post = await repo.create(createPostFixture({ slug: "initial-slug" }));
		const revisionRepo = new RevisionRepository(db);
		const draft = await revisionRepo.create({
			collection: "post",
			entryId: post.id,
			data: { ...post.data, title: "Final title", _slug: "approved-slug" },
		});
		await repo.setDraftRevision("post", post.id, draft.id);
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		await sql`
			CREATE TRIGGER reject_test_publication
			BEFORE UPDATE OF status ON ec_post
			WHEN NEW.status = 'published'
			BEGIN
				SELECT RAISE(ABORT, 'test publication failure');
			END
		`.execute(db);

		await expect(repo.publish("post", post.id, undefined, true)).rejects.toThrow(
			"test publication failure",
		);

		const after = await repo.findById("post", post.id);
		expect(after).toMatchObject({
			slug: "initial-slug",
			status: "scheduled",
			scheduledAt: past,
			draftRevisionId: draft.id,
		});
		expect(after?.data.title).toBe("Hello World");
	});

	it("leaves a scheduled draft unchanged when publication preparation fails", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });

		const before = await repo.findById("post", post.id);
		const beforeUpdatedAt = before?.updatedAt;

		const spy = vi
			.spyOn(RevisionRepository.prototype, "findById")
			.mockRejectedValueOnce(new Error("boom"));

		await expect(repo.publish("post", post.id, undefined, true)).rejects.toThrow("boom");
		spy.mockRestore();

		const after = await repo.findById("post", post.id);
		expect(after?.scheduledAt).toBe(past);
		expect(after?.status).toBe("scheduled");
		expect(after?.updatedAt).toBe(beforeUpdatedAt);
	});

	it("leaves a published replacement schedule unchanged when preparation fails", async () => {
		const post = await repo.create(createPostFixture());
		await repo.publish("post", post.id);
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { scheduledAt: past });

		const spy = vi
			.spyOn(RevisionRepository.prototype, "findById")
			.mockRejectedValueOnce(new Error("boom"));

		await expect(repo.publish("post", post.id, undefined, true)).rejects.toThrow("boom");
		spy.mockRestore();

		const after = await repo.findById("post", post.id);
		expect(after?.scheduledAt).toBe(past);
		expect(after?.status).toBe("published");
	});

	it("ignores the gate when requireDue is false (manual publish path)", async () => {
		const post = await repo.create(createPostFixture());
		// Plain draft, never scheduled.
		const result = await repo.publish("post", post.id);
		expect(result.status).toBe("published");
	});

	it("maps a lost manual publication CAS to CONFLICT", async () => {
		const post = await repo.create(createPostFixture());
		vi.spyOn(ContentRepository.prototype, "publish").mockRejectedValueOnce(
			new ContentMutationConflictError(),
		);

		const result = await handleContentPublish(db, "post", post.id);

		expect(result).toMatchObject({ success: false, error: { code: "CONFLICT" } });
	});
});

describe("EmDashRuntime scheduled publish refused by the publish itself", () => {
	let db: Kysely<Database>;
	let repo: ContentRepository;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		repo = new ContentRepository(db);
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	/** A scheduled draft whose staged slug another entry already holds. */
	async function scheduleSlugConflict() {
		await repo.create(createPostFixture({ slug: "taken" }));
		const post = await repo.create(createPostFixture({ slug: "initial-slug" }));
		const draft = await new RevisionRepository(db).create({
			collection: "post",
			entryId: post.id,
			data: { ...post.data, _slug: "taken" },
		});
		await repo.setDraftRevision("post", post.id, draft.id);
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		return post;
	}

	async function readRejection(id: string) {
		return (await new OptionsRepository(db).getVersioned(scheduledPolicyRejectionKey("post", id)))
			?.value;
	}

	it("unschedules the entry and records the error for the dashboard", async () => {
		const post = await scheduleSlugConflict();

		const { published } = await buildRuntime(db).runScheduledTasks();

		expect(published).toEqual([]);
		const after = await repo.findById("post", post.id);
		expect(after?.status).not.toBe("scheduled");
		expect(after?.scheduledAt).toBeNull();
		const rejection = await readRejection(post.id);
		expect(isScheduledPolicyRejection(rejection)).toBe(true);
		expect(rejection).toMatchObject({ collection: "post", id: post.id, code: "SLUG_CONFLICT" });
		expect(rejection).not.toHaveProperty("pluginId");
		expect((rejection as { reason: string }).reason).toContain("taken");
	});

	it.each(["", null] as const)(
		"unschedules an entry refused with a validation error and records the message: %j",
		async (stagedSlug) => {
			const post = await repo.create(createPostFixture({ slug: "has-a-slug" }));
			const draft = await new RevisionRepository(db).create({
				collection: "post",
				entryId: post.id,
				data: { ...post.data, _slug: stagedSlug },
			});
			await repo.setDraftRevision("post", post.id, draft.id);
			const past = new Date(Date.now() - 60_000).toISOString();
			await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });

			const { published } = await buildRuntime(db).runScheduledTasks();

			expect(published).toEqual([]);
			const after = await repo.findById("post", post.id);
			expect(after?.scheduledAt).toBeNull();
			expect(after?.draftRevisionId).toBe(draft.id);
			const rejection = await readRejection(post.id);
			expect(isScheduledPolicyRejection(rejection)).toBe(true);
			expect(rejection).toMatchObject({
				code: "VALIDATION_ERROR",
				reason: "Cannot publish routable content without a slug",
			});
		},
	);

	it("does not try the refused entry again on the next tick", async () => {
		const post = await scheduleSlugConflict();
		const runtime = buildRuntime(db);
		await runtime.runScheduledTasks();
		const publish = vi.spyOn(runtime, "handleContentPublish");

		await runtime.runScheduledTasks();

		expect(publish).not.toHaveBeenCalled();
		expect((await repo.findById("post", post.id))?.scheduledAt).toBeNull();
	});

	it("clears the record when the entry is published later", async () => {
		const post = await scheduleSlugConflict();
		const runtime = buildRuntime(db);
		await runtime.runScheduledTasks();
		const draft = await new RevisionRepository(db).create({
			collection: "post",
			entryId: post.id,
			data: { ...post.data, _slug: "free" },
		});
		await repo.setDraftRevision("post", post.id, draft.id);

		const result = await runtime.handleContentPublish("post", post.id);

		expect(result.success).toBe(true);
		expect(await readRejection(post.id)).toBeUndefined();
	});

	it("leaves the entry scheduled when the failure is not a refusal", async () => {
		const post = await repo.create(createPostFixture());
		const past = new Date(Date.now() - 60_000).toISOString();
		await repo.update("post", post.id, { status: "scheduled", scheduledAt: past });
		await sql`
			CREATE TRIGGER reject_test_publication
			BEFORE UPDATE OF status ON ec_post
			WHEN NEW.status = 'published'
			BEGIN
				SELECT RAISE(ABORT, 'test publication failure');
			END
		`.execute(db);

		await buildRuntime(db).runScheduledTasks();

		const after = await repo.findById("post", post.id);
		expect(after).toMatchObject({ status: "scheduled", scheduledAt: past });
		expect(await readRejection(post.id)).toBeUndefined();
	});
});

describe("toScheduledRejectionReason()", () => {
	it("turns control characters into spaces and trims", () => {
		expect(toScheduledRejectionReason("  Needs\nan\u0000excerpt.  ")).toBe("Needs an excerpt.");
	});

	it("cuts a long message to the stored reason limit", () => {
		const reason = toScheduledRejectionReason("x".repeat(MAX_CONTENT_POLICY_REASON_LENGTH + 50));
		expect(reason).toHaveLength(MAX_CONTENT_POLICY_REASON_LENGTH);
		expect(
			isScheduledPolicyRejection({ collection: "post", id: "1", reason, rejectedAt: "x" }),
		).toBe(true);
	});

	it("returns undefined when nothing is left", () => {
		expect(toScheduledRejectionReason(undefined)).toBeUndefined();
		expect(toScheduledRejectionReason(" \n ")).toBeUndefined();
	});
});
