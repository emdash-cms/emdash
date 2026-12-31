import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { onStopSignal } from "../src/stop-signals.js";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

describe("the stop signal listener", () => {
	let kill: MockInstance<typeof process.kill>;
	let listeners: number[];

	beforeEach(() => {
		kill = vi.spyOn(process, "kill").mockImplementation(() => true);
		listeners = SIGNALS.map((name) => process.listenerCount(name));
	});

	afterEach(() => {
		kill.mockRestore();
	});

	function listening(): number[] {
		return SIGNALS.map((name, index) => process.listenerCount(name) - listeners[index]!);
	}

	it("listens once per signal, however many callbacks are registered", () => {
		const unregister = Array.from({ length: 11 }, () => onStopSignal(() => {}));

		expect(listening()).toEqual([1, 1, 1]);

		for (const end of unregister.slice(1)) end();
		expect(listening()).toEqual([1, 1, 1]);

		unregister[0]!();
		expect(listening()).toEqual([0, 0, 0]);
	});

	it.each(SIGNALS)(
		"calls every callback on %s, the newest first, then passes the signal on once",
		(signal) => {
			const order: string[] = [];
			kill.mockImplementation(() => {
				order.push("passed on");
				return true;
			});
			onStopSignal(() => order.push("first"));
			onStopSignal(() => order.push("second"));

			process.emit(signal, signal);

			expect(order).toEqual(["second", "first", "passed on"]);
			expect(kill).toHaveBeenCalledWith(process.pid, signal);
			expect(listening()).toEqual([0, 0, 0]);
		},
	);

	it("doesn't call a callback whose registration has ended", () => {
		const ended = vi.fn();
		const registered = vi.fn();
		const unregister = onStopSignal(ended);
		onStopSignal(registered);

		unregister();
		process.emit("SIGINT", "SIGINT");

		expect(ended).not.toHaveBeenCalled();
		expect(registered).toHaveBeenCalledOnce();
	});

	it("calls the other callbacks and passes the signal on when one of them throws", () => {
		const cleanup = new Error("the file is in use");
		const other = vi.fn();
		onStopSignal(() => {
			throw cleanup;
		});
		onStopSignal(other);

		let thrown: unknown;
		try {
			process.emit("SIGTERM", "SIGTERM");
		} catch (error) {
			thrown = error;
		}

		expect(other).toHaveBeenCalledOnce();
		expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, "SIGTERM");
		expect(thrown).toBeInstanceOf(AggregateError);
		expect((thrown as AggregateError).errors).toEqual([cleanup]);
	});

	it("listens again for a callback that is registered after a signal", () => {
		const before = vi.fn();
		const after = vi.fn();
		const endBefore = onStopSignal(before);
		process.emit("SIGINT", "SIGINT");

		const endAfter = onStopSignal(after);
		endBefore();
		expect(listening()).toEqual([1, 1, 1]);
		process.emit("SIGINT", "SIGINT");

		expect(before).toHaveBeenCalledOnce();
		expect(after).toHaveBeenCalledOnce();
		expect(kill).toHaveBeenCalledTimes(2);
		endAfter();
		expect(listening()).toEqual([0, 0, 0]);
	});
});
