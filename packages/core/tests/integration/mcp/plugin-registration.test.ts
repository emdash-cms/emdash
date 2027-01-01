import { randomUUID } from "node:crypto";

import { Role } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import { SqliteDialect } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { WorkerdSandboxRunner } from "../../../../workerd/src/sandbox/runner.js";
import { GET as getPlugin } from "../../../src/astro/routes/api/admin/plugins/[id]/index.js";
import { GET as listPlugins } from "../../../src/astro/routes/api/admin/plugins/index.js";
import { EmDashRuntime, type SandboxedPluginEntry } from "../../../src/emdash-runtime.js";
import { adaptSandboxEntry } from "../../../src/plugins/adapt-sandbox-entry.js";
import { PluginStateRepository } from "../../../src/plugins/state.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import { countQueries } from "../../utils/room-notifier.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

it.each([
	{ declared: false, granted: false },
	{ declared: true, granted: false },
	{ declared: false, granted: true },
	{ declared: true, granted: true },
])(
	"reads plugin state once on warm discovery (tools declared: $declared, stored grant: $granted)",
	async ({ declared, granted }) => {
		const db = await setupTestDatabase();
		try {
			const entry = pluginEntry();
			const plugin = builtPlugin(entry);
			const original = createTestRuntime(db, { plugins: [plugin] });
			const tools = await original.getPluginMcpTools();
			expect(tools).toHaveLength(2);
			await new PluginStateRepository(db).upsert(entry.id, entry.version, "active", {
				mcpToolsEnabled: granted,
				mcpToolsConsent: granted ? original.serializePluginMcpConsent(tools, entry.id) : null,
			});

			const tracked = countQueries(db);
			const runtime = createTestRuntime(tracked.db, {
				plugins: [declared ? plugin : builtPlugin({ ...entry, mcp: undefined })],
			});
			const expected = declared && granted ? ["broken", "listEvents"] : [];
			const list = async () => (await runtime.getEnabledPluginMcpTools()).map((tool) => tool.name);
			expect(await list()).toEqual(expected);
			const cold = tracked.count();
			expect(await list()).toEqual(expected);
			expect(tracked.count() - cold).toBe(1);
			expect(cold).toBeLessThanOrEqual(2);
		} finally {
			await teardownTestDatabase(db);
		}
	},
);

it("rechecks consent if a grant is revoked during plugin refresh", async () => {
	const db = await setupTestDatabase();
	try {
		const entry = pluginEntry();
		const repo = new PluginStateRepository(db);
		let revoke = true;
		const tracked = db.withPlugin({
			transformQuery: ({ node }) => node,
			transformResult: async ({ result }) => {
				if (revoke) {
					revoke = false;
					await repo.upsert(entry.id, entry.version, "active", { mcpToolsConsent: null });
				}
				return result;
			},
		});
		const runtime = createTestRuntime(tracked, { plugins: [builtPlugin(entry)] });
		const tools = await runtime.getPluginMcpTools();
		expect(tools).toHaveLength(2);
		await repo.upsert(entry.id, entry.version, "active", {
			mcpToolsEnabled: true,
			mcpToolsConsent: runtime.serializePluginMcpConsent(tools, entry.id),
		});
		expect(await runtime.getEnabledPluginMcpTools()).toEqual([]);
		expect(revoke).toBe(false);
	} finally {
		await teardownTestDatabase(db);
	}
});

function pluginEntry(): SandboxedPluginEntry {
	return {
		id: "@acme/calendar",
		version: "1.0.0",
		options: {},
		code: "export default { routes: { events: async () => ({}) } };",
		capabilities: ["content:read"],
		hooks: [],
		allowedHosts: [],
		storage: {},
		routes: [{ name: "events", permission: "content:read", methods: ["POST"] }],
		mcp: {
			tools: ["broken", "listEvents"].map((name) => ({
				name,
				description: "List calendar events.",
				route: "events",
				permission: "content:read",
				destructive: false,
				inputSchema: {
					type: "object",
					properties: { title: { type: "string" } },
					required: ["title"],
				},
			})),
		},
	};
}

