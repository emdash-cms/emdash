import { randomUUID } from "node:crypto";

import { SqliteDialect, sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import { EmDashRuntime, type RuntimeDependencies } from "../../../src/emdash-runtime.js";
import { CronAccessImpl, type CronExecutor } from "../../../src/plugins/cron.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { NodeCronScheduler } from "../../../src/plugins/scheduler/node.js";
import type { CronScheduler, SystemCleanupFn } from "../../../src/plugins/scheduler/types.js";
import type { ResolvedPlugin } from "../../../src/plugins/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import type { Storage } from "../../../src/storage/types.js";
import { freezeSite, unfreezeSite } from "../../utils/read-only.js";

const PLUGIN_ID = "reminders";

class CapturingScheduler implements CronScheduler {
	executor: CronExecutor | null = null;
	cleanup: SystemCleanupFn | null = null;
	setSystemCleanup(fn: SystemCleanupFn): void {
		this.cleanup = fn;
	}
	start(): void {}
	stop(): void {}
	reschedule(): void {}
}

interface Harness {
	runtime: EmDashRuntime;
	scheduler: CapturingScheduler;
	clock: { now: Date };
	cronRuns: string[];
}

const runtimes: EmDashRuntime[] = [];

interface BootOptions {
	failFirstRun?: boolean;
	plugins?: ResolvedPlugin[];
	storage?: Storage;
	sleep?: (ms: number) => Promise<void>;
}

async function boot(options: BootOptions = {}): Promise<Harness> {
	const scheduler = new CapturingScheduler();
	const clock = { now: new Date("2026-12-17T10:00:30.000Z") };
	const cronRuns: string[] = [];
	const deps: RuntimeDependencies = {
		config: {
			database: {
				entrypoint: `test-read-only-scheduler-${randomUUID()}`,
				config: {},
				type: "sqlite",
			},
			...(options.storage
				? { storage: { entrypoint: `test-read-only-storage-${randomUUID()}`, config: {} } }
				: {}),
		},
		plugins: [
			definePlugin({
				id: PLUGIN_ID,
				version: "1.0.0",
				hooks: {
					cron: {
						handler: async (event) => {
							cronRuns.push(event.name);
							if (options.failFirstRun && cronRuns.length === 1) throw new Error("Upstream down");
						},
					},
				},
			}),
			...(options.plugins ?? []),
		],
		createDialect: () => new SqliteDialect({ database: new Database(":memory:") }),
		createStorage: options.storage ? () => options.storage! : null,
		createScheduler: (executor) => {
			scheduler.executor = executor;
			return scheduler;
		},
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
		now: () => clock.now,
		sleep: options.sleep,
	};
	const runtime = await EmDashRuntime.create(deps);
	runtimes.push(runtime);
	await new SchemaRegistry(runtime.db).createCollection({ slug: "post", label: "Posts" });
	return { runtime, scheduler, clock, cronRuns };
}

function minutesLater(date: Date, minutes: number): Date {
	return new Date(date.getTime() + minutes * 60_000);
}

async function oneShotTask(harness: Harness) {
	return harness.runtime.db
		.selectFrom("_emdash_cron_tasks")
		.select(["task_name", "data", "status", "next_run_at"])
		.where("plugin_id", "=", PLUGIN_ID)
		.executeTakeFirst();
}

afterEach(async () => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	for (const runtime of runtimes.splice(0)) {
		await runtime.stopCron();
		await runtime.db.destroy();
	}
});

