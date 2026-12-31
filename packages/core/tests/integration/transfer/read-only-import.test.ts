import { Role } from "@emdash-cms/auth";
import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
	handleApprovalDecide,
	handleImportAdvance,
	handleImportExecute,
	requestTransferApproval,
} from "../../../src/api/handlers/transfer.js";
import { AuditRepository } from "../../../src/database/repositories/audit.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import { applySeed } from "../../../src/seed/apply.js";
import { defaultSeed } from "../../../src/seed/default.js";
import { TransferApprovalRepository } from "../../../src/transfer/ops/approvals.js";
import { TransferStepBudget } from "../../../src/transfer/ops/budget.js";
import { TransferOperationRepository } from "../../../src/transfer/ops/operations.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";
import { createMemoryStorage, type MemoryStorage } from "../../utils/transfer/memory-storage.js";
import { plannedGoldenImport } from "../../utils/transfer/planned-import.js";

const ADMIN = { id: "admin-1", role: Role.ADMIN };
const OTHER_ADMIN = { id: "admin-2", role: Role.ADMIN };
const FROZEN = {
	message: "Moving to a new account",
	enabledAt: "2026-12-17T10:00:00.000Z",
	enabledBy: ADMIN.id,
};
const READ_ONLY_ERROR = {
	code: "SITE_READ_ONLY",
	message: "This site is read-only",
	details: { message: FROZEN.message, enabledAt: FROZEN.enabledAt },
};

describeEachDialect("site transfer imports while the site is read-only", (dialect) => {
	let ctx: DialectTestContext;
	let storage: MemoryStorage;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		await applySeed(ctx.db, defaultSeed, { includeContent: false, onConflict: "skip" });
		storage = createMemoryStorage();
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	function unwrap<T>(result: { success: true; data: T } | { success: false; error: unknown }): T {
		if (!result.success) throw new Error(JSON.stringify(result.error));
		return result.data;
	}

	async function freeze(): Promise<void> {
		await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, ${JSON.stringify(FROZEN)})`.execute(
			ctx.db,
		);
	}

	async function unfreeze(): Promise<void> {
		await ctx.db.deleteFrom("options").where("name", "=", READ_ONLY_OPTION).execute();
	}

	async function auditActions(): Promise<string[]> {
		const { items } = await new AuditRepository(ctx.db).findMany({ limit: 100 });
		return items.map((item) => item.action);
	}

	it("refuses to execute an import without using up its approval or auditing it", async () => {
		const planned = await plannedGoldenImport(ctx.db, storage, ADMIN.id);
		const pending = await requestTransferApproval(ctx.db, {
			userId: ADMIN.id,
			action: "import",
			operationId: planned.id,
			packageDigest: planned.packageDigest,
			planDigest: planned.planDigest,
			requestedByTokenId: "token-1",
		});
		const approvalId = String(pending.error.details?.approvalId);
		unwrap(
			await handleApprovalDecide(ctx.db, { approvalId, decision: "approve", user: OTHER_ADMIN }),
		);
		const execute = () =>
			handleImportExecute(ctx.db, storage, {
				operationId: planned.id,
				userId: ADMIN.id,
				packageDigest: planned.packageDigest,
				planDigest: planned.planDigest,
				approval: { id: approvalId, tokenId: "token-1" },
			});
		await freeze();

		expect(await execute()).toEqual({ success: false, error: READ_ONLY_ERROR });

		const approval = await new TransferApprovalRepository(ctx.db).get(approvalId);
		expect(approval?.status).toBe("approved");
		expect(await auditActions()).not.toContain("transfer_import_execute");
		const operation = await new TransferOperationRepository(ctx.db).require(planned.id);
		expect(operation.state).toBe("planned");

		await unfreeze();
		expect((await execute()).success).toBe(true);
		expect((await new TransferApprovalRepository(ctx.db).get(approvalId))?.status).toBe("consumed");
	});

	it("stops an import partway and resumes it after the mode is turned off", async () => {
		const planned = await plannedGoldenImport(ctx.db, storage, ADMIN.id);
		unwrap(
			await handleImportExecute(ctx.db, storage, {
				operationId: planned.id,
				userId: ADMIN.id,
				packageDigest: planned.packageDigest,
				planDigest: planned.planDigest,
			}),
		);
		const advance = () =>
			handleImportAdvance(ctx.db, storage, {
				operationId: planned.id,
				userId: ADMIN.id,
				budget: new TransferStepBudget({ durationMs: 0 }),
			});
		for (let step = 0; step < 3; step++) unwrap(await advance());
		const before = await new TransferOperationRepository(ctx.db).require(planned.id);
		expect(before.state).toBe("running");
		await freeze();

		expect(await advance()).toEqual({ success: false, error: READ_ONLY_ERROR });

		const after = await new TransferOperationRepository(ctx.db).require(planned.id);
		expect(after).toMatchObject({ state: "running", stage: before.stage, errorCode: null });

		await unfreeze();
		let state = after.state;
		for (let step = 0; step < 2000 && state !== "complete"; step++) {
			const result = unwrap(
				await handleImportAdvance(ctx.db, storage, { operationId: planned.id, userId: ADMIN.id }),
			);
			state = result.operation.state;
			if (result.nextRequestInMs === null) break;
		}
		expect(state).toBe("complete");
	});
});
