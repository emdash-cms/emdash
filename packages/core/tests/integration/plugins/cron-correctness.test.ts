import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { CronAccessImpl, CronExecutor } from "../../../src/plugins/cron.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("cron correctness", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	});

	it("stores one-shot due times as canonical UTC", async () => {
		vi.stubEnv("TZ", "America/New_York");
		const access = new CronAccessImpl(ctx.db, "reminders", () => {});
		await access.schedule("offset", { schedule: "2030-01-02T03:04:05+02:00" });
		await access.schedule("space", { schedule: "2030-01-02 04:05:06" });

		const rows = await sql<{ task_name: string; next_run_at: string; is_oneshot: number }>`
			SELECT task_name, next_run_at, is_oneshot
			FROM _emdash_cron_tasks
			ORDER BY task_name
		`.execute(ctx.db);

		expect(rows.rows).toEqual([
			{ task_name: "offset", next_run_at: "2030-01-02T01:04:05.000Z", is_oneshot: 1 },
			{ task_name: "space", next_run_at: "2030-01-02T04:05:06.000Z", is_oneshot: 1 },
		]);

		const invoked: string[] = [];
		const executor = new CronExecutor(
			ctx.db,
			async (_pluginId, event) => {
				invoked.push(event.name);
			},
			() => new Date("2030-01-02T01:05:00.000Z"),
		);
		expect(await executor.getNextDueTime()).toBe("2030-01-02T01:04:05.000Z");
		expect(await executor.tick()).toBe(1);
		expect(invoked).toEqual(["offset"]);
		expect(await executor.getNextDueTime()).toBe("2030-01-02T04:05:06.000Z");
	});

	it("disables an unsatisfiable row and continues the claimed batch", async () => {
		await sql`
			INSERT INTO _emdash_cron_tasks
				(id, plugin_id, task_name, schedule, is_oneshot, data, next_run_at, status, enabled)
			VALUES
				('bad', 'plugin', 'bad', '2030-01-02 03:04:05', 0, NULL, '2030-01-02T03:04:05.000Z', 'idle', 1),
				('good', 'plugin', 'good', '@daily', 0, NULL, '2030-01-02T04:00:00.000Z', 'idle', 1)
		`.execute(ctx.db);
		const invoked: string[] = [];
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const executor = new CronExecutor(
			ctx.db,
			async (_pluginId, event) => {
				invoked.push(event.name);
			},
			() => new Date("2030-01-03T00:00:00.000Z"),
		);

		expect(await executor.tick()).toBe(2);
		expect(invoked.toSorted()).toEqual(["bad", "good"]);
		const rows = await sql<{ id: string; status: string; enabled: number; next_run_at: string }>`
			SELECT id, status, enabled, next_run_at
			FROM _emdash_cron_tasks
			ORDER BY id
		`.execute(ctx.db);
		expect(rows.rows).toEqual([
			{
				id: "bad",
				status: "idle",
				enabled: 0,
				next_run_at: "2030-01-02T03:04:05.000Z",
			},
			{
				id: "good",
				status: "idle",
				enabled: 1,
				next_run_at: "2030-01-04T00:00:00.000Z",
			},
		]);
		expect(error).toHaveBeenCalledOnce();
	});

	it("disables malformed task data without blocking later tasks", async () => {
		await sql`
			INSERT INTO _emdash_cron_tasks
				(id, plugin_id, task_name, schedule, is_oneshot, data, next_run_at, status, enabled)
			VALUES
				('bad-data', 'plugin', 'bad-data', '@daily', 0, '{', '2030-01-02T03:00:00.000Z', 'idle', 1),
				('good-data', 'plugin', 'good-data', '@daily', 0, NULL, '2030-01-02T04:00:00.000Z', 'idle', 1)
		`.execute(ctx.db);
		const invoked: string[] = [];
		vi.spyOn(console, "error").mockImplementation(() => {});
		const executor = new CronExecutor(
			ctx.db,
			async (_pluginId, event) => {
				invoked.push(event.name);
			},
			() => new Date("2030-01-03T00:00:00.000Z"),
		);

		expect(await executor.tick()).toBe(1);
		expect(invoked).toEqual(["good-data"]);
		const bad = await sql<{ status: string; enabled: number }>`
			SELECT status, enabled FROM _emdash_cron_tasks WHERE id = 'bad-data'
		`.execute(ctx.db);
		expect(bad.rows[0]).toEqual({ status: "idle", enabled: 0 });
	});

	describe("when the hook reschedules its own task", () => {
		const start = new Date("2030-01-01T00:00:00.000Z");

		async function runOnce(
			first: string,
			next: { schedule: string; data?: Record<string, unknown> },
			options: { fail?: boolean } = {},
		) {
			const access = new CronAccessImpl(
				ctx.db,
				"plugin",
				() => {},
				() => new Date("2029-12-31T23:59:00.000Z"),
			);
			await access.schedule("poll", { schedule: first, data: { page: 1 } });

			const insideHook = new CronAccessImpl(
				ctx.db,
				"plugin",
				() => {},
				() => start,
			);
			const executor = new CronExecutor(
				ctx.db,
				async () => {
					await insideHook.schedule("poll", next);
					if (options.fail) throw new Error("hook failed");
				},
				() => start,
			);
			expect(await executor.tick()).toBe(1);

			const rows = await sql<{
				schedule: string;
				is_oneshot: number;
				data: string | null;
				next_run_at: string;
				status: string;
				locked_at: string | null;
				enabled: number;
			}>`
				SELECT schedule, is_oneshot, data, next_run_at, status, locked_at, enabled
				FROM _emdash_cron_tasks
			`.execute(ctx.db);
			return rows.rows;
		}

		it("keeps a one-shot task's next one-shot run", async () => {
			const rows = await runOnce("2030-01-01T00:00:00Z", {
				schedule: "2030-01-01T06:00:00Z",
				data: { page: 2 },
			});

			expect(rows).toEqual([
				{
					schedule: "2030-01-01T06:00:00Z",
					is_oneshot: 1,
					data: '{"page":2}',
					next_run_at: "2030-01-01T06:00:00.000Z",
					status: "idle",
					locked_at: null,
					enabled: 1,
				},
			]);
		});

		it("runs the rescheduled one-shot when it becomes due", async () => {
			await runOnce("2030-01-01T00:00:00Z", {
				schedule: "2030-01-01T06:00:00Z",
				data: { page: 2 },
			});
			const received: unknown[] = [];
			const later = new CronExecutor(
				ctx.db,
				async (_pluginId, event) => {
					received.push(event.data);
				},
				() => new Date("2030-01-01T06:00:00.000Z"),
			);

			expect(await later.tick()).toBe(1);
			expect(received).toEqual([{ page: 2 }]);
			expect(await later.getNextDueTime()).toBeNull();
		});

		it("applies a new schedule to a recurring task", async () => {
			const rows = await runOnce("@hourly", { schedule: "2030-01-01T06:00:00Z" });

			expect(rows).toMatchObject([
				{ is_oneshot: 1, next_run_at: "2030-01-01T06:00:00.000Z", status: "idle" },
			]);
		});

		it("keeps the new schedule when the hook fails afterwards", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const rows = await runOnce(
				"2030-01-01T00:00:00Z",
				{ schedule: "2030-01-01T06:00:00Z", data: { page: 2 } },
				{ fail: true },
			);

			expect(rows).toMatchObject([
				{ data: '{"page":2}', next_run_at: "2030-01-01T06:00:00.000Z", status: "idle" },
			]);
		});
	});

	it("leaves a task cancelled when its hook cancels it", async () => {
		const now = () => new Date("2030-01-01T00:00:00.000Z");
		const access = new CronAccessImpl(ctx.db, "plugin", () => {}, now);
		await access.schedule("poll", { schedule: "2030-01-01T00:00:00Z" });
		const executor = new CronExecutor(ctx.db, () => access.cancel("poll"), now);

		expect(await executor.tick()).toBe(1);
		expect(await access.list()).toEqual([]);
	});
});
