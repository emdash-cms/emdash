import { afterEach, describe, expect, it, vi } from "vitest";

import { dispatchPluginOperation } from "../../../src/plugins/sandbox/handlers/index.js";
import type { PluginOperationContext } from "../../../src/plugins/sandbox/handlers/types.js";

function contextFor(pluginId: string, capabilities: string[] = []): PluginOperationContext {
	return {
		plugin: {
			pluginId,
			capabilities,
			allowedHosts: [],
			storageCollections: [],
			secretRedactor: { add: () => undefined, redact: (value: unknown) => value },
		},
		host: {},
	} as unknown as PluginOperationContext;
}

function log(pluginId: string, extra: Record<string, unknown>) {
	return dispatchPluginOperation(
		"log",
		{ level: "debug", msg: "hello", ...extra },
		contextFor(pluginId),
	);
}

describe("undeclared plugin operation arguments", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("warns in development once per plugin, operation and argument", async () => {
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

		await log("warn-once-a", { first: 1 });
		await log("warn-once-a", { first: 2 });
		await log("warn-once-a", { first: 3, second: 4 });
		await log("warn-once-b", { first: 1 });

		expect(warn.mock.calls.map(([message]) => message)).toEqual([
			expect.stringMatching(/^\[plugin:warn-once-a\] log ignored the argument "first"/),
			expect.stringMatching(/^\[plugin:warn-once-a\] log ignored the argument "second"/),
			expect.stringMatching(/^\[plugin:warn-once-b\] log ignored the argument "first"/),
		]);
	});

	it("names a removed argument inside an options object by its path", async () => {
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

		await expect(
			dispatchPluginOperation(
				"content/create",
				{ collection: "post", data: {}, options: { locale: "en", nope: true } },
				contextFor("warn-nested", ["content:write"]),
			),
		).rejects.toThrow();

		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining('content/create ignored the argument "options.nope"'),
		);
	});

	it("does not warn in production", async () => {
		vi.stubEnv("DEV", false);
		vi.spyOn(console, "debug").mockImplementation(() => undefined);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

		await log("warn-production", { first: 1 });

		expect(warn).not.toHaveBeenCalled();
	});
});
