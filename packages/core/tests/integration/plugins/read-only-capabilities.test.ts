import type { Kysely } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import type { Database } from "../../../src/database/types.js";
import { PluginContextFactory } from "../../../src/plugins/context.js";
import type { PluginContext, ResolvedPlugin } from "../../../src/plugins/types.js";
import { assertSiteWriteAllowed } from "../../../src/transfer/fence.js";
import {
	freezeSite,
	PLUGIN_WRITE_CAPABILITIES,
	seedPluginWriteTargets,
	SITE_READ_ONLY_ERROR,
	type PluginWriteTargets,
} from "../../utils/read-only.js";
import { createSandboxTestRuntime } from "../../utils/sandbox-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const plugin: ResolvedPlugin = {
	id: "forms",
	version: "1.0.0",
	capabilities: PLUGIN_WRITE_CAPABILITIES as ResolvedPlugin["capabilities"],
	allowedHosts: [],
	storage: { submissions: { indexes: [] } },
	admin: { pages: [], widgets: [], fieldWidgets: {} },
	hooks: {},
	routes: {},
};

function contextFor(db: Kysely<Database>): PluginContext {
	const runtime = createSandboxTestRuntime(db);
	return new PluginContextFactory({
		db,
		beforeContentWrite: () => assertSiteWriteAllowed(db),
		contentCreate: runtime.contentCreate,
		contentActions: runtime.contentActions,
		commentModerate: runtime.commentModerate,
		cronReschedule: () => {},
	}).createContext(plugin);
}

describeEachDialect("plugin capability writes while the site is read-only", (dialect) => {
	let ctx: DialectTestContext;
	let targets: PluginWriteTargets;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		targets = await seedPluginWriteTargets(ctx.db);
		await contextFor(ctx.db).cron!.schedule("nightly", { schedule: "0 3 * * *" });
		await freezeSite(ctx.db, { message: "Legal hold" });
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it.each([
		{
			capability: "content",
			write: (p: PluginContext) => p.content!.create!("post", { title: "New" }),
		},
		{
			capability: "media",
			write: (p: PluginContext, t: PluginWriteTargets) =>
				p.media!.updateMetadata!(t.mediaId, { alt: "Changed" }),
		},
		{
			capability: "comment status",
			write: (p: PluginContext, t: PluginWriteTargets) =>
				p.comments!.setStatus!(t.commentId, "approved", { expectedStatus: "pending" }),
		},
		{
			capability: "taxonomy",
			write: (p: PluginContext) =>
				(p.taxonomies as { createTerm: (t: string, i: object) => Promise<unknown> }).createTerm(
					"category",
					{ label: "Reviews" },
				),
		},
		{
			capability: "redirects",
			write: (p: PluginContext) =>
				(p.redirects as { create: (i: object) => Promise<unknown> }).create({
					source: "/old",
					destination: "/new",
				}),
		},
		{ capability: "KV", write: (p: PluginContext) => p.kv.set("draft", { step: 2 }) },
		{ capability: "settings", write: (p: PluginContext) => p.settings.set("theme", "dark") },
		{
			capability: "storage",
			write: (p: PluginContext) => p.storage.submissions!.put("s-1", { name: "Ana" }),
		},
		{
			capability: "cron scheduling",
			write: (p: PluginContext) => p.cron!.schedule("digest", { schedule: "0 6 * * *" }),
		},
		{ capability: "cron cancelling", write: (p: PluginContext) => p.cron!.cancel("nightly") },
	])("refuses $capability writes with SITE_READ_ONLY", async ({ write }) => {
		const error = await write(contextFor(ctx.db), targets).then(
			() => null,
			(caught: unknown) => caught,
		);

		expect(error).toMatchObject({ ...SITE_READ_ONLY_ERROR, status: 503 });
	});

	it("leaves scheduled cron tasks as they were", async () => {
		const cron = contextFor(ctx.db).cron!;
		await cron.cancel("nightly").catch(() => undefined);
		await cron.schedule("digest", { schedule: "0 6 * * *" }).catch(() => undefined);

		expect((await cron.list()).map((task) => task.name)).toEqual(["nightly"]);
	});
});
