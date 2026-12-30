/**
 * Node.js cron scheduler — setTimeout-based.
 *
 * Queries the executor for the next due time and sets a timeout. Re-arms
 * after each tick and when reschedule() is called (new task scheduled or
 * cancelled).
 *
 * Suitable for single-process deployments (local dev, single-node).
 *
 */

import type { CronExecutor } from "../cron.js";
import type { CronScheduler, SystemCleanupFn } from "./types.js";

/** Minimum polling interval (ms) — prevents tight loops if next_run_at is in the past */
const MIN_INTERVAL_MS = 1000;

/**
 * Maximum polling interval (ms). Each wake runs the maintenance pass — stale
 * lock recovery *and* the scheduled-publishing sweep + system cleanup.
 * `getNextDueTime()` only knows about cron tasks, not content `scheduled_at`,
 * so the scheduler also wakes at the start of every minute: the admin
 * schedules content to the minute, and a wake on the boundary publishes it on
 * time instead of up to a minute late.
 */
const MAX_INTERVAL_MS = 60 * 1000;

/** Wakes just after the minute starts, so a timer that fires early still lands on it. */
const MINUTE_BOUNDARY_SLACK_MS = 25;

function msUntilNextMinute(now: number): number {
	const sinceMinute = now % MAX_INTERVAL_MS;
	if (sinceMinute < MINUTE_BOUNDARY_SLACK_MS) return MINUTE_BOUNDARY_SLACK_MS - sinceMinute;
	return MAX_INTERVAL_MS - sinceMinute + MINUTE_BOUNDARY_SLACK_MS;
}

export class NodeCronScheduler implements CronScheduler {
	private timer: ReturnType<typeof setTimeout> | null = null;
	private running = false;
	private ticking = false;
	/** Bumped by every arm and by stop; an arm whose lookup finishes after a newer one is dropped. */
	private generation = 0;
	private systemCleanup: SystemCleanupFn | null = null;

	constructor(private executor: CronExecutor) {}

	setSystemCleanup(fn: SystemCleanupFn): void {
		this.systemCleanup = fn;
	}

	start(): void {
		this.running = true;
		this.arm();
	}

	stop(): void {
		this.running = false;
		this.generation++;
		this.clearTimer();
	}

	reschedule(): void {
		if (!this.running) return;
		// A running tick re-arms with a fresh next due time when it finishes.
		if (this.ticking) return;
		this.arm();
	}

	private clearTimer(): void {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = null;
		}
	}

	private arm(): void {
		if (!this.running) return;
		this.clearTimer();
		const generation = ++this.generation;
		const current = () => this.running && generation === this.generation;

		// Query the next due time, then schedule a wake-up
		void this.executor
			.getNextDueTime()
			.then((nextDue) => {
				if (!current()) return undefined;

				const now = Date.now();
				let delayMs = msUntilNextMinute(now);
				if (nextDue) {
					const dueAt = new Date(nextDue).getTime();
					delayMs = Math.min(delayMs, Math.max(dueAt - now, MIN_INTERVAL_MS));
				}

				this.timer = setTimeout(() => {
					if (!this.running) return;
					this.executeTick();
				}, delayMs);

				// Don't prevent process exit
				if (this.timer && typeof this.timer === "object" && "unref" in this.timer) {
					this.timer.unref();
				}

				return undefined;
			})
			.catch((error: unknown) => {
				console.error("[cron:node] Failed to get next due time:", error);
				// Retry after max interval
				if (current()) {
					this.timer = setTimeout(() => this.arm(), MAX_INTERVAL_MS);
					if (this.timer && typeof this.timer === "object" && "unref" in this.timer) {
						this.timer.unref();
					}
				}
			});
	}

	private executeTick(): void {
		if (!this.running) return;
		this.timer = null;
		this.ticking = true;

		// Run tick + stale lock recovery + system cleanup, then re-arm
		const tasks: Promise<unknown>[] = [this.executor.tick(), this.executor.recoverStaleLocks()];
		if (this.systemCleanup) {
			tasks.push(this.systemCleanup());
		}

		void Promise.allSettled(tasks)
			.then((results) => {
				for (const r of results) {
					if (r.status === "rejected") {
						console.error("[cron:node] Tick task failed:", r.reason);
					}
				}
				return undefined;
			})
			.finally(() => {
				this.ticking = false;
				if (this.running) {
					this.arm();
				}
			});
	}
}
