import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import {
	assertSiteWriteAllowed,
	checkSiteWriteFence,
	readSiteWriteFence,
	SiteWriteBlockedError,
} from "../../../src/transfer/fence.js";
import { TransferOperationRepository } from "../../../src/transfer/ops/operations.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const FROZEN = {
	message: "Backing up before the migration",
	enabledAt: "2026-12-17T10:00:00.000Z",
	enabledBy: "user_admin",
	settleXid: null,
};

describeEachDialect("site write fence: read-only mode", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownForDialect(ctx);
	});

	async function freeze(value: string = JSON.stringify(FROZEN)): Promise<void> {
		await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, ${value})`.execute(
			ctx.db,
		);
	}

	async function startImport(): Promise<string> {
		const repo = new TransferOperationRepository(ctx.db);
		const { operation } = await repo.create({ kind: "import", createdBy: "u1" });
		await ctx.db
			.updateTable("_emdash_transfer_operations")
			.set({ state: "running", mutation_started_at: "2026-01-01T00:00:00.000Z" })
			.where("id", "=", operation.id)
			.execute();
		return operation.id;
	}

	async function activateMediaUsage(): Promise<void> {
		await ctx.db
			.updateTable("_emdash_media_usage_activation")
			.set({ state: "activating" })
			.where("task_key", "=", "incremental_capture")
			.execute();
	}

	it("reports read-only mode with a generic message and the details apart", async () => {
		await freeze();

		const status = await readSiteWriteFence(ctx.db);

		expect(status.error).toEqual({
			code: "SITE_READ_ONLY",
			message: "This site is read-only",
			status: 503,
			readOnly: { message: FROZEN.message, enabledAt: FROZEN.enabledAt },
		});
		expect(status.readOnly).toEqual(FROZEN);
		const blocked = await assertSiteWriteAllowed(ctx.db).catch((error: unknown) => error);
		expect(blocked).toBeInstanceOf(SiteWriteBlockedError);
		expect(blocked).toMatchObject({ code: "SITE_READ_ONLY", message: "This site is read-only" });
		const response = await checkSiteWriteFence(ctx.db);
		expect(response?.status).toBe(503);
		expect(await response?.json()).toEqual({
			success: false,
			error: {
				code: "SITE_READ_ONLY",
				message: "This site is read-only",
				details: { message: FROZEN.message, enabledAt: FROZEN.enabledAt },
			},
		});
	});

	it("reads read-only mode in the same single query", async () => {
		await freeze();
		let queries = 0;
		const counted = ctx.db.withPlugin({
			transformQuery(args) {
				queries++;
				return args.node;
			},
			async transformResult(args) {
				return args.result;
			},
		});

		expect((await readSiteWriteFence(counted)).error?.code).toBe("SITE_READ_ONLY");
		expect(queries).toBe(1);
	});

	it("allows writes once the row is gone", async () => {
		await freeze();
		await ctx.db.deleteFrom("options").where("name", "=", READ_ONLY_OPTION).execute();

		expect(await readSiteWriteFence(ctx.db)).toEqual({
			error: null,
			exportRunning: false,
			readOnly: null,
		});
	});

	it("treats a malformed row as read-only mode without details", async () => {
		for (const value of ["not json", "[1]", "null", JSON.stringify({ message: 7 })]) {
			await freeze(value);

			const status = await readSiteWriteFence(ctx.db);

			expect(status.error).toMatchObject({
				code: "SITE_READ_ONLY",
				message: "This site is read-only",
				readOnly: { message: null, enabledAt: null },
			});
			expect(status.readOnly).toEqual({
				message: null,
				enabledAt: null,
				enabledBy: null,
				settleXid: null,
			});
			await ctx.db.deleteFrom("options").where("name", "=", READ_ONLY_OPTION).execute();
		}
	});

	it("reports an import first, then read-only mode, then media usage activation", async () => {
		await activateMediaUsage();
		await freeze();
		const importId = await startImport();

		const status = await readSiteWriteFence(ctx.db);
		expect(status.error).toMatchObject({
			code: "TRANSFER_IMPORT_IN_PROGRESS",
			operationId: importId,
		});
		expect(status.error).not.toHaveProperty("readOnly");
		expect(status.readOnly).toEqual(FROZEN);

		await ctx.db.deleteFrom("_emdash_transfer_operations").execute();
		expect((await readSiteWriteFence(ctx.db)).error?.code).toBe("SITE_READ_ONLY");

		await ctx.db.deleteFrom("options").where("name", "=", READ_ONLY_OPTION).execute();
		const media = await readSiteWriteFence(ctx.db);
		expect(media.error?.code).toBe("MEDIA_USAGE_ACTIVATION_IN_PROGRESS");
		expect(media.error).not.toHaveProperty("readOnly");
	});

	it("applies read-only mode only when the scope asks for it", async () => {
		await freeze();

		const skipped = await readSiteWriteFence(ctx.db, { readOnly: false });
		expect(skipped.error).toBeNull();
		expect(skipped.readOnly).toEqual(FROZEN);
		expect(
			(await readSiteWriteFence(ctx.db, { transfer: false, mediaUsage: false })).error,
		).toMatchObject({ code: "SITE_READ_ONLY" });

		await activateMediaUsage();
		expect((await readSiteWriteFence(ctx.db, { readOnly: false })).error?.code).toBe(
			"MEDIA_USAGE_ACTIVATION_IN_PROGRESS",
		);
		await startImport();
		expect((await readSiteWriteFence(ctx.db, { transfer: false })).error?.code).toBe(
			"SITE_READ_ONLY",
		);
	});

	describe("before the transfer tables exist", () => {
		beforeEach(async () => {
			await sql`ALTER TABLE _emdash_transfer_operations RENAME TO renamed_transfer_operations`.execute(
				ctx.db,
			);
		});

		it("still reports read-only mode ahead of media usage activation", async () => {
			await activateMediaUsage();
			await freeze();

			const status = await readSiteWriteFence(ctx.db);
			expect(status).toEqual({
				error: {
					code: "SITE_READ_ONLY",
					message: "This site is read-only",
					status: 503,
					readOnly: { message: FROZEN.message, enabledAt: FROZEN.enabledAt },
				},
				exportRunning: false,
				readOnly: FROZEN,
			});

			const skipped = await readSiteWriteFence(ctx.db, { readOnly: false });
			expect(skipped.error?.code).toBe("MEDIA_USAGE_ACTIVATION_IN_PROGRESS");
			expect(skipped.readOnly).toEqual(FROZEN);
		});

		it("allows writes when nothing else applies", async () => {
			expect(await readSiteWriteFence(ctx.db)).toEqual({
				error: null,
				exportRunning: false,
				readOnly: null,
			});
		});
	});

	it("refuses writes when the fence cannot be read", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		await freeze();
		const failing = ctx.db.withPlugin({
			transformQuery() {
				throw new Error("connection reset");
			},
			async transformResult(args) {
				return args.result;
			},
		});

		expect(await readSiteWriteFence(failing)).toEqual({
			error: {
				code: "TRANSFER_FENCE_CHECK_FAILED",
				message: "Unable to verify whether site writes are allowed",
				status: 503,
			},
			exportRunning: false,
			readOnly: null,
		});
	});
});
