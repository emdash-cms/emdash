import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
	loadProjectCloudflareMigrationConfig,
	loadProjectWranglerConfig,
	resolveD1MigrationTarget,
	type WranglerMigrationConfig,
} from "../../src/db/d1-migration-target.js";

const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const DATABASE_ID = "11111111-2222-4333-8444-555555555555";
const TOKEN = "control-plane-secret";

function apiResponse(result: unknown): Response {
	return Response.json({ success: true, errors: [], messages: [], result });
}

function listApiResponse(
	result: unknown[],
	page: number,
	totalPages: number,
	totalCount: number,
): Response {
	return Response.json({
		success: true,
		errors: [],
		messages: [],
		result,
		result_info: {
			page,
			per_page: 100,
			count: result.length,
			total_count: totalCount,
			total_pages: totalPages,
		},
	});
}

/** The envelope the live D1 list endpoint returns: `result_info` has no `total_pages` (#2840). */
function liveListApiResponse(
	result: unknown[],
	page: number,
	totalCount: number,
	perPage = 100,
): Response {
	return Response.json({
		success: true,
		errors: [],
		messages: [],
		result,
		result_info: { count: result.length, page, per_page: perPage, total_count: totalCount },
	});
}

function database(uuid = DATABASE_ID, name = "site-db"): Record<string, unknown> {
	return { uuid, name, version: "production" };
}

