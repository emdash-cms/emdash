import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CronExecutor } from "../../../src/plugins/cron.js";
import {
	hasPgTestDatabase,
	setupTestPostgresDatabase,
	teardownTestPostgresDatabase,
	type PgTestContext,
} from "../../utils/test-db.js";

const NOW = new Date("2030-01-02T00:00:00.000Z");
const TASK_IDS = ["task-a", "task-b", "task-c"];

describe.skipIf(!hasPgTestDatabase)("cron claim across two executors on PostgreSQL", () => {
	let ctx: PgTestContext;

	beforeEach(async () => {
		ctx = await setupTestPostgresDatabase();
		for (const [index, id] of TASK_IDS.entries()) {
			await sql`
				INSERT INTO _emdash_cron_tasks
					(id, plugin_id, task_name, schedule, is_oneshot, data, next_run_at, status, enabled)
				VALUES
					(${id}, 'plugin', ${id}, '2030-01-01T00:00:00.000Z', 1, NULL,
					 ${`2030-01-01T00:00:0${index}.000Z`}, 'idle', 1)
			`.execute(ctx.db);
		}
	});

	afterEach(async () => {
		await teardownTestPostgresDatabase(ctx);
	});

	async function waitForBlockedClaims(count: number): Promise<void> {
		for (let attempt = 0; attempt < 500; attempt++) {
			const { rows } = await sql<{ blocked: number | string }>`
				SELECT count(*) AS blocked FROM pg_stat_activity
				WHERE datname = current_database()
				  AND wait_event_type = 'Lock'
				  AND query LIKE '%_emdash_cron_tasks%'
			`.execute(ctx.db);
			if (Number(rows[0]?.blocked) >= count) return;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error(`Fewer than ${count} claims waited on the row lock`);
	}

	it("runs each due task once when two ticks select the same rows", async () => {
		const invoked: string[] = [];
		const executor = () =>
			new CronExecutor(
				ctx.db,
				async (_pluginId, event) => {
					invoked.push(event.name);
				},
				() => NOW,
			);

		const ticks = await ctx.db.transaction().execute(async (trx) => {
			await sql`SELECT id FROM _emdash_cron_tasks FOR UPDATE`.execute(trx);
			const pending = [executor().tick(), executor().tick()];
			await waitForBlockedClaims(2);
			return pending;
		});
		const processed = await Promise.all(ticks);

		expect(invoked.toSorted()).toEqual(TASK_IDS);
		expect(processed.toSorted((a, b) => a - b)).toEqual([0, TASK_IDS.length]);
	}, 30_000);
});
