import { describe, expect, it } from "vitest";

import { mediaUsageErrorCause } from "../../../../src/media/usage/step-failure.js";

describe("mediaUsageErrorCause", () => {
	it("names a PostgreSQL error by its SQLSTATE without the message", () => {
		const error = Object.assign(new Error("deadlock detected on 'Secret post'"), {
			name: "error",
			code: "40P01",
		});

		expect(mediaUsageErrorCause(error)).toBe("40P01");
	});

	it("names a D1 error by the code that starts its message", () => {
		expect(mediaUsageErrorCause(new Error("D1_ERROR: too many SQL variables"))).toBe("D1_ERROR");
	});

	it("combines a SQLite error class and code", () => {
		const error = Object.assign(new Error("database is locked"), {
			name: "SqliteError",
			code: "SQLITE_BUSY",
		});

		expect(mediaUsageErrorCause(error)).toBe("SqliteError SQLITE_BUSY");
	});

	it("falls back to the wrapped cause", () => {
		const error = new Error("Failed query", {
			cause: Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }),
		});

		expect(mediaUsageErrorCause(error)).toBe("ETIMEDOUT");
	});

	it("returns null for an error that names nothing", () => {
		expect(mediaUsageErrorCause(new Error("Something went wrong with 'Secret post'"))).toBeNull();
		expect(mediaUsageErrorCause("not an error")).toBeNull();
	});

	it("drops codes that are not plain tokens", () => {
		const error = Object.assign(new Error("boom"), { code: "has spaces and 'quotes'" });

		expect(mediaUsageErrorCause(error)).toBeNull();
	});
});
