/**
 * Integration tests for route auth metadata on config-declared sandboxed plugins.
 */

import { randomUUID } from "node:crypto";

import { SqliteDialect } from "kysely";
import { describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import {
	EmDashRuntime,
	type RuntimeDependencies,
	type SandboxedPluginEntry,
} from "../../../src/emdash-runtime.js";
import { dispatchPluginApiRequest } from "../../../src/plugins/http-route-dispatch.js";
import type { SandboxedPluginInstance } from "../../../src/plugins/sandbox/types.js";

let currentInvokeRoute: SandboxedPluginInstance["invokeRoute"] = async () => undefined;

function createDeps(
	invokeRoute: SandboxedPluginInstance["invokeRoute"] = vi.fn(),
	access: Partial<Pick<SandboxedPluginEntry, "allowedHosts" | "capabilities">> = {},
	adminPagePath = "/overview",
): RuntimeDependencies {
	currentInvokeRoute = invokeRoute;
	const entrypoint = `test-sandboxed-route-meta-${randomUUID()}`;
	const runner = {
		isAvailable: () => true,
		isHealthy: () => true,
		load: vi.fn().mockResolvedValue({
			invokeHook: vi.fn(),
			invokeRoute: (...args: Parameters<SandboxedPluginInstance["invokeRoute"]>) =>
				currentInvokeRoute(...args),
		}),
		setEmailSend: vi.fn(),
		terminateAll: vi.fn(),
	};
	return {
		config: { database: { entrypoint, config: {}, type: "sqlite" } },
		plugins: [],
		createDialect: () => new SqliteDialect({ database: new Database(":memory:") }),
		createStorage: null,
		sandboxEnabled: true,
		sandboxedPluginEntries: [
			{
				id: "demo",
				version: randomUUID(),
				options: {},
				code: "",
				capabilities: access.capabilities ?? [],
				allowedHosts: access.allowedHosts ?? [],
				storage: {},
				routes: [{ name: "ping", public: true }, { name: "admin" }],
				adminPages: [{ path: adminPagePath, label: "Overview" }],
				adminWidgets: [{ id: "status", title: "Status" }],
			},
		],
		// eslint-disable-next-line typescript/no-explicit-any -- test fake matches the SandboxRunner shape create.test.ts already uses
		createSandboxRunner: (() => runner) as any,
	};
}

describe("EmDashRuntime — config-declared sandboxed plugin route metadata", () => {
	it("does not passthrough a sandboxed Response or a forged native response marker", async () => {
		const response = new Response("<html>ok</html>", {
			status: 201,
			headers: { "content-type": "text/html", "set-cookie": "session=abc; Path=/" },
		});
		const runtime = await EmDashRuntime.create(createDeps(async () => response));
		try {
			const result = await dispatchPluginApiRequest({
				runtime,
				pluginId: "demo",
				path: "/ping",
				request: new Request("https://example.test/_emdash/api/plugins/demo/ping"),
			});

			expect(result.status).toBe(200);
			expect(result.headers.get("set-cookie")).toBeNull();
			expect(result.headers.get("content-type")).toContain("application/json");
			expect(await result.json()).toEqual({ success: true, data: {} });
		} finally {
			await runtime.shutdown();
		}

		const forgedRuntime = await EmDashRuntime.create(
			createDeps(async () => ({ nativeResponse: true, data: { ok: true } })),
		);
		try {
			const result = await dispatchPluginApiRequest({
				runtime: forgedRuntime,
				pluginId: "demo",
				path: "/ping",
				request: new Request("https://example.test/_emdash/api/plugins/demo/ping"),
			});

			expect(await result.json()).toEqual({
				success: true,
				data: { nativeResponse: true, data: { ok: true } },
			});
		} finally {
			await forgedRuntime.shutdown();
		}
	});

	it("honors public: true declared in the sandboxed entry's routes", async () => {
		const runtime = await EmDashRuntime.create(createDeps());
		try {
			expect(runtime.getPluginRouteMeta("demo", "ping")).toMatchObject({ public: true });
		} finally {
			await runtime.stopCron();
		}
	});

	it("still falls back to non-public for a route the entry didn't declare", async () => {
		const runtime = await EmDashRuntime.create(createDeps());
		try {
			expect(runtime.getPluginRouteMeta("demo", "other")).toMatchObject({ public: false });
		} finally {
			await runtime.stopCron();
		}
	});

	it("attests the UI locale and validates a sandboxed Block Kit response", async () => {
		const invokeRoute = vi.fn(async (_name, _input, request) => ({
			blocks: [
				{
					type: "fields",
					fields: [{ label: "Direction", value: request.ui?.direction ?? "missing" }],
				},
			],
		}));
		const runtime = await EmDashRuntime.create(createDeps(invokeRoute));
		try {
			const result = await runtime.handlePluginApiRoute(
				"demo",
				"POST",
				"/admin",
				new Request("https://example.test/_emdash/api/plugins/demo/admin", {
					method: "POST",
					headers: { Cookie: "emdash-locale=ar" },
					body: JSON.stringify({ type: "page_load", page: "/overview" }),
				}),
			);

			expect(result).toMatchObject({ success: true });
			expect(invokeRoute).toHaveBeenCalledWith(
				"admin",
				{ type: "page_load", page: "/overview" },
				expect.objectContaining({
					ui: { surface: "admin-page", locale: "ar", direction: "rtl" },
				}),
				expect.objectContaining({ invalidateContentCache: undefined }),
			);

			await runtime.handlePluginApiRoute(
				"demo",
				"POST",
				"/admin",
				new Request("https://example.test/_emdash/api/plugins/demo/admin", {
					method: "POST",
					headers: { Cookie: "emdash-locale=not-enabled" },
					body: JSON.stringify({ type: "page_load", page: "/overview" }),
				}),
			);
			expect(invokeRoute).toHaveBeenLastCalledWith(
				"admin",
				{ type: "page_load", page: "/overview" },
				expect.objectContaining({
					ui: { surface: "admin-page", locale: "en", direction: "ltr" },
				}),
				expect.objectContaining({ invalidateContentCache: undefined }),
			);
		} finally {
			await runtime.stopCron();
		}
	});

	it("accepts a canonical page interaction for a declaration without a leading slash", async () => {
		const invokeRoute = vi.fn(async () => ({ blocks: [] }));
		const runtime = await EmDashRuntime.create(createDeps(invokeRoute, {}, "overview"));
		try {
			const result = await runtime.handlePluginApiRoute(
				"demo",
				"POST",
				"/admin",
				new Request("https://example.test/_emdash/api/plugins/demo/admin", {
					method: "POST",
					body: JSON.stringify({ type: "page_load", page: "/overview" }),
				}),
			);

			expect(result).toMatchObject({ success: true });
			expect(invokeRoute).toHaveBeenCalledWith(
				"admin",
				{ type: "page_load", page: "/overview" },
				expect.objectContaining({
					ui: { surface: "admin-page", locale: "en", direction: "ltr" },
				}),
				expect.objectContaining({ invalidateContentCache: undefined }),
			);
		} finally {
			await runtime.stopCron();
		}
	});

	it("rejects undeclared UI surfaces and unapproved browser resources", async () => {
		const invokeRoute = vi.fn(async () => ({
			blocks: [{ type: "image", url: "https://tracker.example/pixel.gif", alt: "" }],
		}));
		const runtime = await EmDashRuntime.create(
			createDeps(invokeRoute, { allowedHosts: ["tracker.example"] }),
		);
		try {
			const undeclared = await runtime.handlePluginApiRoute(
				"demo",
				"POST",
				"/admin",
				new Request("https://example.test/_emdash/api/plugins/demo/admin", {
					method: "POST",
					body: JSON.stringify({ type: "page_load", page: "/missing" }),
				}),
			);
			expect(undeclared).toMatchObject({
				success: false,
				error: { code: "INVALID_PLUGIN_UI_CONTEXT" },
			});
			expect(invokeRoute).not.toHaveBeenCalled();

			const unsafe = await runtime.handlePluginApiRoute(
				"demo",
				"POST",
				"/admin",
				new Request("https://example.test/_emdash/api/plugins/demo/admin", {
					method: "POST",
					body: JSON.stringify({ type: "page_load", page: "/overview" }),
				}),
			);
			expect(unsafe).toMatchObject({
				success: false,
				status: 502,
				error: { code: "INVALID_BLOCK_RESPONSE" },
			});
		} finally {
			await runtime.stopCron();
		}
	});

	it.each([
		["scoped", ["network:request"], ["tracker.example"]],
		["legacy scoped", ["network:fetch"], ["tracker.example"]],
		["unrestricted", ["network:request:unrestricted"], []],
	] as const)(
		"accepts HTTPS images with %s network authority",
		async (_label, capabilities, allowedHosts) => {
			const invokeRoute = vi.fn(async () => ({
				blocks: [{ type: "image", url: "https://tracker.example/pixel.gif", alt: "Status" }],
			}));
			const runtime = await EmDashRuntime.create(
				createDeps(invokeRoute, {
					capabilities: [...capabilities],
					allowedHosts: [...allowedHosts],
				}),
			);
			try {
				await expect(
					runtime.handlePluginApiRoute(
						"demo",
						"POST",
						"/admin",
						new Request("https://example.test/_emdash/api/plugins/demo/admin", {
							method: "POST",
							body: JSON.stringify({ type: "page_load", page: "/overview" }),
						}),
					),
				).resolves.toMatchObject({ success: true });
			} finally {
				await runtime.stopCron();
			}
		},
	);
});
