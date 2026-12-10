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

import {
	setupTestDatabaseWithCollections,
	teardownTestDatabase,
} from "../../../../core/tests/utils/test-db.js";
import { PluginBridge } from "../../../src/sandbox/bridge.js";
import { createD1Shim, kyselyExecutor } from "../../utils/d1-shim.js";

describe("PluginBridge options arguments", () => {
	let db: Kysely<any>;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	function makeBridge() {
		return new PluginBridge(
			{
				props: {
					pluginId: "test-plugin",
					pluginVersion: "1.0.0",
					capabilities: ["comments:read", "redirects:read"],
					allowedHosts: [],
					storageCollections: [],
				},
			} as never,
			{ DB: createD1Shim(kyselyExecutor(db)) } as never,
		);
	}

	it.each([[[]], ["x"], [null], [42]])(
		"commentList and commentCount treat %j as no options",
		async (options) => {
			const bridge = makeBridge();

			await expect(bridge.commentList(options)).resolves.toEqual(await bridge.commentList());
			await expect(bridge.commentCount(options)).resolves.toEqual(await bridge.commentCount());
		},
	);

	it.each([[[]], ["x"], [null]])("redirectList refuses %j as its options", async (options) => {
		await expect(makeBridge().redirectList(options as never)).rejects.toThrow(
			/^Invalid redirect list options$/,
		);
	});

	it("reports the operation's own message for arguments it does not describe", async () => {
		await expect(makeBridge().redirectList({ limit: "ten" })).rejects.toThrow(
			/^Invalid redirect list options$/,
		);
	});
});
