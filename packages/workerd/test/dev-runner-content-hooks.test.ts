import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSandboxTestRuntime } from "../../core/tests/utils/sandbox-runtime.js";
import {
	setupTestDatabaseWithCollections,
	teardownTestDatabase,
} from "../../core/tests/utils/test-db.js";
import { MiniflareDevRunner } from "../src/sandbox/dev-runner.js";

const NESTED_CREATE_PLUGIN = `
export default {
	hooks: {
		"content:beforeSave": {
			handler: async (event, ctx) => {
				await ctx.content.create("post", { title: "Nested" });
				return event.content;
			}
		}
	},
	routes: {}
};
`;

describe("Miniflare sandbox content hooks", () => {
	let db: Kysely<any>;
	let runner: MiniflareDevRunner | null = null;
	let saveHookCalls: number;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		saveHookCalls = 0;
	});

	afterEach(async () => {
		await runner?.terminateAll();
		runner = null;
		await teardownTestDatabase(db);
	});

	it("skips save hooks for content a save hook creates", async () => {
		const watcher = {
			id: "watcher",
			version: "1.0.0",
			capabilities: ["content:read", "content:write"],
			allowedHosts: [],
			storage: {},
			admin: { pages: [], widgets: [] },
			routes: {},
			hooks: {
				"content:beforeSave": {
					pluginId: "watcher",
					priority: 100,
					timeout: 5000,
					dependencies: [],
					errorPolicy: "continue",
					exclusive: false,
					handler: async () => {
						saveHookCalls++;
					},
				},
			},
		} as never;
		const { contentCreate, contentActions } = createSandboxTestRuntime(db, {
			plugins: [watcher],
		});
		runner = new MiniflareDevRunner({ db, contentActions });
		runner.setContentCreate(contentCreate);
		const plugin = await runner.load(
			{
				id: "nested-writer",
				version: "1.0.0",
				capabilities: ["content:read", "content:write"],
				allowedHosts: [],
				storage: {},
				hooks: [],
				routes: [],
				admin: {},
			},
			NESTED_CREATE_PLUGIN,
		);

		await plugin.invokeHook("content:beforeSave", {
			content: { title: "Outer" },
			collection: "post",
			isNew: true,
		});

		const rows = await db.selectFrom("ec_post").select("title").execute();
		expect(rows).toEqual([{ title: "Nested" }]);
		expect(saveHookCalls).toBe(0);
	});
});
