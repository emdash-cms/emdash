import type { Kysely } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import type { Database } from "../../core/src/database/types.js";
import { createTaxonomyAccessWithWrite } from "../../core/src/plugins/context.js";
import { assertSiteWriteAllowed } from "../../core/src/transfer/fence.js";
import {
	freezeSite,
	PLUGIN_WRITE_CAPABILITIES,
	seedPluginWriteTargets,
	SITE_READ_ONLY_ERROR,
	type PluginWriteTargets,
} from "../../core/tests/utils/read-only.js";
import { createSandboxTestRuntime } from "../../core/tests/utils/sandbox-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../core/tests/utils/test-db.js";
import { createBridgeHandler } from "../src/sandbox/bridge-handler.js";

describeEachDialect("bridge handler while the site is read-only", (dialect) => {
	let ctx: DialectTestContext;
	let db: Kysely<Database>;
	let targets: PluginWriteTargets;
	let handler: (request: Request) => Promise<Response>;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		db = ctx.db;
		targets = await seedPluginWriteTargets(db);
		const runtime = createSandboxTestRuntime(db);
		handler = createBridgeHandler({
			pluginId: "forms",
			version: "1.0.0",
			capabilities: PLUGIN_WRITE_CAPABILITIES,
			allowedHosts: [],
			storageCollections: ["submissions"],
			db,
			emailSend: () => null,
			beforeContentWrite: () => assertSiteWriteAllowed(db),
			contentCreate: runtime.contentCreate,
			contentActions: () => runtime.contentActions,
			commentModerate: () => runtime.commentModerate,
			taxonomyWrite: createTaxonomyAccessWithWrite(db),
		});
		await call("cron/schedule", { name: "nightly", schedule: "0 3 * * *" });
		await freezeSite(db, { message: "Incident" });
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function call(method: string, body: Record<string, unknown>) {
		const response = await handler(
			new Request(`http://bridge/${method}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
		);
		return { status: response.status, body: (await response.json()) as unknown };
	}

	it.each([
		{
			capability: "content",
			method: "content/create",
			body: () => ({ collection: "post", data: {} }),
		},
		{
			capability: "media",
			method: "media/updateMetadata",
			body: (t: PluginWriteTargets) => ({ id: t.mediaId, patch: { alt: "Changed" } }),
		},
		{
			capability: "comment status",
			method: "comments/setStatus",
			body: (t: PluginWriteTargets) => ({
				id: t.commentId,
				status: "approved",
				expectedStatus: "pending",
			}),
		},
		{
			capability: "taxonomy",
			method: "taxonomy/createTerm",
			body: () => ({ taxonomy: "category", input: { label: "Reviews" } }),
		},
		{
			capability: "redirects",
			method: "redirect/create",
			body: () => ({ input: { source: "/old", destination: "/new" } }),
		},
		{ capability: "KV", method: "kv/set", body: () => ({ key: "draft", value: 1 }) },
		{
			capability: "settings",
			method: "settings/set",
			body: () => ({ key: "theme", value: "dark" }),
		},
		{
			capability: "storage",
			method: "storage/put",
			body: () => ({ collection: "submissions", id: "s-1", data: { name: "Ana" } }),
		},
		{
			capability: "cron scheduling",
			method: "cron/schedule",
			body: () => ({ name: "digest", schedule: "0 6 * * *" }),
		},
		{ capability: "cron cancelling", method: "cron/cancel", body: () => ({ name: "nightly" }) },
	])("refuses $capability writes with SITE_READ_ONLY", async ({ method, body }) => {
		expect(await call(method, body(targets))).toEqual({
			status: 503,
			body: { error: { ...SITE_READ_ONLY_ERROR, status: 503 } },
		});
	});

	it("keeps serving reads", async () => {
		expect(await call("comments/get", { id: targets.commentId })).toMatchObject({
			status: 200,
			body: { result: { id: targets.commentId, status: "pending" } },
		});
	});
});
