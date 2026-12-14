import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));

/**
 * Off `ssr.noExternal`, this package loads core's built host module in plain
 * Node, where Vite has not replaced `import.meta.env`.
 */
describe("plugin operation dispatch in plain Node", () => {
	it("runs an operation with an undeclared argument", async () => {
		const script = `
			import { dispatchPluginOperation } from "emdash/internal/plugins/host";
			console.debug = () => {};
			const result = await dispatchPluginOperation(
				"log",
				{ level: "debug", msg: "hello", undeclared: true },
				{
					plugin: {
						pluginId: "native",
						capabilities: [],
						allowedHosts: [],
						storageCollections: [],
						secretRedactor: { add() {}, redact: (value) => value },
					},
					host: {},
				},
			);
			process.stdout.write(JSON.stringify({ result: result ?? null }));
		`;
		const { stdout } = await promisify(execFile)(
			process.execPath,
			["--input-type=module", "--eval", script],
			{ cwd: PACKAGE_DIR },
		);
		expect(JSON.parse(stdout)).toEqual({ result: null });
	});
});
