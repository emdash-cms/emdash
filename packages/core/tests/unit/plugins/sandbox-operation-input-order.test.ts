import { describe, expect, it } from "vitest";

import { parsePluginOperationInput } from "../../../src/plugins/sandbox/handlers/index.js";
import type { PluginOperationName } from "../../../src/plugins/sandbox/operations.js";

function refusal(op: PluginOperationName, args: Record<string, unknown>): string | undefined {
	try {
		parsePluginOperationInput(op, args);
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	return undefined;
}

describe("plugin operation input with several invalid arguments", () => {
	it.each([
		{
			op: "media/updateMetadata",
			args: { id: 1, patch: "x" },
			message: "Missing required string parameter: id",
		},
		{
			op: "content/list",
			args: { collection: "post", where: { status: 1 }, cursor: 5 },
			message: "Parameter cursor must be a string when provided",
		},
		{
			op: "content/schedule",
			args: { collection: "post", id: "x", scheduledAt: 1, invocationId: 1 },
			message: "Parameter invocationId must be a string when provided",
		},
	] as const)("$op reports the first argument it has always checked", ({ op, args, message }) => {
		expect(refusal(op, args)).toBe(message);
	});

	it("reports where.status when it is the only invalid content/list argument", () => {
		expect(refusal("content/list", { collection: "post", where: { status: 1 } })).toBe(
			"Parameter status must be a string when provided",
		);
	});

	it("reports a media metadata patch error as a TypeError", () => {
		expect(() =>
			parsePluginOperationInput("media/updateMetadata", { id: "m", patch: "x" }),
		).toThrow(new TypeError("media.updateMetadata patch must be an object"));
	});

	it.each(["content/getVersioned", "content/getTrashedVersioned"] as const)(
		"%s refuses a non-string invocationId",
		(op) => {
			expect(refusal(op, { collection: "post", id: "x", invocationId: 1 })).toBe(
				"Parameter invocationId must be a string when provided",
			);
			expect(refusal(op, { collection: "post", id: "x", invocationId: "i" })).toBeUndefined();
		},
	);
});
