import { afterEach, beforeEach, expect, it } from "vitest";

import {
	getSchedulerHealth,
	recordSchedulerHeartbeat,
	SCHEDULER_HEARTBEAT_OPTION,
	SCHEDULER_STALE_AFTER_MS,
} from "../../../src/scheduler-health.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("scheduler health heartbeat", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("inserts the first heartbeat and skips a heartbeat less than two minutes later", async () => {
		const first = new Date("2030-01-01T00:01:00.000Z");
		const second = new Date("2030-01-01T00:02:59.999Z");

		await recordSchedulerHeartbeat(ctx.db, first);
		const before = await ctx.db
			.selectFrom("options")
			.select(["value", "revision"])
			.where("name", "=", SCHEDULER_HEARTBEAT_OPTION)
			.executeTakeFirstOrThrow();

		await recordSchedulerHeartbeat(ctx.db, second);
		const after = await ctx.db
			.selectFrom("options")
			.select(["value", "revision"])
			.where("name", "=", SCHEDULER_HEARTBEAT_OPTION)
			.executeTakeFirstOrThrow();

		expect(JSON.parse(before.value)).toBe(first.toISOString());
		expect(after).toEqual(before);
	});

	it("updates at the two-minute boundary without moving backwards", async () => {
		const first = new Date("2030-01-01T00:00:00.000Z");
		const boundary = new Date("2030-01-01T00:02:00.000Z");

		await recordSchedulerHeartbeat(ctx.db, first);
		const before = await ctx.db
			.selectFrom("options")
			.select("revision")
			.where("name", "=", SCHEDULER_HEARTBEAT_OPTION)
			.executeTakeFirstOrThrow();
		await recordSchedulerHeartbeat(ctx.db, boundary);
		const after = await ctx.db
			.selectFrom("options")
			.select(["value", "revision"])
			.where("name", "=", SCHEDULER_HEARTBEAT_OPTION)
			.executeTakeFirstOrThrow();

		expect(JSON.parse(after.value)).toBe(boundary.toISOString());
		expect(after.revision).not.toBe(before.revision);

		await recordSchedulerHeartbeat(ctx.db, new Date("2030-01-01T00:02:30.000Z"));
		const unchanged = await ctx.db
			.selectFrom("options")
			.select(["value", "revision"])
			.where("name", "=", SCHEDULER_HEARTBEAT_OPTION)
			.executeTakeFirstOrThrow();
		expect(unchanged).toEqual(after);
	});

	it("refreshes on the third tick when jitter puts the second tick before the interval", async () => {
		const first = new Date("2030-01-01T00:00:00.200Z");
		const earlyTick = new Date("2030-01-01T00:02:00.100Z");
		const nextTick = new Date("2030-01-01T00:03:00.100Z");
		await recordSchedulerHeartbeat(ctx.db, first);
		await recordSchedulerHeartbeat(ctx.db, earlyTick);
		expect(await getSchedulerHealth(ctx.db, earlyTick)).toEqual({
			status: "healthy",
			lastCompletedAt: first.toISOString(),
		});
		await recordSchedulerHeartbeat(ctx.db, nextTick);
		expect(await getSchedulerHealth(ctx.db, nextTick)).toEqual({
			status: "healthy",
			lastCompletedAt: nextTick.toISOString(),
		});
	});

	it("does not let a delayed older tick overwrite a newer heartbeat", async () => {
		const first = new Date("2030-01-01T00:00:00.000Z");
		await recordSchedulerHeartbeat(ctx.db, first);

		await Promise.all([
			recordSchedulerHeartbeat(ctx.db, new Date("2030-01-01T00:06:00.000Z")),
			recordSchedulerHeartbeat(ctx.db, new Date("2030-01-01T00:03:00.000Z")),
		]);

		const stored = await ctx.db
			.selectFrom("options")
			.select("value")
			.where("name", "=", SCHEDULER_HEARTBEAT_OPTION)
			.executeTakeFirstOrThrow();
		expect(JSON.parse(stored.value)).toBe("2030-01-01T00:06:00.000Z");
	});

	it("reports a healthy heartbeat until the five-minute stale threshold", async () => {
		const completedAt = new Date("2030-01-01T00:00:00.000Z");
		await recordSchedulerHeartbeat(ctx.db, completedAt);

		expect(
			await getSchedulerHealth(ctx.db, new Date(completedAt.getTime() + 4 * 60 * 1000)),
		).toMatchObject({
			status: "healthy",
			lastCompletedAt: completedAt.toISOString(),
		});
		expect(
			await getSchedulerHealth(
				ctx.db,
				new Date(completedAt.getTime() + SCHEDULER_STALE_AFTER_MS + 1),
			),
		).toMatchObject({
			status: "stale",
			lastCompletedAt: completedAt.toISOString(),
		});
	});
});