describe("plugin cron while the site is read-only", () => {
	it("keeps a failing one-shot task's retry count across a freeze and runs it once after", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "log").mockImplementation(() => {});
		const harness = await boot({ failFirstRun: true });
		const { runtime, clock } = harness;
		await new CronAccessImpl(runtime.db, PLUGIN_ID, () => {}).schedule("remind", {
			schedule: minutesLater(clock.now, 1).toISOString(),
		});
		clock.now = minutesLater(clock.now, 2);
		await runtime.runScheduledTasksWithStats();
		const afterFailure = await oneShotTask(harness);
		expect(JSON.parse(afterFailure!.data!)).toEqual({ __emdash: { retryCount: 1 } });

		await freezeSite(runtime.db);
		for (let tick = 0; tick < 10; tick++) {
			clock.now = minutesLater(clock.now, 30);
			expect(await runtime.runScheduledTasksWithStats()).toMatchObject({ processed: 0 });
		}
		expect(harness.cronRuns).toEqual(["remind"]);
		expect(await oneShotTask(harness)).toEqual(afterFailure);
		expect(await harness.scheduler.executor!.getNextDueTime()).toBeNull();

		await unfreezeSite(runtime.db);
		await runtime.runScheduledTasksWithStats();
		await runtime.runScheduledTasksWithStats();

		expect(harness.cronRuns).toEqual(["remind", "remind"]);
		expect(await oneShotTask(harness)).toBeUndefined();
	});

	it("wakes Node's scheduler at most once a minute while frozen", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const harness = await boot();
		const executor = harness.scheduler.executor!;
		await sql`
			INSERT INTO _emdash_cron_tasks
				(id, plugin_id, task_name, schedule, is_oneshot, data, next_run_at, status, enabled)
			VALUES
				('overdue', ${PLUGIN_ID}, 'sync', '* * * * *', 0, NULL, '2026-12-17T09:00:00.000Z', 'idle', 1)
		`.execute(harness.runtime.db);
		await freezeSite(harness.runtime.db);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		vi.setSystemTime(harness.clock.now);
		const tick = vi.spyOn(executor, "tick");
		const scheduler = new NodeCronScheduler(executor);

		scheduler.start();
		await vi.advanceTimersByTimeAsync(3 * 60_000);
		scheduler.stop();

		expect(tick).toHaveBeenCalledTimes(3);
		expect(harness.cronRuns).toEqual([]);
	});

	it("logs once when cron pauses and once when it resumes", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const { runtime } = await boot();

		await freezeSite(runtime.db);
		await runtime.runScheduledTasksWithStats();
		await runtime.runScheduledTasksWithStats();
		await unfreezeSite(runtime.db);
		await runtime.runScheduledTasksWithStats();
		await runtime.runScheduledTasksWithStats();

		const schedulerLines = log.mock.calls
			.map(([line]) => String(line))
			.filter((line) => line.startsWith("[scheduler]"));
		expect(schedulerLines).toEqual([
			expect.stringContaining("The site is read-only"),
			expect.stringContaining("no longer read-only"),
		]);
	});
});

/** A draft scheduled to publish at `at`. */
async function scheduledDraft(harness: Harness, at: Date): Promise<string> {
	const item = await new ContentRepository(harness.runtime.db).create({
		type: "post",
		slug: `post-${randomUUID()}`,
		status: "draft",
		data: {},
	});
	const scheduled = await harness.runtime.handleContentSchedule(
		"post",
		item.id,
		minutesLater(harness.clock.now, 60).toISOString(),
	);
	expect(scheduled.success).toBe(true);
	await harness.runtime.db
		.updateTable("ec_post")
		.set({ scheduled_at: at.toISOString() })
		.where("id", "=", item.id)
		.execute();
	return item.id;
}

async function statusOf(harness: Harness, id: string): Promise<string | undefined> {
	return (await new ContentRepository(harness.runtime.db).findById("post", id))?.status;
}

describe("scheduled publishing while the site is read-only", () => {
	it.each(["Node timer", "Workers runScheduledTasks"])(
		"skips quietly through the %s path and publishes after the freeze",
		async (path) => {
			const error = vi.spyOn(console, "error");
			vi.spyOn(console, "log").mockImplementation(() => {});
			const harness = await boot();
			const tick = async () => {
				if (path === "Node timer") await harness.scheduler.cleanup!();
				else await harness.runtime.runScheduledTasks();
			};
			const id = await scheduledDraft(harness, minutesLater(harness.clock.now, -1));

			await freezeSite(harness.runtime.db);
			await tick();
			await tick();

			expect(await statusOf(harness, id)).toBe("scheduled");
			expect(error).not.toHaveBeenCalled();

			await unfreezeSite(harness.runtime.db);
			await tick();

			expect(await statusOf(harness, id)).toBe("published");
		},
	);

	it("ends a Cron run waiting for an upcoming entry when the freeze starts during the wait", async () => {
		const error = vi.spyOn(console, "error");
		vi.spyOn(console, "log").mockImplementation(() => {});
		const sleeper: { harness?: Harness } = {};
		const harness = await boot({
			sleep: async (ms) => {
				const current = sleeper.harness!;
				current.clock.now = new Date(current.clock.now.getTime() + ms);
				await freezeSite(current.runtime.db);
			},
		});
		sleeper.harness = harness;
		const id = await scheduledDraft(harness, new Date(harness.clock.now.getTime() + 30_000));

		const { published } = await harness.runtime.runScheduledTasks({
			publishUpcomingWithinMs: 70_000,
		});

		expect(published).toEqual([]);
		expect(await statusOf(harness, id)).toBe("scheduled");
		expect(error).not.toHaveBeenCalled();
	});

	it("skips no entry when the freeze starts partway through a sweep", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "log").mockImplementation(() => {});
		const freezer: { harness?: Harness; publishes: number } = { publishes: 0 };
		const harness = await boot({
			plugins: [
				definePlugin({
					id: "freezer",
					version: "1.0.0",
					capabilities: ["content:read", "hooks.content-policy:register"],
					hooks: {
						"content:beforePublish": async () => {
							freezer.publishes++;
							if (freezer.publishes === 2) await freezeSite(freezer.harness!.runtime.db);
						},
					},
				}),
			],
		});
		freezer.harness = harness;
		const ids = [
			await scheduledDraft(harness, minutesLater(harness.clock.now, -3)),
			await scheduledDraft(harness, minutesLater(harness.clock.now, -2)),
			await scheduledDraft(harness, minutesLater(harness.clock.now, -1)),
		];
		const statuses = () => Promise.all(ids.map((id) => statusOf(harness, id)));

		await harness.runtime.runScheduledTasks();

		expect(await statuses()).toEqual(["published", "scheduled", "scheduled"]);
		expect(
			await new OptionsRepository(harness.runtime.db).get("emdash:scheduled-publish-cursor:post"),
		).toBeNull();

		await unfreezeSite(harness.runtime.db);
		await harness.runtime.runScheduledTasks();

		expect(await statuses()).toEqual(["published", "published", "published"]);
	});
});

