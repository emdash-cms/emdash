import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { POST as disablePlugin } from "../../../src/astro/routes/api/admin/plugins/[id]/disable.js";
import { POST as enablePlugin } from "../../../src/astro/routes/api/admin/plugins/[id]/enable.js";
import { EmDashRuntime, type RuntimeDependencies } from "../../../src/emdash-runtime.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { PluginStateRepository } from "../../../src/plugins/state.js";
import { runWithContext } from "../../../src/request-context.js";
import { freezeSite } from "../../utils/read-only.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const PLUGIN_ID = "newsletter";

describeEachDialect("disabling a plugin while the site is read-only", (dialect) => {
	let ctx: DialectTestContext;
	let deactivateWrite: unknown;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		deactivateWrite = "not attempted";
		vi.spyOn(console, "log").mockImplementation(() => {});
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownForDialect(ctx);
	});

	function inRequest<T>(fn: () => Promise<T>): Promise<T> {
		return runWithContext({ editMode: false, db: ctx.db, dbIsIsolated: true }, fn);
	}

	async function boot(): Promise<EmDashRuntime> {
		const plugin = definePlugin({
			id: PLUGIN_ID,
			version: "1.0.0",
			capabilities: ["content:read"],
			hooks: {
				"plugin:deactivate": async (_event, pluginCtx) => {
					try {
						await pluginCtx.kv.set("deactivated", true);
						deactivateWrite = null;
					} catch (error) {
						deactivateWrite = error;
						throw error;
					}
				},
			},
		});
		const deps: RuntimeDependencies = {
			config: {
				database: {
					entrypoint: `test-read-only-plugin-disable-${randomUUID()}`,
					config: {},
					type: dialect,
				},
			},
			plugins: [plugin],
			createDialect: () => {
				throw new Error("The request context provides the database");
			},
			createStorage: null,
			sandboxEnabled: false,
			sandboxedPluginEntries: [],
			createSandboxRunner: null,
		};
		return inRequest(() => EmDashRuntime.create(deps));
	}

	it("disables an enabled plugin and refuses only the plugin's own write", async () => {
		await new PluginStateRepository(ctx.db).enable(PLUGIN_ID, "1.0.0");
		const runtime = await boot();
		await freezeSite(ctx.db);

		const response = await inRequest(
			async () =>
				(await disablePlugin({
					params: { id: PLUGIN_ID },
					locals: { emdash: runtime, user: { id: "admin", role: 50 } },
				} as never)) as Response,
		);

		expect(response.status).toBe(200);
		expect(await new PluginStateRepository(ctx.db).get(PLUGIN_ID)).toMatchObject({
			status: "inactive",
		});
		expect((await inRequest(() => runtime.getManifest())).plugins[PLUGIN_ID]).toMatchObject({
			enabled: false,
		});
		expect(deactivateWrite).toMatchObject({ code: "SITE_READ_ONLY" });
		await runtime.stopCron();
	});

	it("refuses enabling a plugin and gives the administrator's message", async () => {
		const runtime = await boot();
		const enabledAt = "2026-12-18T09:00:00.000Z";
		await freezeSite(ctx.db, { message: "Moving to a new account", enabledAt });

		const response = await inRequest(
			async () =>
				(await enablePlugin({
					params: { id: PLUGIN_ID },
					locals: { emdash: runtime, user: { id: "admin", role: 50 } },
				} as never)) as Response,
		);

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			error: {
				code: "SITE_READ_ONLY",
				message: "This site is read-only",
				details: { message: "Moving to a new account", enabledAt },
			},
		});
		await runtime.stopCron();
	});
});
