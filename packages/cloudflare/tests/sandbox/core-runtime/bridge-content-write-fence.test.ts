import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	WorkerEntrypoint: class {
		ctx: unknown;
		env: unknown;
		constructor(ctx: unknown, env: unknown) {
			this.ctx = ctx;
			this.env = env;
		}
	},
	// eslint-disable-next-line typescript/no-extraneous-class -- Cloudflare RPC base class stub
	RpcTarget: class {},
}));

import { ContentRepository } from "../../../../core/src/database/repositories/content.js";
import { createSandboxTestRuntime } from "../../../../core/tests/utils/sandbox-runtime.js";
import {
	setupTestDatabaseWithCollections,
	teardownTestDatabase,
} from "../../../../core/tests/utils/test-db.js";
import {
	PluginBridge,
	setContentActionsCallback,
	setContentCreateCallback,
} from "../../../src/sandbox/bridge.js";
import { PluginRuntimeBridge } from "../../../src/sandbox/runtime-bridge.js";
import { createD1Shim, kyselyExecutor } from "../../utils/d1-shim.js";

const RUNTIME_ID = "fence-runtime";

function normalizeSql(sql: string): string {
	return sql.replace(/\s+/g, " ").trim();
}

/** The site write fence's one combined read. */
const FENCE_QUERY = normalizeSql(`
	SELECT
		( SELECT state FROM _emdash_media_usage_activation WHERE task_key = 'incremental_capture' ) AS media_state,
		( SELECT id FROM _emdash_transfer_operations WHERE kind = 'import'
			AND ( state IN ('running', 'verifying') OR (state IN ('failed', 'cancelled') AND mutation_started_at IS NOT NULL) )
			LIMIT 1 ) AS import_id,
		( SELECT id FROM _emdash_transfer_operations WHERE kind = 'export' AND state = 'running' LIMIT 1 ) AS export_id
`);
const TABLE_PROBE = "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?";
const EXPORT_EPOCH_BUMP =
	'update "_emdash_transfer_operations" set "write_epoch" = write_epoch + 1 where "kind" = ? and "state" = ?';

type Executor = ReturnType<typeof kyselyExecutor>;

/** Records each statement the bridge sends to D1 in `log`. */
function recordingExecutor(executor: Executor, log: string[]): Executor {
	return {
		run: (sql, params) => {
			log.push(sql);
			return executor.run(sql, params);
		},
		atomically: executor.atomically,
	};
}

