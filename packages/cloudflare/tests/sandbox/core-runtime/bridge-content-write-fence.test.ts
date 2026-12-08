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
import { createD1Shim, kyselyExecutor } from "../../utils/d1-shim.js";

const RUNTIME_ID = "fence-runtime";

describe("PluginBridge content write fence", () => {
	let db: Kysely<any>;
	let executor: ReturnType<typeof kyselyExecutor>;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		executor = kyselyExecutor(db);
		const { contentCreate, contentActions } = createSandboxTestRuntime(db);
		setContentCreateCallback(RUNTIME_ID, contentCreate);
		setContentActionsCallback(RUNTIME_ID, contentActions);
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

		await expect(makeBridge().contentCreate("post", { title: "Blocked" })).rejects.toMatchObject({
			code: "MEDIA_USAGE_ACTIVATION_IN_PROGRESS",
			message: "Media usage activation is in progress",
			status: 503,
		});
		expect(await db.selectFrom("ec_post").selectAll().execute()).toEqual([]);
	});

	it("rejects content mutations while a site import is in progress", async () => {
		await insertTransfer("import", "running");

		await expect(makeBridge().contentCreate("post", { title: "Blocked" })).rejects.toMatchObject({
			code: "TRANSFER_IMPORT_IN_PROGRESS",
			status: 503,
		});
		expect(await db.selectFrom("ec_post").selectAll().execute()).toEqual([]);
	});

	it("records a content write for a running export", async () => {
		const post = await seedPost();
		await insertTransfer("export", "running");

		await expect(makeBridge().contentDelete("post", post.id)).resolves.toBe(true);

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

		await expect(makeBridge().contentDelete("post", post.id)).rejects.toMatchObject({
			code: "MEDIA_USAGE_ACTIVATION_IN_PROGRESS",
		});
	});

	it("preserves content writes before the activation table is migrated", async () => {
		await db.schema.dropTable("_emdash_media_usage_activation").execute();

		await expect(makeBridge().contentCreate("post", { title: "Created" })).resolves.toEqual(
			expect.objectContaining({
				type: "post",
				data: expect.objectContaining({ title: "Created" }),
			}),
		);
	});

	it("fails closed without exposing unexpected database errors", async () => {
		const failing = createD1Shim({
			run: (sql, params) => {
				if (sql.includes("_emdash_transfer_operations")) {
					return Promise.reject(new Error("private database failure"));
				}
				return executor.run(sql, params);
			},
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
