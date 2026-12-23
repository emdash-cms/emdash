import { randomUUID } from "node:crypto";

import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { handleSettingsUpdate } from "../../../src/api/handlers/settings.js";
import { _resetEnvCache } from "../../../src/api/public-url.js";
import { runMigrations } from "../../../src/database/migrations/runner.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database as EmDashDatabase } from "../../../src/database/types.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { dispatchPluginApiRequest } from "../../../src/plugins/http-route-dispatch.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";

const cleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
	vi.stubEnv("EMDASH_SITE_URL", "");
	vi.stubEnv("SITE_URL", "");
	_resetEnvCache();
});

afterEach(async () => {
	await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
	vi.unstubAllEnvs();
	_resetEnvCache();
});

async function startPlugin(options: Record<string, string>, config: { siteUrl?: string }) {
	const sqlite = new Database(":memory:");
	const setupDb = new Kysely<EmDashDatabase>({ dialect: new SqliteDialect({ database: sqlite }) });
	await runMigrations(setupDb);
	const repo = new OptionsRepository(setupDb);
	await repo.set("emdash:setup_complete", true);
	for (const [name, value] of Object.entries(options)) await repo.set(name, value);

	let resolveUrl!: (id: string) => Promise<string | null>;
	const runtime = await EmDashRuntime.create({
		config: {
			...config,
			database: { entrypoint: randomUUID(), config: {}, type: "sqlite" },
		},
		plugins: [
			definePlugin({
				id: "site-info-probe",
				version: "1.0.0",
				capabilities: ["content:read"],
				routes: {
					site: {
						public: true,
						handler: async (ctx) => {
							resolveUrl = (id) => ctx.content!.getPublicUrl!("articles", id);
							return { url: ctx.site.url, name: ctx.site.name };
						},
					},
				},
			}),
		],
		createDialect: () => new SqliteDialect({ database: sqlite }),
		createStorage: null,
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
	});
	cleanups.push(async () => {
		await runtime.shutdown();
		await setupDb.destroy();
	});

	const response = await dispatchPluginApiRequest({
		runtime,
		pluginId: "site-info-probe",
		path: "/site",
		request: new Request("https://request.example/_emdash/api/plugins/site-info-probe/site", {
			method: "POST",
		}),
	});
	const body = (await response.json()) as { data: { url: string; name?: string } };
	return { site: body.data, db: setupDb, resolveUrl };
}

async function pluginSiteInfo(options: Record<string, string>, config: { siteUrl?: string } = {}) {
	return (await startPlugin(options, config)).site;
}

describe("plugin ctx.content.getPublicUrl", () => {
	it.each([
		{ setup: "https://setup.example", expected: "https://setup.example/read/hello" },
		{ setup: undefined, expected: null },
	])(
		"follows Site URL changes and clearing in the same context with setup URL $setup",
		async ({ setup, expected }) => {
			const { db, resolveUrl, site } = await startPlugin(
				{
					"site:url": "https://public.example/old",
					...(setup && { "emdash:site_url": setup }),
				},
				{},
			);
			await new SchemaRegistry(db).createCollection({
				slug: "articles",
				label: "Articles",
				urlPattern: "/read/{slug}",
			});
			const article = await new ContentRepository(db).create({
				type: "articles",
				status: "published",
				slug: "hello",
				data: {},
			});
			expect(site.url).toBe("https://public.example");
			expect(await resolveUrl(article.id)).toBe("https://public.example/old/read/hello");
			expect(
				(await handleSettingsUpdate(db, null, { url: "https://public.example/new" })).success,
			).toBe(true);
			expect.soft(await resolveUrl(article.id)).toBe("https://public.example/new/read/hello");
			expect((await handleSettingsUpdate(db, null, { url: "" })).success).toBe(true);
			expect(await resolveUrl(article.id)).toBe(expected);
		},
	);
});

async function pluginSiteUrl(
	options: Record<string, string>,
	config: { siteUrl?: string } = {},
): Promise<string> {
	return (await pluginSiteInfo(options, config)).url;
}

async function pluginSiteName(options: Record<string, string>): Promise<string | undefined> {
	return (await pluginSiteInfo(options)).name;
}

describe("plugin ctx.site.url", () => {
	it("uses the Site URL setting after the site moved off its setup origin", async () => {
		expect(
			await pluginSiteUrl({
				"site:url": "https://new.example/",
				"emdash:site_url": "https://old.example",
			}),
		).toBe("https://new.example");
	});

	it("prefers the configured site URL over stored addresses", async () => {
		expect(
			await pluginSiteUrl(
				{ "site:url": "https://new.example", "emdash:site_url": "https://old.example" },
				{ siteUrl: "https://configured.example" },
			),
		).toBe("https://configured.example");
	});

	it("prefers EMDASH_SITE_URL over stored addresses", async () => {
		vi.stubEnv("EMDASH_SITE_URL", "https://env.example");

		expect(
			await pluginSiteUrl({
				"site:url": "https://new.example",
				"emdash:site_url": "https://old.example",
			}),
		).toBe("https://env.example");
	});

	it("falls back to the setup origin when the Site URL is not https", async () => {
		expect(
			await pluginSiteUrl({
				"site:url": "http://new.example",
				"emdash:site_url": "https://old.example",
			}),
		).toBe("https://old.example");
	});
});

describe("plugin ctx.site.name (#4642)", () => {
	it("prefers Settings site:title over the setup title", async () => {
		expect(
			await pluginSiteName({ "site:title": "New Site", "emdash:site_title": "Old Site" }),
		).toBe("New Site");
	});

	it("falls back to the setup title", async () => {
		expect(await pluginSiteName({ "emdash:site_title": "Setup Site" })).toBe("Setup Site");
	});
});
