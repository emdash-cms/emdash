import { dispatchPluginApiRequest, EmDashRuntime } from "emdash/internal/plugin-test-runtime";
import { SqliteDialect } from "kysely";
import { afterAll, beforeAll, describe, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "../../core/src/db/node-sqlite-compat.js";
import {
	CONFORMANCE_PLUGIN_ID,
	CONFORMANCE_ROUTES,
	describePluginRouteResponseConformance,
	sandboxedPluginSource,
} from "../../core/tests/utils/plugin-route-response-cases.js";
import { MiniflareDevRunner } from "../src/sandbox/dev-runner.js";
import { WorkerdSandboxRunner } from "../src/sandbox/runner.js";

vi.mock("virtual:emdash/config", () => ({ default: null }), { virtual: true });
vi.mock("virtual:emdash/build", () => ({ buildTime: 0, devServer: false }), { virtual: true });
vi.mock("virtual:emdash/object-cache", () => ({ default: null }), { virtual: true });

let workerdAvailable = false;
try {
	workerdAvailable = new WorkerdSandboxRunner({ db: null as never }).isAvailable();
} catch {
	// workerd binary not installed
}

type RunnerOptions = ConstructorParameters<typeof WorkerdSandboxRunner>[0];

const RUNNERS: Array<
	[string, (options: RunnerOptions) => WorkerdSandboxRunner | MiniflareDevRunner]
> = [
	["workerd", (options) => new WorkerdSandboxRunner(options)],
	["miniflare", (options) => new MiniflareDevRunner(options)],
];

for (const [runnerName, createSandboxRunner] of RUNNERS) {
	describe.skipIf(!workerdAvailable)(`${runnerName} sandbox runner`, () => {
		let runtime: EmDashRuntime | undefined;
		let sqlite: Database | undefined;

		beforeAll(async () => {
			const database = new Database(":memory:");
			sqlite = database;
			runtime = await EmDashRuntime.create({
				config: {
					database: {
						entrypoint: `route-response-${runnerName}-${crypto.randomUUID()}`,
						type: "sqlite",
						config: {},
					},
				},
				plugins: [],
				createDialect: () => new SqliteDialect({ database }),
				createStorage: null,
				createScheduler: null,
				sandboxEnabled: true,
				sandboxedPluginEntries: [
					{
						id: CONFORMANCE_PLUGIN_ID,
						version: "1.0.0",
						options: {},
						code: sandboxedPluginSource(),
						capabilities: [],
						allowedHosts: [],
						storage: {},
						hooks: [],
						routes: CONFORMANCE_ROUTES,
					},
				],
				createSandboxRunner,
			});
		}, 60_000);

		afterAll(async () => {
			if (!runtime) return;
			await runtime.shutdown();
			await runtime.db.destroy();
			sqlite?.close();
		});

		describePluginRouteResponseConformance(
			`${runnerName} on Node.js`,
			(request, user) => {
				if (!runtime) throw new Error("Runtime did not start");
				return dispatchPluginApiRequest({
					runtime,
					pluginId: CONFORMANCE_PLUGIN_ID,
					path: new URL(request.url).pathname.slice(
						`/_emdash/api/plugins/${CONFORMANCE_PLUGIN_ID}`.length,
					),
					request,
					user,
				});
			},
			{ timeout: 30_000 },
		);
	});
}
