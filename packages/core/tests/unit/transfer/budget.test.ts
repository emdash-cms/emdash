import { afterEach, describe, expect, it, vi } from "vitest";

import { TransferStepBudget } from "../../../src/transfer/ops/budget.js";

describe("TransferStepBudget", () => {
	afterEach(() => vi.restoreAllMocks());

	it("stops starting units after slow work uses the step's time budget", () => {
		let now = 100;
		vi.spyOn(performance, "now").mockImplementation(() => now);
		const budget = new TransferStepBudget();
		expect(budget.canStart()).toBe(true);
		budget.start();
		now += 6000;
		expect(budget.canStart()).toBe(false);
		expect(budget.canStart({ queries: 0, bytes: 0 })).toBe(false);
		expect(new TransferStepBudget().canStart()).toBe(true);
	});
	it("makes progress after slow setup but yields after the first unit", () => {
		let now = 0;
		vi.spyOn(performance, "now").mockImplementation(() => now);
		const budget = new TransferStepBudget({ durationMs: 1000 });
		now = 10_000;
		expect(budget.canStart()).toBe(true);
		budget.start();
		expect(budget.canStart()).toBe(false);
	});

	it("uses the configured duration and yields at the deadline", () => {
		let now = 0;
		vi.spyOn(performance, "now").mockImplementation(() => now);
		const budget = new TransferStepBudget({ durationMs: 2000 });
		budget.start();
		now = 1999;
		expect(budget.canStart()).toBe(true);
		now = 2000;
		expect(budget.canStart()).toBe(false);
	});

	it("stops starting units once the request's queries approach the ceiling", () => {
		const metrics = { dbCount: 700 };
		const budget = new TransferStepBudget({ metrics });
		expect(budget.canStart()).toBe(true);
		budget.start();
		metrics.dbCount = 760;
		expect(budget.canStart()).toBe(false);
		expect(budget.canStart({ queries: 100 })).toBe(true);
	});

	it("refuses even the first unit when the request is already over budget", () => {
		const budget = new TransferStepBudget({ metrics: { dbCount: 800 } });
		expect(budget.canStart()).toBe(false);
	});

	it("limits bytes per step but always lets a single oversized blob through first", () => {
		const budget = new TransferStepBudget({ metrics: { dbCount: 0 }, bytes: 100 });
		expect(budget.canStart({ bytes: 500 })).toBe(true);
		budget.start(500);
		expect(budget.canStart({ bytes: 1 })).toBe(false);
		expect(budget.canStart({ bytes: 0 })).toBe(true);

		const fresh = new TransferStepBudget({ metrics: { dbCount: 0 }, bytes: 100 });
		fresh.start(60);
		expect(fresh.canStart({ bytes: 40 })).toBe(true);
		expect(fresh.canStart({ bytes: 41 })).toBe(false);
		expect(fresh.remaining().bytes).toBe(40);
	});

	it("does not limit queries outside a request", () => {
		const budget = new TransferStepBudget({ bytes: 10 });
		budget.start(5);
		expect(budget.canStart({ queries: 10_000 })).toBe(true);
		expect(budget.remaining().queries).toBe(Number.POSITIVE_INFINITY);
	});
});
