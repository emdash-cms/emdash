import { env, exports as workerExports } from "cloudflare:workers";
import { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import {
	freezeSite,
	PLUGIN_WRITE_CAPABILITIES,
	seedPluginWriteTargets,
	SITE_READ_ONLY_ERROR,
	type PluginWriteTargets,
} from "../utils/read-only.js";
import { resetD1Schema } from "./d1-schema.js";

declare global {
	namespace Cloudflare {
		interface Env {
			DB: D1Database;
		}
		interface GlobalProps {
			mainModule: typeof import("./fixtures/plugin-storage-worker.js");
		}
	}
}

type UntypedBridge = Record<string, (...args: unknown[]) => PromiseLike<unknown>>;

let db: Kysely<Database>;
let targets: PluginWriteTargets;

beforeAll(() => {
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
});

beforeEach(async () => {
	await resetD1Schema(db);
	await runMigrations(db);
	await new SchemaRegistry(db).createCollection({ slug: "post", label: "Posts" });
	await new SchemaRegistry(db).createField("post", {
		slug: "title",
		label: "Title",
		type: "string",
	});
	targets = await seedPluginWriteTargets(db);
	await bridge().cronSchedule!("nightly", { schedule: "0 3 * * *" });
	await freezeSite(db);
});

afterAll(async () => {
	await db.destroy();
});

// The same stub a sandboxed plugin holds as `env.BRIDGE`.
function bridge(): UntypedBridge {
	return workerExports.PluginBridge({
		props: {
			pluginId: "forms",
			pluginVersion: "1.0.0",
			capabilities: PLUGIN_WRITE_CAPABILITIES,
			allowedHosts: [],
			storageCollections: ["submissions"],
		},
	}) as unknown as UntypedBridge;
}

async function refusal(result: PromiseLike<unknown>): Promise<unknown> {
	try {
		await result;
		return null;
	} catch (error) {
		return error;
	}
}

describe("PluginBridge over RPC on a read-only D1 site", () => {
	it.each([
		{ capability: "KV", write: (b: UntypedBridge) => b.kvSet!("draft", 1) },
		{ capability: "settings", write: (b: UntypedBridge) => b.settingsSet!("theme", "dark") },
		{
			capability: "storage",
			write: (b: UntypedBridge) => b.storagePut!("submissions", "s-1", { name: "Ana" }),
		},
		{
			capability: "redirects",
			write: (b: UntypedBridge) => b.redirectCreate!({ source: "/old", destination: "/new" }),
		},
		{
			capability: "media",
			write: (b: UntypedBridge) => b.mediaUpdateMetadata!(targets.mediaId, { alt: "Changed" }),
		},
		{
			capability: "cron scheduling",
			write: (b: UntypedBridge) => b.cronSchedule!("digest", { schedule: "0 6 * * *" }),
		},
		{ capability: "cron cancelling", write: (b: UntypedBridge) => b.cronCancel!("nightly") },
	])("refuses $capability writes with the generic SITE_READ_ONLY error", async ({ write }) => {
		const error = await refusal(write(bridge()));

		expect(error).toBeInstanceOf(Error);
		expect(error).toMatchObject({ name: "SITE_READ_ONLY", message: SITE_READ_ONLY_ERROR.message });
		expect((error as Error).message).not.toContain("D1_ERROR");
	});
});
