import { Role } from "@emdash-cms/auth";
import { sql } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { handleApprovalDecide } from "../../../src/api/handlers/transfer.js";
import type { PluginMcpRegistration } from "../../../src/mcp/server.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import { applySeed } from "../../../src/seed/apply.js";
import { defaultSeed } from "../../../src/seed/default.js";
import { TransferApprovalRepository } from "../../../src/transfer/ops/approvals.js";
import { TransferOperationRepository } from "../../../src/transfer/ops/operations.js";
import { connectMcpHarness, type McpHarness } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";
import { createMemoryStorage, type MemoryStorage } from "../../utils/transfer/memory-storage.js";
import { plannedGoldenImport } from "../../utils/transfer/planned-import.js";

const ADMIN_ID = "admin-1";
const OTHER_ADMIN = { id: "admin-2", role: Role.ADMIN };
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
	let storage: MemoryStorage;
	let harness: McpHarness;
	let dispatched: ReturnType<typeof vi.fn>;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		await applySeed(ctx.db, defaultSeed, { includeContent: false, onConflict: "skip" });
		storage = createMemoryStorage();
		harness = await connectMcpHarness({
			db: ctx.db,
			userId: ADMIN_ID,
			userRole: Role.ADMIN,
			tokenScopes: ["admin", "mcp:tools:forms"],
			tokenId: "tok-admin",
			runtimeOptions: { storage },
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

	async function unfreeze(): Promise<void> {
		await ctx.db.deleteFrom("options").where("name", "=", READ_ONLY_OPTION).execute();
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

	it("refuses site_import_start without using up its approval", async () => {
		const tokenHarness = await connectMcpHarness({
			db: ctx.db,
			userId: ADMIN_ID,
			userRole: Role.ADMIN,
			tokenScopes: ["transfer:analyze"],
			tokenId: "tok-agent",
			runtimeOptions: { storage },
		});
		try {
			const planned = await plannedGoldenImport(ctx.db, storage, ADMIN_ID);
			const args = {
				operationId: planned.id,
				packageDigest: planned.packageDigest,
				planDigest: planned.planDigest,
			};
			const start = async (extra: Record<string, unknown> = {}) =>
				(await tokenHarness.client.callTool({
					name: "site_import_start",
					arguments: { ...args, ...extra },
				})) as ToolResult;
			const requested = await start();
			const approvalId = String(requested._meta?.details?.approvalId);
			const decided = await handleApprovalDecide(ctx.db, {
				approvalId,
				decision: "approve",
				user: OTHER_ADMIN,
			});
			expect(decided.success).toBe(true);
			await freeze();

			const refused = await start({ approvalId });

			expect(refused._meta).toEqual({
				code: "SITE_READ_ONLY",
				details: { message: FROZEN.message, enabledAt: FROZEN.enabledAt },
			});
			const approvals = new TransferApprovalRepository(ctx.db);
			expect((await approvals.get(approvalId))?.status).toBe("approved");

			await unfreeze();
			expect((await start({ approvalId })).isError).toBeFalsy();
			expect((await approvals.get(approvalId))?.status).toBe("consumed");
		} finally {
			await tokenHarness.cleanup();
		}
	});

	it("refuses site_import_resume and resumes after the mode is turned off", async () => {
		const planned = await plannedGoldenImport(ctx.db, storage, ADMIN_ID);
		const started = await call("site_import_start", {
			operationId: planned.id,
			packageDigest: planned.packageDigest,
			planDigest: planned.planDigest,
		});
		expect(started.isError).toBeFalsy();
		const operations = new TransferOperationRepository(ctx.db);
		const before = await operations.require(planned.id);
		await freeze();

		const refused = await call("site_import_resume", { operationId: planned.id });

		expect(refused._meta?.code).toBe("SITE_READ_ONLY");
		const after = await operations.require(planned.id);
		expect(after).toMatchObject({ state: before.state, stage: before.stage, errorCode: null });

		await unfreeze();
		let state = after.state;
		for (let step = 0; step < 2000 && state !== "complete"; step++) {
			const result = await call("site_import_resume", { operationId: planned.id });
			expect(result.isError).toBeFalsy();
			state = (await operations.require(planned.id)).state;
		}
		expect(state).toBe("complete");
	});
});