describe("resolveD1MigrationTarget", () => {
	it("preflights an explicit UUID and freezes a credential-free target", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () => apiResponse(database()));
		const resolved = await resolveD1MigrationTarget(
			{ binding: "DB" },
			{
				projectRoot: "/project",
				env: { CLOUDFLARE_API_TOKEN: TOKEN },
				overrides: { accountId: ACCOUNT_ID, d1: DATABASE_ID },
			},
			{ fetch },
		);

		expect(resolved.target).toEqual({
			kind: "d1",
			label: `${ACCOUNT_ID}/site-db/${DATABASE_ID}`,
			fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
			accountId: ACCOUNT_ID,
			resourceId: DATABASE_ID,
		});
		expect(Object.isFrozen(resolved)).toBe(true);
		expect(Object.isFrozen(resolved.target)).toBe(true);
		expect(JSON.stringify(resolved.target)).not.toContain(TOKEN);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("resolves an explicit name only when exactly one exact match exists", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
			const url = new URL(input instanceof Request ? input.url : input.toString());
			return url.searchParams.get("page") === "1"
				? listApiResponse([database(undefined, "site-db-preview")], 1, 2, 2)
				: listApiResponse([database(DATABASE_ID, "site-db")], 2, 2, 2);
		});
		const resolved = await resolveD1MigrationTarget(
			{ binding: "DB" },
			{
				projectRoot: "/project",
				env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID, CLOUDFLARE_API_TOKEN: TOKEN },
				overrides: { d1: "site-db" },
			},
			{ fetch },
		);

		expect(resolved.databaseId).toBe(DATABASE_ID);
		const firstInput = fetch.mock.calls[0]?.[0];
		expect(firstInput instanceof Request ? firstInput.url : firstInput?.toString()).toContain(
			"name=site-db",
		);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	describe("with the live list envelope, which has no total_pages (#2840)", () => {
		const resolveByName = (fetch: typeof globalThis.fetch) =>
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID, CLOUDFLARE_API_TOKEN: TOKEN },
					overrides: { d1: "site-db" },
				},
				{ fetch },
			);

		it("resolves a name from a single page", async () => {
			const fetch = vi.fn<typeof globalThis.fetch>(async () =>
				liveListApiResponse([database(DATABASE_ID, "site-db")], 1, 1),
			);

			await expect(resolveByName(fetch)).resolves.toMatchObject({ databaseId: DATABASE_ID });
			expect(fetch).toHaveBeenCalledTimes(1);
		});

		it("walks every page derived from total_count and per_page", async () => {
			const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
				const url = new URL(input instanceof Request ? input.url : input.toString());
				return url.searchParams.get("page") === "1"
					? liveListApiResponse([database(undefined, "site-db-preview")], 1, 2, 1)
					: liveListApiResponse([database(DATABASE_ID, "site-db")], 2, 2, 1);
			});

			await expect(resolveByName(fetch)).resolves.toMatchObject({ databaseId: DATABASE_ID });
			expect(fetch).toHaveBeenCalledTimes(2);
		});

		it("ignores a preview database whose name only contains the requested name", async () => {
			// `name` is a substring filter, so the page also lists `site-db-staging`.
			const fetch = vi.fn<typeof globalThis.fetch>(async () =>
				liveListApiResponse(
					[
						{
							...database("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "site-db-staging"),
							version: "preview",
						},
						database(DATABASE_ID, "site-db"),
					],
					1,
					2,
				),
			);

			await expect(resolveByName(fetch)).resolves.toMatchObject({ databaseId: DATABASE_ID });
		});

		it("still reports a missing name", async () => {
			const fetch = vi.fn<typeof globalThis.fetch>(async () => liveListApiResponse([], 1, 0));

			await expect(resolveByName(fetch)).rejects.toThrow(/No D1 database named site-db/);
		});
	});

	it("rejects duplicate exact names found on different result pages", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
			const url = new URL(input instanceof Request ? input.url : input.toString());
			const isFirstPage = url.searchParams.get("page") === "1";
			const id = isFirstPage ? DATABASE_ID : "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
			return listApiResponse([database(id, "site-db")], isFirstPage ? 1 : 2, 2, 2);
		});

		await expect(
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID, CLOUDFLARE_API_TOKEN: TOKEN },
					overrides: { d1: "site-db" },
				},
				{ fetch },
			),
		).rejects.toThrow(/more than one/i);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("rejects preview metadata returned for an explicit UUID", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			apiResponse({ ...database(), version: "preview" }),
		);

		await expect(
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_API_TOKEN: TOKEN },
					overrides: { accountId: ACCOUNT_ID, d1: DATABASE_ID },
				},
				{ fetch },
			),
		).rejects.toThrow(/preview/i);
	});

	it("uses the selected Wrangler environment and its own binding array", async () => {
		const config: WranglerMigrationConfig = {
			accountId: ACCOUNT_ID,
			d1Databases: [{ binding: "DB", databaseName: "production-db", databaseId: DATABASE_ID }],
		};
		const readWranglerConfig = vi.fn(async () => config);
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			apiResponse(database(DATABASE_ID, "production-db")),
		);
		const resolved = await resolveD1MigrationTarget(
			{ binding: "DB" },
			{
				projectRoot: "/project",
				env: { CLOUDFLARE_API_TOKEN: TOKEN },
				overrides: { wranglerConfig: "wrangler.jsonc", wranglerEnv: "production" },
			},
			{ fetch, readWranglerConfig },
		);

		expect(readWranglerConfig).toHaveBeenCalledWith(
			"/project/wrangler.jsonc",
			"production",
			"/project",
		);
		expect(resolved.target.environment).toBe("production");
	});

	it.each([
		[
			"preview ID",
			[
				{
					binding: "DB",
					databaseName: "site-db",
					databaseId: DATABASE_ID,
					previewDatabaseId: DATABASE_ID,
				},
			],
		],
		[
			"duplicate binding",
			[
				{ binding: "DB", databaseName: "one", databaseId: DATABASE_ID },
				{ binding: "DB", databaseName: "two", databaseId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" },
			],
		],
		["placeholder ID", [{ binding: "DB", databaseName: "site-db", databaseId: "<DATABASE_ID>" }]],
	])("rejects a configured %s before metadata lookup", async (_name, d1Databases) => {
		const fetch = vi.fn<typeof globalThis.fetch>();

		await expect(
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_API_TOKEN: TOKEN },
					overrides: { wranglerConfig: "wrangler.jsonc" },
				},
				{
					fetch,
					readWranglerConfig: async () => ({ accountId: ACCOUNT_ID, d1Databases }),
				},
			),
		).rejects.toThrow();
		expect(fetch).not.toHaveBeenCalled();
	});

	it("names all config flags when there is neither a selector nor a config file", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		const readWranglerConfig = vi.fn();

		await expect(
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID },
					overrides: {},
				},
				{ fetch, readWranglerConfig },
			),
		).rejects.toThrow(
			/--d1 <uuid-or-name>, --cloudflare-config <path>, or --wrangler-config <path> for the config that declares the "DB" binding/,
		);
		expect(readWranglerConfig).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it("uses --cloudflare-config and --cloudflare-mode to resolve the D1 target", async () => {
		const config: WranglerMigrationConfig = {
			accountId: ACCOUNT_ID,
			d1Databases: [{ binding: "DB", databaseName: "production-db", databaseId: DATABASE_ID }],
		};
		const readWranglerConfig = vi.fn();
		const readCloudflareConfig = vi.fn(async () => config);
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			apiResponse(database(DATABASE_ID, "production-db")),
		);
		const resolved = await resolveD1MigrationTarget(
			{ binding: "DB" },
			{
				projectRoot: "/project",
				env: { CLOUDFLARE_API_TOKEN: TOKEN },
				overrides: { cloudflareConfig: "cloudflare.config.ts", cloudflareMode: "staging" },
			},
			{ fetch, readWranglerConfig, readCloudflareConfig },
		);

		expect(readCloudflareConfig).toHaveBeenCalledWith(
			"/project/cloudflare.config.ts",
			"staging",
			"/project",
		);
		expect(readWranglerConfig).not.toHaveBeenCalled();
		expect(resolved.target.environment).toBe("staging");
	});

	it("preserves exact Wrangler environment names including surrounding whitespace", async () => {
		const readWranglerConfig = vi.fn(async () => ({
			accountId: ACCOUNT_ID,
			d1Databases: [{ binding: "DB", databaseName: "exact-db", databaseId: DATABASE_ID }],
		}));
		const readCloudflareConfig = vi.fn();
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			apiResponse(database(DATABASE_ID, "exact-db")),
		);

		const resolved = await resolveD1MigrationTarget(
			{ binding: "DB" },
			{
				projectRoot: "/project",
				env: { CLOUDFLARE_API_TOKEN: TOKEN },
				overrides: { wranglerConfig: "wrangler.jsonc", wranglerEnv: " staging " },
			},
			{ fetch, readWranglerConfig, readCloudflareConfig },
		);

		expect(readWranglerConfig).toHaveBeenCalledWith(
			"/project/wrangler.jsonc",
			" staging ",
			"/project",
		);
		expect(readCloudflareConfig).not.toHaveBeenCalled();
		expect(resolved.target.environment).toBe(" staging ");
	});

	it("defaults --cloudflare-mode to production and allows D1 bindings without databaseName", async () => {
		const config: WranglerMigrationConfig = {
			accountId: ACCOUNT_ID,
			d1Databases: [{ binding: "DB", databaseId: DATABASE_ID }],
		};
		const readCloudflareConfig = vi.fn(async () => config);
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			apiResponse(database(DATABASE_ID, "remote-only-name")),
		);
		const resolved = await resolveD1MigrationTarget(
			{ binding: "DB" },
			{
				projectRoot: "/project",
				env: { CLOUDFLARE_API_TOKEN: TOKEN },
				overrides: { cloudflareConfig: "cloudflare.config.ts" },
			},
			{ fetch, readCloudflareConfig },
		);

		expect(readCloudflareConfig).toHaveBeenCalledWith(
			"/project/cloudflare.config.ts",
			"production",
			"/project",
		);
		expect(resolved.databaseName).toBe("remote-only-name");
		expect(resolved.target.environment).toBe("production");
	});

	it("preserves non-blank --cloudflare-mode values without trimming", async () => {
		const readCloudflareConfig = vi.fn(async () => ({
			accountId: ACCOUNT_ID,
			d1Databases: [{ binding: "DB", databaseId: DATABASE_ID }],
		}));
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			apiResponse(database(DATABASE_ID, "site-db")),
		);

		const resolved = await resolveD1MigrationTarget(
			{ binding: "DB" },
			{
				projectRoot: "/project",
				env: { CLOUDFLARE_API_TOKEN: TOKEN },
				overrides: {
					cloudflareConfig: "cloudflare.config.ts",
					cloudflareMode: " staging ",
				},
			},
			{ fetch, readCloudflareConfig },
		);

		expect(readCloudflareConfig).toHaveBeenCalledWith(
			"/project/cloudflare.config.ts",
			" staging ",
			"/project",
		);
		expect(resolved.target.environment).toBe(" staging ");
	});

	it("rejects mismatched databaseName when provided in cloudflare.config.ts", async () => {
		const readCloudflareConfig = vi.fn(async () => ({
			accountId: ACCOUNT_ID,
			d1Databases: [{ binding: "DB", databaseName: "expected-db", databaseId: DATABASE_ID }],
		}));
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			apiResponse(database(DATABASE_ID, "different-remote-db")),
		);

		await expect(
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_API_TOKEN: TOKEN },
					overrides: { cloudflareConfig: "cloudflare.config.ts" },
				},
				{ fetch, readCloudflareConfig },
			),
		).rejects.toThrow(/Cloudflare D1 database metadata does not match/);
	});

	it("still rejects omitted databaseName for Wrangler configs", async () => {
		const readWranglerConfig = vi.fn(async () => ({
			accountId: ACCOUNT_ID,
			d1Databases: [{ binding: "DB", databaseId: DATABASE_ID }],
		}));
		const fetch = vi.fn<typeof globalThis.fetch>();

		await expect(
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_API_TOKEN: TOKEN },
					overrides: { wranglerConfig: "wrangler.jsonc" },
				},
				{ fetch, readWranglerConfig },
			),
		).rejects.toThrow(/database name/i);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		[
			"both config flags",
			{ wranglerConfig: "wrangler.jsonc", cloudflareConfig: "cloudflare.config.ts" },
			/not both/i,
		],
		["cloudflareMode without cloudflareConfig", { cloudflareMode: "production" }, /mode requires/i],
		[
			"cloudflareMode with wranglerConfig",
			{ wranglerConfig: "wrangler.jsonc", cloudflareMode: "production" },
			/Use --wrangler-env with --wrangler-config/i,
		],
		[
			"wranglerEnv with cloudflareConfig",
			{ cloudflareConfig: "cloudflare.config.ts", wranglerEnv: "production" },
			/Use --cloudflare-mode with --cloudflare-config/i,
		],
		[
			"JS/TS file passed to --wrangler-config",
			{ wranglerConfig: "cloudflare.config.ts" },
			/Use --cloudflare-config/i,
		],
		[
			"JSONC file passed to --cloudflare-config",
			{ cloudflareConfig: "wrangler.jsonc" },
			/Use --wrangler-config/i,
		],
		["blank --cloudflare-config", { cloudflareConfig: "   " }, /must not be empty/i],
		[
			"blank --cloudflare-mode",
			{ cloudflareConfig: "cloudflare.config.ts", cloudflareMode: "  " },
			/must not be empty/i,
		],
	])("rejects invalid flag combination: %s", async (_label, overrides, pattern) => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		const readWranglerConfig = vi.fn();
		const readCloudflareConfig = vi.fn();

		await expect(
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID },
					overrides,
				},
				{ fetch, readWranglerConfig, readCloudflareConfig },
			),
		).rejects.toThrow(pattern);
		expect(readWranglerConfig).not.toHaveBeenCalled();
		expect(readCloudflareConfig).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it("rejects conflicting explicit and configured account IDs", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		await expect(
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_API_TOKEN: TOKEN },
					overrides: {
						accountId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
						d1: DATABASE_ID,
						wranglerConfig: "wrangler.jsonc",
					},
				},
				{
					fetch,
					readWranglerConfig: async () => ({ accountId: ACCOUNT_ID, d1Databases: [] }),
				},
			),
		).rejects.toThrow(/The explicit and Wrangler config account IDs conflict\./);
		await expect(
			resolveD1MigrationTarget(
				{ binding: "DB" },
				{
					projectRoot: "/project",
					env: { CLOUDFLARE_API_TOKEN: TOKEN },
					overrides: {
						accountId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
						d1: DATABASE_ID,
						cloudflareConfig: "cloudflare.config.ts",
					},
				},
				{
					fetch,
					readCloudflareConfig: async () => ({ accountId: ACCOUNT_ID, d1Databases: [] }),
				},
			),
		).rejects.toThrow(/The explicit and Cloudflare config account IDs conflict\./);
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("loadProjectWranglerConfig", () => {
	const tempDirectories: string[] = [];

	afterEach(async () => {
		await Promise.all(
			tempDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
		);
	});

	it("uses project-local Wrangler and preserves account inheritance for a named environment", async () => {
		const cloudflarePackage = resolve(import.meta.dirname, "../..");
		const projectRoot = resolve(cloudflarePackage, "../marketplace");
		const configPath = resolve(import.meta.dirname, "../fixtures/d1-wrangler.jsonc");

		await expect(loadProjectWranglerConfig(configPath, "production", projectRoot)).resolves.toEqual(
			{
				accountId: ACCOUNT_ID,
				d1Databases: [
					{
						binding: "DB",
						databaseName: "production-db",
						databaseId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
						previewDatabaseId: undefined,
					},
				],
			},
		);
	});

	it("omits the environment when selecting the top-level configuration", async () => {
		const cloudflarePackage = resolve(import.meta.dirname, "../..");
		const projectRoot = resolve(cloudflarePackage, "../marketplace");
		const configPath = resolve(import.meta.dirname, "../fixtures/d1-wrangler.jsonc");

		await expect(loadProjectWranglerConfig(configPath, undefined, projectRoot)).resolves.toEqual({
			accountId: ACCOUNT_ID,
			d1Databases: [
				{
					binding: "DB",
					databaseName: "top-level-db",
					databaseId: DATABASE_ID,
					previewDatabaseId: undefined,
				},
			],
		});
	});

	it("loads cloudflare.config.ts via project-local @cloudflare/config and forwards mode", async () => {
		const projectRoot = await mkdtemp(join(tmpdir(), "emdash-cf-config-"));
		tempDirectories.push(projectRoot);
		await writeFile(
			join(projectRoot, "package.json"),
			JSON.stringify({ name: "site", type: "module" }),
		);
		const configModuleDir = join(projectRoot, "node_modules", "@cloudflare", "config");
		await mkdir(configModuleDir, { recursive: true });
		await writeFile(
			join(configModuleDir, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(configModuleDir, "index.mjs"),
			`export async function loadAndParseConfig(_configPath, ctx) {
	return {
		config: {
			account_id: "${ACCOUNT_ID}",
			d1_databases: [
				{
					binding: "DB",
					database_name: ctx.mode === "production" ? "prod-db" : "default-db",
					database_id: "${DATABASE_ID}",
				},
			],
		},
	};
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
		);
		const configPath = join(projectRoot, "cloudflare.config.ts");
		await writeFile(configPath, "export default {};\n");

		await expect(
			loadProjectCloudflareMigrationConfig(configPath, "production", projectRoot),
		).resolves.toEqual({
			accountId: ACCOUNT_ID,
			d1Databases: [
				{
					binding: "DB",
					databaseName: "prod-db",
					databaseId: DATABASE_ID,
					previewDatabaseId: undefined,
				},
			],
		});
	});

	it("returns an empty d1Databases list when cloudflare.config.ts has no D1 bindings", async () => {
		const projectRoot = await mkdtemp(join(tmpdir(), "emdash-cf-nod1-"));
		tempDirectories.push(projectRoot);
		await writeFile(
			join(projectRoot, "package.json"),
			JSON.stringify({ name: "site", type: "module" }),
		);
		const configModuleDir = join(projectRoot, "node_modules", "@cloudflare", "config");
		await mkdir(configModuleDir, { recursive: true });
		await writeFile(
			join(configModuleDir, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(configModuleDir, "index.mjs"),
			`export async function loadAndParseConfig() {
	return { config: { account_id: "${ACCOUNT_ID}" } };
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
		);
		const configPath = join(projectRoot, "cloudflare.config.ts");
		await writeFile(configPath, "export default {};\n");

		await expect(
			loadProjectCloudflareMigrationConfig(configPath, "production", projectRoot),
		).resolves.toEqual({
			accountId: ACCOUNT_ID,
			d1Databases: [],
		});
	});

	it("parses the real starter-cloudflare cloudflare.config.ts via installed @cloudflare/config", async () => {
		const starterDir = resolve(import.meta.dirname, "../../../../templates/starter-cloudflare");
		const configPath = join(starterDir, "cloudflare.config.ts");
		const loaded = await loadProjectCloudflareMigrationConfig(configPath, "production", starterDir);

		expect(loaded.d1Databases).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					binding: "DB",
					databaseName: expect.any(String),
				}),
			]),
		);
	});
});

describe("control-plane request URLs", () => {
	it("requests the database list for the account with the name in the query", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			listApiResponse([database(DATABASE_ID, "site-db")], 1, 1, 1),
		);
		await resolveD1MigrationTarget(
			{ binding: "DB" },
			{
				projectRoot: "/project",
				env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID, CLOUDFLARE_API_TOKEN: TOKEN },
				overrides: { d1: "site-db" },
			},
			{ fetch },
		);

		const input = fetch.mock.calls[0]![0];
		expect(input instanceof Request ? input.url : input.toString()).toBe(
			`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/d1/database?name=site-db&page=1&per_page=100`,
		);
	});
});
