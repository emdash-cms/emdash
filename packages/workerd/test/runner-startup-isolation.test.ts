import type { PluginManifest } from "emdash";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "../../core/src/db/node-sqlite-compat.js";
import { WorkerdSandboxRunner } from "../src/sandbox/runner.js";

vi.mock("virtual:emdash/config", () => ({ default: null }), { virtual: true });
vi.mock("virtual:emdash/build", () => ({ buildTime: 0, devServer: false }), { virtual: true });
vi.mock("virtual:emdash/object-cache", () => ({ default: null }), { virtual: true });

let workerdAvailable = false;
try {
	workerdAvailable = new WorkerdSandboxRunner({ db: null as never }).isAvailable();
} catch {
	// workerd not available
}

function manifest(id: string): PluginManifest {
	return { id, version: "1.0.0", capabilities: [], allowedHosts: [], storage: {} } as never;
}

const PING_PLUGIN = `export default { routes: { ping: { handler: async () => ({ pong: true }) } } };`;
const REQUEST = { method: "GET", url: "/ping", headers: {} };

describe.skipIf(!workerdAvailable)("plugins that fail to start", () => {
	let sqlite: Database;
	let db: Kysely<never>;
	let runner: WorkerdSandboxRunner;

	beforeEach(() => {
		sqlite = new Database(":memory:");
		db = new Kysely({ dialect: new SqliteDialect({ database: sqlite }) });
		runner = new WorkerdSandboxRunner({ db });
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	});

	afterEach(async () => {
		await runner.terminateAll();
		await db.destroy();
		sqlite.close();
		vi.restoreAllMocks();
	});

	it.each([
		["throws while its module loads", `throw new Error("broken"); export default {};`],
		["never finishes loading", `await new Promise(() => {}); export default {};`],
	])(
		"keeps the other plugins running beside one that %s",
		async (_name, brokenCode) => {
			const first = await runner.load(manifest("first"), PING_PLUGIN);
			const broken = await runner.load(manifest("broken"), brokenCode);
			const last = await runner.load(manifest("last"), PING_PLUGIN);

			await expect(first.invokeRoute("ping", {}, REQUEST)).resolves.toEqual({ pong: true });
			await expect(last.invokeRoute("ping", {}, REQUEST)).resolves.toEqual({ pong: true });
			await expect(broken.invokeRoute("ping", {}, REQUEST)).rejects.toMatchObject({
				name: "SandboxUnavailableError",
			});
			expect(runner.isHealthy()).toBe(true);
		},
		60_000,
	);

	it("starts a plugin again once it has been replaced", async () => {
		const first = await runner.load(manifest("first"), PING_PLUGIN);
		const broken = await runner.load(manifest("broken"), `throw new Error("broken");`);
		await expect(first.invokeRoute("ping", {}, REQUEST)).resolves.toEqual({ pong: true });

		await broken.terminate();
		const fixed = await runner.load(manifest("broken"), PING_PLUGIN);

		await expect(fixed.invokeRoute("ping", {}, REQUEST)).resolves.toEqual({ pong: true });
		await expect(first.invokeRoute("ping", {}, REQUEST)).resolves.toEqual({ pong: true });
	}, 60_000);

	it("starts a plugin replaced while the failed start is being checked", async () => {
		const first = await runner.load(manifest("first"), PING_PLUGIN);
		const broken = await runner.load(manifest("broken"), `throw new Error("broken");`);

		let checking: () => void = () => {};
		const checkStarted = new Promise<void>((resolve) => {
			checking = resolve;
		});
		let release: () => void = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const startsAlone = runner["startsAlone"].bind(runner);
		vi.spyOn(runner as never, "startsAlone").mockImplementation((async (
			...args: Parameters<typeof startsAlone>
		) => {
			checking();
			await released;
			return startsAlone(...args);
		}) as never);

		const firstPing = first.invokeRoute("ping", {}, REQUEST);
		await checkStarted;
		await broken.terminate();
		const fixed = await runner.load(manifest("broken"), PING_PLUGIN);
		release();

		await expect(firstPing).resolves.toEqual({ pong: true });
		await expect(fixed.invokeRoute("ping", {}, REQUEST)).resolves.toEqual({ pong: true });
	}, 60_000);
});
