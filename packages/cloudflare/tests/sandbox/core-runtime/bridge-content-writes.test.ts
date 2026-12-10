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
import type { ContentActionCallbacks } from "../../../../core/src/plugins/context.js";
import type { ResolvedPlugin } from "../../../../core/src/plugins/types.js";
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

const RUNTIME_ID = "content-writes-runtime";

describe("PluginBridge content writes", () => {
	let db: Kysely<any>;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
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
		props: { runtimeId?: string; allowedHosts?: string[]; capabilities?: string[] } = {},
	) {
		const runtimeId = "runtimeId" in props ? props.runtimeId : RUNTIME_ID;
		return new PluginBridge(
			{
				props: {
					pluginId: "test-plugin",
					pluginVersion: "1.0.0",
					capabilities: props.capabilities ?? ["content:read", "content:write"],
					allowedHosts: props.allowedHosts ?? [],
					storageCollections: [],
					contentCreateRuntimeId: runtimeId,
					contentActionsRuntimeId: runtimeId,
				},
			} as never,
			{ DB: createD1Shim(kyselyExecutor(db)) } as never,
		);
	}

	function seedPost(slug = "seeded") {
		return new ContentRepository(db).create({ type: "post", slug, data: { title: "Seeded" } });
	}

	it("contentUpdate sets the entry's status from a status in data with content:publish", async () => {
		const post = await seedPost();

		const reply = await makeBridge({
			capabilities: ["content:read", "content:write", "content:publish"],
		}).contentUpdate("post", post.id, { status: "published" });

		expect(reply).toMatchObject({ id: post.id, status: "published" });
		const row = await db.selectFrom("ec_post").select("status").where("id", "=", post.id).execute();
		expect(row).toEqual([{ status: "published" }]);
	});

	it("contentUpdate refuses a status in data without content:publish", async () => {
		const post = await seedPost();

		await expect(
			makeBridge().contentUpdate("post", post.id, { title: "Changed", status: "published" }),
		).rejects.toThrow("Missing capability: content:publish");

		const row = await db
			.selectFrom("ec_post")
			.select(["status", "title"])
			.where("id", "=", post.id)
			.execute();
		expect(row).toEqual([{ status: "draft", title: "Seeded" }]);
	});

	it("contentUpdate reports a missing entry with its code", async () => {
		const reply = await makeBridge().contentUpdate("post", "01ZZZZZZZZZZZZZZZZZZZZZZZZ", {
			title: "x",
		});

		expect(reply).toMatchObject({
			__emdashContentCreateError: true,
			error: { code: "NOT_FOUND" },
		});
	});

	it("contentUpdate and contentDelete address an entry by ID, not by slug", async () => {
		const post = await seedPost("by-slug");
		const bridge = makeBridge();

		await expect(
			bridge.contentUpdate("post", "by-slug", { title: "Changed" }),
		).resolves.toMatchObject({
			error: { code: "NOT_FOUND" },
		});
		await expect(bridge.contentDelete("post", "by-slug")).resolves.toBe(false);

		const row = await db
			.selectFrom("ec_post")
			.select(["title", "deleted_at"])
			.where("id", "=", post.id)
			.executeTakeFirstOrThrow();
		expect(row).toEqual({ title: "Seeded", deleted_at: null });
	});

	it("contentUpdate and contentDelete act on the entry with that ID when another entry has it as its slug", async () => {
		const repo = new ContentRepository(db);
		const byId = await repo.create({ id: "home", type: "post", data: { title: "By ID" } });
		const bySlug = await repo.create({ type: "post", slug: "home", data: { title: "By slug" } });
		const bridge = makeBridge();

		await expect(bridge.contentUpdate("post", "home", { title: "Changed" })).resolves.toMatchObject(
			{ id: byId.id, data: { title: "Changed" } },
		);
		await expect(bridge.contentDelete("post", "home")).resolves.toBe(true);

		const rows = await db
			.selectFrom("ec_post")
			.select(["id", "title", "draft_revision_id", "deleted_at"])
			.where("id", "in", [byId.id, bySlug.id])
			.orderBy("title")
			.execute();
		expect(rows).toEqual([
			{
				id: "home",
				title: "By ID",
				draft_revision_id: expect.any(String),
				deleted_at: expect.any(String),
			},
			{ id: bySlug.id, title: "By slug", draft_revision_id: null, deleted_at: null },
		]);
	});

	it("contentCreate reports that creation is not configured without a runtime", async () => {
		await expect(
			makeBridge({ runtimeId: undefined }).contentCreate("post", { title: "x" }),
		).rejects.toThrow("Content creation is not configured");
		const rows = await db.selectFrom("ec_post").select("id").execute();
		expect(rows).toEqual([]);
	});

	it("contentList validates orderBy", async () => {
		await expect(
			makeBridge().contentList("post", { orderBy: { title: "sideways" } }),
		).rejects.toThrow('Parameter orderBy must be an object mapping field to "asc"|"desc"');
	});

	it("httpFetch names the plugin and host it refused", async () => {
		const bridge = makeBridge({ capabilities: ["network:request"], allowedHosts: ["example.com"] });

		await expect(bridge.httpFetch("https://example.org/")).rejects.toThrow(
			'Plugin "test-plugin" is not allowed to fetch from host "example.org"',
		);
	});
});