describe("hourly cleanup while the site is read-only", () => {
	it("keeps pending media and queued revision pruning, and runs its other steps", async () => {
		const error = vi.spyOn(console, "error");
		vi.spyOn(console, "log").mockImplementation(() => {});
		const harness = await boot();
		const { db } = harness.runtime;
		harness.clock.now = new Date("2026-12-17T11:00:00.000Z");
		await sql`
			INSERT INTO media (id, filename, mime_type, storage_key, status, created_at)
			VALUES ('pending-1', 'a.jpg', 'image/jpeg', 'a.jpg', 'pending', '2026-01-01T00:00:00.000Z')
		`.execute(db);
		await sql`
			INSERT INTO _emdash_revision_prune_queue (collection, entry_id, revision_id)
			VALUES ('post', 'entry-1', 'revision-1')
		`.execute(db);
		await sql`
			INSERT INTO auth_challenges (challenge, type, expires_at)
			VALUES ('expired', 'registration', '2026-01-01T00:00:00.000Z')
		`.execute(db);
		await freezeSite(db);

		await harness.runtime.runScheduledTasks();

		const media = await sql`SELECT id FROM media`.execute(db);
		const queue = await sql`SELECT revision_id FROM _emdash_revision_prune_queue`.execute(db);
		const challenges = await sql`SELECT challenge FROM auth_challenges`.execute(db);
		expect(media.rows).toEqual([{ id: "pending-1" }]);
		expect(queue.rows).toEqual([{ revision_id: "revision-1" }]);
		expect(challenges.rows).toEqual([]);
		expect(error).not.toHaveBeenCalled();
	});
});

function memoryStorage(): Storage & { keys: () => string[] } {
	const files = new Map<string, number>();
	const storage = {
		keys: () => [...files.keys()],
		async upload({ key, body }: { key: string; body: Uint8Array }) {
			files.set(key, body.byteLength);
			return { key, url: key, size: body.byteLength };
		},
		async delete(key: string) {
			files.delete(key);
		},
		async exists(key: string) {
			return files.has(key);
		},
		async list({ prefix = "" }: { prefix?: string } = {}) {
			return {
				files: [...files]
					.filter(([key]) => key.startsWith(prefix))
					.map(([key, size]) => ({ key, size, lastModified: new Date() })),
			};
		},
	};
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the backup path uses only these methods
	return storage as unknown as Storage & { keys: () => string[] };
}

describe("scheduled backups while the site is read-only", () => {
	const DAY = 24 * 60 * 60_000;

	function daysAgo(days: number): string {
		return new Date(Date.now() - days * DAY).toISOString();
	}

	it("takes one archive per freeze, then backs up daily again after it", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const storage = memoryStorage();
		const harness = await boot({ storage });
		const options = new OptionsRepository(harness.runtime.db);
		await options.set("emdash:backups", { enabled: true, retention: 7 });
		await options.set("emdash:backups_last_run", daysAgo(4));
		await freezeSite(harness.runtime.db, { enabledAt: daysAgo(3) });

		await harness.runtime.runScheduledTasks();
		expect(storage.keys()).toHaveLength(1);

		await options.set("emdash:backups_last_run", daysAgo(2));
		await harness.runtime.runScheduledTasks();
		expect(storage.keys()).toHaveLength(1);

		await unfreezeSite(harness.runtime.db);
		await harness.runtime.runScheduledTasks();
		expect(storage.keys()).toHaveLength(2);
	});
});
