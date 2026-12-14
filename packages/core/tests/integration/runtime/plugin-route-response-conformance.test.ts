import { randomUUID } from "node:crypto";

import { SqliteDialect } from "kysely";
import { afterAll, beforeAll } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { dispatchPluginApiRequest } from "../../../src/plugins/http-route-dispatch.js";
import type { PluginRoute } from "../../../src/plugins/types.js";
import {
	CONFORMANCE_PLUGIN_ID,
	CONFORMANCE_ROUTES,
	describePluginRouteResponseConformance,
	nativeRouteResult,
} from "../../utils/plugin-route-response-cases.js";

let runtime: EmDashRuntime;

beforeAll(async () => {
	const routes: Record<string, PluginRoute> = {};
	for (const route of CONFORMANCE_ROUTES) {
		routes[route.name] = {
			public: route.public,
			methods: route.methods,
			...(route.response ? { response: route.response } : {}),
			handler: async (ctx) => nativeRouteResult(route.name, ctx.request.url),
		};
	}
	runtime = await EmDashRuntime.create({
		config: { database: { entrypoint: randomUUID(), config: {}, type: "sqlite" } },
		plugins: [definePlugin({ id: CONFORMANCE_PLUGIN_ID, version: "1.0.0", routes })],
		createDialect: () => new SqliteDialect({ database: new Database(":memory:") }),
		createStorage: null,
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
	});
});

afterAll(async () => {
	await runtime.shutdown();
});

describePluginRouteResponseConformance("native", (request, user) =>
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