describe("PluginBridge content writes and content hooks", () => {
	let db: Kysely<any>;
	let calls: string[];
	let blockDelete: boolean;
	let contentActions: ContentActionCallbacks;

	function hook(name: string): never {
		return {
			pluginId: "watcher",
			priority: 100,
			timeout: 5000,
			dependencies: [],
			errorPolicy: "continue",
			exclusive: false,
			handler: async () => {
				calls.push(name);
				if (name === "content:beforeDelete" && blockDelete) return false;
			},
		} as never;
	}

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		calls = [];
		blockDelete = false;
		const watcher: ResolvedPlugin = {
			id: "watcher",
			version: "1.0.0",
			capabilities: ["content:read", "content:write"],
			allowedHosts: [],
			storage: {},
			admin: { pages: [], widgets: [] },
			routes: {},
			hooks: {
				"content:beforeSave": hook("content:beforeSave"),
				"content:beforeDelete": hook("content:beforeDelete"),
				"content:afterDelete": hook("content:afterDelete"),
			},
		};
		const runtime = createSandboxTestRuntime(db, { plugins: [watcher] });
		contentActions = runtime.contentActions;
		setContentCreateCallback(RUNTIME_ID, runtime.contentCreate);
		setContentActionsCallback(RUNTIME_ID, runtime.contentActions);
	});

	afterEach(async () => {
		setContentCreateCallback(RUNTIME_ID, null);
		setContentActionsCallback(RUNTIME_ID, null);
		await teardownTestDatabase(db);
	});

	function makeBridge() {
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
				},
			} as never,
			{ DB: createD1Shim(kyselyExecutor(db)) } as never,
		);
	}

	it("contentCreate runs save hooks when the plugin names a save hook as its origin", async () => {
		await makeBridge().contentCreate("post", { title: "x" }, undefined, "content:beforeSave");

		expect(calls).toEqual(["content:beforeSave"]);
	});

	it("contentCreate runs save hooks for an invocation the host started for a route", async () => {
		contentActions.begin?.("test-plugin", "route-invocation");

		await makeBridge().contentCreate("post", { title: "x" }, undefined, "route-invocation");

		expect(calls).toEqual(["content:beforeSave"]);
	});

	it("contentCreate skips save hooks for an invocation the host started for a save hook", async () => {
		contentActions.begin?.("test-plugin", "hook-invocation", undefined, "content:beforeSave");

		await makeBridge().contentCreate("post", { title: "x" }, undefined, "hook-invocation");

		expect(calls).toEqual([]);
	});

	it("contentDelete runs the content delete hooks", async () => {
		const post = await new ContentRepository(db).create({ type: "post", data: { title: "x" } });

		await expect(makeBridge().contentDelete("post", post.id)).resolves.toBe(true);

		await vi.waitFor(() => expect(calls).toEqual(["content:beforeDelete", "content:afterDelete"]));
	});

	it("contentDelete returns DELETE_BLOCKED when a beforeDelete hook blocks the delete", async () => {
		const post = await new ContentRepository(db).create({ type: "post", data: { title: "x" } });
		blockDelete = true;

		await expect(makeBridge().contentDelete("post", post.id)).resolves.toMatchObject({
			__emdashContentCreateError: true,
			error: { code: "DELETE_BLOCKED" },
		});
		const rows = await db
			.selectFrom("ec_post")
			.select("deleted_at")
			.where("id", "=", post.id)
			.execute();
		expect(rows).toEqual([{ deleted_at: null }]);
	});

	it("contentDelete skips the delete hooks for an invocation the host started for a delete hook", async () => {
		const post = await new ContentRepository(db).create({ type: "post", data: { title: "x" } });
		contentActions.begin?.("test-plugin", "hook-invocation", undefined, "content:beforeDelete");

		await expect(makeBridge().contentDelete("post", post.id, "hook-invocation")).resolves.toBe(
			true,
		);

		expect(calls).toEqual([]);
	});
});
