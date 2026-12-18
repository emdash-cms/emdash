import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CronAccessImpl, CronExecutor } from "../../../src/plugins/cron.js";
import {
	hasPgTestDatabase,
	setupTestPostgresDatabase,
	teardownTestPostgresDatabase,
	type PgTestContext,
} from "../../utils/test-db.js";

describe.skipIf(!hasPgTestDatabase)("cron claims under PostgreSQL contention", () => {
	let ctx: PgTestContext;
	const now = () => new Date("2030-01-02T00:00:00.000Z");

	beforeEach(async () => {
		ctx = await setupTestPostgresDatabase();
	});

	afterEach(async () => {
		await teardownTestPostgresDatabase(ctx);
	});

	async function waitForConnections(pids: number[], blocked: boolean): Promise<void> {
		for (let attempt = 0; attempt < 200; attempt++) {
			const { rows } = await sql<{ ready: string }>`
				SELECT count(*) AS ready FROM pg_stat_activity
				WHERE pid IN (${sql.join(pids)})
				AND ${blocked ? sql`wait_event_type = 'Lock'` : sql`state = 'idle'`}
			`.execute(ctx.db);
			if (Number(rows[0]?.ready) === pids.length) return;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error(`Cron connections did not become ${blocked ? "blocked" : "idle"}`);
	}

	it.each(["oneshot", "recurring"])(
		"runs each %s task only once across simultaneous ticks",
		async (kind) => {
			const access = new CronAccessImpl(ctx.db, "plugin", () => {}, now);
			const names = Array.from({ length: 20 }, (_, i) => `task-${i}`);
			for (const name of names) {
				await access.schedule(name, {
					schedule: kind === "oneshot" ? "2030-01-01T00:00:00.000Z" : "@daily",
				});
			}
			await sql`UPDATE _emdash_cron_tasks SET next_run_at = '2030-01-01T00:00:00.000Z'`.execute(
				ctx.db,
			);

			const invoked: string[] = [];
			let releaseHooks!: () => void;
			const hooksReleased = new Promise<void>((resolve) => {
				releaseHooks = resolve;
			});
			const hook = async (_pluginId: string, event: { name: string }) => {
				invoked.push(event.name);
				await hooksReleased;
			};

			await ctx.db.connection().execute(async (a) => {
				await ctx.db.connection().execute(async (b) => {
					const pids = await Promise.all(
						[a, b].map(async (db) => {
							const result = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db);
							return result.rows[0].pid;
						}),
					);
					const executors = [a, b].map((db) => new CronExecutor(db, hook, now));
					let ticks: Promise<number>[] = [];
					try {
						await ctx.db.transaction().execute(async (trx) => {
							await sql`SELECT id FROM _emdash_cron_tasks FOR UPDATE`.execute(trx);
							ticks = executors.map((executor) => executor.tick());
							await waitForConnections(pids, true);
						});
						// Keep hooks paused until both claim statements have finished, so
						// deleting one-shots or rescheduling cannot hide a duplicate claim.
						await waitForConnections(pids, false);
					} finally {
						releaseHooks();
						await Promise.all(ticks);
					}
				});
			});

			expect(invoked.length).toBeGreaterThan(0);
			expect(invoked.length).toBeLessThanOrEqual(20);
			expect(new Set(invoked).size).toBe(invoked.length);
			const executor = new CronExecutor(ctx.db, hook, now);
			await executor.tick();
			expect(invoked.toSorted()).toEqual(names.toSorted());
			expect(await executor.tick()).toBe(0);
		},
	);

	it.each(["running", "rescheduled", "disabled"])(
		"does not claim a task made %s during a lock wait",
		async (change) => {
			const access = new CronAccessImpl(ctx.db, "plugin", () => {}, now);
			await access.schedule("task", { schedule: "2030-01-01T00:00:00.000Z" });
			const invoked: string[] = [];
			await ctx.db.connection().execute(async (connection) => {
				const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(
					connection,
				);
				const executor = new CronExecutor(
					connection,
					async (_pluginId, event) => {
						invoked.push(event.name);
					},
					now,
				);
				let tick: Promise<number> | undefined;
				try {
					await ctx.db.transaction().execute(async (trx) => {
						await sql`SELECT id FROM _emdash_cron_tasks FOR UPDATE`.execute(trx);
						tick = executor.tick();
						await waitForConnections([rows[0].pid], true);
						if (change === "running") {
							await sql`UPDATE _emdash_cron_tasks SET status = 'running'`.execute(trx);
						} else if (change === "rescheduled") {
							await sql`UPDATE _emdash_cron_tasks SET next_run_at = '2031-01-01T00:00:00.000Z'`.execute(
								trx,
							);
						} else {
							await sql`UPDATE _emdash_cron_tasks SET enabled = 0`.execute(trx);
						}
					});
				} finally {
					if (tick) await tick;
				}
				expect(await tick).toBe(0);
			});
			expect(invoked).toEqual([]);
		},
	);
});
