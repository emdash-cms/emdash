import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Kysely, SqliteDialect, sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database as DatabaseSchema } from "../../../src/database/types.js";
import { EmDashRuntime, type RuntimeDependencies } from "../../../src/emdash-runtime.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { PluginStateRepository } from "../../../src/plugins/state.js";
import { READ_ONLY_BYPASS_OPTION, READ_ONLY_OPTION } from "../../../src/read-only.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { freezeSite, unfreezeSite } from "../../utils/read-only.js";
import { createMemoryStorage } from "../../utils/transfer/memory-storage.js";
import { exportOrigin } from "../transfer/pipeline.js";

const PLUGIN_ID = "newsletter";

let directory: string;
let primary: string;
let lifecycle: string[];
const runtimes: EmDashRuntime[] = [];

function newsletterPlugin() {
	return definePlugin({
		id: PLUGIN_ID,
		version: "1.0.0",
		routes: {
			ping: { public: true, handler: async () => ({ pong: true }) },
			site: { public: true, handler: async (ctx) => ({ name: ctx.site.name }) },
		},
		hooks: {
			"plugin:install": async () => {
				lifecycle.push("install");
			},
			"plugin:activate": async () => {
				lifecycle.push("activate");
			},
		},
	});
}

async function boot(options: { plugins?: boolean; replica?: string } = {}): Promise<EmDashRuntime> {
	const deps: RuntimeDependencies = {
		config: {
			database: {
				entrypoint: `test-read-only-startup-${randomUUID()}`,
				config: {},
				type: "sqlite",
			},
		},
		plugins: options.plugins ? [newsletterPlugin()] : [],
		createDialect: () => new SqliteDialect({ database: new Database(primary) }),
		createCoalescingDialect: options.replica
			? () => new SqliteDialect({ database: new Database(options.replica!) })
			: undefined,
		createStorage: null,
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
	};
	const runtime = await EmDashRuntime.create(deps);
	runtimes.push(runtime);
	return runtime;
}

async function withPrimary<T>(fn: (db: Kysely<DatabaseSchema>) => Promise<T>): Promise<T> {
	const db = new Kysely<DatabaseSchema>({
		dialect: new SqliteDialect({ database: new Database(primary) }),
	});
	try {
		return await fn(db);
	} finally {
		await db.destroy();
	}
}

async function pingNewsletter(runtime: EmDashRuntime) {
	return runtime.handlePluginApiRoute(
		PLUGIN_ID,
		"GET",
		"/ping",
		new Request(`http://test.local/_emdash/api/plugins/${PLUGIN_ID}/ping`),
	);
}

async function storedLocales(): Promise<string[]> {
	return withPrimary(async (db) => {
		const rows = await sql<{ locale: string }>`SELECT locale FROM ec_post ORDER BY slug`.execute(
			db,
		);
		return rows.rows.map((row) => row.locale);
	});
}

beforeEach(async () => {
	directory = mkdtempSync(join(tmpdir(), "emdash-read-only-startup-"));
	primary = join(directory, "primary.db");
	lifecycle = [];
	vi.spyOn(console, "log").mockImplementation(() => {});
	const setup = await boot();
	await new SchemaRegistry(setup.db).createCollection({ slug: "post", label: "Posts" });
	await sql`
		INSERT INTO ec_post (id, slug, locale, translation_group)
		VALUES ('post-1', 'hello', 'pt-br', 'post-1')
	`.execute(setup.db);
	setI18nConfig({ defaultLocale: "en", locales: ["en", "pt-BR"] });
});

afterEach(async () => {
	setI18nConfig(null);
	vi.restoreAllMocks();
	for (const runtime of runtimes.splice(0)) {
		await runtime.stopCron();
		await runtime.db.destroy();
	}
	rmSync(directory, { recursive: true, force: true });
});

describe("start-up while the site is read-only", () => {
	it("boots, serves and exports, leaving the new plugin disabled and the repair pending", async () => {
		await withPrimary((db) => freezeSite(db));

		const runtime = await boot({ plugins: true });

		expect(lifecycle).toEqual([]);
		expect(await new PluginStateRepository(runtime.db).get(PLUGIN_ID)).toBeNull();
		expect(await pingNewsletter(runtime)).toMatchObject({
			success: false,
			error: { code: "NOT_FOUND" },
		});
		expect((await runtime.getManifest()).plugins[PLUGIN_ID]).toMatchObject({ enabled: false });
		expect(await storedLocales()).toEqual(["pt-br"]);
		expect(await runtime.handleContentList("post", {})).toMatchObject({ success: true });
		const exported = await exportOrigin(
			{ db: runtime.db, budget: () => undefined, steps: 0 },
			createMemoryStorage(),
		);
		expect(exported).toBeDefined();
		expect(console.log).toHaveBeenCalledWith(expect.stringContaining(PLUGIN_ID));
	});

	it("keeps the new plugin disabled when the start-up read of the flag is stale", async () => {
		const replica = join(directory, "replica.db");
		copyFileSync(primary, replica);
		await withPrimary((db) => freezeSite(db));

		const runtime = await boot({ plugins: true, replica });

		expect(lifecycle).toEqual([]);
		expect(await new PluginStateRepository(runtime.db).get(PLUGIN_ID)).toBeNull();
		expect(await pingNewsletter(runtime)).toMatchObject({ success: false });
		expect(await storedLocales()).toEqual(["pt-br"]);
	});

	it.each([
		["a value that isn't JSON", "not json"],
		["a JSON null", "null"],
	])("counts a flag stored as %s as on", async (_label, value) => {
		await withPrimary(async (db) => {
			await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, ${value})`.execute(
				db,
			);
			// Lets the guard triggers through, so only start-up's own reading of the flag holds the repair back.
			await sql`
				INSERT INTO options (name, value)
				VALUES (${READ_ONLY_BYPASS_OPTION}, ${JSON.stringify({ until: "2999-01-01T00:00:00.000Z" })})
			`.execute(db);
		});

		await boot();

		expect(await storedLocales()).toEqual(["pt-br"]);
	});

	it("keeps the site info when the flag isn't JSON", async () => {
		await boot({ plugins: true });
		await withPrimary(async (db) => {
			await new OptionsRepository(db).set("site:title", "Frozen Site");
			await freezeSite(db);
			await sql`UPDATE options SET value = 'not json' WHERE name = ${READ_ONLY_OPTION}`.execute(db);
		});

		const runtime = await boot({ plugins: true });

		const site = await runtime.handlePluginApiRoute(
			PLUGIN_ID,
			"GET",
			"/site",
			new Request(`http://test.local/_emdash/api/plugins/${PLUGIN_ID}/site`),
		);
		expect(site).toMatchObject({ success: true, data: { name: "Frozen Site" } });
	});

	it("installs the plugin and repairs locale casing at the first start-up after the freeze", async () => {
		await withPrimary((db) => freezeSite(db));
		await boot({ plugins: true });
		await withPrimary((db) => unfreezeSite(db));

		const runtime = await boot({ plugins: true });

		expect(lifecycle).toEqual(["install", "activate"]);
		expect(await new PluginStateRepository(runtime.db).get(PLUGIN_ID)).toMatchObject({
			status: "active",
		});
		expect(await pingNewsletter(runtime)).toMatchObject({ success: true, data: { pong: true } });
		expect(await storedLocales()).toEqual(["pt-BR"]);
	});
});
