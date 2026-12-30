import { env } from "cloudflare:test";
import { afterAll, beforeAll } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { createSandboxRunner } from "../../../cloudflare/src/sandbox/runner.js";
import { EmDashRuntime } from "../../src/emdash-runtime.js";
import { dispatchPluginApiRequest } from "../../src/plugins/http-route-dispatch.js";
import {
	CONFORMANCE_PLUGIN_ID,
	CONFORMANCE_ROUTES,
	describePluginRouteResponseConformance,
	sandboxedPluginSource,
} from "../utils/plugin-route-response-cases.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

let runtime: EmDashRuntime;

beforeAll(async () => {
	runtime = await EmDashRuntime.create({
		config: { database: { entrypoint: "d1", config: {}, type: "sqlite" } },
		plugins: [],
		createDialect: () => new RawBindingD1Dialect({ database: env.DB }),
		createStorage: null,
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
});

afterAll(async () => {
	await runtime?.shutdown();
});

describePluginRouteResponseConformance("Cloudflare sandbox", (request, user) =>
	dispatchPluginApiRequest({
		runtime,
		pluginId: CONFORMANCE_PLUGIN_ID,
		path: new URL(request.url).pathname.slice(
			`/_emdash/api/plugins/${CONFORMANCE_PLUGIN_ID}`.length,
		),
		request,
		user,
	}),
);
