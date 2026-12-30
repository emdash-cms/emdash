import { Role } from "@emdash-cms/auth";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";

import { handlePluginGet, handlePluginList } from "../../../src/api/handlers/plugins.js";
import { GET as getPlugin } from "../../../src/astro/routes/api/admin/plugins/[id]/index.js";
import { PUT as putMcp } from "../../../src/astro/routes/api/admin/plugins/[id]/mcp.js";
import { GET as listPlugins } from "../../../src/astro/routes/api/admin/plugins/index.js";
import type { SandboxedPluginEntry } from "../../../src/emdash-runtime.js";
import { PluginStateRepository } from "../../../src/plugins/state.js";
import type { ResolvedPlugin } from "../../../src/plugins/types.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import { describeEachDialect, setupForDialect, teardownForDialect } from "../../utils/test-db.js";

function makePlugin(): ResolvedPlugin {
	return {
		id: "consent-plugin",
		displayName: "Consent plugin",
		version: "1.0.0",
		capabilities: [],
		allowedHosts: [],
		storage: {},
		hooks: {},
		admin: {},
		routes: {
			call: {
				request: { method: "POST", body: "json" },
				permission: "content:read",
				handler: async () => ({ ok: true }),
			},
		},
		mcp: {
			tools: {
				call: {
					description: "Call the plugin",
					route: "call",
					input: z.object({ value: z.string() }),
				},
			},
		},
	};
}

type Context = Parameters<typeof listPlugins>[0];

type PluginInfo = {
	mcpToolsEnabled: boolean;
	mcpToolsConsentRequired?: boolean;
};

