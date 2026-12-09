import { describe, expect, it } from "vitest";

import { mediaUsageErrorDetails } from "../../../../src/media/usage/error-details.js";

describe("mediaUsageErrorDetails", () => {
	it("keeps PostgreSQL's code and detail", () => {
		const error = Object.assign(new Error("deadlock detected"), {
			code: "40P01",
			detail: "Process 92 waits for ShareLock on transaction 804; blocked by process 91.",
		});

		expect(mediaUsageErrorDetails(error)).toEqual({
			message: "deadlock detected",
			code: "40P01",
			detail: "Process 92 waits for ShareLock on transaction 804; blocked by process 91.",
			cause: undefined,
			stack: error.stack,
		});
	});

	it("keeps the cause's message", () => {
		const error = new Error("D1_ERROR", { cause: new Error("D1 query exceeded resource limits") });

		expect(mediaUsageErrorDetails(error)).toEqual({
			message: "D1_ERROR",
			cause: "D1 query exceeded resource limits",
			stack: error.stack,
		});
	});

	it("passes non-errors through", () => {
		expect(mediaUsageErrorDetails("offline")).toBe("offline");
	});
});