function builtPlugin(entry: SandboxedPluginEntry) {
	return adaptSandboxEntry(
		{
			routes: {
				events: {
					permission: "content:read",
					methods: ["POST"],
					handler: async () => ({}),
				},
			},
		},
		{ ...entry, entrypoint: "@acme/calendar", format: "standard" },
	);
}

describe.each(["sandboxed", "built"] as const)("%s plugin MCP registration", (format) => {
	let activeRuntime: EmDashRuntime | undefined;

	afterEach(async () => {
		vi.restoreAllMocks();
		await activeRuntime?.shutdown();
		await activeRuntime?.db.destroy();
	});

	async function runtimeFor(entry: SandboxedPluginEntry) {
		const plugin = builtPlugin(entry);
		activeRuntime = await EmDashRuntime.create({
			config: { database: { entrypoint: randomUUID(), config: {}, type: "sqlite" } },
			plugins: format === "built" ? [plugin] : [],
			createDialect: () => new SqliteDialect({ database: new Database(":memory:") }),
			createStorage: null,
			sandboxEnabled: format === "sandboxed",
			sandboxedPluginEntries: format === "sandboxed" ? [entry] : [],
			createSandboxRunner: (options) => new WorkerdSandboxRunner(options),
		});
		return activeRuntime;
	}

	it("honors consent changes on the next MCP request", async () => {
		const entry = pluginEntry();
		const runtime = await runtimeFor(entry);
		const repo = new PluginStateRepository(runtime.db);
		const tools = await runtime.getPluginMcpTools();
		const consent = runtime.serializePluginMcpConsent(tools, entry.id);

		expect(await runtime.getEnabledPluginMcpTools()).toEqual([]);
		await repo.upsert(entry.id, entry.version, "active", {
			mcpToolsEnabled: true,
			mcpToolsConsent: consent,
		});
		expect((await runtime.getEnabledPluginMcpTools()).map((tool) => tool.name)).toEqual([
			"broken",
			"listEvents",
		]);
		await repo.upsert(entry.id, entry.version, "active", { mcpToolsConsent: null });
		expect(await runtime.getEnabledPluginMcpTools()).toEqual([]);
	});

	it.each(["inputSchema", "outputSchema"] as const)(
		"keeps other tools available after an unreadable %s",
		async (schemaKind) => {
			const entry = pluginEntry();
			entry.mcp!.tools[0]![schemaKind] = {
				type: "object",
				properties: { title: { $ref: "#/$defs/missing" } },
			};
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const runtime = await runtimeFor(entry);
			expect(warn).not.toHaveBeenCalled();

			const tools = await runtime.getPluginMcpTools();
			expect(tools.map((tool) => tool.name)).toEqual(["broken", "listEvents"]);
			expect(tools[1]!.inputSchema.safeParse({ title: 42 }).success).toBe(false);
			expect(tools[1]!.inputSchema.safeParse({ title: "Launch" }).success).toBe(true);
			if (schemaKind === "inputSchema") {
				expect(tools[0]!.inputSchema.parse({ unexpected: true })).toEqual({ unexpected: true });
			} else {
				expect(tools[0]!.outputSchema).toBeUndefined();
			}
			expect(warn).toHaveBeenCalled();
		},
	);

	it("includes the generated MCP name in both admin plugin responses", async () => {
		const runtime = await runtimeFor(pluginEntry());
		const context = {
			locals: { emdash: runtime, user: { id: "admin", role: Role.ADMIN } },
			params: { id: "@acme/calendar" },
			request: new Request("https://example.test/_emdash/api/admin/plugins"),
		} as unknown as APIContext;
		const expected = expect.objectContaining({
			id: "@acme/calendar",
			mcpTools: expect.arrayContaining([
				expect.objectContaining({ name: "listEvents", mcpName: "acme__calendar__listEvents" }),
			]),
		});
		const list = await listPlugins(context);
		expect(list.status).toBe(200);
		expect(await list.json()).toMatchObject({
			data: { items: expect.arrayContaining([expected]) },
		});
		const single = await getPlugin(context);
		expect(single.status).toBe(200);
		expect(await single.json()).toMatchObject({ data: { item: expected } });
	});
});
