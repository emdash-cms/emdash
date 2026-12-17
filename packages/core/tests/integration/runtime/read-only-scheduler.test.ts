import { randomUUID } from "node:crypto";

import { SqliteDialect, sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { EmDashRuntime, type RuntimeDependencies } from "../../../src/emdash-runtime.js";
import { CronAccessImpl, type CronExecutor } from "../../../src/plugins/cron.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { NodeCronScheduler } from "../../../src/plugins/scheduler/node.js";
import type { CronScheduler, SystemCleanupFn } from "../../../src/plugins/scheduler/types.js";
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

async function boot(options: { failFirstRun?: boolean } = {}): Promise<Harness> {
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
		],
		createDialect: () => new SqliteDialect({ database: new Database(":memory:") }),
		createStorage: null,
		createScheduler: (executor) => {
			scheduler.executor = executor;
			return scheduler;
		},
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
		now: () => clock.now,
	};
	const runtime = await EmDashRuntime.create(deps);
	runtimes.push(runtime);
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
