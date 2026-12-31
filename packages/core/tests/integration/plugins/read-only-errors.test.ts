import { Role } from "@emdash-cms/auth";
import { CompiledQuery, sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handleError, unwrapResult } from "../../../src/api/error.js";
import type { Database } from "../../../src/database/types.js";
import { PluginContextFactory } from "../../../src/plugins/context.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { createHookPipeline } from "../../../src/plugins/hooks.js";
import { PluginRouteHandler } from "../../../src/plugins/routes.js";
import type { ResolvedPlugin } from "../../../src/plugins/types.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import { connectMcpHarness, extractText } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	setupTestDatabaseWithCollections,
	teardownForDialect,
	teardownTestDatabase,
	type DialectTestContext,
} from "../../utils/test-db.js";

const READ_ONLY_ERROR = { code: "SITE_READ_ONLY", message: "This site is read-only" };

function testPlugin(overrides: Partial<ResolvedPlugin> = {}): ResolvedPlugin {
	return {
		id: "forms",
		version: "1.0.0",
		capabilities: ["content:read", "content:write"],
		allowedHosts: [],
		storage: { submissions: { indexes: [] } },
		admin: { pages: [], widgets: [], fieldWidgets: {} },
		hooks: {},
		routes: {},
		...overrides,
	};
}

async function freeze(db: Kysely<Database>): Promise<void> {
	await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, '{}')`.execute(db);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
	return promise.then(
		() => null,
		(error: unknown) => error,
	);
}

describeEachDialect("read-only refusals reported as SITE_READ_ONLY", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		await sql`INSERT INTO ec_post (id, slug, title) VALUES ('post-1', 'one', 'One')`.execute(
			ctx.db,
		);
		await freeze(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("answers 503 from a handler's catch block", async () => {
		const error = await rejection(
			sql`UPDATE ec_post SET title = 'Changed' WHERE id = 'post-1'`.execute(ctx.db),
		);

		const response = handleError(error, "Failed to update content", "CONTENT_UPDATE_ERROR");

		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ success: false, error: READ_ONLY_ERROR });
		const unwrapped = unwrapResult({ success: false, error: READ_ONLY_ERROR });
		expect(unwrapped.status).toBe(503);
	});

	it("throws SITE_READ_ONLY from plugin capability writes", async () => {
		const pluginCtx = new PluginContextFactory({ db: ctx.db }).createContext(testPlugin());

		for (const write of [
			pluginCtx.kv.set("draft", { a: 1 }),
			pluginCtx.storage.submissions!.put("submission-1", { name: "Ana" }),
			(
				pluginCtx.content as { update: (c: string, id: string, d: object) => Promise<unknown> }
			).update("post", "post-1", { title: "Changed" }),
		]) {
			const error = await rejection(write);
			expect(error).toMatchObject({ ...READ_ONLY_ERROR, status: 503 });
		}
	});

	it("answers 503 from a plugin route whose write is refused", async () => {
		const handler = new PluginRouteHandler(
			testPlugin({
				routes: {
					capability: {
						handler: async (routeCtx) => {
							await routeCtx.kv.set("draft", 1);
						},
					},
					direct: {
						handler: async () => {
							await sql`DELETE FROM ec_post`.execute(ctx.db);
						},
					},
				},
			}),
			{ db: ctx.db },
		);
		const request = new Request("http://localhost/_emdash/api/plugins/forms/save", {
			method: "POST",
		});

		for (const route of ["capability", "direct"]) {
			expect(await handler.invoke(route, { request })).toEqual({
				success: false,
				error: READ_ONLY_ERROR,
				status: 503,
			});
		}
	});

	it("reports a hook's refused write as SITE_READ_ONLY", async () => {
		const plugin = definePlugin({
			id: "audit-trail",
			version: "1.0.0",
			capabilities: ["content:read", "content:write"],
			hooks: {
				"content:beforeSave": async () => {
					await sql`UPDATE ec_post SET title = 'Hooked'`.execute(ctx.db);
				},
				"content:afterSave": {
					errorPolicy: "continue",
					handler: async () => {
						await sql`UPDATE ec_post SET title = 'Hooked'`.execute(ctx.db);
					},
				},
			},
		});
		const hooks = createHookPipeline([plugin], { db: ctx.db });

		const aborted = await rejection(hooks.runContentBeforeSave({ title: "New" }, "post", true));
		expect(aborted).toMatchObject(READ_ONLY_ERROR);

		const [result] = await hooks.runContentAfterSave({ title: "New" }, "post", true);
		expect(result?.success).toBe(false);
		expect(result?.error).toMatchObject(READ_ONLY_ERROR);
	});
});

describe("read-only refusals in MCP tools", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	/**
	 * `db`, turning read-only mode on as soon as the site write fence has been
	 * read, so the tool's writes reach the guard triggers.
	 */
	async function freezingAfterFence(): Promise<Kysely<Database>> {
		// The SQLite connection is still held while a result is transformed, so
		// the freeze goes straight to it rather than through `db`.
		const connection = await db.getExecutor().provideConnection(async (c) => c);
		const fenceQueries = new Set<unknown>();
		return db.withPlugin({
			transformQuery(args) {
				if (
					args.node.kind === "RawNode" &&
					args.node.sqlFragments.join("").includes("AS read_only")
				) {
					fenceQueries.add(args.queryId);
				}
				return args.node;
			},
			async transformResult(args) {
				if (fenceQueries.has(args.queryId)) {
					await connection.executeQuery(
						CompiledQuery.raw("INSERT INTO options (name, value) VALUES (?, '{}')", [
							READ_ONLY_OPTION,
						]),
					);
				}
				return args.result;
			},
		});
	}

	it("returns a write refused after the fence passed as SITE_READ_ONLY", async () => {
		const harness = await connectMcpHarness({
			db: await freezingAfterFence(),
			userId: "user_admin",
			userRole: Role.ADMIN,
		});
		try {
			const result = await harness.client.callTool({
				name: "schema_create_collection",
				arguments: { slug: "pages", label: "Pages" },
			});

			expect(result.isError).toBe(true);
			expect(extractText(result)).toBe("[SITE_READ_ONLY] This site is read-only");
			expect(result._meta).toMatchObject({ code: "SITE_READ_ONLY" });
			const frozen = await db
				.selectFrom("options")
				.select("name")
				.where("name", "=", READ_ONLY_OPTION)
				.executeTakeFirst();
			expect(frozen).toBeDefined();
		} finally {
			await harness.cleanup();
		}
	});
});
