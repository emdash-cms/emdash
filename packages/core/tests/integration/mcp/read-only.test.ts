import { Role } from "@emdash-cms/auth";
import { sql } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import type { PluginMcpRegistration } from "../../../src/mcp/server.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import { applySeed } from "../../../src/seed/apply.js";
import { defaultSeed } from "../../../src/seed/default.js";
import { TransferOperationRepository } from "../../../src/transfer/ops/operations.js";
import { connectMcpHarness, type McpHarness } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const ADMIN_ID = "admin-1";
const FROZEN = {
	message: "Moving to a new account",
	enabledAt: "2026-12-17T10:00:00.000Z",
	enabledBy: ADMIN_ID,
};

interface ToolResult {
	isError?: boolean;
	content?: Array<{ type: string; text?: string }>;
	_meta?: { code?: string; details?: Record<string, unknown> };
}

const PLUGIN_TOOL: PluginMcpRegistration = {
	pluginId: "forms",
	name: "list",
	description: "List forms",
	route: "list",
	permission: "content:read",
	destructive: false,
	inputSchema: z.object({}),
};

describeEachDialect("MCP tools while the site is read-only", (dialect) => {
	let ctx: DialectTestContext;
	let harness: McpHarness;
	let dispatched: ReturnType<typeof vi.fn>;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		await applySeed(ctx.db, defaultSeed, { includeContent: false, onConflict: "skip" });
		harness = await connectMcpHarness({
			db: ctx.db,
			userId: ADMIN_ID,
			userRole: Role.ADMIN,
			tokenScopes: ["admin", "mcp:tools:forms"],
			tokenId: "tok-admin",
			pluginTools: [PLUGIN_TOOL],
		});
		dispatched = vi.fn(async () => ({ success: true as const, data: { forms: [] } }));
		harness.handlers.handlePluginMcpTool = dispatched;
	});

	afterEach(async () => {
		await harness.cleanup();
		await teardownForDialect(ctx);
	});

	async function freeze(): Promise<void> {
		await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, ${JSON.stringify(FROZEN)})`.execute(
			ctx.db,
		);
	}

	async function call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
		return (await harness.client.callTool({ name, arguments: args })) as ToolResult;
	}

	async function runningExport(): Promise<string> {
		const { operation } = await new TransferOperationRepository(ctx.db).create({
			kind: "export",
			createdBy: ADMIN_ID,
		});
		await ctx.db
			.updateTable("_emdash_transfer_operations")
			.set({ state: "running" })
			.where("id", "=", operation.id)
			.execute();
		return operation.id;
	}

	it("refuses a core write tool with the administrator's message", async () => {
		await freeze();

		const refused = await call("content_create", {
			collection: "posts",
			data: { title: "During the freeze" },
		});

		expect(refused.isError).toBe(true);
		expect(refused._meta).toEqual({
			code: "SITE_READ_ONLY",
			details: { message: FROZEN.message, enabledAt: FROZEN.enabledAt },
		});
		expect(refused.content?.[0]?.text).toBe("[SITE_READ_ONLY] This site is read-only");
		const rows = await ctx.db.selectFrom("ec_posts").select("id").execute();
		expect(rows).toEqual([]);
	});

	it("runs core read tools, site transfer tools and plugin tools", async () => {
		await freeze();

		expect((await call("content_list", { collection: "posts" })).isError).toBeFalsy();
		expect((await call("site_transfer_capabilities")).isError).toBeFalsy();
		expect((await call("forms__list")).isError).toBeFalsy();
		expect(dispatched).toHaveBeenCalledTimes(1);
	});

	it("records no write for a running export while frozen", async () => {
		const exportId = await runningExport();
		await freeze();

		expect((await call("forms__list")).isError).toBeFalsy();

		expect(dispatched).toHaveBeenCalledTimes(1);
		const operation = await new TransferOperationRepository(ctx.db).require(exportId);
		expect(operation.writeEpoch).toBe(0);
	});
});
