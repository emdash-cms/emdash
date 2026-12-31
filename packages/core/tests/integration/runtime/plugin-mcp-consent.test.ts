import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { PluginStateRepository } from "../../../src/plugins/state.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const databases: Awaited<ReturnType<typeof setupTestDatabase>>[] = [];
const runtimes: ReturnType<typeof createTestRuntime>[] = [];

function plugin(id: string, count: number) {
	const tools = Object.fromEntries(
		Array.from({ length: count }, (_, index) => {
			const name = `tool-${index}`;
			return [
				name,
				{
					description: `${id} ${name}`,
					route: "run",
					input: z.object({ value: z.string() }),
				},
			];
		}),
	);
	return definePlugin({
		id,
		version: "1.0.0",
		capabilities: ["content:read"],
		routes: {
			run: {
				permission: "content:read",
				methods: ["POST"],
				handler: async () => ({}),
			},
		},
		mcp: { tools },
	});
}

async function setup(plugins: ReturnType<typeof plugin>[]) {
	const db = await setupTestDatabase();
	databases.push(db);
	const runtime = createTestRuntime(db, { plugins });
	runtimes.push(runtime);
	return { db, runtime, states: new PluginStateRepository(db) };
}

afterEach(async () => {
	for (const runtime of runtimes.splice(0)) await runtime.shutdown();
	for (const db of databases.splice(0)) await teardownTestDatabase(db);
	vi.restoreAllMocks();
});

describe("getEnabledPluginMcpTools", () => {
	it("serializes consent once per eligible plugin and returns all its tools", async () => {
		const first = plugin("many-tools", 60);
		const second = plugin("few-tools", 3);
		const { runtime, states } = await setup([first, second]);
		const tools = await runtime.getPluginMcpTools();
		await states.upsert(first.id, first.version, "active", {
			mcpToolsEnabled: true,
			mcpToolsConsent: runtime.serializePluginMcpConsent(tools, first.id),
		});
		await states.upsert(second.id, second.version, "active", {
			mcpToolsEnabled: true,
			mcpToolsConsent: runtime.serializePluginMcpConsent(tools, second.id),
		});

		const serialize = vi.spyOn(runtime, "serializePluginMcpConsent");
		const enabled = await runtime.getEnabledPluginMcpTools();

		expect(enabled).toHaveLength(63);
		expect(new Set(enabled.map((tool) => tool.pluginId))).toEqual(new Set([first.id, second.id]));
		expect(serialize).toHaveBeenCalledTimes(2);
		expect(serialize).toHaveBeenCalledWith(expect.any(Array), first.id);
		expect(serialize).toHaveBeenCalledWith(expect.any(Array), second.id);
	});

	it("rejects stale or missing consent and skips disabled plugins without serializing", async () => {
		const valid = plugin("valid", 2);
		const stale = plugin("stale", 2);
		const noConsent = plugin("no-consent", 2);
		const agentOff = plugin("agent-off", 2);
		const inactive = plugin("inactive", 2);
		const missing = plugin("missing", 2);
		const { runtime, states } = await setup([valid, stale, noConsent, agentOff, inactive, missing]);
		const tools = await runtime.getPluginMcpTools();
		const consent = (id: string) => runtime.serializePluginMcpConsent(tools, id);
		await states.upsert(valid.id, valid.version, "active", {
			mcpToolsEnabled: true,
			mcpToolsConsent: consent(valid.id),
		});
		await states.upsert(stale.id, stale.version, "active", {
			mcpToolsEnabled: true,
			mcpToolsConsent: "stale-consent",
		});
		await states.upsert(noConsent.id, noConsent.version, "active", {
			mcpToolsEnabled: true,
		});
		await states.upsert(agentOff.id, agentOff.version, "active");
		await states.upsert(inactive.id, inactive.version, "inactive", {
			mcpToolsEnabled: true,
			mcpToolsConsent: consent(inactive.id),
		});
		const serialize = vi.spyOn(runtime, "serializePluginMcpConsent");
		const enabled = await runtime.getEnabledPluginMcpTools();

		expect(enabled.map((tool) => tool.pluginId)).toEqual([valid.id, valid.id]);
		expect(serialize.mock.calls.map(([, id]) => id)).toEqual([valid.id, stale.id, noConsent.id]);
		expect(serialize).not.toHaveBeenCalledWith(expect.any(Array), agentOff.id);
		expect(serialize).not.toHaveBeenCalledWith(expect.any(Array), missing.id);
		expect(serialize).not.toHaveBeenCalledWith(expect.any(Array), inactive.id);
	});

	it("reads consent afresh for each invocation", async () => {
		const current = plugin("fresh", 2);
		const { runtime, states } = await setup([current]);
		const tools = await runtime.getPluginMcpTools();
		await states.upsert(current.id, current.version, "active", {
			mcpToolsEnabled: true,
			mcpToolsConsent: runtime.serializePluginMcpConsent(tools, current.id),
		});
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(2);

		current.mcp!.tools["tool-0"].input = z.object({ changed: z.number() });
		expect(await runtime.getEnabledPluginMcpTools()).toEqual([]);

		await states.upsert(current.id, current.version, "active", {
			mcpToolsConsent: runtime.serializePluginMcpConsent(
				await runtime.getPluginMcpTools(),
				current.id,
			),
		});
		expect(await runtime.getEnabledPluginMcpTools()).toHaveLength(2);

		await states.upsert(current.id, current.version, "active", {
			mcpToolsConsent: null,
		});
		expect(await runtime.getEnabledPluginMcpTools()).toEqual([]);
	});
});
