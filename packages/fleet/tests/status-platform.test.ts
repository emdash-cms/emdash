import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Database } from "emdash";
import { runMigrations } from "emdash/db";
import { saveCredentials } from "emdash/internal/cli/credentials";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveFleetConfig, type LoadedFleet } from "../src/config.js";
import { localProvider, writeProjectFixture } from "../src/conformance/index.js";
import {
	FleetProviderError,
	siteSpec,
	type FleetProvider,
	type ProviderContext,
} from "../src/provider.js";
import { markRemoved } from "../src/site-database.js";
import { status } from "../src/status.js";
import { serve, stopServers, type TestServer } from "./helpers/sites.js";

const ENV = { LOCAL_PLATFORM_TOKEN: "local-token-5f1c0d9e7a" };
const REMOVED_AT = "2026-11-29T10:00:00.000Z";

/** Fails every `connectDatabase` with `failure` while it is set. */
function refusing(provider: FleetProvider, state: { failure?: Error }): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			if (property === "withContext") {
				return (context: ProviderContext) => refusing(target.withContext(context), state);
			}
			if (property === "connectDatabase" && state.failure) {
				return async () => {
					throw state.failure;
				};
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

describe("status with a provider", () => {
	let root: string;
	let configHome: string;
	let sites: Record<"bakery" | "corner" | "harbour", TestServer>;
	const refusal: { failure?: Error } = {};

	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-status-")));
		configHome = await mkdtemp(join(tmpdir(), "emdash-fleet-credentials-"));
		vi.stubEnv("XDG_CONFIG_HOME", configHome);
		refusal.failure = undefined;
		await writeProjectFixture(join(root, "site"));
		const emdash = () =>
			serve((_request, response) => {
				response.writeHead(200, { "Content-Type": "application/json" });
				response.end(JSON.stringify({ data: { product: "emdash", version: "1.6.0" } }));
			});
		sites = { bakery: await emdash(), corner: await emdash(), harbour: await emdash() };
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await stopServers();
		await rm(root, { recursive: true, force: true });
		await rm(configHome, { recursive: true, force: true });
	});

	function fleet(options: { provider?: boolean } = {}): LoadedFleet {
		return resolveFleetConfig(
			{
				name: "agency",
				...(options.provider === false
					? {}
					: {
							provider: refusing(
								localProvider({
									root: join(root, "platform"),
									credentialEnv: ["LOCAL_PLATFORM_TOKEN"],
								}),
								refusal,
							),
						}),
				defaults: { layout: "shared", project: "./site" },
				sites: {
					bakery: { url: sites.bakery.url },
					corner: { url: sites.corner.url },
					harbour: { url: sites.harbour.url, layout: "repo" },
				},
			},
			join(root, "fleet.config.ts"),
		);
	}

	/** Creates the databases of the two `shared` sites, with every core migration applied. */
	async function createDatabases(removed: string[] = []): Promise<void> {
		const loaded = fleet();
		const provider = loaded.provider!.withContext({
			env: ENV,
			fleetDir: root,
			processEnv: {},
			dryRun: false,
			log: () => {},
		});
		for (const key of ["bakery", "corner"]) {
			const spec = siteSpec(
				loaded,
				loaded.sites.find((site) => site.key === key)!,
			);
			// oxlint-disable-next-line no-await-in-loop -- two databases
			await provider.ensureDatabase(spec);
			// oxlint-disable-next-line no-await-in-loop -- as above
			const db = await provider.connectDatabase(spec);
			try {
				// oxlint-disable-next-line no-await-in-loop -- as above
				await runMigrations(db);
				// oxlint-disable-next-line no-await-in-loop -- as above
				if (removed.includes(key)) await markRemoved(db, spec, REMOVED_AT);
			} finally {
				// oxlint-disable-next-line no-await-in-loop -- as above
				await db.destroy();
			}
		}
	}

	async function addToBuild(names: string[]): Promise<void> {
		const path = join(root, "site", ".emdash", "migrations.json");
		const manifest = JSON.parse(await readFile(path, "utf8"));
		manifest.migrationSet.names.push(...names);
		await writeFile(path, JSON.stringify(manifest));
	}

	it("says for each shared site that no migration is pending and that it isn't removed", async () => {
		await createDatabases();
		const before = readFileSync(join(root, "platform", "platform.json"), "utf8");

		const result = await status(fleet(), { env: ENV });

		expect(result.provider).toBe("local");
		expect(
			result.sites.map((site) => [site.key, site.status, site.pendingMigrations, site.removed]),
		).toEqual([
			["bakery", "done", 0, false],
			["corner", "done", 0, false],
			["harbour", "done", undefined, undefined],
		]);
		expect(result.sites[2]?.steps.at(-1)).toMatchObject({ name: "platform", status: "skipped" });
		expect(readFileSync(join(root, "platform", "platform.json"), "utf8")).toBe(before);
		expect(existsSync(join(root, ".emdash"))).toBe(false);
	});

	it("counts the migrations of the build that a site's database lacks", async () => {
		await createDatabases();
		await addToBuild(["900_reviews", "901_ratings"]);

		const result = await status(fleet(), { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]?.pendingMigrations).toBe(2);
		expect(result.sites[0]?.status).toBe("done");
	});

	it("leaves the migrations out for a project that isn't built", async () => {
		await createDatabases();
		await rm(join(root, "site", ".emdash", "migrations.json"));

		const result = await status(fleet(), { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]).toMatchObject({ status: "done", removed: false });
		expect(result.sites[0]).not.toHaveProperty("pendingMigrations");
	});

	it("reports a removed site as removed when its migrations can't be read", async () => {
		await createDatabases(["bakery"]);
		const loaded = fleet();
		const db = await loaded
			.provider!.withContext({
				env: ENV,
				fleetDir: root,
				processEnv: {},
				dryRun: false,
				log: () => {},
			})
			.connectDatabase(
				siteSpec(
					loaded,
					loaded.sites.find((site) => site.key === "bakery")!,
				),
			);
		try {
			await sql`ALTER TABLE _emdash_migrations RENAME COLUMN name TO other`.execute(db);
		} finally {
			await db.destroy();
		}

		const result = await status(loaded, { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]).toMatchObject({ removed: true, removedAt: REMOVED_AT });
		expect(result.sites[0]?.steps.at(-1)).toMatchObject({
			name: "platform",
			detail: expect.stringContaining("couldn't read the site's database"),
		});
	});

	it("reports a removed site that doesn't answer as skipped, and one that still answers as removed", async () => {
		await createDatabases(["bakery", "corner"]);
		const loaded = fleet();
		await sites.corner.close();

		const result = await status(loaded, { env: ENV, timeoutMs: 2000 });

		expect(result.sites[0]).toMatchObject({
			key: "bakery",
			status: "done",
			reachable: true,
			removed: true,
			removedAt: REMOVED_AT,
		});
		expect(result.sites[1]).toMatchObject({
			key: "corner",
			status: "skipped",
			reachable: false,
			removed: true,
			removedAt: REMOVED_AT,
		});
		expect(result.sites[1]).not.toHaveProperty("error");
		expect(result.sites[1]?.steps[0]).toEqual({
			name: "health",
			status: "skipped",
			detail: `removed on ${REMOVED_AT}`,
		});
		expect(result.summary).toMatchObject({ failed: 0, skipped: 1 });
	});

	it("asks a removed site without its stored headers and its token", async () => {
		await createDatabases(["bakery"]);
		const loaded = fleet();
		for (const site of [sites.bakery, sites.corner]) {
			saveCredentials(site.url, {
				accessToken: "ec_pat_stored_token",
				refreshToken: "ec_refresh_1",
				expiresAt: new Date(Date.now() + 60_000).toISOString(),
				customHeaders: { "CF-Access-Client-Secret": "stored-secret" },
			});
		}

		const result = await status(loaded, { env: ENV, select: { sites: ["bakery", "corner"] } });

		expect(result.sites[0]).toMatchObject({ key: "bakery", status: "done", removed: true });
		expect(result.sites[0]?.steps).toEqual([
			{ name: "health", status: "done" },
			{
				name: "latest",
				status: "skipped",
				detail: "the site is marked as removed, so its token isn't sent",
			},
			{ name: "platform", status: "done" },
		]);
		expect(sites.bakery.requests.map((request) => request.path)).toEqual(["/_emdash/api/health"]);
		for (const request of sites.bakery.requests) {
			expect(request.headers).not.toHaveProperty("cf-access-client-secret");
			expect(request.headers).not.toHaveProperty("authorization");
		}
		expect(sites.corner.requests[0]?.headers["cf-access-client-secret"]).toBe("stored-secret");
		expect(sites.corner.requests.at(-1)?.headers.authorization).toBe("Bearer ec_pat_stored_token");
	});

	it("asks a removed site although a header stored for it can't be sent", async () => {
		await createDatabases(["bakery"]);
		saveCredentials(sites.bakery.url, {
			accessToken: "ec_pat_stored_token",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret": "stored\nsecret" },
		});

		const result = await status(fleet(), { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]).toMatchObject({
			key: "bakery",
			status: "done",
			removed: true,
			reachable: true,
		});
		expect(result.sites[0]?.error).toBeUndefined();
		expect(sites.bakery.requests.map((request) => request.path)).toEqual(["/_emdash/api/health"]);
	});

	it("counts every migration of the build as pending for a database that was never migrated", async () => {
		const loaded = fleet();
		const provider = loaded.provider!.withContext({
			env: ENV,
			fleetDir: root,
			processEnv: {},
			dryRun: false,
			log: () => {},
		});
		await provider.ensureDatabase(siteSpec(loaded, loaded.sites[0]!));
		const manifest = JSON.parse(
			await readFile(join(root, "site", ".emdash", "migrations.json"), "utf8"),
		);

		const result = await status(loaded, { env: ENV, select: { sites: ["bakery"] } });

		expect(manifest.migrationSet.names.length).toBeGreaterThan(0);
		expect(result.sites[0]).toMatchObject({
			status: "done",
			pendingMigrations: manifest.migrationSet.names.length,
		});
		expect(result.sites[0]).not.toHaveProperty("removed");
	});

	it("reports a removed site as skipped when something else answers at its URL", async () => {
		await createDatabases(["corner"]);
		const loaded = fleet();
		await sites.corner.close();
		const parked = await serve((_request, response) => {
			response.writeHead(200, { "Content-Type": "text/html" });
			response.end("<h1>Domain for sale</h1>");
		});
		loaded.sites.find((site) => site.key === "corner")!.url = parked.url;

		const result = await status(loaded, { env: ENV, select: { sites: ["corner"] } });

		expect(result.sites[0]).toMatchObject({ status: "skipped", reachable: true, removed: true });
		expect(result.sites[0]).not.toHaveProperty("error");
		expect(result.summary).toMatchObject({ failed: 0, skipped: 1 });
	});

	it.each([
		{ fleet: "another-agency", key: "corner" },
		{ fleet: "agency", key: "bakery" },
	])("doesn't take a removal from the marker of $fleet/$key", async (owner) => {
		await createDatabases();
		const loaded = fleet();
		const provider = loaded.provider!.withContext({
			env: ENV,
			fleetDir: root,
			processEnv: {},
			dryRun: false,
			log: () => {},
		});
		const corner = loaded.sites.find((site) => site.key === "corner")!;
		const db = await provider.connectDatabase(siteSpec(loaded, corner));
		try {
			await db
				.insertInto("options")
				.values({
					name: "emdash:fleet",
					value: JSON.stringify({ ...owner, origin: "provisioned", removedAt: REMOVED_AT }),
				})
				.execute();
		} finally {
			await db.destroy();
		}
		await sites.corner.close();

		const result = await status(loaded, {
			env: ENV,
			select: { sites: ["corner"] },
			timeoutMs: 2000,
		});

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "SITE_UNREACHABLE" },
		});
		expect(result.sites[0]).not.toHaveProperty("removed");
		expect(result.sites[0]).not.toHaveProperty("removedAt");
	});

	it("stops before it asks any site when the provider's credential is set but empty", async () => {
		await createDatabases();

		await expect(status(fleet(), { env: { LOCAL_PLATFORM_TOKEN: "" } })).rejects.toMatchObject({
			name: "FleetUsageError",
			code: "CREDENTIAL_MISSING",
			message: expect.stringContaining("LOCAL_PLATFORM_TOKEN is set but empty"),
		});

		for (const site of Object.values(sites)) expect(site.requests).toEqual([]);
	});

	it("stops the same way when the provider's credential holds only whitespace", async () => {
		await createDatabases();

		await expect(status(fleet(), { env: { LOCAL_PLATFORM_TOKEN: " \t\n" } })).rejects.toMatchObject(
			{
				name: "FleetUsageError",
				code: "CREDENTIAL_MISSING",
				message: expect.stringContaining("LOCAL_PLATFORM_TOKEN is set but holds only whitespace"),
			},
		);

		for (const site of Object.values(sites)) expect(site.requests).toEqual([]);
	});

	it.each([
		["without the provider's credential", {}, {}],
		["without a provider in the config", { provider: false }, ENV],
	])(
		"leaves both values out %s, and a removed site that doesn't answer fails",
		async (_name, config, env) => {
			await createDatabases(["corner"]);
			const loaded = fleet(config);
			await sites.corner.close();

			const result = await status(loaded, { env, timeoutMs: 2000 });

			expect(result).not.toHaveProperty("provider");
			for (const site of result.sites) {
				expect(site).not.toHaveProperty("removed");
				expect(site).not.toHaveProperty("pendingMigrations");
				expect(site.steps.map((step) => step.name)).not.toContain("platform");
			}
			expect(result.sites[1]).toMatchObject({
				status: "failed",
				error: { code: "SITE_UNREACHABLE" },
			});
		},
	);

	it("doesn't fail a site whose database it can't read", async () => {
		await createDatabases();
		refusal.failure = new Error(`denied for ${ENV.LOCAL_PLATFORM_TOKEN}`);

		const result = await status(fleet(), { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps.at(-1)).toEqual({
			name: "platform",
			status: "skipped",
			detail: "couldn't read the site's database: denied for [redacted]",
		});
		expect(result.sites[0]).not.toHaveProperty("removed");
	});

	it("sends neither its token nor its stored headers to a site whose database it couldn't read", async () => {
		await createDatabases();
		saveCredentials(sites.bakery.url, {
			accessToken: "ec_pat_stored_token",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret": "stored-secret" },
		});
		refusal.failure = new Error("denied");

		const result = await status(fleet(), { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps).toEqual([
			{ name: "health", status: "done" },
			{
				name: "latest",
				status: "skipped",
				detail: "it isn't known whether the site was removed, so its token isn't sent",
			},
			{
				name: "platform",
				status: "skipped",
				detail: "couldn't read the site's database: denied",
			},
		]);
		expect(sites.bakery.requests.map((request) => request.path)).toEqual(["/_emdash/api/health"]);
		expect(sites.bakery.requests[0]?.headers).not.toHaveProperty("authorization");
		expect(sites.bakery.requests[0]?.headers).not.toHaveProperty("cf-access-client-secret");
	});

	it("asks a site whose database it couldn't read although a header stored for it can't be sent", async () => {
		await createDatabases();
		saveCredentials(sites.bakery.url, {
			accessToken: "ec_pat_stored_token",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret": "stored\nsecret" },
		});
		refusal.failure = new Error("denied");

		const result = await status(fleet(), { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]).toMatchObject({ key: "bakery", status: "done", reachable: true });
		expect(result.sites[0]?.error).toBeUndefined();
		expect(sites.bakery.requests.map((request) => request.path)).toEqual(["/_emdash/api/health"]);
	});

	it.each([
		["a marker it can't read", { removed: "2026-11-29" }, "a fleet marker this version can't read"],
		[
			"another fleet's marker",
			{ fleet: "another-agency", key: "bakery", origin: "provisioned" },
			"another site's fleet marker",
		],
		[
			"another site's marker",
			{ fleet: "agency", key: "corner", origin: "provisioned" },
			"another site's fleet marker",
		],
	])(
		"sends neither its token nor its stored headers to a site whose database holds %s",
		async (_, marker, holds) => {
			await createDatabases();
			const loaded = fleet();
			const provider = loaded.provider!.withContext({
				env: ENV,
				fleetDir: root,
				processEnv: {},
				dryRun: false,
				log: () => {},
			});
			const bakery = loaded.sites.find((site) => site.key === "bakery")!;
			const db = await provider.connectDatabase(siteSpec(loaded, bakery));
			try {
				await db
					.insertInto("options")
					.values({ name: "emdash:fleet", value: JSON.stringify(marker) })
					.execute();
			} finally {
				await db.destroy();
			}
			saveCredentials(sites.bakery.url, {
				accessToken: "ec_pat_stored_token",
				refreshToken: "ec_refresh_1",
				expiresAt: new Date(Date.now() + 60_000).toISOString(),
				customHeaders: { "CF-Access-Client-Secret": "stored-secret" },
			});

			const result = await status(loaded, { env: ENV, select: { sites: ["bakery"] } });

			expect(result.sites[0]?.status).toBe("done");
			expect(result.sites[0]).not.toHaveProperty("removed");
			expect(result.sites[0]?.steps).toEqual([
				{ name: "health", status: "done" },
				{
					name: "latest",
					status: "skipped",
					detail: "it isn't known whether the site was removed, so its token isn't sent",
				},
				{
					name: "platform",
					status: "skipped",
					detail: `the site's database holds ${holds}, so it isn't known whether the site was removed`,
				},
			]);
			expect(sites.bakery.requests.map((request) => request.path)).toEqual(["/_emdash/api/health"]);
			expect(sites.bakery.requests[0]?.headers).not.toHaveProperty("authorization");
			expect(sites.bakery.requests[0]?.headers).not.toHaveProperty("cf-access-client-secret");
		},
	);

	it("says so too when a stored header couldn't have been sent", async () => {
		await createDatabases();
		sites.bakery = await serve((_request, response) => {
			response.writeHead(302, { Location: "https://access.example.com/login" });
			response.end();
		});
		saveCredentials(sites.bakery.url, {
			accessToken: "ec_pat_stored_token",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret": "stored\r\nX-Injected: 1" },
		});
		refusal.failure = new Error("denied");

		const result = await status(fleet(), { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]?.error).toMatchObject({
			code: "NOT_EMDASH",
			message: expect.stringContaining("the headers stored for the site weren't sent"),
		});
	});

	const notEmdash =
		"the site's database doesn't have EmDash's tables, so it isn't known whether the site was removed";

	it.each<[string, (db: Kysely<Database>) => Promise<void>, string]>([
		["has no tables", async () => {}, notEmdash],
		[
			"holds another application's tables",
			(db) => db.schema.createTable("notes").addColumn("id", "integer").execute(),
			notEmdash,
		],
		[
			"lost its options table",
			async (db) => {
				await runMigrations(db);
				await db.schema.dropTable("options").execute();
			},
			"couldn't read the site's database: no such table: options",
		],
	])(
		"sends neither its token nor its stored headers to a site whose database %s",
		async (_, prepare, detail) => {
			const loaded = fleet();
			const provider = loaded.provider!.withContext({
				env: ENV,
				fleetDir: root,
				processEnv: {},
				dryRun: false,
				log: () => {},
			});
			const spec = siteSpec(
				loaded,
				loaded.sites.find((site) => site.key === "bakery")!,
			);
			await provider.ensureDatabase(spec);
			const db = await provider.connectDatabase(spec);
			try {
				await prepare(db);
			} finally {
				await db.destroy();
			}
			saveCredentials(sites.bakery.url, {
				accessToken: "ec_pat_stored_token",
				refreshToken: "ec_refresh_1",
				expiresAt: new Date(Date.now() + 60_000).toISOString(),
				customHeaders: { "CF-Access-Client-Secret": "stored-secret" },
			});

			const result = await status(loaded, { env: ENV, select: { sites: ["bakery"] } });

			expect(result.sites[0]?.status).toBe("done");
			expect(result.sites[0]).not.toHaveProperty("removed");
			expect(result.sites[0]?.steps.at(-1)).toEqual({
				name: "platform",
				status: "skipped",
				detail,
			});
			expect(sites.bakery.requests.map((request) => request.path)).toEqual(["/_emdash/api/health"]);
			expect(sites.bakery.requests[0]?.headers).not.toHaveProperty("authorization");
			expect(sites.bakery.requests[0]?.headers).not.toHaveProperty("cf-access-client-secret");
		},
	);

	it("says that the stored headers weren't sent when such a site answers only with them", async () => {
		await createDatabases();
		sites.bakery = await serve((request, response) => {
			if (request.headers["cf-access-client-secret"] === "stored-secret") {
				response.writeHead(200, { "Content-Type": "application/json" });
				response.end(JSON.stringify({ data: { product: "emdash", version: "1.6.0" } }));
				return;
			}
			response.writeHead(302, { Location: "https://access.example.com/login" });
			response.end();
		});
		saveCredentials(sites.bakery.url, {
			accessToken: "ec_pat_stored_token",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret": "stored-secret" },
		});
		refusal.failure = new Error("denied");

		const result = await status(fleet(), { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]).toMatchObject({
			key: "bakery",
			status: "failed",
			error: { code: "NOT_EMDASH" },
		});
		expect(result.sites[0]?.error?.message).toContain(
			"the headers stored for the site weren't sent, because it isn't known whether the site was removed",
		);
		expect(sites.bakery.requests.map((request) => request.path)).toEqual(["/_emdash/api/health"]);
	});

	it("says that the stored headers weren't sent when such a site gives no answer", async () => {
		await createDatabases();
		await sites.bakery.close();
		saveCredentials(sites.bakery.url, {
			accessToken: "ec_pat_stored_token",
			refreshToken: "ec_refresh_1",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret": "stored-secret" },
		});
		refusal.failure = new Error("denied");

		const result = await status(fleet(), { env: ENV, select: { sites: ["bakery"] } });

		expect(result.sites[0]).toMatchObject({
			key: "bakery",
			status: "failed",
			error: { code: "SITE_UNREACHABLE" },
		});
		expect(result.sites[0]?.error?.message).toContain(
			"the headers stored for the site weren't sent, because it isn't known whether the site was removed",
		);
	});

	it("stops reading the platform after it refused a request for its rate", async () => {
		await createDatabases();
		refusal.failure = new FleetProviderError("RATE_LIMITED", "The platform refused it.", {
			retryAfterSeconds: 30,
		});

		const result = await status(fleet(), { env: ENV, concurrency: 1 });

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			version: "1.6.0",
			error: { code: "RATE_LIMITED" },
		});
		expect(result.sites[1]?.status).toBe("done");
		expect(result.sites[1]?.steps.at(-1)).toEqual({
			name: "platform",
			status: "skipped",
			detail: "not read after the rate limit",
		});
	});
});
