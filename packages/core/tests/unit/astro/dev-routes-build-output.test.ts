/**
 * Dev-only endpoints must stay closed in `astro build` output.
 *
 * Vite derives `import.meta.env.DEV` from the build process's `NODE_ENV`, so a
 * build made with `NODE_ENV=test` (or `staging`, `development`, ...) still has
 * `DEV === true`. The endpoints therefore also require the `devServer` flag
 * from `virtual:emdash/build`, which is `true` only under `astro dev`.
 */

import { randomUUID } from "node:crypto";

import { SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

const maintenance = vi.hoisted(() => ({
	runScheduledTasks: vi.fn(async () => ({ published: [] })),
}));

// What `astro build` generates, whatever NODE_ENV the build process had.
vi.mock("virtual:emdash/build", () => ({ buildTime: 0, devServer: false }));
vi.mock("../../../src/astro/middleware.js", () => maintenance);

import * as authDevBypass from "../../../src/astro/routes/api/auth/dev-bypass.js";
import * as devEmails from "../../../src/astro/routes/api/dev/emails.js";
import * as devScheduledTasks from "../../../src/astro/routes/api/dev/scheduled-tasks.js";
import * as setupDevBypass from "../../../src/astro/routes/api/setup/dev-bypass.js";
import * as setupDevReset from "../../../src/astro/routes/api/setup/dev-reset.js";
import * as typegen from "../../../src/astro/routes/api/typegen.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { DEV_CONSOLE_EMAIL_PLUGIN_ID } from "../../../src/plugins/email-console.js";

const handlers = [
	["GET auth/dev-bypass", authDevBypass.GET],
	["POST auth/dev-bypass", authDevBypass.POST],
	["GET setup/dev-bypass", setupDevBypass.GET],
	["POST setup/dev-bypass", setupDevBypass.POST],
	["POST setup/dev-reset", setupDevReset.POST],
	["GET dev/emails", devEmails.GET],
	["DELETE dev/emails", devEmails.DELETE],
	["POST dev/scheduled-tasks", devScheduledTasks.POST],
	["GET typegen", typegen.GET],
	["POST typegen", typegen.POST],
] as const;

describe("dev-only endpoints in build output", () => {
	beforeEach(() => {
		// `NODE_ENV=test astro build` leaves import.meta.env.DEV true.
		vi.stubEnv("DEV", true);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.each(handlers)("%s returns 403 before touching the runtime", async (_name, handler) => {
		const response = await handler({ locals: {} } as never);

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			success: false,
			error: { code: "FORBIDDEN" },
		});
		expect(maintenance.runScheduledTasks).not.toHaveBeenCalled();
	});
});

describe("email transport in build output", () => {
	beforeEach(() => {
		vi.stubEnv("DEV", true);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("does not register the console email provider", async () => {
		const runtime = await EmDashRuntime.create({
			config: {
				database: { entrypoint: `dev-build-email-${randomUUID()}`, config: {}, type: "sqlite" },
			},
			plugins: [],
			createDialect: () => new SqliteDialect({ database: new Database(":memory:") }),
			createStorage: null,
			sandboxEnabled: false,
			sandboxedPluginEntries: [],
			createSandboxRunner: null,
		});
		try {
			expect(runtime.hooks.getExclusiveHookProviders("email:deliver")).not.toContainEqual(
				expect.objectContaining({ pluginId: DEV_CONSOLE_EMAIL_PLUGIN_ID }),
			);
			expect(runtime.hooks.getExclusiveSelection("email:deliver")).toBeUndefined();
		} finally {
			await runtime.stopCron();
		}
	});
});