describeEachDialect("plugin MCP consent", (dialect) => {
	let ctx: Awaited<ReturnType<typeof setupForDialect>>;
	let runtime: ReturnType<typeof createTestRuntime>;
	let plugin: ResolvedPlugin;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		plugin = makePlugin();
		runtime = createTestRuntime(ctx.db, { plugins: [plugin] });
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	function context(method?: "PUT", body?: string) {
		return {
			params: { id: plugin.id },
			request: new Request(
				`http://localhost/_emdash/api/admin/plugins/${plugin.id}/mcp`,
				method === "PUT"
					? { method, headers: { "Content-Type": "application/json" }, body }
					: undefined,
			),
			locals: { emdash: runtime, user: { id: "admin", role: Role.ADMIN } },
		} as unknown as Context;
	}

	async function listInfo(): Promise<PluginInfo> {
		const response = await listPlugins(context());
		const body = (await response.json()) as { data: { items: Array<PluginInfo & { id: string }> } };
		return body.data.items.find((item) => item.id === plugin.id)!;
	}

	async function getInfo(): Promise<PluginInfo> {
		const response = await getPlugin(context());
		const body = (await response.json()) as { data: { item: PluginInfo } };
		return body.data.item;
	}

	it.each([
		{
			name: "description",
			change: (target: ResolvedPlugin) => (target.mcp!.tools.call.description = "Changed"),
		},
		{
			name: "input schema",
			change: (target: ResolvedPlugin) =>
				(target.mcp!.tools.call.input = z.object({ other: z.number() })),
		},
		{
			name: "permission",
			change: (target: ResolvedPlugin) => (target.routes.call.permission = "content:edit_any"),
		},
		{
			name: "destructive flag",
			change: (target: ResolvedPlugin) => (target.mcp!.tools.call.destructive = true),
		},
		{
			name: "output schema",
			change: (target: ResolvedPlugin) =>
				(target.mcp!.tools.call.output = z.object({ result: z.boolean() })),
		},
	])("reports a changed $name as needing approval and re-enables it", async ({ change }) => {
		const enable = await putMcp(context("PUT", JSON.stringify({ enabled: true })));
		expect(enable.status).toBe(200);
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(1);

		change(plugin);
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(0);
		expect(await listInfo()).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: true,
		});
		expect(await getInfo()).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: true,
		});

		const reapprove = await putMcp(context("PUT", JSON.stringify({ enabled: true })));
		expect(reapprove.status).toBe(200);
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(1);
		expect(await listInfo()).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: false,
		});
		expect(await getInfo()).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: false,
		});
	});

	it("keeps declined tools disabled after a changed tool is restored", async () => {
		const originalDescription = plugin.mcp!.tools.call.description;
		const enable = await putMcp(context("PUT", JSON.stringify({ enabled: true })));
		expect(enable.status).toBe(200);
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(1);

		plugin.mcp!.tools.call.description = "Changed";
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(0);
		expect(await listInfo()).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: true,
		});
		expect(await getInfo()).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: true,
		});

		const decline = await putMcp(context("PUT", JSON.stringify({ enabled: false })));
		expect(decline.status).toBe(200);
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(0);
		expect(await listInfo()).toMatchObject({
			mcpToolsEnabled: false,
			mcpToolsConsentRequired: false,
		});
		expect(await getInfo()).toMatchObject({
			mcpToolsEnabled: false,
			mcpToolsConsentRequired: false,
		});

		plugin.mcp!.tools.call.description = originalDescription;
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(0);
		expect(await new PluginStateRepository(ctx.db).get(plugin.id)).toMatchObject({
			mcpToolsEnabled: false,
			mcpToolsConsent: null,
		});
	});

	it("does not require consent when disabled, including with no state", async () => {
		expect(await listInfo()).toMatchObject({
			mcpToolsEnabled: false,
			mcpToolsConsentRequired: false,
		});
		expect(await getInfo()).toMatchObject({
			mcpToolsEnabled: false,
			mcpToolsConsentRequired: false,
		});

		await putMcp(context("PUT", JSON.stringify({ enabled: true })));
		const disable = await putMcp(context("PUT", JSON.stringify({ enabled: false })));
		expect(disable.status).toBe(200);
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(0);
		expect(await listInfo()).toMatchObject({
			mcpToolsEnabled: false,
			mcpToolsConsentRequired: false,
		});
	});

	it("requires approval for legacy enabled state without consent", async () => {
		const states = new PluginStateRepository(ctx.db);
		await states.upsert(plugin.id, plugin.version, "active", {
			mcpToolsEnabled: true,
			mcpToolsConsent: null,
		});

		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(0);
		expect(await listInfo()).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: true,
		});
		expect(await getInfo()).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: true,
		});
	});

	it("checks consent for sandboxed and state-only handler entries", async () => {
		const sandboxed: SandboxedPluginEntry = {
			id: "sandboxed-plugin",
			version: "1.0.0",
			options: {},
			code: "",
			capabilities: [],
			allowedHosts: [],
			storage: {},
		};
		const states = new PluginStateRepository(ctx.db);
		await states.upsert(sandboxed.id, sandboxed.version, "active", {
			mcpToolsEnabled: true,
			mcpToolsConsent: "old",
		});
		await states.upsert("marketplace-plugin", "2.0.0", "active", {
			source: "marketplace",
			mcpToolsEnabled: true,
			mcpToolsConsent: "old",
		});
		const consent = () => "current";

		const listed = await handlePluginList(ctx.db, [], [sandboxed], undefined, undefined, consent);
		expect(listed.success).toBe(true);
		if (listed.success) {
			expect(listed.data.items.find((item) => item.id === sandboxed.id)).toMatchObject({
				mcpToolsEnabled: true,
				mcpToolsConsentRequired: true,
			});
			expect(listed.data.items.find((item) => item.id === "marketplace-plugin")).toMatchObject({
				mcpToolsEnabled: true,
				mcpToolsConsentRequired: true,
			});
		}

		const sandboxedGet = await handlePluginGet(
			ctx.db,
			[],
			[sandboxed],
			sandboxed.id,
			undefined,
			undefined,
			consent,
		);
		expect(sandboxedGet.success && sandboxedGet.data.item).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: true,
		});
		const stateOnlyGet = await handlePluginGet(
			ctx.db,
			[],
			[],
			"marketplace-plugin",
			undefined,
			undefined,
			consent,
		);
		expect(stateOnlyGet.success && stateOnlyGet.data.item).toMatchObject({
			mcpToolsEnabled: true,
			mcpToolsConsentRequired: true,
		});
	});
});
