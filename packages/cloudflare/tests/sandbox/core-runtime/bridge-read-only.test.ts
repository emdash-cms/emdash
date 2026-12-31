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

import { createTaxonomyAccessWithWrite } from "../../../../core/src/plugins/context.js";
import {
	freezeSite,
	PLUGIN_WRITE_CAPABILITIES,
	seedPluginWriteTargets,
	SITE_READ_ONLY_ERROR,
	type PluginWriteTargets,
} from "../../../../core/tests/utils/read-only.js";
import { createSandboxTestRuntime } from "../../../../core/tests/utils/sandbox-runtime.js";
import {
	setupTestDatabaseWithCollections,
	teardownTestDatabase,
} from "../../../../core/tests/utils/test-db.js";
import {
	PluginBridge,
	setCommentModerateCallback,
	setContentActionsCallback,
	setContentCreateCallback,
	setTaxonomyWriteCallback,
} from "../../../src/sandbox/bridge.js";
import { createD1Shim, kyselyExecutor } from "../../utils/d1-shim.js";

const RUNTIME_ID = "read-only-runtime";

describe("PluginBridge while the site is read-only", () => {
	let db: Kysely<any>;
	let targets: PluginWriteTargets;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		targets = await seedPluginWriteTargets(db);
		const runtime = createSandboxTestRuntime(db);
		setContentCreateCallback(RUNTIME_ID, runtime.contentCreate);
		setContentActionsCallback(RUNTIME_ID, runtime.contentActions);
		setTaxonomyWriteCallback(RUNTIME_ID, createTaxonomyAccessWithWrite(db));
		setCommentModerateCallback(runtime.commentModerate);
		await bridge().cronSchedule("nightly", { schedule: "0 3 * * *" });
		await freezeSite(db, { message: "Moving hosts" });
	});

	afterEach(async () => {
		setContentCreateCallback(RUNTIME_ID, null);
		setContentActionsCallback(RUNTIME_ID, null);
		setTaxonomyWriteCallback(RUNTIME_ID, null);
		setCommentModerateCallback(null);
		await teardownTestDatabase(db);
	});

	function bridge(): PluginBridge {
		return new PluginBridge(
			{
				props: {
					pluginId: "forms",
					pluginVersion: "1.0.0",
					capabilities: PLUGIN_WRITE_CAPABILITIES,
					allowedHosts: [],
					storageCollections: ["submissions"],
					contentCreateRuntimeId: RUNTIME_ID,
					contentActionsRuntimeId: RUNTIME_ID,
					taxonomyWriteRuntimeId: RUNTIME_ID,
				},
			} as never,
			{ DB: createD1Shim(kyselyExecutor(db)) } as never,
		);
	}

	it.each([
		{
			capability: "content",
			write: (b: PluginBridge) => b.contentCreate("post", { title: "New" }),
		},
		{
			capability: "content update",
			write: (b: PluginBridge, t: PluginWriteTargets) =>
				b.contentUpdate("post", t.postId, { title: "Changed" }),
		},
		{
			capability: "media",
			write: (b: PluginBridge, t: PluginWriteTargets) =>
				b.mediaUpdateMetadata(t.mediaId, { alt: "Changed" }),
		},
		{
			capability: "comment status",
			write: (b: PluginBridge, t: PluginWriteTargets) =>
				b.commentSetStatus(t.commentId, "approved", "pending"),
		},
		{
			capability: "taxonomy",
			write: (b: PluginBridge) => b.taxonomyCreateTerm("category", { label: "Reviews" }),
		},
		{
			capability: "redirects",
			write: (b: PluginBridge) => b.redirectCreate({ source: "/old", destination: "/new" }),
		},
		{ capability: "KV", write: (b: PluginBridge) => b.kvSet("draft", { step: 2 }) },
		{ capability: "settings", write: (b: PluginBridge) => b.settingsSet("theme", "dark") },
		{
			capability: "storage",
			write: (b: PluginBridge) => b.storagePut("submissions", "s-1", { name: "Ana" }),
		},
		{
			capability: "cron scheduling",
			write: (b: PluginBridge) => b.cronSchedule("digest", { schedule: "0 6 * * *" }),
		},
		{ capability: "cron cancelling", write: (b: PluginBridge) => b.cronCancel("nightly") },
	])("refuses $capability writes with SITE_READ_ONLY", async ({ write }) => {
		await expect(write(bridge(), targets)).rejects.toMatchObject({
			...SITE_READ_ONLY_ERROR,
			name: "SITE_READ_ONLY",
			status: 503,
		});
	});

	it("leaves the data unchanged", async () => {
		const b = bridge();
		for (const write of [
			() => b.contentUpdate("post", targets.postId, { title: "Changed" }),
			() => b.commentSetStatus(targets.commentId, "approved", "pending"),
			() => b.kvSet("draft", 1),
			() => b.storagePut("submissions", "s-1", { name: "Ana" }),
			() => b.cronCancel("nightly"),
		]) {
			await write().catch(() => undefined);
		}

		const post = await db
			.selectFrom("ec_post")
			.select("title")
			.where("id", "=", targets.postId)
			.executeTakeFirstOrThrow();
		const comment = await db
			.selectFrom("_emdash_comments")
			.select("status")
			.where("id", "=", targets.commentId)
			.executeTakeFirstOrThrow();
		const pluginRows = await db
			.selectFrom("_plugin_storage")
			.select("id")
			.where("plugin_id", "=", "forms")
			.execute();
		expect(post.title).toBe("Frozen");
		expect(comment.status).toBe("pending");
		expect(pluginRows).toEqual([]);
		expect(await b.kvGet("draft")).toBeNull();
		expect(await b.cronList()).toMatchObject([{ name: "nightly" }]);
	});

	it("keeps serving reads", async () => {
		const b = bridge();

		await expect(b.contentGet("post", targets.postId)).resolves.toMatchObject({
			id: targets.postId,
		});
		await expect(b.mediaGet(targets.mediaId)).resolves.toMatchObject({ id: targets.mediaId });
		await expect(b.commentGet(targets.commentId)).resolves.toMatchObject({ status: "pending" });
	});
});