describe("PluginBridge content write fence", () => {
	let db: Kysely<any>;
	let executor: Executor;
	let runtime: ReturnType<typeof createSandboxTestRuntime>;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		executor = kyselyExecutor(db);
		runtime = createSandboxTestRuntime(db);
		setContentCreateCallback(RUNTIME_ID, runtime.contentCreate);
		setContentActionsCallback(RUNTIME_ID, runtime.contentActions);
	});

	afterEach(async () => {
		setContentCreateCallback(RUNTIME_ID, null);
		setContentActionsCallback(RUNTIME_ID, null);
		await teardownTestDatabase(db);
	});

	function makeBridge(
		i18nConfig?: { defaultLocale: string; locales: string[] } | null,
		d1 = createD1Shim(executor),
	) {
		return new PluginBridge(
			{
				props: {
					pluginId: "test-plugin",
					pluginVersion: "1.0.0",
					capabilities: ["content:read", "content:write"],
					allowedHosts: [],
					storageCollections: [],
					contentCreateRuntimeId: RUNTIME_ID,
					contentActionsRuntimeId: RUNTIME_ID,
					i18nConfig,
				},
			} as never,
			{ DB: d1 } as never,
		);
	}

	async function seedPost(locale = "en") {
		return new ContentRepository(db).create({
			type: "post",
			slug: `post-${locale}`,
			data: { title: "Seeded" },
			locale,
		});
	}

	async function setMediaUsageState(state: string) {
		await db
			.updateTable("_emdash_media_usage_activation")
			.set({ state })
			.where("task_key", "=", "incremental_capture")
			.execute();
	}

	async function insertTransfer(kind: "import" | "export", state: string) {
		await db
			.insertInto("_emdash_transfer_operations")
			.values({
				id: `01${kind.toUpperCase()}`,
				kind,
				state,
				staging_secret: "secret",
				created_by: "user-1",
			})
			.execute();
	}

	it("returns locale from content reads", async () => {
		const post = await seedPost("fr");

		const item = (await makeBridge().contentGet("post", post.id)) as { locale: string };

		expect(item.locale).toBe("fr");
	});

	it("rejects content mutations while media usage activation is incomplete", async () => {
		await setMediaUsageState("activating");
		const queries: string[] = [];

		await expect(
			makeBridge(undefined, createD1Shim(recordingExecutor(executor, queries))).contentCreate(
				"post",
				{ title: "Blocked" },
			),
		).rejects.toMatchObject({
			code: "MEDIA_USAGE_ACTIVATION_IN_PROGRESS",
			message: "Media usage activation is in progress",
			status: 503,
		});
		expect(queries).toHaveLength(1);
		expect(queries[0]).toContain("_emdash_media_usage_activation");
		expect(await db.selectFrom("ec_post").selectAll().execute()).toEqual([]);
	});

	it("rejects content mutations while a site import is in progress", async () => {
		await insertTransfer("import", "running");
		const queries: string[] = [];

		await expect(
			makeBridge(undefined, createD1Shim(recordingExecutor(executor, queries))).contentCreate(
				"post",
				{ title: "Blocked" },
			),
		).rejects.toMatchObject({
			code: "TRANSFER_IMPORT_IN_PROGRESS",
			status: 503,
		});
		expect(queries).toHaveLength(1);
		expect(queries[0]).toContain("_emdash_transfer_operations");
		expect(await db.selectFrom("ec_post").selectAll().execute()).toEqual([]);
	});

	it("records a content write for a running export after the write succeeds", async () => {
		const post = await seedPost();
		await insertTransfer("export", "running");
		const log: string[] = [];
		setContentActionsCallback(RUNTIME_ID, {
			...runtime.contentActions,
			delete: async (...args) => {
				log.push("write");
				return runtime.contentActions.delete!(...args);
			},
		});

		await expect(
			makeBridge(undefined, createD1Shim(recordingExecutor(executor, log))).contentDelete(
				"post",
				post.id,
			),
		).resolves.toBe(true);

		expect(log.map(normalizeSql)).toEqual([FENCE_QUERY, "write", EXPORT_EPOCH_BUMP]);
		const operation = await db
			.selectFrom("_emdash_transfer_operations")
			.select("write_epoch")
			.executeTakeFirstOrThrow();
		expect(operation.write_epoch).toBe(1);
	});

	it("keeps the media usage fence before the transfer tables are migrated", async () => {
		const post = await seedPost();
		await db.schema.dropTable("_emdash_transfer_operations").execute();
		await setMediaUsageState("activating");
		const queries: string[] = [];

		await expect(
			makeBridge(undefined, createD1Shim(recordingExecutor(executor, queries))).contentDelete(
				"post",
				post.id,
			),
		).rejects.toMatchObject({
			code: "MEDIA_USAGE_ACTIVATION_IN_PROGRESS",
		});
		expect(queries).toHaveLength(3);
		expect(queries[0]).toContain("_emdash_transfer_operations");
		expect(queries[1]).toContain("sqlite_master");
		expect(queries[2]).toContain("_emdash_media_usage_activation");
	});

	it("preserves content writes before the activation table is migrated", async () => {
		await db.schema.dropTable("_emdash_media_usage_activation").execute();
		const log: string[] = [];
		setContentCreateCallback(RUNTIME_ID, async (...args) => {
			log.push("write");
			return runtime.contentCreate(...args);
		});

		await expect(
			makeBridge(undefined, createD1Shim(recordingExecutor(executor, log))).contentCreate("post", {
				title: "Created",
			}),
		).resolves.toEqual(
			expect.objectContaining({
				type: "post",
				data: expect.objectContaining({ title: "Created" }),
			}),
		);
		expect(log.map(normalizeSql)).toEqual([FENCE_QUERY, TABLE_PROBE, "write"]);
	});

	it("fails closed without exposing unexpected database errors", async () => {
		const failing = createD1Shim({
			run: () => Promise.reject(new Error("private database failure")),
			atomically: executor.atomically,
		});
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(
				makeBridge(undefined, failing).contentCreate("post", { title: "Blocked" }),
			).rejects.toMatchObject({
				code: "TRANSFER_FENCE_CHECK_FAILED",
				message: "Unable to verify whether site writes are allowed",
				status: 503,
			});
		} finally {
			consoleError.mockRestore();
		}
		expect(await db.selectFrom("ec_post").selectAll().execute()).toEqual([]);
	});

	it("checks the site write fence before a non-string originHook", async () => {
		await insertTransfer("import", "running");
		await expect(
			makeBridge().contentCreate("post", { title: "Blocked" }, undefined, 1 as never),
		).rejects.toMatchObject({ code: "TRANSFER_IMPORT_IN_PROGRESS" });

		await db.deleteFrom("_emdash_transfer_operations").execute();
		await expect(
			makeBridge().contentCreate("post", { title: "Hooked" }, undefined, 1 as never),
		).rejects.toThrow(/^Parameter originHook must be a string when provided$/);
		expect(await db.selectFrom("ec_post").selectAll().execute()).toEqual([]);
	});

	describe("PluginRuntimeBridge without a beforeContentWrite option", () => {
		function makeRuntimeBridge() {
			return new PluginRuntimeBridge(
				"test-plugin",
				["content:read", "content:write"],
				"invocation-1",
				{ DB: createD1Shim(executor) } as never,
				{ contentCreate: runtime.contentCreate, contentActions: runtime.contentActions },
			);
		}

		it.each([
			{
				block: () => insertTransfer("import", "running"),
				code: "TRANSFER_IMPORT_IN_PROGRESS",
				message: "A site import is in progress or incomplete; writes are disabled",
			},
			{
				block: () => setMediaUsageState("activating"),
				code: "MEDIA_USAGE_ACTIVATION_IN_PROGRESS",
				message: "Media usage activation is in progress",
			},
		])(
			"applies the site write fence to create, update and delete: $code",
			async ({ block, code, message }) => {
				const post = await seedPost();
				await block();
				const bridge = makeRuntimeBridge();

				for (const write of [
					() => bridge.contentCreate("post", { title: "Blocked" }),
					() => bridge.contentUpdate("post", post.id, { title: "Blocked" }),
					() => bridge.contentDelete("post", post.id),
				]) {
					await expect(write()).rejects.toMatchObject({ code, message });
				}
				const rows = await db.selectFrom("ec_post").select(["id", "title", "deleted_at"]).execute();
				expect(rows).toEqual([{ id: post.id, title: "Seeded", deleted_at: null }]);
			},
		);
	});

	it.each([
		{
			name: "explicit locale",
			config: { defaultLocale: "en", locales: ["en", "zh-TW"] },
			options: { locale: "zh-tw" },
			expected: "zh-TW",
		},
		{
			name: "configured default",
			config: { defaultLocale: "ja", locales: ["ja"] },
			options: undefined,
			expected: "ja",
		},
		{
			name: "no-i18n fallback",
			config: null,
			options: undefined,
			expected: "en",
		},
	])("persists the $name", async ({ config, options, expected }) => {
		const created = (await makeBridge(config).contentCreate(
			"post",
			{ title: "Localized" },
			options,
		)) as { id: string; locale: string };

		expect(created).toMatchObject({ locale: expected });
		const row = await db
			.selectFrom("ec_post")
			.select(["locale", "translation_group"])
			.where("id", "=", created.id)
			.executeTakeFirstOrThrow();
		expect(row).toEqual({ locale: expected, translation_group: created.id });
	});

	it("rejects invalid locale options before querying D1", async () => {
		const d1 = createD1Shim(executor);
		const bridge = makeBridge({ defaultLocale: "en", locales: ["en", "fr"] }, d1);

		await expect(bridge.contentCreate("post", {}, { locale: "en_US" })).resolves.toEqual({
			__emdashContentCreateError: true,
			error: {
				code: "VALIDATION_ERROR",
				message: 'Invalid locale code: "en_US"',
			},
		});
		await expect(bridge.contentCreate("post", {}, { locale: "de" })).resolves.toEqual({
			__emdashContentCreateError: true,
			error: {
				code: "VALIDATION_ERROR",
				message: 'Locale "de" is not configured for this site',
			},
		});
		expect(d1.stats.requests).toBe(0);
	});
});
