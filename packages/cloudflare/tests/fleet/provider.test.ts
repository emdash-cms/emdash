import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
	FleetProviderError,
	FleetUsageError,
	resolveFleetConfig,
	siteSpec,
	type FleetProvider,
	type LoadedFleet,
	type ProviderContext,
	type SiteEntry,
	type SiteSpec,
} from "@emdash-cms/fleet";
import { FIXTURE_VERSION, writeProjectFixture } from "@emdash-cms/fleet/conformance";
import { parse as parseJsonc } from "jsonc-parser";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CloudflareApi, DEFAULT_REQUEST_BUDGET } from "../../src/fleet/api.js";
import { workerConfigPath } from "../../src/fleet/build-output.js";
import {
	createCloudflareProvider,
	defaultDependencies,
	type CloudflareFleetOptions,
} from "../../src/fleet/provider.js";
import { writeBuildOutput } from "./build-output-fixture.js";
import { evaluateCloudflareConfig } from "./cloudflare-config-fixture.js";
import { FakeCloudflare, type RecordedCall } from "./fake-cloudflare.js";

const SESSION_NAMESPACE = "0f2ac74b498b48028cb68387c421e279";
/** A made-up token as a two-line CI secret or a misquoted env file would give it. */
const TWO_LINE_TOKEN = "abc123SECRET\nline2part  ";

async function failureOf(work: Promise<unknown>): Promise<Error & { code?: string }> {
	try {
		await work;
	} catch (error) {
		if (error instanceof Error) return error;
	}
	throw new Error("expected the operation to fail");
}

describe("the Cloudflare fleet provider", () => {
	let root: string;
	let account: FakeCloudflare;
	/** A clock that only waiting moves. */
	let time: number;
	let waits: number[];
	let sentAt: number[];

	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-cloudflare-")));
		account = new FakeCloudflare();
		time = Date.UTC(2026, 10, 28, 9);
		waits = [];
		sentAt = [];
		await writeProjectFixture(join(root, "site"));
		await writeBuildConfig({});
	});

	afterEach(async () => {
		account.close();
		await rm(root, { recursive: true, force: true });
	});

	async function writeBuildConfig(extra: Record<string, unknown>): Promise<void> {
		await mkdir(join(root, "site", "dist", "server"), { recursive: true });
		await writeFile(
			join(root, "site", "dist", "server", "wrangler.json"),
			JSON.stringify({
				name: "shared-project",
				main: "entry.mjs",
				compatibility_date: "2026-01-01",
				compatibility_flags: ["nodejs_compat"],
				assets: { directory: "../client", binding: "ASSETS" },
				d1_databases: [{ binding: "DB", database_name: "shared-project" }],
				r2_buckets: [{ binding: "MEDIA", bucket_name: "shared-project-media" }],
				kv_namespaces: [{ binding: "SESSION" }],
				vars: { PUBLIC_REGION: "eu" },
				routes: [{ pattern: "www.shared-project.example.com", custom_domain: true }],
				...extra,
			}),
		);
	}

	function provider(
		options: Partial<CloudflareFleetOptions> = {},
		context: Partial<ProviderContext> = {},
		runWrangler = account.runWrangler,
		runCf = account.runCf,
	): FleetProvider {
		return createCloudflareProvider(
			{ accountId: account.accountId, ...options },
			{
				fetch: async (input, init) => {
					sentAt.push(time);
					return account.fetch(input, init);
				},
				now: () => time,
				sleep: async (milliseconds) => {
					waits.push(milliseconds);
					time += milliseconds;
				},
				runWrangler,
				runCf,
			},
		).withContext({
			env: { CLOUDFLARE_API_TOKEN: account.token },
			fleetDir: root,
			processEnv: { PATH: "/usr/bin" },
			dryRun: false,
			log: () => {},
			...context,
		});
	}

	function fleet(sites: Record<string, Partial<SiteEntry>> = { bakery: {} }): LoadedFleet {
		return resolveFleetConfig(
			{
				name: "agency",
				defaults: { layout: "shared", project: "./site" },
				sites: Object.fromEntries(
					Object.entries(sites).map(([key, entry]) => [
						key,
						{ url: `https://${key}.example.com`, ...entry },
					]),
				),
			},
			join(root, "fleet.config.ts"),
		);
	}

	function spec(key = "bakery", sites?: Record<string, Partial<SiteEntry>>): SiteSpec {
		const loaded = fleet(sites ?? { [key]: {} });
		return siteSpec(
			loaded,
			loaded.sites.find((site) => site.key === key)!,
		);
	}

	const build = () => ({ projectDir: join(root, "site"), version: FIXTURE_VERSION });

	async function createStorage(cloudflare: FleetProvider, site: SiteSpec): Promise<void> {
		await cloudflare.ensureDatabase(site);
		await cloudflare.ensureMediaStorage(site);
		await cloudflare.ensureSessionStore(site);
		await cloudflare.ensureOtherStorage(site, build());
	}

	async function deployed(cloudflare: FleetProvider, site: SiteSpec) {
		await createStorage(cloudflare, site);
		const config = await cloudflare.writeDeployConfig(site, build());
		return { config, ...(await cloudflare.deploy(site, config.path)) };
	}

	function changes(): Pick<RecordedCall, "method" | "path" | "body">[] {
		return account.changes().map(({ method, path, body }) => ({ method, path, body }));
	}

	const accountPath = () => `/accounts/${account.accountId}`;

	const operatorShellKept = {
		PATH: "/usr/bin",
		HOME: "/home/operator",
		HTTPS_PROXY: "http://proxy.example.com:3128",
		CFLAGS: "-O2",
		__CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x0",
	};
	/** An operator's shell whose Cloudflare and Wrangler settings would redirect a deploy. */
	const operatorShell = {
		...operatorShellKept,
		CLOUDFLARE_API_TOKEN: "made-up-shell-token",
		CLOUDFLARE_CI_OVERRIDE_WORKER_NAME: "ci-project",
		WRANGLER_CI_OVERRIDE_NAME: "ci-project",
		CLOUDFLARE_API_BASE_URL: "https://api.example.com/client/v4",
		cf_api_base_url: "https://api.example.com/client/v4",
		CLOUDFLARE_API_HEADERS: '{"Authorization":"Bearer made-up-other-token"}',
		WRANGLER_LOG_SANITIZE: "false",
		Wrangler_Hide_Banner: "false",
		CLOUDFLARE_ENV: "production",
		CLOUDFLARE_API_KEY: "made-up-global-key",
		Cloudflare_Email: "ops@example.com",
		DO_NOT_TRACK: "0",
	};
	const fleetToolEnv = () => ({
		CLOUDFLARE_API_TOKEN: account.token,
		CLOUDFLARE_ACCOUNT_ID: account.accountId,
		WRANGLER_LOG_SANITIZE: "true",
		WRANGLER_HIDE_BANNER: "true",
		WRANGLER_SEND_METRICS: "false",
		DO_NOT_TRACK: "1",
	});

	describe("requests", () => {
		it("creates each resource with the site's name and the configured location", async () => {
			const cloudflare = provider({ d1Location: "weur" });
			const site = spec();

			await createStorage(cloudflare, site);

			expect(changes()).toEqual([
				{
					method: "POST",
					path: `${accountPath()}/d1/database`,
					body: { name: "emdash-bakery", primary_location_hint: "weur" },
				},
				{
					method: "POST",
					path: `${accountPath()}/r2/buckets`,
					body: { name: "emdash-bakery-media", locationHint: "weur" },
				},
				{
					method: "POST",
					path: `${accountPath()}/storage/kv/namespaces`,
					body: { title: "emdash-bakery-session" },
				},
			]);
			expect(new Set(account.calls.map((call) => call.authorization))).toEqual(
				new Set([`Bearer ${account.token}`]),
			);
		});

		it("gives the bucket its own location, and sends no hint when none is configured", async () => {
			await createStorage(provider({ d1Location: "weur", r2Location: "eeur" }), spec());
			await createStorage(provider(), spec("corner"));

			const bodies = changes().map((call) => call.body);
			expect(bodies).toContainEqual({ name: "emdash-bakery-media", locationHint: "eeur" });
			expect(bodies).toContainEqual({ name: "emdash-corner" });
			expect(bodies).toContainEqual({ name: "emdash-corner-media" });
		});

		it("uses a resource that exists under the site's exact name, and creates none", async () => {
			const first = provider();
			await createStorage(first, spec("bakery-two"));
			const existing = await first.ensureDatabase(spec());
			const created = changes().length;

			const again = await provider().ensureDatabase(spec());

			expect(again).toEqual({ ...existing, created: false });
			expect(again.id).not.toBe((await first.ensureDatabase(spec("bakery-two"))).id);
			expect(changes()).toHaveLength(created);
		});

		it("uses the resource another run created between its lookup and its create", async () => {
			const racing = provider();
			const site = spec();
			account.failNext(
				(call) => call.method === "POST" && call.path.endsWith("/d1/database"),
				() => {
					account.createDatabase("emdash-bakery");
					return Response.json(
						{
							success: false,
							errors: [{ code: 7502, message: "A database with that name already exists" }],
							messages: [],
							result: null,
						},
						{ status: 400 },
					);
				},
			);

			const ref = await racing.ensureDatabase(site);

			expect(ref).toMatchObject({ name: "emdash-bakery", created: false });
			expect(account.databases.size).toBe(1);
		});

		it("takes a new resource's ID from the answer to its creation, before the list shows it", async () => {
			const emptyList = () =>
				Response.json({ success: true, errors: [], messages: [], result: [], result_info: {} });
			account.failNext(
				(call) =>
					call.method === "GET" && call.path.endsWith("/d1/database") && account.databases.size > 0,
				emptyList,
			);
			account.failNext(
				(call) =>
					call.method === "GET" &&
					call.path.endsWith("/storage/kv/namespaces") &&
					account.namespaces.size > 0,
				emptyList,
			);
			const cloudflare = provider();

			const database = await cloudflare.ensureDatabase(spec());
			const sessions = await cloudflare.ensureSessionStore(spec());

			expect(database).toMatchObject({ created: true, id: [...account.databases.keys()][0] });
			expect(sessions).toMatchObject({ created: true, id: [...account.namespaces.keys()][0] });
		});

		it("attaches the hostname as a custom domain on its zone, and sets the Cron Trigger", async () => {
			const cloudflare = provider();
			const site = spec("shop", { shop: { url: "https://shop.bakery.example.com" } });
			await deployed(cloudflare, site);
			const before = changes().length;

			await cloudflare.removeSchedule(site);
			await cloudflare.ensureSchedule(site);
			await cloudflare.attachDomain(site);

			expect(changes().slice(before)).toEqual([
				{ method: "PUT", path: `${accountPath()}/workers/scripts/emdash-shop/schedules`, body: [] },
				{
					method: "PUT",
					path: `${accountPath()}/workers/scripts/emdash-shop/schedules`,
					body: [{ cron: "* * * * *" }],
				},
				{
					method: "PUT",
					path: `${accountPath()}/workers/domains`,
					body: {
						hostname: "shop.bakery.example.com",
						service: "emdash-shop",
						zone_id: "zone-example-com",
						environment: "production",
					},
				},
			]);
		});

		it("stops at a hostname the account has no zone for", async () => {
			const site = spec("shop", { shop: { url: "https://shop.example.org" } });

			await expect(provider().attachDomain(site)).rejects.toThrow(
				"The account has no zone for shop.example.org",
			);
			expect(changes()).toEqual([]);
		});

		it("detaches only the site's own domain when the API lists other domains too", async () => {
			for (const [id, hostname, service] of [
				["own", "bakery.example.com", "emdash-bakery"],
				["other-site", "florist.example.com", "emdash-florist"],
				["same-worker", "www.bakery.example.com", "emdash-bakery"],
				["same-hostname", "bakery.example.com", "emdash-bakery-production"],
			] as const) {
				account.domains.set(id, { id, hostname, service, zone_id: "zone-example-com" });
			}
			const answer = account.fetch;
			vi.spyOn(account, "fetch").mockImplementation((input, init) => {
				const url = new URL(input instanceof Request ? input.url : input);
				if (url.pathname.endsWith("/workers/domains")) url.search = "";
				return answer(url, init);
			});

			await provider().detachDomain(spec());

			expect([...account.domains.keys()]).toEqual(["other-site", "same-worker", "same-hostname"]);
		});

		it("uploads a seed's media to the site's bucket with its content type", async () => {
			const cloudflare = provider();
			const site = spec();
			await cloudflare.ensureMediaStorage(site);
			const storage = await cloudflare.connectMediaStorage(site);

			await storage.upload({
				key: "seed/hero image.png",
				body: new Uint8Array([137, 80, 78, 71]),
				contentType: "image/png",
			});

			const upload = account.calls.find((call) => call.method === "PUT")!;
			expect(upload.path).toBe(
				`${accountPath()}/r2/buckets/emdash-bakery-media/objects/seed/hero image.png`,
			);
			expect(upload.contentType).toBe("image/png");
			expect(account.buckets.get("emdash-bakery-media")?.get("seed/hero image.png")).toEqual(
				new Uint8Array([137, 80, 78, 71]),
			);
		});

		it.each([
			["..", (databaseId: string) => `seed/../../../../../d1/database/${databaseId}`],
			[".", () => "."],
		])(
			"refuses an object key with a %s segment, and sends no request for it",
			async (_, keyFor) => {
				const cloudflare = provider();
				const site = spec();
				await cloudflare.ensureDatabase(site);
				await cloudflare.ensureMediaStorage(site);
				const [databaseId] = account.databases.keys();
				const key = keyFor(databaseId!);
				account.buckets.get(site.names.mediaStorage)!.set(key, new Uint8Array([1]));
				const sent = account.calls.length;

				const error = await failureOf(cloudflare.deleteResources(site, ["mediaStorage"]));

				expect(error.code).toBe("PLATFORM_ERROR");
				expect(error.message).toContain(`The object ${key} `);
				expect(error.message).toContain(
					"Delete that object in the Cloudflare dashboard, then run the command again.",
				);
				expect(account.calls.slice(sent).filter((call) => call.method !== "GET")).toEqual([]);
				expect(account.databases.has(databaseId!)).toBe(true);
			},
		);

		it("lists a database whose key continues a site's key, unless that site's Worker binds it", async () => {
			await writeBuildConfig({
				d1_databases: [
					{ binding: "DB", database_name: "shared-project" },
					{ binding: "ANALYTICS", database_name: "shared-analytics" },
				],
			});
			const cloudflare = provider();
			await deployed(cloudflare, spec());
			account.createDatabase("emdash-bakery-two");

			expect((await cloudflare.listSiteKeys("emdash")).toSorted()).toEqual([
				"bakery",
				"bakery-two",
			]);
		});
	});

	describe("limits", () => {
		it("counts the account's Workers and the custom domains on the site's zone", async () => {
			const cloudflare = provider();
			await deployed(cloudflare, spec("corner"));
			await cloudflare.attachDomain(spec("corner"));

			expect(await cloudflare.checkLimits(spec())).toEqual({
				ok: true,
				limits: [
					{ name: "Workers", used: 1, limit: 500 },
					{ name: "custom domains on example.com", used: 1, limit: 100 },
				],
			});
		});

		it("says a new site doesn't fit a full account, and that an existing one still does", async () => {
			const cloudflare = provider({ limits: { workers: 1 } });
			await deployed(cloudflare, spec("corner"));

			expect((await cloudflare.checkLimits(spec())).ok).toBe(false);
			expect((await cloudflare.checkLimits(spec("corner"))).ok).toBe(true);
		});

		it("says a new hostname doesn't fit a zone that is full", async () => {
			const cloudflare = provider({ limits: { customDomainsPerZone: 1 } });
			await deployed(cloudflare, spec("corner"));
			await cloudflare.attachDomain(spec("corner"));

			expect(await cloudflare.checkLimits(spec())).toMatchObject({
				ok: false,
				limits: [{ name: "Workers" }, { name: "custom domains on example.com", used: 1, limit: 1 }],
			});
		});

		it("reads a zone's custom domains with one request, however many there are", async () => {
			for (let index = 0; index < 100; index++) {
				account.attachDomain(`site-${index}.example.com`, "another-worker", "zone-example-com");
			}

			const report = await provider().checkLimits(spec());

			expect(report).toMatchObject({ ok: false, limits: [{}, { used: 100, limit: 100 }] });
			expect(account.calls.filter((call) => call.path.endsWith("/workers/domains"))).toHaveLength(
				1,
			);
		});

		it("stops at a hostname that is attached to another Worker, and leaves it there", async () => {
			const cloudflare = provider();
			await deployed(cloudflare, spec("corner"));
			await deployed(cloudflare, spec());
			account.attachDomain("bakery.example.com", "emdash-corner", "zone-example-com");

			for (const refused of [cloudflare.checkLimits(spec()), cloudflare.attachDomain(spec())]) {
				// oxlint-disable-next-line no-await-in-loop -- two calls, one after the other
				expect((await failureOf(refused)).message).toContain(
					"bakery.example.com is attached to the Worker emdash-corner",
				);
			}
			expect(Array.from(account.domains.values(), (domain) => domain.service)).toEqual([
				"emdash-corner",
			]);
		});
	});

	describe("the request budget", () => {
		function mostInAnyWindow(windowMs: number): number {
			return Math.max(
				...sentAt.map(
					(start) => sentAt.filter((sent) => sent >= start && sent < start + windowMs).length,
				),
			);
		}

		it("never sends more requests in a window than the budget allows", async () => {
			const cloudflare = provider({ requestBudget: { requests: 4, windowSeconds: 60 } });

			await deployed(cloudflare, spec());

			expect(sentAt.length).toBeGreaterThan(8);
			expect(mostInAnyWindow(60_000)).toBeLessThanOrEqual(4);
			expect(waits.length).toBeGreaterThan(0);
		});

		it("doesn't wait while the budget has room", async () => {
			await deployed(provider(), spec());

			expect(waits).toEqual([]);
		});

		it("counts the D1 queries and the uploads against the same budget", async () => {
			const cloudflare = provider({ requestBudget: { requests: 3, windowSeconds: 60 } });
			const site = spec();
			await cloudflare.ensureDatabase(site);
			await cloudflare.ensureMediaStorage(site);
			sentAt.length = 0;

			const db = await cloudflare.connectDatabase(site);
			await db
				.selectFrom("sqlite_master" as never)
				.selectAll()
				.execute();
			await db
				.selectFrom("sqlite_master" as never)
				.selectAll()
				.execute();
			await db.destroy();
			const storage = await cloudflare.connectMediaStorage(site);
			await storage.upload({ key: "a.txt", body: new Uint8Array([1]), contentType: "text/plain" });
			await storage.upload({ key: "b.txt", body: new Uint8Array([2]), contentType: "text/plain" });

			expect(sentAt.length).toBeGreaterThanOrEqual(5);
			expect(mostInAnyWindow(60_000)).toBeLessThanOrEqual(3);
		});

		it("sets requests aside for the migration process before it starts", async () => {
			const cloudflare = provider({ requestBudget: { requests: 700, windowSeconds: 300 } });
			const site = spec();
			await cloudflare.ensureDatabase(site);

			await cloudflare.beforeMigrate!(site, { pending: 90, total: 90 });
			expect(waits).toEqual([]);
			await cloudflare.ensureMediaStorage(site);
			await cloudflare.beforeMigrate!(site, { pending: 90, total: 90 });

			expect(waits.reduce((sum, wait) => sum + wait, 0)).toBeGreaterThanOrEqual(300_000);
		});

		it("sets less aside when few migrations are pending", async () => {
			const cloudflare = provider({ requestBudget: { requests: 700, windowSeconds: 300 } });

			await cloudflare.beforeMigrate!(spec(), { pending: 2, total: 90 });
			await cloudflare.beforeMigrate!(spec(), { pending: 2, total: 90 });
			await cloudflare.beforeMigrate!(spec(), { pending: 2, total: 90 });

			expect(waits).toEqual([]);
		});

		it("waits as long as a response's Ratelimit header says when nothing is left", async () => {
			const cloudflare = provider();
			account.ratelimitHeader = '"default";r=0;t=30';
			// A lookup and the create: each answer says nothing is left.
			await cloudflare.ensureMediaStorage(spec());
			expect(waits).toEqual([30_000]);
			account.ratelimitHeader = '"default";r=40;t=30';

			await cloudflare.ensureMediaStorage(spec("corner"));

			expect(waits).toEqual([30_000, 30_000]);
		});

		it("says on stderr how long requests wait, once for those that wait together, and nothing about a short wait", async () => {
			const written = vi.spyOn(process.stderr, "write").mockReturnValue(true);
			let clock = 0;
			const api = new CloudflareApi(
				account.token,
				{ requests: 10, windowSeconds: 300 },
				{
					...defaultDependencies,
					now: () => clock,
					sleep: async (milliseconds) => {
						const until = clock + milliseconds;
						await Promise.resolve();
						clock = Math.max(clock, until);
					},
				},
			);
			try {
				await api.reserve(10);
				clock = 60_000;

				await Promise.all([api.reserve(), api.reserve(), api.reserve()]);

				expect(clock).toBe(300_000);
				expect(written.mock.calls).toEqual([
					["emdash-fleet: waiting 240 seconds to stay within Cloudflare's API rate limit\n"],
				]);

				clock = 596_000;
				await api.reserve(10);

				expect(clock).toBe(600_000);
				expect(written).toHaveBeenCalledOnce();

				written.mockClear();
				clock = 1_000_000;
				await api.reserve(5);
				clock = 1_100_000;
				await api.reserve(5);
				clock = 1_290_000;
				await Promise.all([api.reserve(5), api.reserve(10)]);

				expect(written.mock.calls.slice(0, 2).map(([line]) => line)).toEqual([
					expect.stringContaining("waiting 10 seconds"),
					expect.stringContaining("waiting 110 seconds"),
				]);
			} finally {
				written.mockRestore();
			}
		});

		it("gives a database query its full time after a wait for the budget", async () => {
			vi.useFakeTimers();
			try {
				const cloudflare = createCloudflareProvider(
					{ accountId: account.accountId, requestBudget: { requests: 2, windowSeconds: 60 } },
					{
						fetch: async (input, init) => {
							init?.signal?.throwIfAborted();
							return account.fetch(input, init);
						},
						now: () => Date.now(),
						sleep: (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
						runWrangler: account.runWrangler,
						runCf: account.runCf,
					},
				).withContext({
					env: { CLOUDFLARE_API_TOKEN: account.token },
					fleetDir: root,
					processEnv: {},
					dryRun: false,
					log: () => {},
				});
				const settle = async <Result>(work: Promise<Result>): Promise<Result> => {
					const state = { pending: true };
					const settled = work.finally(() => {
						state.pending = false;
					});
					settled.catch(() => {});
					// oxlint-disable-next-line no-await-in-loop -- moves the clock until the work ends
					while (state.pending) await vi.advanceTimersByTimeAsync(10_000);
					return settled;
				};
				account.createDatabase("emdash-bakery");
				const db = await settle(cloudflare.connectDatabase(spec()));
				await settle(sql`select 1`.execute(db));

				const waited = await settle(sql<{ one: number }>`select 1 as one`.execute(db));

				expect(waited.rows).toEqual([{ one: 1 }]);
				await db.destroy();
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe("a refused request", () => {
		it("stops with the retry time and isn't sent again", async () => {
			account.rateLimitNext((call) => call.path.endsWith("/r2/buckets"), 42);

			const refusal = await failureOf(provider().ensureMediaStorage(spec()));

			expect(refusal).toBeInstanceOf(FleetProviderError);
			expect(refusal).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 42 });
			expect(refusal.message).toContain("Run the command again in 42 seconds");
			expect(account.calls.filter((call) => call.path.endsWith("/r2/buckets"))).toHaveLength(1);
			expect(account.buckets.size).toBe(0);
		});

		it("waits out the retry time before it sends the next request", async () => {
			const cloudflare = provider();
			account.rateLimitNext((call) => call.path.endsWith("/r2/buckets"), 42);
			await failureOf(cloudflare.ensureMediaStorage(spec()));

			await cloudflare.ensureMediaStorage(spec());

			expect(waits).toEqual([42_000]);
			expect(account.buckets.size).toBe(1);
		});

		it("stops a database query with the rate limit, not as a failed write", async () => {
			const cloudflare = provider();
			const site = spec();
			await cloudflare.ensureDatabase(site);
			const db = await cloudflare.connectDatabase(site);
			await db.schema.createTable("probe").addColumn("id", "text").execute();
			account.rateLimitNext((call) => call.path.endsWith("/query"), 17);

			await expect(
				db
					.insertInto("probe" as never)
					.values({ id: "one" } as never)
					.execute(),
			).rejects.toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 17 });
			await db.destroy();
		});

		it("stops an upload with the rate limit", async () => {
			const cloudflare = provider();
			await cloudflare.ensureMediaStorage(spec());
			const storage = await cloudflare.connectMediaStorage(spec());
			account.rateLimitNext((call) => call.method === "PUT", 9);

			await expect(
				storage.upload({ key: "a.txt", body: new Uint8Array([1]), contentType: "text/plain" }),
			).rejects.toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 9 });
		});

		it("names why the connection failed, for a call and an upload", async () => {
			const cloudflare = provider();
			const site = spec();
			await createStorage(cloudflare, site);
			const storage = await cloudflare.connectMediaStorage(site);
			const lost = () => {
				throw new TypeError("fetch failed", {
					cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }),
				});
			};

			account.failNext((call) => call.path.includes("/r2/buckets"), lost);
			await expect(cloudflare.ensureMediaStorage(site)).rejects.toMatchObject({
				code: "PLATFORM_ERROR",
				message: expect.stringMatching(
					/^Cloudflare API GET .* got no answer: fetch failed \(ENOTFOUND\)$/,
				),
			});
			account.failNext((call) => call.method === "PUT", lost);
			await expect(
				storage.upload({ key: "a.txt", body: new Uint8Array([1]), contentType: "text/plain" }),
			).rejects.toMatchObject({
				code: "PLATFORM_ERROR",
				message: expect.stringMatching(/a\.txt got no answer: fetch failed \(ENOTFOUND\)$/),
			});
		});

		it("names a cause that has no code", async () => {
			const cloudflare = provider();
			const site = spec();
			account.failNext(
				(call) => call.path.includes("/r2/buckets"),
				() => {
					throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
				},
			);

			await expect(cloudflare.ensureMediaStorage(site)).rejects.toMatchObject({
				message: expect.stringMatching(/got no answer: fetch failed \(unexpected redirect\)$/),
			});
		});

		it("keeps the token out of the error when Cloudflare's answer repeats it", async () => {
			account.failNext(
				(call) => call.path.endsWith("/d1/database") && call.method === "POST",
				() =>
					Response.json(
						{
							success: false,
							errors: [{ code: 10000, message: `Authentication error for ${account.token}` }],
						},
						{ status: 403 },
					),
			);

			const error = await failureOf(provider().ensureDatabase(spec()));

			expect(error.message).toContain("POST /accounts/");
			expect(error.message).toContain("HTTP 403: 10000 Authentication error for [redacted]");
			expect(error.message).not.toContain(account.token);
		});

		it("says the token is missing without sending a request", async () => {
			const cloudflare = provider({}, { env: {} });

			await expect(cloudflare.ensureDatabase(spec())).rejects.toMatchObject({
				code: "CREDENTIAL_MISSING",
			});
			expect(account.calls).toEqual([]);
		});
	});

	describe("the token", () => {
		it("sends a token with a line break at its end without it, to the API and to Wrangler", async () => {
			const sent = vi.spyOn(account, "fetch");
			const cloudflare = provider({}, { env: { CLOUDFLARE_API_TOKEN: `${account.token}\r\n` } });

			await deployed(cloudflare, spec());

			const authorizations = sent.mock.calls.map(
				([, init]) => (init?.headers as Record<string, string> | undefined)?.authorization,
			);
			expect(authorizations.length).toBeGreaterThan(0);
			expect(new Set(authorizations)).toEqual(new Set([`Bearer ${account.token}`]));
			expect(account.wranglerRuns[0]?.env.CLOUDFLARE_API_TOKEN).toBe(account.token);
		});

		it("takes a token of only whitespace for a missing one, and sends no request", async () => {
			const cloudflare = provider({}, { env: { CLOUDFLARE_API_TOKEN: " \t\r\n" } });

			await expect(cloudflare.ensureDatabase(spec())).rejects.toMatchObject({
				code: "CREDENTIAL_MISSING",
			});
			expect(account.calls).toEqual([]);
		});

		it("refuses a token that no header can carry before it sends a request, and doesn't print it", () => {
			let refusal: unknown;
			try {
				provider({}, { env: { CLOUDFLARE_API_TOKEN: TWO_LINE_TOKEN } });
			} catch (error) {
				refusal = error;
			}

			expect(refusal).toBeInstanceOf(FleetUsageError);
			expect(refusal).toMatchObject({
				code: "CREDENTIAL_UNSENDABLE",
				message: expect.stringContaining("CLOUDFLARE_API_TOKEN holds a line break"),
			});
			expect((refusal as Error).message).not.toContain("abc123SECRET");
			expect((refusal as Error).message).not.toContain("line2part");
			expect(account.calls).toEqual([]);
		});

		it("hides the token where fetch quotes it without the whitespace at its ends", () => {
			let quoted = "";
			try {
				new Headers().append("authorization", `Bearer ${TWO_LINE_TOKEN}`);
			} catch (error) {
				quoted = (error as Error).message;
			}
			expect(quoted).toContain("abc123SECRET\nline2part");
			const api = new CloudflareApi(TWO_LINE_TOKEN, DEFAULT_REQUEST_BUDGET, defaultDependencies);

			const redacted = api.redact(quoted);

			expect(redacted).toContain("[redacted]");
			expect(redacted).not.toContain("abc123SECRET");
			expect(redacted).not.toContain("line2part");
		});

		it("leaves the text as it is for a token that is only whitespace", () => {
			const api = new CloudflareApi(" \t", DEFAULT_REQUEST_BUDGET, defaultDependencies);

			expect(api.redact("Authentication error")).toBe("Authentication error");
		});
	});

	describe("the deployment config", () => {
		async function config(site: SiteSpec, cloudflare = provider()): Promise<Record<string, any>> {
			await createStorage(cloudflare, site);
			const { path } = await cloudflare.writeDeployConfig(site, build());
			expect(path).toBe(join(root, ".emdash", "fleet", site.key, "wrangler.json"));
			return JSON.parse(readFileSync(path, "utf8"));
		}

		it("names the site's Worker and resources, and gives the site no public URL", async () => {
			const written = await config(spec());

			expect(written).toMatchObject({
				name: "emdash-bakery",
				account_id: account.accountId,
				main: join(root, "site", "dist", "server", "entry.mjs"),
				assets: { directory: join(root, "site", "dist", "client"), binding: "ASSETS" },
				compatibility_flags: ["nodejs_compat"],
				vars: { PUBLIC_REGION: "eu" },
				d1_databases: [
					{
						binding: "DB",
						database_name: "emdash-bakery",
						database_id: [...account.databases.keys()][0],
					},
				],
				r2_buckets: [{ binding: "MEDIA", bucket_name: "emdash-bakery-media" }],
				kv_namespaces: [{ binding: "SESSION", id: [...account.namespaces.keys()][0] }],
				version_metadata: { binding: "CF_VERSION_METADATA" },
				triggers: { crons: ["* * * * *"] },
				workers_dev: false,
				preview_urls: false,
			});
			expect(written).not.toHaveProperty("routes");
			expect(written).not.toHaveProperty("route");
		});

		it("keeps the project's own cron expressions", async () => {
			await writeBuildConfig({ triggers: { crons: ["*/5 * * * *", "0 3 * * *"] } });

			expect((await config(spec())).triggers).toEqual({ crons: ["*/5 * * * *", "0 3 * * *"] });
		});

		it("points a Durable Object binding that names the build's own Worker at the site's Worker", async () => {
			await writeBuildConfig({
				durable_objects: {
					bindings: [
						{ name: "EMDASH_ROOMS", class_name: "EmDashRoom", script_name: "shared-project" },
						{ name: "QUEUE_ROOM", class_name: "Room", script_name: "room-service" },
						{ name: "LOCAL_ROOM", class_name: "Local" },
					],
				},
			});

			expect((await config(spec())).durable_objects).toEqual({
				bindings: [
					{ name: "EMDASH_ROOMS", class_name: "EmDashRoom", script_name: "emdash-bakery" },
					{ name: "QUEUE_ROOM", class_name: "Room", script_name: "room-service" },
					{ name: "LOCAL_ROOM", class_name: "Local" },
				],
			});
		});

		it("leaves a Durable Object binding without a script implicit when the build's config has no name", async () => {
			await writeBuildConfig({
				name: undefined,
				durable_objects: { bindings: [{ name: "LOCAL_ROOM", class_name: "Local" }] },
			});

			expect((await config(spec())).durable_objects).toEqual({
				bindings: [{ name: "LOCAL_ROOM", class_name: "Local" }],
			});
		});

		it("carries the custom domain once it is attached, so a deploy keeps it", async () => {
			const cloudflare = provider();
			const site = spec();
			await deployed(cloudflare, site);
			await cloudflare.attachDomain(site);

			const { path } = await cloudflare.writeDeployConfig(site, build());

			expect(JSON.parse(readFileSync(path, "utf8")).routes).toEqual([
				{ pattern: "bakery.example.com", custom_domain: true },
			]);
		});

		it("gives another KV namespace a per-site copy, and keeps a shared one's ID", async () => {
			await writeBuildConfig({
				kv_namespaces: [
					{ binding: "SESSION" },
					{ binding: "PAGE_CACHE", id: SESSION_NAMESPACE },
					{ binding: "FLAGS", id: "flags-namespace-id" },
				],
			});
			const site = spec("bakery", { bakery: { sharedBindings: ["FLAGS"] } });

			const written = await config(site);

			expect([...account.namespaces.values()].toSorted()).toEqual([
				"emdash-bakery-page-cache",
				"emdash-bakery-session",
			]);
			const byBinding = Object.fromEntries(
				(written.kv_namespaces as { binding: string; id: string }[]).map((entry) => [
					entry.binding,
					entry.id,
				]),
			);
			expect(byBinding.FLAGS).toBe("flags-namespace-id");
			expect(account.namespaces.get(byBinding.PAGE_CACHE!)).toBe("emdash-bakery-page-cache");
			expect(byBinding.PAGE_CACHE).not.toBe(SESSION_NAMESPACE);
		});

		it.each([
			["a Vectorize index", { vectorize: [{ binding: "VECTORIZE", index_name: "content" }] }],
			["a queue", { queues: { producers: [{ binding: "VECTORIZE", queue: "jobs" }] } }],
			["an AI Search instance", { ai_search: [{ binding: "VECTORIZE", instance_name: "docs" }] }],
			["Agent Memory", { agent_memory: [{ binding: "VECTORIZE", namespace: "memory" }] }],
			["Artifacts", { artifacts: [{ binding: "VECTORIZE", namespace: "files" }] }],
			["a pipeline", { pipelines: [{ binding: "VECTORIZE", stream: "events" }] }],
		])("stops at %s, which every site would share, until the entry shares it", async (_, extra) => {
			await writeBuildConfig(extra);
			const cloudflare = provider();
			await cloudflare.ensureDatabase(spec());
			await cloudflare.ensureMediaStorage(spec());
			await cloudflare.ensureSessionStore(spec());

			for (const refused of [
				() => cloudflare.ensureOtherStorage(spec(), build()),
				() => cloudflare.writeDeployConfig(spec(), build()),
			]) {
				// oxlint-disable-next-line no-await-in-loop -- two assertions
				await expect(refused()).rejects.toMatchObject({
					code: "BUILD_INVALID",
					message: expect.stringMatching(/binds VECTORIZE .* add VECTORIZE to sharedBindings/),
				});
			}

			const written = await config(spec("bakery", { bakery: { sharedBindings: ["VECTORIZE"] } }));
			expect(written).toMatchObject(extra);
		});

		it.each([
			["a Workflow of its own", {}],
			["a Workflow that names the build's Worker as its script", { script_name: "shared-project" }],
		])("stops at %s, also when the entry shares the binding", async (_, extra) => {
			await writeBuildConfig({
				workflows: [{ binding: "PUBLISH", name: "publish", class_name: "Publish", ...extra }],
			});
			const site = spec("bakery", { bakery: { sharedBindings: ["PUBLISH"] } });
			const cloudflare = provider();
			await cloudflare.ensureDatabase(site);
			await cloudflare.ensureMediaStorage(site);
			await cloudflare.ensureSessionStore(site);

			for (const refused of [
				() => cloudflare.ensureOtherStorage(site, build()),
				() => cloudflare.writeDeployConfig(site, build()),
			]) {
				// oxlint-disable-next-line no-await-in-loop -- two assertions
				await expect(refused()).rejects.toMatchObject({
					code: "BUILD_INVALID",
					message: expect.stringContaining("defines the Workflow publish"),
				});
			}
		});

		it("stops at a queue consumer, also when the entry shares the queue's binding", async () => {
			await writeBuildConfig({
				queues: {
					producers: [{ binding: "JOBS", queue: "jobs" }],
					consumers: [{ queue: "jobs", max_batch_size: 10 }],
				},
			});
			const site = spec("bakery", { bakery: { sharedBindings: ["JOBS"] } });
			const cloudflare = provider();
			await cloudflare.ensureDatabase(site);
			await cloudflare.ensureMediaStorage(site);
			await cloudflare.ensureSessionStore(site);

			for (const refused of [
				() => cloudflare.ensureOtherStorage(site, build()),
				() => cloudflare.writeDeployConfig(site, build()),
			]) {
				// oxlint-disable-next-line no-await-in-loop -- two assertions
				await expect(refused()).rejects.toMatchObject({
					code: "BUILD_INVALID",
					message: expect.stringContaining("consumes the queue jobs"),
				});
			}
		});

		it("stops when the build gives a name of the site's own storage another type", async () => {
			// The database of the site `bakery-media` has the name of bakery's bucket.
			await writeBuildConfig({
				d1_databases: [
					{ binding: "DB", database_name: "shared-project" },
					{ binding: "MEDIA", database_name: "shared-project-media" },
				],
				r2_buckets: [],
			});
			const cloudflare = provider();
			await cloudflare.ensureDatabase(spec());
			await cloudflare.ensureDatabase(spec("bakery-media", { "bakery-media": {} }));
			await cloudflare.ensureSessionStore(spec());

			for (const refused of [
				() => cloudflare.ensureOtherStorage(spec(), build()),
				() => cloudflare.writeDeployConfig(spec(), build()),
			]) {
				// oxlint-disable-next-line no-await-in-loop -- two assertions
				await expect(refused()).rejects.toMatchObject({
					code: "BUILD_INVALID",
					message: expect.stringContaining("binds MEDIA to a D1 database"),
				});
			}
		});

		it.each([
			[
				"an R2 bucket",
				"r2_buckets",
				{ binding: "MEDIA", bucket_name: "shared-project-media" },
				{ binding: "ARCHIVE", bucket_name: "agency-archive", jurisdiction: "eu" },
			],
			[
				"a D1 database",
				"d1_databases",
				{ binding: "DB", database_name: "shared-project" },
				{
					binding: "ARCHIVE",
					database_name: "agency-archive",
					database_id: "archive-database-id",
					jurisdiction: "eu",
				},
			],
		])(
			"stops at %s in a jurisdiction, and keeps a shared one but not the site's own",
			async (resource, field, own, archive) => {
				await writeBuildConfig({ [field]: [own, archive] });
				const cloudflare = provider();
				await cloudflare.ensureDatabase(spec());
				await cloudflare.ensureMediaStorage(spec());
				await cloudflare.ensureSessionStore(spec());

				await expect(cloudflare.ensureOtherStorage(spec(), build())).rejects.toMatchObject({
					code: "BUILD_INVALID",
					message: expect.stringContaining(`binds ARCHIVE to ${resource} in the jurisdiction eu`),
				});
				const written = await config(spec("bakery", { bakery: { sharedBindings: ["ARCHIVE"] } }));
				expect(written[field]).toContainEqual(archive);

				await writeBuildConfig({ [field]: [{ ...own, jurisdiction: "eu" }] });
				const ownListed = spec("bakery", { bakery: { sharedBindings: [own.binding] } });
				await expect(cloudflare.writeDeployConfig(ownListed, build())).rejects.toMatchObject({
					code: "BUILD_INVALID",
					message: expect.stringContaining(
						`binds ${own.binding} to ${resource} in the jurisdiction eu`,
					),
				});
			},
		);

		it("keeps a binding to another Worker's Workflow", async () => {
			const workflow = {
				binding: "PUBLISH",
				name: "publish",
				class_name: "Publish",
				script_name: "publishing-service",
			};
			await writeBuildConfig({ workflows: [workflow] });

			expect((await config(spec())).workflows).toEqual([workflow]);
		});

		it("refuses a shared binding without an ID, which Wrangler would fill with a new resource", async () => {
			await writeBuildConfig({ kv_namespaces: [{ binding: "SESSION" }, { binding: "FLAGS" }] });
			const site = spec("bakery", { bakery: { sharedBindings: ["FLAGS"] } });
			const cloudflare = provider();
			await createStorage(cloudflare, site);

			await expect(cloudflare.writeDeployConfig(site, build())).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("FLAGS"),
			});
		});

		it("refuses a site at a workers.dev address, which a deploy would turn off", async () => {
			const site = spec("bakery", { bakery: { url: "https://emdash-bakery.agency.workers.dev" } });
			const cloudflare = provider();
			await createStorage(cloudflare, site);

			await expect(cloudflare.writeDeployConfig(site, build())).rejects.toMatchObject({
				code: "PLATFORM_ERROR",
				message: expect.stringContaining(
					"Set the site's url to a hostname on a zone of the account",
				),
			});
		});

		it("refuses to write a config before the site's resources exist", async () => {
			await expect(provider().writeDeployConfig(spec(), build())).rejects.toThrow(
				"emdash-bakery, the site's resource for the binding DB, doesn't exist yet",
			);
		});

		it("uses the binding names the provider is configured with", async () => {
			await writeBuildConfig({
				d1_databases: [{ binding: "CONTENT", database_name: "shared-project" }],
				r2_buckets: [{ binding: "UPLOADS", bucket_name: "shared-project-media" }],
				kv_namespaces: [{ binding: "SESSIONS" }],
			});
			const cloudflare = provider({
				bindings: { database: "CONTENT", media: "UPLOADS", session: "SESSIONS" },
			});

			const written = await config(spec(), cloudflare);

			expect(written.d1_databases[0]).toMatchObject({
				binding: "CONTENT",
				database_name: "emdash-bakery",
			});
			expect(written.r2_buckets[0]).toEqual({
				binding: "UPLOADS",
				bucket_name: "emdash-bakery-media",
			});
			expect(account.namespaces.size).toBe(1);
		});

		it("names the binding option when the build binds no database under the expected name", async () => {
			await writeBuildConfig({ d1_databases: [{ binding: "CONTENT", database_name: "x" }] });
			const cloudflare = provider();
			const site = spec();
			await cloudflare.ensureMediaStorage(site);
			await cloudflare.ensureSessionStore(site);
			await cloudflare.ensureOtherStorage(site, build());

			await expect(cloudflare.writeDeployConfig(site, build())).rejects.toMatchObject({
				code: "BUILD_INVALID",
			});
		});
	});

	describe("the config in a site's repository", () => {
		const STARTER = `{
	"$schema": "node_modules/wrangler/config-schema.json",
	"name": "my-emdash-site",
	"main": "./src/worker.ts",
	"compatibility_date": "2026-02-24",
	"d1_databases": [
		{
			"binding": "DB",
			"database_name": "my-emdash-site",
		},
	],
	"r2_buckets": [
		{
			"binding": "MEDIA",
			"bucket_name": "my-emdash-media",
		},
	],
	// Co-editing rooms, one Durable Object per entry being edited
	"durable_objects": {
		"bindings": [{ "name": "EMDASH_ROOMS", "class_name": "EmDashRoom" }],
	},
	// General maintenance cron trigger
	"triggers": {
		"crons": ["*/5 * * * *"],
	},
}
`;
		const checkout = () => join(root, "checkout");
		const read = (file = "wrangler.jsonc") => readFileSync(join(checkout(), file), "utf8");
		const parsed = (file?: string): Record<string, any> => parseJsonc(read(file));

		async function repository(
			text = STARTER,
			file = "wrangler.jsonc",
			site = spec(),
			cloudflare = provider(),
		) {
			await mkdir(checkout(), { recursive: true });
			await writeFile(join(checkout(), file), text);
			await cloudflare.ensureDatabase(site);
			await cloudflare.ensureMediaStorage(site);
			await cloudflare.ensureSessionStore(site);
			return { site, cloudflare };
		}

		it("writes the site's Worker name and resources into the project's own file", async () => {
			const { site, cloudflare } = await repository();

			const written = await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(written).toEqual({ files: ["wrangler.jsonc"], otherStorage: [] });
			expect(parsed()).toMatchObject({
				name: "emdash-bakery",
				main: "./src/worker.ts",
				d1_databases: [
					{
						binding: "DB",
						database_name: "emdash-bakery",
						database_id: [...account.databases.keys()][0],
					},
				],
				r2_buckets: [{ binding: "MEDIA", bucket_name: "emdash-bakery-media" }],
				kv_namespaces: [{ binding: "SESSION", id: [...account.namespaces.keys()][0] }],
				durable_objects: { bindings: [{ name: "EMDASH_ROOMS", class_name: "EmDashRoom" }] },
				version_metadata: { binding: "CF_VERSION_METADATA" },
				triggers: { crons: ["*/5 * * * *"] },
				workers_dev: false,
				preview_urls: false,
			});
			expect(parsed()).not.toHaveProperty("routes");
		});

		it("keeps the file's comments and its indentation", async () => {
			const { site, cloudflare } = await repository();

			await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(read()).toContain("// Co-editing rooms, one Durable Object per entry being edited");
			expect(read()).toContain("// General maintenance cron trigger");
			expect(read()).toContain('\n\t"name": "emdash-bakery",\n');
		});

		it("changes nothing when it is called on its own result", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());
			const first = read();
			const sent = account.changes().length;

			const again = await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(again.files).toEqual([]);
			expect(read()).toBe(first);
			expect(account.changes()).toHaveLength(sent);
		});

		it("adds the custom domain once it is attached, and nothing else", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());
			const before = read();
			await writeBuildConfig({});
			const config = await cloudflare.writeDeployConfig(site, build());
			await cloudflare.deploy(site, config.path);
			await cloudflare.attachDomain(site);

			const written = await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(written.files).toEqual(["wrangler.jsonc"]);
			expect(parsed().routes).toEqual([{ pattern: "bakery.example.com", custom_domain: true }]);
			const { routes: _routes, ...rest } = parsed();
			expect(rest).toEqual(parseJsonc(before));
		});

		it("takes the template's own public URL and account out of the config", async () => {
			const { site, cloudflare } = await repository(
				JSON.stringify({
					name: "template",
					account_id: "0000000000000000000000000000beef",
					route: "template.example.com/*",
					routes: [{ pattern: "www.template.example.com", custom_domain: true }],
					workers_dev: true,
					d1_databases: [{ binding: "DB" }],
				}),
				"wrangler.json",
			);

			await cloudflare.writeRepositoryConfig!(site, checkout());

			const written = parsed("wrangler.json");
			expect(written).not.toHaveProperty("route");
			expect(written).not.toHaveProperty("routes");
			expect(written).not.toHaveProperty("account_id");
			expect(written.workers_dev).toBe(false);
			expect(written.triggers).toEqual({ crons: ["* * * * *"] });
		});

		it("points a Durable Object binding that names the template's own Worker at the site's Worker", async () => {
			const { site, cloudflare } = await repository(
				JSON.stringify({
					name: "template",
					d1_databases: [{ binding: "DB" }],
					durable_objects: {
						bindings: [
							{ name: "ROOMS", class_name: "Room", script_name: "template" },
							{ name: "OTHER", class_name: "Other", script_name: "another-worker" },
						],
					},
				}),
				"wrangler.json",
			);

			await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(parsed("wrangler.json").durable_objects.bindings).toEqual([
				{ name: "ROOMS", class_name: "Room", script_name: "emdash-bakery" },
				{ name: "OTHER", class_name: "Other", script_name: "another-worker" },
			]);
		});

		it("leaves a Durable Object binding that names no Worker as it is, in a config that names none either", async () => {
			const { site, cloudflare } = await repository(
				JSON.stringify({
					d1_databases: [{ binding: "DB" }],
					durable_objects: { bindings: [{ name: "ROOMS", class_name: "Room" }] },
				}),
				"wrangler.json",
			);

			await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(parsed("wrangler.json").name).toBe("emdash-bakery");
			expect(parsed("wrangler.json").durable_objects.bindings).toEqual([
				{ name: "ROOMS", class_name: "Room" },
			]);
		});

		it("creates a per-site copy for another binding, and leaves a shared one as it is", async () => {
			const text = JSON.stringify(
				{
					name: "template",
					d1_databases: [{ binding: "DB" }],
					kv_namespaces: [
						{ binding: "CACHE", id: "template-cache" },
						{ binding: "FLAGS", id: SESSION_NAMESPACE },
					],
				},
				null,
				2,
			);
			const { site, cloudflare } = await repository(
				text,
				"wrangler.json",
				spec("bakery", { bakery: { sharedBindings: ["FLAGS"] } }),
			);

			const written = await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(written.otherStorage).toMatchObject([
				{ kind: "otherStorage", binding: "CACHE", name: "emdash-bakery-cache", created: true },
			]);
			const namespaces = new Map(Array.from(account.namespaces, ([id, title]) => [title, id]));
			expect(parsed("wrangler.json").kv_namespaces).toEqual([
				{ binding: "CACHE", id: namespaces.get("emdash-bakery-cache") },
				{ binding: "FLAGS", id: SESSION_NAMESPACE },
				{ binding: "SESSION", id: namespaces.get("emdash-bakery-session") },
			]);
			expect(read("wrangler.json")).toContain('\n  "name": "emdash-bakery"');
		});

		it("says whether the config already named the storage of each other binding", async () => {
			const { site, cloudflare } = await repository(
				JSON.stringify({
					name: "template",
					d1_databases: [{ binding: "DB" }, { binding: "ARCHIVE", database_id: "someone-elses" }],
					r2_buckets: [{ binding: "FILES", bucket_name: "template-files" }],
					kv_namespaces: [{ binding: "CACHE" }],
				}),
				"wrangler.json",
			);
			const bound = async () =>
				Object.fromEntries(
					(await cloudflare.writeRepositoryConfig!(site, checkout())).otherStorage.map((ref) => [
						ref.binding,
						ref.bound,
					]),
				);

			expect(await bound()).toEqual({ ARCHIVE: false, FILES: false, CACHE: false });
			expect(await bound()).toEqual({ ARCHIVE: true, FILES: true, CACHE: true });

			const config = parsed("wrangler.json");
			config.d1_databases.push({ binding: "ARCHIVE", database_id: "someone-elses" });
			await writeFile(join(checkout(), "wrangler.json"), JSON.stringify(config));

			expect(await bound()).toMatchObject({ ARCHIVE: false, FILES: true, CACHE: true });
		});

		it("refuses a shared binding without an ID, which Wrangler would fill with a new resource, before it creates anything", async () => {
			const { site, cloudflare } = await repository(
				JSON.stringify({
					d1_databases: [{ binding: "DB" }],
					kv_namespaces: [{ binding: "CACHE" }, { binding: "FLAGS" }],
				}),
				"wrangler.json",
				spec("bakery", { bakery: { sharedBindings: ["FLAGS"] } }),
			);
			const created = account.changes().length;

			const error = await failureOf(cloudflare.writeRepositoryConfig!(site, checkout()));

			expect(error).toBeInstanceOf(FleetProviderError);
			expect(error.message).toContain("The binding FLAGS has no resource ID");
			expect(account.changes()).toHaveLength(created);
		});

		it.each([
			["wrangler.toml", 'name = "template"\n', "The project's Wrangler config is wrangler.toml"],
			[
				"astro.config.mjs",
				"export default {};\n",
				"has no cloudflare.config.ts, wrangler.jsonc or wrangler.json",
			],
			["wrangler.jsonc", '{ "name": ', "isn't a Wrangler config the tool can read"],
			["wrangler.jsonc", '{ "name": "template" }', "binds no D1 database as DB"],
			[
				"wrangler.jsonc",
				'{ "d1_databases": [{ "binding": "DB" }], "kv_namespaces": [{ "binding": "CACHE" }], "env": { "production": { "workers_dev": true } } }',
				"has `env` sections",
			],
			[
				"wrangler.jsonc",
				'{ "name": "template", "d1_databases": [{ "binding": "DB" }], "name": "another-worker" }',
				"wrangler.jsonc, line 1: The key `name` is there twice.",
			],
			[
				"wrangler.jsonc",
				'{ "d1_databases": [{ "binding": "DB", "database_id": "template-db", "database_id": "another-db" }] }',
				"wrangler.jsonc, line 1: The key `database_id` is there twice.",
			],
		])(
			"stops at a project whose config is %s: %s, before it creates anything",
			async (file, text, message) => {
				const { site, cloudflare } = await repository(text, file);
				const created = account.changes().length;

				const error = await failureOf(cloudflare.writeRepositoryConfig!(site, checkout()));

				expect(error.code).toBe("BUILD_INVALID");
				expect(error.message).toContain(message);
				expect(read(file)).toBe(text);
				expect(account.changes()).toHaveLength(created);
			},
		);

		it.each([
			["cloudflare.config.ts", "has both cloudflare.config.ts and wrangler.jsonc"],
			["wrangler.toml", "has both wrangler.jsonc and wrangler.toml"],
		])(
			"stops at a project that has a wrangler.jsonc and a %s, and writes into neither",
			async (other, message) => {
				const { site, cloudflare } = await repository();
				await writeFile(join(checkout(), other), "");

				const error = await failureOf(cloudflare.writeRepositoryConfig!(site, checkout()));

				expect(error.code).toBe("BUILD_INVALID");
				expect(error.message).toContain(message);
				expect(read()).toBe(STARTER);
				expect(read(other)).toBe("");
			},
		);

		it("stops at a deployment config that is a symbolic link, and writes nothing through it", async () => {
			const { site, cloudflare } = await repository();
			const target = join(root, "another-project.jsonc");
			await writeFile(target, STARTER);
			await rm(join(checkout(), "wrangler.jsonc"));
			symlinkSync(target, join(checkout(), "wrangler.jsonc"));
			const created = account.changes().length;

			const error = await failureOf(cloudflare.writeRepositoryConfig!(site, checkout()));

			expect(error.code).toBe("BUILD_INVALID");
			expect(error.message).toContain("wrangler.jsonc is a symbolic link");
			expect(readFileSync(target, "utf8")).toBe(STARTER);
			expect(account.changes()).toHaveLength(created);
		});

		it("stops at a binding every site would share, and writes nothing, until the entry shares it", async () => {
			const text = JSON.stringify({
				d1_databases: [{ binding: "DB" }],
				vectorize: [{ binding: "VECTORIZE", index_name: "content" }],
			});
			const { site, cloudflare } = await repository(text, "wrangler.json");
			const created = account.changes().length;

			const error = await failureOf(cloudflare.writeRepositoryConfig!(site, checkout()));

			expect(error.code).toBe("BUILD_INVALID");
			expect(error.message).toMatch(/binds VECTORIZE .* add VECTORIZE to sharedBindings/);
			expect(read("wrangler.json")).toBe(text);
			expect(account.changes()).toHaveLength(created);

			const shared = spec("bakery", { bakery: { sharedBindings: ["VECTORIZE"] } });
			await cloudflare.writeRepositoryConfig!(shared, checkout());
			expect(parsed("wrangler.json").vectorize).toEqual([
				{ binding: "VECTORIZE", index_name: "content" },
			]);
		});

		it("refuses to write a config before the site's resources exist", async () => {
			await mkdir(checkout(), { recursive: true });
			await writeFile(join(checkout(), "wrangler.jsonc"), STARTER);

			const error = await failureOf(provider().writeRepositoryConfig!(spec(), checkout()));

			expect(error.message).toContain("emdash-bakery");
			expect(error.message).toContain("doesn't exist yet");
			expect(read()).toBe(STARTER);
		});

		it("reports the file it would write in a dry run, and writes nothing", async () => {
			const { site } = await repository();
			const lines: string[] = [];
			const sent = account.changes().length;

			const written = await provider({}, { dryRun: true, log: (line) => lines.push(line) })
				.writeRepositoryConfig!(site, checkout());

			expect(written.files).toEqual(["wrangler.jsonc"]);
			expect(read()).toBe(STARTER);
			expect(lines.join("\n")).toContain('"name": "emdash-bakery"');
			expect(account.changes()).toHaveLength(sent);
		});

		it("names the site's own Worker, domain and account in what the pipeline needs", () => {
			const lines = provider().pipelineSetup!(spec()).join("\n");

			expect(lines).toContain("the scope Specified Workers for emdash-bakery");
			expect(lines).toContain("Zone: Workers Routes: Write on the zone of bakery.example.com");
			expect(lines).toContain(`CLOUDFLARE_ACCOUNT_ID (${account.accountId})`);
		});

		it("names Wrangler as the pipeline's deploy command once it wrote a Wrangler config", async () => {
			const { site, cloudflare } = await repository();
			const before = cloudflare.pipelineSetup!(site).join("\n");
			await cloudflare.writeRepositoryConfig!(site, checkout());

			const lines = cloudflare.pipelineSetup!(site).join("\n");

			expect(before).toContain("`wrangler deploy`, or `cf deploy --prebuilt --no-provision`");
			expect(lines).toContain("a workflow that runs `wrangler deploy`");
			expect(lines).toContain(
				"Check that `routes` in the committed Wrangler config names the domain, and leave it there.",
			);
			expect(lines).not.toContain("cf deploy");
		});

		it("has nothing to check in the build of a project with a Wrangler config", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());

			await expect(
				cloudflare.checkRepositoryBuild!(site, {
					projectDir: checkout(),
					version: FIXTURE_VERSION,
				}),
			).resolves.toBeUndefined();
		});
	});

	describe("the Cloudflare config in a site's repository", () => {
		const FILE = "cloudflare.config.ts";
		const STARTER = readFileSync(
			fileURLToPath(new URL(`../../../../templates/starter-cloudflare/${FILE}`, import.meta.url)),
			"utf8",
		);
		const checkout = () => join(root, "checkout");
		const read = () => readFileSync(join(checkout(), FILE), "utf8");
		const evaluated = async () => (await evaluateCloudflareConfig(read(), root)).worker;
		const checkoutBuild = () => ({ projectDir: checkout(), version: FIXTURE_VERSION });
		const namespaces = () => new Map(Array.from(account.namespaces, ([id, title]) => [title, id]));

		function config(env: string, name = '"template"'): string {
			return `import { bindings, defineConfig } from "cf/config";\n\nexport default defineConfig({\n\tworker: {\n\t\tname: ${name},\n\t\tenv: {\n\t\t\tDB: bindings.d1({ name: "template" }),\n${env}\t\t},\n\t},\n});\n`;
		}

		async function repository(text = STARTER, site = spec(), cloudflare = provider()) {
			await mkdir(checkout(), { recursive: true });
			await writeFile(join(checkout(), FILE), text);
			await cloudflare.ensureDatabase(site);
			await cloudflare.ensureMediaStorage(site);
			await cloudflare.ensureSessionStore(site);
			return { site, cloudflare };
		}

		/** The Worker config that the adapter's build writes for the checkout's config. */
		async function built(): Promise<Record<string, any>> {
			const { entrypoint: _entrypoint, ...worker } = await evaluated();
			return worker;
		}

		/** Stands in for the adapter's build: the Build Output of the config as the checkout holds it. */
		async function buildCheckout(worker?: Record<string, unknown>): Promise<void> {
			const source = read();
			await writeBuildOutput(checkout(), worker ?? (await built()));
			await writeFile(join(checkout(), FILE), source);
		}

		it("writes the site's Worker name and resources into the project's own file", async () => {
			const { site, cloudflare } = await repository();

			const written = await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(written).toEqual({ files: [FILE], otherStorage: [] });
			expect(await evaluated()).toMatchObject({
				name: "emdash-bakery",
				entrypoint: "./src/worker.ts",
				triggers: [{ type: "scheduled", schedule: "* * * * *" }],
				workersDev: false,
				previewUrls: false,
				env: {
					DB: { type: "d1", id: [...account.databases.keys()][0], name: "emdash-bakery" },
					MEDIA: { type: "r2", name: "emdash-bakery-media" },
					EMDASH_ROOMS: { type: "durable-object", worker: "emdash-bakery" },
					SESSION: { type: "kv", id: [...account.namespaces.keys()][0] },
					CF_VERSION_METADATA: { type: "version-metadata" },
				},
			});
			expect(await evaluated()).not.toHaveProperty("domains");
			expect(read()).toContain("// LOADER: bindings.workerLoader(),");
		});

		it("changes nothing when it is called on its own result", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());
			const first = read();
			const sent = account.changes().length;

			const again = await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(again.files).toEqual([]);
			expect(read()).toBe(first);
			expect(account.changes()).toHaveLength(sent);
		});

		it("adds the custom domain once it is attached, and nothing else", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());
			const before = await evaluated();
			const deployConfig = await cloudflare.writeDeployConfig(site, build());
			await cloudflare.deploy(site, deployConfig.path);
			await cloudflare.attachDomain(site);

			const written = await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(written.files).toEqual([FILE]);
			expect(await evaluated()).toEqual({ ...before, domains: ["bakery.example.com"] });
		});

		it("creates a per-site copy for another binding, and leaves a shared one as it is", async () => {
			const { site, cloudflare } = await repository(
				config(
					`\t\t\tCACHE: bindings.kv({ id: "template-cache" }),\n\t\t\tFLAGS: bindings.kv({ id: "${SESSION_NAMESPACE}" }),\n`,
				),
				spec("bakery", { bakery: { sharedBindings: ["FLAGS"] } }),
			);

			const written = await cloudflare.writeRepositoryConfig!(site, checkout());

			expect(written.otherStorage).toMatchObject([
				{ kind: "otherStorage", binding: "CACHE", name: "emdash-bakery-cache", created: true },
			]);
			expect((await evaluated()).env).toMatchObject({
				CACHE: { type: "kv", id: namespaces().get("emdash-bakery-cache") },
				FLAGS: { type: "kv", id: SESSION_NAMESPACE },
				SESSION: { type: "kv", id: namespaces().get("emdash-bakery-session") },
			});
		});

		it("says whether the config already named the storage of each other binding", async () => {
			const { site, cloudflare } = await repository(
				config(
					'\t\t\tARCHIVE: bindings.d1({ id: "someone-elses" }),\n\t\t\tFILES: bindings.r2({ name: "template-files" }),\n\t\t\tCACHE: bindings.kv(),\n',
				),
			);
			const bound = async () =>
				Object.fromEntries(
					(await cloudflare.writeRepositoryConfig!(site, checkout())).otherStorage.map((ref) => [
						ref.binding,
						ref.bound,
					]),
				);

			expect(await bound()).toEqual({ ARCHIVE: false, FILES: false, CACHE: false });
			expect(await bound()).toEqual({ ARCHIVE: true, FILES: true, CACHE: true });
		});

		it.each([
			[
				"a shared binding without an ID, which the deploy can't fill",
				config("\t\t\tCACHE: bindings.kv(),\n\t\t\tFLAGS: bindings.kv(),\n"),
				"The binding FLAGS has no resource ID",
			],
			[
				"a Worker name that the file computes",
				config("\t\t\tCACHE: bindings.kv(),\n", "process.env.WORKER_NAME"),
				"cloudflare.config.ts, line 5: `name` is computed",
			],
			[
				"a config that isn't written as defineConfig({ … })",
				"export default {};\n",
				"The tool edits a config whose default export is `defineConfig({ … })`",
			],
			[
				"no database under the expected name",
				'import { defineConfig } from "cf/config";\n\nexport default defineConfig({ worker: { env: {} } });\n',
				"cloudflare.config.ts binds no D1 database as DB",
			],
		])("stops at %s, before it creates anything", async (_what, text, message) => {
			const { site, cloudflare } = await repository(
				text,
				spec("bakery", { bakery: { sharedBindings: ["FLAGS"] } }),
			);
			const created = account.changes().length;

			const error = await failureOf(cloudflare.writeRepositoryConfig!(site, checkout()));

			expect(error.code).toBe("BUILD_INVALID");
			expect(error.message).toContain(message);
			expect(read()).toBe(text);
			expect(account.changes()).toHaveLength(created);
		});

		it("stops at a binding every site would share, and writes nothing, until the entry shares it", async () => {
			const text = config(
				'\t\t\tCACHE: bindings.kv(),\n\t\t\tSEARCH: bindings.aiSearchNamespace({ namespace: "content" }),\n',
			);
			const { site, cloudflare } = await repository(text);
			const created = account.changes().length;

			const error = await failureOf(cloudflare.writeRepositoryConfig!(site, checkout()));

			expect(error.code).toBe("BUILD_INVALID");
			expect(error.message).toMatch(/binds SEARCH .* add SEARCH to sharedBindings/);
			expect(read()).toBe(text);
			expect(account.changes()).toHaveLength(created);

			const shared = spec("bakery", { bakery: { sharedBindings: ["SEARCH"] } });
			await cloudflare.writeRepositoryConfig!(shared, checkout());
			expect((await evaluated()).env.SEARCH).toEqual({
				type: "ai-search-namespace",
				namespace: "content",
			});
		});

		it("reports the file it would write in a dry run, and writes nothing", async () => {
			const { site } = await repository();
			const lines: string[] = [];
			const sent = account.changes().length;

			const written = await provider({}, { dryRun: true, log: (line) => lines.push(line) })
				.writeRepositoryConfig!(site, checkout());

			expect(written.files).toEqual([FILE]);
			expect(read()).toBe(STARTER);
			expect(lines.join("\n")).toContain('name: "emdash-bakery"');
			expect(account.changes()).toHaveLength(sent);
		});

		it("accepts a build that deploys the site as the file says", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());
			await buildCheckout();

			await expect(
				cloudflare.checkRepositoryBuild!(site, checkoutBuild()),
			).resolves.toBeUndefined();
		});

		it("stops at a build that holds a symbolic link", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());
			await buildCheckout();
			const { projectDir } = checkoutBuild();
			const worker = join(projectDir, ".cloudflare", "output", "v1", "workers", "default");
			symlinkSync(join(worker, "bundle", "entry.mjs"), join(worker, "bundle", "link.mjs"));

			await expect(cloudflare.checkRepositoryBuild!(site, checkoutBuild())).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("symbolic link"),
			});
		});

		it("stops at a build whose Worker config names another resource than the file", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());
			const worker = await built();
			await buildCheckout({
				...worker,
				env: { ...worker.env, DB: { ...worker.env.DB, id: "another-database" } },
			});

			const error = await failureOf(cloudflare.checkRepositoryBuild!(site, checkoutBuild()));

			expect(error.code).toBe("BUILD_INVALID");
			expect(error.message).toBe(
				`The build doesn't deploy the site as the tool wrote it into cloudflare.config.ts: \`env.DB.id\` is "another-database" in the build, and the site's is "${[...account.databases.keys()][0]}". Something in the file or in the build sets that value after the tool's edit. Write it out in cloudflare.config.ts.`,
			);
		});

		it("stops at a build in which the session namespace lost its ID", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());
			const worker = await built();
			await buildCheckout({ ...worker, env: { ...worker.env, SESSION: { type: "kv" } } });

			const error = await failureOf(cloudflare.checkRepositoryBuild!(site, checkoutBuild()));

			expect(error.code).toBe("BUILD_INVALID");
			expect(error.message).toContain("`env.SESSION.id` is not set in the build");
		});

		it.each([
			["DB", "d1"],
			["MEDIA", "r2"],
			["SESSION", "kv"],
		])(
			"stops at a build that leaves out %s, which the file binds to the site's resource",
			async (binding, type) => {
				const { site, cloudflare } = await repository();
				await cloudflare.writeRepositoryConfig!(site, checkout());
				await buildCheckout();
				const path = workerConfigPath(checkout());
				const worker = JSON.parse(readFileSync(path, "utf8"));
				delete worker.env[binding];
				writeFileSync(path, JSON.stringify(worker));

				const error = await failureOf(cloudflare.checkRepositoryBuild!(site, checkoutBuild()));

				expect(error.code).toBe("BUILD_INVALID");
				expect(error.message).toBe(
					`The build doesn't deploy the site as the tool wrote it into cloudflare.config.ts: it has no \`${type}\` binding \`env.${binding}\`, and the file binds one to the site's resource. Something in the file or in the build removes or replaces the binding after the tool's edit.`,
				);
			},
		);

		it.each([
			["MEDIA", "r2", { type: "text", value: "off" }],
			["SESSION", "kv", { type: "text", value: "off" }],
			["SESSION", "kv", { type: "r2", name: "elsewhere" }],
		])(
			"stops at a build that makes %s another binding than the %s one the file binds to the site's resource",
			async (binding, type, replacement) => {
				const { site, cloudflare } = await repository();
				await cloudflare.writeRepositoryConfig!(site, checkout());
				await buildCheckout();
				const path = workerConfigPath(checkout());
				const worker = JSON.parse(readFileSync(path, "utf8"));
				worker.env[binding] = replacement;
				writeFileSync(path, JSON.stringify(worker));

				const error = await failureOf(cloudflare.checkRepositoryBuild!(site, checkoutBuild()));

				expect(error.code).toBe("BUILD_INVALID");
				expect(error.message).toBe(
					`The build doesn't deploy the site as the tool wrote it into cloudflare.config.ts: it has no \`${type}\` binding \`env.${binding}\`, and the file binds one to the site's resource. Something in the file or in the build removes or replaces the binding after the tool's edit.`,
				);
			},
		);

		it.each([
			["points it at another Worker", { type: "durable-object", worker: "another-site" }],
			["leaves it out", undefined],
			["makes it a text binding", { type: "text", value: "off" }],
		])(
			"stops at a build that has the Durable Object binding the file points at the site's Worker, and %s",
			async (_change, replacement) => {
				const { site, cloudflare } = await repository();
				await cloudflare.writeRepositoryConfig!(site, checkout());
				const worker = await built();
				const { EMDASH_ROOMS: rooms, ...env } = worker.env;
				await buildCheckout({
					...worker,
					env: replacement ? { ...env, EMDASH_ROOMS: { ...rooms, ...replacement } } : env,
				});

				const error = await failureOf(cloudflare.checkRepositoryBuild!(site, checkoutBuild()));

				expect(error.code).toBe("BUILD_INVALID");
				expect(error.message).toBe(
					"The build doesn't deploy the site as the tool wrote it into cloudflare.config.ts: it has no Durable Object binding `env.EMDASH_ROOMS` to emdash-bakery, and the file points one at the site's Worker. Something in the file or in the build removes or replaces the binding after the tool's edit.",
				);
			},
		);

		it("accepts a build with a Durable Object binding to another Worker, as the file has it", async () => {
			const { site, cloudflare } = await repository(
				STARTER.replace(
					"env: {",
					'env: {\n\t\t\tCOUNTERS: bindings.durableObject({ worker: "counters", exportName: "Counter" }),',
				),
			);
			await cloudflare.writeRepositoryConfig!(site, checkout());
			expect((await evaluated()).env.COUNTERS).toMatchObject({ worker: "counters" });
			await buildCheckout();

			await expect(
				cloudflare.checkRepositoryBuild!(site, checkoutBuild()),
			).resolves.toBeUndefined();
		});

		it("stops at a build whose schedule isn't the one the tool added to a file without one", async () => {
			const text = STARTER.replace(/\t\ttriggers: \[\n[^\]]*\],\n/, "");
			expect(text).not.toContain("triggers.scheduled");
			const { site, cloudflare } = await repository(text);
			await cloudflare.writeRepositoryConfig!(site, checkout());
			const worker = await built();
			expect(worker.triggers).toEqual([{ type: "scheduled", schedule: "* * * * *" }]);
			await buildCheckout({ ...worker, triggers: [{ type: "scheduled", schedule: "0 0 1 1 *" }] });

			const error = await failureOf(cloudflare.checkRepositoryBuild!(site, checkoutBuild()));

			expect(error.code).toBe("BUILD_INVALID");
			expect(error.message).toBe(
				'The build doesn\'t deploy the site as the tool wrote it into cloudflare.config.ts: its schedule is "0 0 1 1 *", and the tool wrote "* * * * *" into the file, which had none. Something in the file or in the build sets that value after the tool\'s edit. Write it out in cloudflare.config.ts.',
			);
		});

		it("accepts a build with the schedule that the file had before the tool's edit", async () => {
			const own = STARTER.replace('schedule: "* * * * *"', 'schedule: "*/5 * * * *"');
			expect(own).not.toBe(STARTER);
			const { site, cloudflare } = await repository(own);
			await cloudflare.writeRepositoryConfig!(site, checkout());
			await buildCheckout();

			await expect(
				cloudflare.checkRepositoryBuild!(site, checkoutBuild()),
			).resolves.toBeUndefined();
		});

		it("accepts a build that names the fleet's own account", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());
			const source = read();
			await writeBuildOutput(checkout(), await built(), {
				settings: { accountId: account.accountId },
			});
			await writeFile(join(checkout(), FILE), source);

			await expect(
				cloudflare.checkRepositoryBuild!(site, checkoutBuild()),
			).resolves.toBeUndefined();
		});

		it("stops at a build that names another account, which the tool took out of the file", async () => {
			const other = "ffffffffffffffffffffffffffffffff";
			const { site, cloudflare } = await repository(
				STARTER.replace("\tworker: {", `\taccountId: "${other}",\n\tworker: {`),
			);
			await cloudflare.writeRepositoryConfig!(site, checkout());
			expect(read()).not.toContain("accountId");
			const source = read();
			await writeBuildOutput(checkout(), await built(), { settings: { accountId: other } });
			await writeFile(join(checkout(), FILE), source);

			const error = await failureOf(cloudflare.checkRepositoryBuild!(site, checkoutBuild()));

			expect(error.code).toBe("BUILD_INVALID");
			expect(error.message).toBe(
				`The build doesn't deploy the site as the tool wrote it into cloudflare.config.ts: it names the account ${other}, and the file as the tool left it names none. Something in the build sets it after the tool's edit.`,
			);
		});

		it.each([
			[
				"a Workflow",
				"exports: {",
				'exports: {\nPublish: exports.workflow({ name: "publish" }),',
				"defines the Workflow publish",
			],
			[
				"a queue consumer",
				"triggers: [",
				'triggers: [\ntriggers.queue({ name: "jobs" }),',
				"consumes the queue jobs",
			],
			[
				"its database in a jurisdiction",
				"DB: bindings.d1({",
				'DB: bindings.d1({\njurisdiction: "eu",',
				"binds DB to a D1 database in the jurisdiction eu",
			],
		])(
			"stops at a build with %s, which the file doesn't show before it is built",
			async (_, before, after, message) => {
				expect(STARTER).toContain(before);
				const { site, cloudflare } = await repository(STARTER.replace(before, after));
				await cloudflare.writeRepositoryConfig!(site, checkout());
				await buildCheckout();

				await expect(cloudflare.checkRepositoryBuild!(site, checkoutBuild())).rejects.toMatchObject(
					{
						code: "BUILD_INVALID",
						message: expect.stringContaining(message),
					},
				);
			},
		);

		it("names the Cloudflare CLI as the pipeline's deploy command once it wrote a Cloudflare config", async () => {
			const { site, cloudflare } = await repository();
			await cloudflare.writeRepositoryConfig!(site, checkout());

			const lines = cloudflare.pipelineSetup!(site).join("\n");

			expect(lines).toContain("runs `cf deploy --prebuilt --no-provision`");
			expect(lines).toContain("`npx wrangler deploy`, doesn't read cloudflare.config.ts");
			expect(lines).toContain(
				"Check that `domains` in the committed cloudflare.config.ts names the domain, and leave it there.",
			);
			expect(lines).toContain("the scope Specified Workers for emdash-bakery");
		});
	});

	describe("a deploy", () => {
		it("runs the project's Wrangler with the fleet's token and account, and none of the shell's Cloudflare or Wrangler settings", async () => {
			const cloudflare = provider({}, { processEnv: operatorShell });
			const { config, deploymentId } = await deployed(cloudflare, spec());

			expect(account.wranglerRuns).toEqual([
				{
					args: ["deploy", "--config", config.path, "--env", "", "--env-file", expect.any(String)],
					cwd: join(root, "site"),
					env: { ...operatorShellKept, ...fleetToolEnv() },
				},
			]);
			expect(deploymentId).toBe(account.workers.get("emdash-bakery")?.versions.at(-1));
		});

		it("hands Wrangler an empty env file of the site's instead of the project's `.env` files", async () => {
			let envFile: { path: string; content: string } | undefined;
			const cloudflare = provider({}, {}, async (run) => {
				const path = run.args[run.args.indexOf("--env-file") + 1]!;
				envFile = { path, content: readFileSync(path, "utf8") };
				return account.runWrangler(run);
			});

			const { config } = await deployed(cloudflare, spec());

			expect(dirname(envFile!.path)).toBe(dirname(config.path));
			expect(envFile?.content).toBe("");
		});

		it("keeps a run's env file when another run of the site ends first", async () => {
			const files: string[] = [];
			const site = spec();
			const inner = provider({}, {}, async (run) => {
				files.push(run.args[run.args.indexOf("--env-file") + 1]!);
				return account.runWrangler(run);
			});
			const outer = provider({}, {}, async (run) => {
				const own = run.args[run.args.indexOf("--env-file") + 1]!;
				const config = await inner.writeDeployConfig(site, build());
				await inner.deploy(site, config.path);
				files.push(own);
				expect(existsSync(own)).toBe(true);
				return account.runWrangler(run);
			});

			await deployed(outer, site);

			expect(new Set(files).size).toBe(2);
			expect(files.filter((file) => existsSync(file))).toEqual([]);
		});

		it("hands secrets over in a file only its owner can read, and deletes it", async () => {
			const cloudflare = provider();
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			await cloudflare.deploy(site, config.path, { EMDASH_ENCRYPTION_KEY: "key-value-1" });

			const [run] = account.wranglerRuns;
			expect(run?.secrets).toEqual({ EMDASH_ENCRYPTION_KEY: "key-value-1" });
			expect(run?.secretsFileMode).toBe(0o600);
			expect(run?.args.slice(0, 8)).toEqual([
				"deploy",
				"--config",
				config.path,
				"--env",
				"",
				"--env-file",
				expect.any(String),
				"--secrets-file",
			]);
			expect(dirname(run!.args[8]!)).toBe(dirname(config.path));
			expect(readdirSync(dirname(config.path))).toEqual(["wrangler.json"]);
		});

		it("runs no Wrangler and writes no secrets file when the Worker already has a secret it was asked to set", async () => {
			const cloudflare = provider();
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());
			await cloudflare.deploy(site, config.path, { EMDASH_ENCRYPTION_KEY: "key-value-1" });

			const error: unknown = await cloudflare
				.deploy(site, config.path, { EMDASH_ENCRYPTION_KEY: "key-value-2" })
				.catch((caught: unknown) => caught);

			expect(error).toMatchObject({
				code: "SECRET_EXISTS",
				message: expect.stringContaining("EMDASH_ENCRYPTION_KEY"),
			});
			expect(String(error)).not.toContain("key-value");
			expect(account.wranglerRuns).toHaveLength(1);
			expect(readdirSync(dirname(config.path))).toEqual(["wrangler.json"]);
		});

		it("deletes the secrets file when the deploy fails, and keeps the token out of the error", async () => {
			let secretsFile: string | undefined;
			const cloudflare = provider({}, {}, async (run) => {
				secretsFile = run.args[run.args.indexOf("--secrets-file") + 1];
				throw new Error(
					`Uploading emdash-bakery\n✘ [ERROR] Authentication error [code: 10000] for ${run.env.CLOUDFLARE_API_TOKEN}`,
				);
			});
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			const error = await failureOf(
				cloudflare.deploy(site, config.path, { EMDASH_ENCRYPTION_KEY: "key-value-1" }),
			);

			expect(error).toMatchObject({ code: "PLATFORM_ERROR" });
			expect(error.message).toContain("wrangler deploy failed for emdash-bakery");
			expect(error.message).toContain("Authentication error [code: 10000] for [redacted]");
			expect(error.message).not.toContain(account.token);
			expect(secretsFile).toBeDefined();
			expect(existsSync(secretsFile!)).toBe(false);
			expect(readdirSync(dirname(config.path))).toEqual(["wrangler.json"]);
		});

		it("names the Cron Trigger limit when the deploy is refused for it", async () => {
			const cloudflare = provider();
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());
			account.cronTriggerLimit = 0;

			await expect(cloudflare.deploy(site, config.path)).rejects.toMatchObject({
				code: "SCHEDULE_LIMIT",
				message: expect.stringContaining("Cron Trigger of emdash-bakery"),
			});
		});

		it("names the Cron Trigger limit when the API refuses the schedule", async () => {
			const cloudflare = provider();
			const site = spec();
			await deployed(cloudflare, site);
			await cloudflare.removeSchedule(site);
			account.cronTriggerLimit = 0;

			await expect(cloudflare.ensureSchedule(site)).rejects.toMatchObject({
				code: "SCHEDULE_LIMIT",
			});
		});

		it("finds the Cron Trigger limit in the part of a long answer that the message leaves out", async () => {
			const cloudflare = provider();
			const site = spec();
			await deployed(cloudflare, site);
			await cloudflare.removeSchedule(site);
			const filler = "x".repeat(1_000);
			account.failNext(
				(call) => call.method === "PUT" && call.path.endsWith("/schedules"),
				() =>
					Response.json(
						{
							success: false,
							errors: [{ code: 10072, message: `${filler} exceeded the cron triggers ${filler}` }],
							result: null,
						},
						{ status: 400 },
					),
			);

			await expect(cloudflare.ensureSchedule(site)).rejects.toMatchObject({
				code: "SCHEDULE_LIMIT",
			});
		});

		it("reports another schedule failure as it is, for a Worker whose name reads like a limit", async () => {
			const cloudflare = provider();
			const site = spec("maximum-limit");
			await deployed(cloudflare, site);
			await cloudflare.removeSchedule(site);
			account.failNext(
				(call) => call.method === "PUT" && call.path.endsWith("/schedules"),
				() =>
					Response.json(
						{ success: false, errors: [{ code: 10001, message: "Internal error" }], result: null },
						{ status: 500 },
					),
			);

			await expect(cloudflare.ensureSchedule(site)).rejects.toMatchObject({
				code: "PLATFORM_ERROR",
			});
		});

		it("keeps the end of a long answer from the API, and leaves out its middle", async () => {
			const cloudflare = provider();
			const site = spec();
			await deployed(cloudflare, site);
			await cloudflare.removeSchedule(site);
			account.failNext(
				(call) => call.method === "PUT" && call.path.endsWith("/schedules"),
				() =>
					Response.json(
						{
							success: false,
							errors: [{ code: 10001, message: `${"x".repeat(1_000)} Turn the feature on first.` }],
							result: null,
						},
						{ status: 400 },
					),
			);

			const error = await failureOf(cloudflare.ensureSchedule(site));

			expect(error.message).toMatch(/^Cloudflare API PUT .*x\.\.\.x+ Turn the feature on first\.$/);
			expect(error.message.length).toBeLessThan(600);
		});

		it("passes on why Wrangler couldn't start, not as a failed deploy", async () => {
			const cloudflare = provider({}, {}, () => {
				throw new FleetProviderError("BUILD_INVALID", "The project has no Wrangler installed.");
			});
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			await expect(cloudflare.deploy(site, config.path)).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: "The project has no Wrangler installed.",
			});
		});

		it.each([
			["Authentication error [code: 10000]", "PLATFORM_ERROR"],
			["Your Worker exceeded the size limit of 10 MiB. [code: 10027]", "PLATFORM_ERROR"],
			["Too many requests [code: 971]", "RATE_LIMITED"],
			["You have exceeded the limit of 5 cron triggers. [code: 10072]", "SCHEDULE_LIMIT"],
		])("reads %s as %s below the list of the Worker's modules", async (said, code) => {
			const modules = [
				...["cron-DDC4gRC6", "rate-limit-C3W9C5FO", "schedule-limit-DyieQj6c"].map(
					(name) => `│ chunks/${name}.mjs │ esm │ 4.68 KiB │`,
				),
				"env.SCHEDULE_LIMITER (10 requests/60s)      Rate Limit",
				"env.QUOTA (ScheduleLimiter)      Durable Object",
				"env.PLANNER (Schedule)      Durable Object",
			];
			const cloudflare = provider({}, {}, async () => {
				throw new Error(`${modules.join("\n")}\n✘ [ERROR] ${said}`);
			});
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			await expect(cloudflare.deploy(site, config.path)).rejects.toMatchObject({ code });
		});

		it("reports another limit as a failed deploy, for a Worker whose name reads like a schedule", async () => {
			const cloudflare = provider({}, {}, async (run) => {
				throw new Error(
					`Uploading emdash-schedule-shop\n✘ [ERROR] A request to the Cloudflare API (/accounts/${run.env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/emdash-schedule-shop/schedules) failed.\n\n  Your Worker exceeded the size limit of 10 MiB. [code: 10027]`,
				);
			});
			const site = spec("schedule-shop");
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			await expect(cloudflare.deploy(site, config.path)).rejects.toMatchObject({
				code: "PLATFORM_ERROR",
				message: expect.stringContaining("exceeded the size limit"),
			});
		});

		it.each([
			"✘ [ERROR] A request to the Cloudflare API failed with HTTP 429",
			"✘ [ERROR] Rate limit exceeded, please wait",
			"✘ [ERROR] Too Many Requests",
			"✘ [ERROR] A request to the Cloudflare API failed. [code: 971]",
			"✘ [ERROR] Please wait and consider THROTTLING YOUR REQUEST SPEED",
			"Cloudflare API rate limit reached. Retry after 30 seconds.",
			'{"type":"rate_limit_error","status":429,"errors":[]}',
		])("stops for the rate limit when the deploy tool says %s", async (said) => {
			const cloudflare = provider({}, {}, async () => {
				throw new Error(`Total Upload: 512.40 KiB\n${said}`);
			});
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			const error = await failureOf(cloudflare.deploy(site, config.path));

			expect(error).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: undefined });
			expect(error.message).toContain("rate limit is used up");
			expect(error.message).toContain(said);
		});

		it.each([
			"Total Upload: 429.12 KiB / gzip: 971.40 KiB\nVersion 3f2a429b-971c",
			"env.LOGIN_LIMITER (5 requests/60s)        Rate Limit",
			"Worker Startup Time: 429 ms",
			"Uploaded 971 files (12 already uploaded)",
			"    at file:///site/node_modules/wrangler/wrangler-dist/cli.mjs:429:15",
		])("reports a failed deploy as it is when its output has %s", async (output) => {
			const cloudflare = provider({}, {}, async () => {
				throw new Error(`${output}\n✘ [ERROR] Authentication error [code: 10000]`);
			});
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			await expect(cloudflare.deploy(site, config.path)).rejects.toMatchObject({
				code: "PLATFORM_ERROR",
			});
		});

		it("hides every secret the command knows before it cuts the output", async () => {
			const secret = "proxy-password-0123456789abcdef";
			const cloudflare = provider(
				{},
				{ redact: (text) => text.replaceAll(secret, "[redacted]") },
				async () => {
					throw new Error(`✘ [ERROR] ${"y".repeat(275)} ${secret} ${"y".repeat(1_000)}`);
				},
			);
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			const error = await failureOf(cloudflare.deploy(site, config.path));

			expect(error.message).toMatch(/^wrangler deploy failed for emdash-bakery:\n/);
			expect(error.message).toContain("[redacted]");
			expect(error.message).not.toContain(secret.slice(0, 12));
		});

		it("hides the token when Wrangler printed it with a colour code inside", async () => {
			let token = "";
			const cloudflare = provider({}, {}, async (run) => {
				token = run.env.CLOUDFLARE_API_TOKEN!;
				throw new Error(`refused ${token.slice(0, 8)}\u001B[31m${token.slice(8)}\u001B[39m`);
			});
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			const error = await failureOf(cloudflare.deploy(site, config.path));

			expect(error.message).toMatch(/refused \[redacted\]$/);
			expect(error.message).not.toContain(token.slice(8));
		});

		it("keeps the end of a long Wrangler output, where the reason is", async () => {
			const cloudflare = provider({}, {}, async (run) => {
				throw new Error(
					[
						...Array.from({ length: 20 }, (_, line) => `${line} ${"uploaded asset ".repeat(8)}`),
						`✘ [ERROR] The upload ${"x".repeat(2_000)} was refused`,
						`✘ [ERROR] Authentication error [code: 10000] for ${run.env.CLOUDFLARE_API_TOKEN}`,
					].join("\n"),
				);
			});
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			const error = await failureOf(cloudflare.deploy(site, config.path));

			expect(error.message).toMatch(/^wrangler deploy failed for emdash-bakery:\n/);
			expect(error.message).toMatch(/Authentication error \[code: 10000\] for \[redacted\]$/);
			expect(error.message).toMatch(/\n✘ \[ERROR\] The upload x+\.\.\.x+ was refused\n/);
			expect(error.message).not.toContain("\n5 uploaded asset");
		});

		it("leaves a Worker alone whose traffic a gradual deployment splits", async () => {
			const cloudflare = provider();
			const site = spec();
			const { config } = await deployed(cloudflare, site);
			account.splitTraffic("emdash-bakery");

			await expect(cloudflare.deploy(site, config.path)).rejects.toMatchObject({
				code: "DEPLOYMENT_SPLIT",
			});
			expect(account.wranglerRuns).toHaveLength(1);
		});

		it("deletes a secrets file that a killed run left behind", async () => {
			const cloudflare = provider();
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());
			writeFileSync(join(dirname(config.path), ".secrets-left-behind.json"), "{}");

			await cloudflare.deploy(site, config.path);

			expect(readdirSync(dirname(config.path))).toEqual(["wrangler.json"]);
		});

		it("finds a site's other storage in the project's build when the generated config is gone", async () => {
			await writeBuildConfig({ kv_namespaces: [{ binding: "SESSION" }, { binding: "CACHE" }] });
			const site = spec();
			await deployed(provider(), site);
			await rm(join(root, ".emdash"), { recursive: true });

			await provider().deleteResources(site, [
				"domain",
				"schedule",
				"deployment",
				"otherStorage",
				"sessionStore",
				"mediaStorage",
				"database",
			]);

			expect([...account.namespaces.values()]).toEqual([]);
		});

		it("reports the rest of a site without its other storage when neither config nor build is there", async () => {
			const site = spec();
			await createStorage(provider(), site);
			await rm(join(root, "site", "dist"), { recursive: true });

			const report = await provider().inspect(site);

			expect(report.otherStorage).toBeUndefined();
			expect(report.found.database?.name).toBe(site.names.database);
		});

		it("doesn't name a repo site's other storage from a build beside the fleet's config", async () => {
			await writeBuildConfig({ kv_namespaces: [{ binding: "SESSION" }, { binding: "CACHE" }] });
			// A repo site's `project` is a path inside its repository.
			const site = spec("bakery", { bakery: { layout: "repo", project: "site" } });
			await provider().ensureDatabase(site);

			const report = await provider().inspect(site);

			expect(report.otherStorage).toBeUndefined();
			expect(report.found.database?.name).toBe(site.names.database);
		});
	});

	describe("stale bindings", () => {
		it("names other storage on D1 that was created again under its name", async () => {
			await writeBuildConfig({
				d1_databases: [
					{ binding: "DB", database_name: "shared-project" },
					{ binding: "ANALYTICS", database_name: "shared-analytics" },
				],
			});
			const cloudflare = provider();
			const site = spec();
			await deployed(cloudflare, site);

			await cloudflare.deleteResources(site, ["otherStorage"]);
			const [analytics] = await cloudflare.ensureOtherStorage(site, build());

			expect((await cloudflare.inspect(site)).staleBindings).toEqual([
				{ kind: "otherStorage", binding: "ANALYTICS", name: analytics!.name },
			]);
		});

		it("names other storage on R2 when the Worker binds another bucket", async () => {
			await writeBuildConfig({
				d1_databases: [{ binding: "DB", database_name: "shared-project" }],
				r2_buckets: [
					{ binding: "MEDIA", bucket_name: "shared-project-media" },
					{ binding: "UPLOADS", bucket_name: "shared-uploads" },
				],
			});
			const cloudflare = provider();
			const site = spec();
			await deployed(cloudflare, site);
			await cloudflare.deleteResources(site, ["otherStorage"]);
			await cloudflare.ensureOtherStorage(site, build());
			expect((await cloudflare.inspect(site)).staleBindings).toBeUndefined();

			const named = spec("bakery", {
				bakery: { resources: { otherStorage: { UPLOADS: "emdash-bakery-uploads-other" } } },
			});
			const [uploads] = await cloudflare.ensureOtherStorage(named, build());

			expect((await cloudflare.inspect(named)).staleBindings).toEqual([
				{ kind: "otherStorage", binding: "UPLOADS", name: uploads!.name },
			]);
		});

		it("leaves out a session store the Worker has no binding for", async () => {
			await writeBuildConfig({ kv_namespaces: [] });
			const cloudflare = provider();
			const site = spec();
			await deployed(cloudflare, site);

			await cloudflare.deleteResources(site, ["sessionStore"]);
			await cloudflare.ensureSessionStore(site);

			expect((await cloudflare.inspect(site)).staleBindings).toBeUndefined();
		});
	});

	describe("the project's Wrangler", () => {
		async function installWrangler(script: string, above = join(root, "site")): Promise<void> {
			const dir = join(above, "node_modules", "wrangler");
			await mkdir(join(dir, "bin"), { recursive: true });
			await writeFile(join(dir, "package.json"), JSON.stringify({ name: "wrangler" }));
			await writeFile(join(dir, "bin", "wrangler.js"), script);
		}

		it("runs the Wrangler installed in the project, with the run's environment", async () => {
			await installWrangler(
				"console.log(JSON.stringify({ args: process.argv.slice(2), token: process.env.CLOUDFLARE_API_TOKEN }));",
			);

			const printed = await defaultDependencies.runWrangler({
				args: ["deploy", "--config", "site.json"],
				cwd: join(root, "site"),
				env: { CLOUDFLARE_API_TOKEN: account.token },
			});

			expect(JSON.parse(printed)).toEqual({
				args: ["deploy", "--config", "site.json"],
				token: account.token,
			});
		});

		it("fails with what Wrangler printed when it exits with an error", async () => {
			await installWrangler(
				'console.error("✘ [ERROR] Worker exceeded the size limit"); process.exit(1);',
			);

			await expect(
				defaultDependencies.runWrangler({ args: ["deploy"], cwd: join(root, "site"), env: {} }),
			).rejects.toThrow("Worker exceeded the size limit");
		});

		it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
			"stops Wrangler on %s, then passes the signal on",
			async (signal) => {
				const pidFile = join(root, "wrangler.pid");
				await installWrangler(
					`require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 10_000);`,
				);
				const realKill = process.kill.bind(process);
				const kill = vi
					.spyOn(process, "kill")
					.mockImplementation((pid, sent) => (pid === process.pid ? true : realKill(pid, sent)));
				try {
					const cloudflare = provider({}, {}, defaultDependencies.runWrangler);
					const site = spec();
					await createStorage(cloudflare, site);
					const config = await cloudflare.writeDeployConfig(site, build());
					const deploying = cloudflare.deploy(site, config.path);
					await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true));
					const pid = Number(readFileSync(pidFile, "utf8"));

					process.emit(signal, signal);

					await expect(deploying).rejects.toMatchObject({ code: "PLATFORM_ERROR" });
					await vi.waitFor(() => expect(() => realKill(pid, 0)).toThrow());
					expect(kill).toHaveBeenCalledWith(process.pid, signal);
				} finally {
					kill.mockRestore();
				}
			},
		);

		it("deletes the secrets file before it passes a signal on", async () => {
			const pidFile = join(root, "wrangler.pid");
			await installWrangler(
				`require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 10_000);`,
			);
			const cloudflare = provider({}, {}, defaultDependencies.runWrangler);
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());
			const realKill = process.kill.bind(process);
			const secretsFiles = () =>
				readdirSync(dirname(config.path)).filter((name) => name.startsWith(".secrets-"));
			let left: string[] | undefined;
			const kill = vi.spyOn(process, "kill").mockImplementation((pid, sent) => {
				if (pid !== process.pid) return realKill(pid, sent);
				left = secretsFiles();
				return true;
			});
			try {
				const deploying = cloudflare.deploy(site, config.path, { API_KEY: "value" });
				await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true));
				expect(secretsFiles()).toHaveLength(1);

				process.emit("SIGTERM", "SIGTERM");

				await expect(deploying).rejects.toMatchObject({ code: "PLATFORM_ERROR" });
				expect(left).toEqual([]);
			} finally {
				kill.mockRestore();
			}
		});

		it("runs the Wrangler hoisted to the root of the project's workspace", async () => {
			await installWrangler('console.log("hoisted");', root);
			await writeFile(join(root, "pnpm-lock.yaml"), "");
			await mkdir(join(root, "site"), { recursive: true });

			await expect(
				defaultDependencies.runWrangler({ args: ["deploy"], cwd: join(root, "site"), env: {} }),
			).resolves.toBe("hoisted\n");
		});

		it.each(["package-lock.json", ".git"])(
			"doesn't run a Wrangler above the project's %s",
			async (marker) => {
				await installWrangler('console.log("planted");', root);
				await mkdir(join(root, "site"), { recursive: true });
				await writeFile(join(root, "site", marker), "");

				await expect(
					defaultDependencies.runWrangler({ args: ["deploy"], cwd: join(root, "site"), env: {} }),
				).rejects.toMatchObject({ code: "BUILD_INVALID" });
			},
		);

		it("says the project has no Wrangler when it isn't installed, even if another copy can be found", async () => {
			await expect(
				defaultDependencies.runWrangler({ args: ["deploy"], cwd: join(root, "site"), env: {} }),
			).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("has no Wrangler installed"),
			});
		});
	});

	describe("a project on Cloudflare's Build Output", () => {
		const siteDir = () => join(root, ".emdash", "fleet", "bakery");
		const workerConfig = () =>
			join(siteDir(), ".cloudflare", "output", "v1", "workers", "default", "worker.config.json");
		const projectWorker = () =>
			join(root, "site", ".cloudflare", "output", "v1", "workers", "default");

		async function written(site = spec(), cloudflare = provider()): Promise<Record<string, any>> {
			await createStorage(cloudflare, site);
			const { path } = await cloudflare.writeDeployConfig(site, build());
			expect(path).toBe(workerConfig());
			return JSON.parse(readFileSync(path, "utf8"));
		}

		beforeEach(async () => {
			await rm(join(root, "site", "dist"), { recursive: true, force: true });
		});

		it("copies the Worker with the site's name and resources, and gives the site no public URL", async () => {
			await writeBuildOutput(
				join(root, "site"),
				{
					env: { BUILD_VERSION: { type: "version-metadata" } },
					triggers: [
						{ type: "fetch", pattern: "www.shared-project.example.com" },
						{ type: "scheduled", schedule: "*/5 * * * *" },
					],
					domains: ["www.shared-project.example.com"],
					limits: { cpuMs: 300_000 },
				},
				{ settings: { accountId: "ffffffffffffffffffffffffffffffff" } },
			);

			const worker = await written();

			expect(worker).toEqual({
				name: "emdash-bakery",
				compatibilityDate: "2026-02-24",
				compatibilityFlags: ["nodejs_compat"],
				triggers: [{ type: "scheduled", schedule: "*/5 * * * *" }],
				env: {
					DB: { type: "d1", id: [...account.databases.keys()][0], name: "emdash-bakery" },
					MEDIA: { type: "r2", name: "emdash-bakery-media" },
					EMDASH_ROOMS: {
						type: "durable-object",
						worker: "emdash-bakery",
						exportName: "EmDashRoom",
					},
					SESSION: { type: "kv", id: [...account.namespaces.keys()][0] },
					IMAGES: { type: "images" },
					ASSETS: { type: "assets" },
					CF_VERSION_METADATA: { type: "version-metadata" },
				},
				exports: { EmDashRoom: { type: "durable-object", storage: "sqlite" } },
				manifest: { type: "partial", mainModule: "entry.mjs", modules: {} },
				limits: { cpuMs: 300_000 },
				workersDev: false,
				previewUrls: false,
			});
			const rootConfig = JSON.parse(
				readFileSync(join(siteDir(), ".cloudflare", "output", "v1", "config.json"), "utf8"),
			);
			expect(rootConfig.settings).toEqual({ accountId: account.accountId });
			expect(existsSync(join(siteDir(), "wrangler.json"))).toBe(false);
		});

		it("links the bundle and the assets to the build, and leaves the build's own config as it was", async () => {
			await writeBuildOutput(join(root, "site"));

			await written();

			const copy = dirname(workerConfig());
			for (const file of ["bundle/entry.mjs", "bundle/chunks/page.mjs", "assets/index.html"]) {
				expect(statSync(join(copy, file)).ino).toBe(statSync(join(projectWorker(), file)).ino);
			}
			expect(statSync(workerConfig()).ino).not.toBe(
				statSync(join(projectWorker(), "worker.config.json")).ino,
			);
			expect(
				JSON.parse(readFileSync(join(projectWorker(), "worker.config.json"), "utf8")).name,
			).toBe("shared-project");
		});

		it("adds the default Cron Trigger to a build without one", async () => {
			await writeBuildOutput(join(root, "site"), { triggers: [] });

			expect((await written()).triggers).toEqual([{ type: "scheduled", schedule: "* * * * *" }]);
		});

		it("keeps a Durable Object binding to another Worker's class", async () => {
			await writeBuildOutput(join(root, "site"), {
				env: { QUEUE_ROOM: { type: "durable-object", worker: "room-service", exportName: "Room" } },
			});

			expect((await written()).env.QUEUE_ROOM).toEqual({
				type: "durable-object",
				worker: "room-service",
				exportName: "Room",
			});
		});

		it("carries the custom domain once it is attached, so a deploy keeps it", async () => {
			await writeBuildOutput(join(root, "site"));
			const cloudflare = provider();
			const site = spec();
			await deployed(cloudflare, site);
			await cloudflare.attachDomain(site);

			const { path } = await cloudflare.writeDeployConfig(site, build());

			expect(JSON.parse(readFileSync(path, "utf8")).domains).toEqual(["bakery.example.com"]);
		});

		it("keeps shared bindings, and refuses a shared database or namespace without an ID", async () => {
			await writeBuildOutput(join(root, "site"), {
				env: {
					SHARED_MEDIA: { type: "r2", name: "agency-media" },
					FLAGS: { type: "kv", id: "flags-namespace-id" },
				},
			});
			const sites = { bakery: { sharedBindings: ["SHARED_MEDIA", "FLAGS"] } };

			const worker = await written(spec("bakery", sites));

			expect(worker.env.SHARED_MEDIA).toEqual({ type: "r2", name: "agency-media" });
			expect(worker.env.FLAGS).toEqual({ type: "kv", id: "flags-namespace-id" });

			await writeBuildOutput(join(root, "site"), {
				env: { CATALOG: { type: "d1", name: "agency-catalog" } },
			});
			await expect(
				provider().writeDeployConfig(
					spec("bakery", { bakery: { sharedBindings: ["CATALOG"] } }),
					build(),
				),
			).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("CATALOG has no resource ID"),
			});
		});

		it.each([
			["a Vectorize index", { type: "vectorize", indexName: "posts" }],
			["an AI Search instance", { type: "ai-search", name: "docs" }],
			["Agent Memory", { type: "agent-memory", namespace: "memory" }],
			["Artifacts", { type: "artifacts", namespace: "files" }],
			["a pipeline", { type: "pipeline", streamId: "events" }],
		])(
			"stops at %s, which every site would share, until the entry shares it",
			async (_, binding) => {
				await writeBuildOutput(join(root, "site"), { env: { VECTORIZE: binding } });

				await expect(createStorage(provider(), spec())).rejects.toMatchObject({
					code: "BUILD_INVALID",
					message: expect.stringMatching(/binds VECTORIZE .* add VECTORIZE to sharedBindings/),
				});
				const worker = await written(spec("bakery", { bakery: { sharedBindings: ["VECTORIZE"] } }));
				expect(worker.env.VECTORIZE).toEqual(binding);
			},
		);

		it.each([
			[
				"a Workflow it exports",
				{
					exports: {
						EmDashRoom: { type: "durable-object", storage: "sqlite" },
						Publish: { type: "workflow", name: "publish" },
					},
				},
			],
			[
				"a workflow binding to its own class",
				{
					env: {
						PUBLISH: {
							type: "workflow",
							name: "publish",
							worker: "shared-project",
							exportName: "Publish",
						},
					},
				},
			],
		])("stops at %s, also when the entry shares the binding", async (_, worker) => {
			await writeBuildOutput(join(root, "site"), worker);

			await expect(
				createStorage(provider(), spec("bakery", { bakery: { sharedBindings: ["PUBLISH"] } })),
			).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("defines the Workflow publish"),
			});
		});

		it("stops at a queue consumer", async () => {
			await writeBuildOutput(join(root, "site"), {
				triggers: [
					{ type: "scheduled", schedule: "* * * * *" },
					{ type: "queue", name: "jobs", maxBatchSize: 10 },
				],
			});

			await expect(createStorage(provider(), spec())).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("consumes the queue jobs"),
			});
		});

		it.each([
			["an R2 bucket", { type: "r2", name: "agency-archive", jurisdiction: "eu" }],
			[
				"a D1 database",
				{ type: "d1", id: "archive-database-id", name: "agency-archive", jurisdiction: "eu" },
			],
		])("stops at %s in a jurisdiction, and keeps a shared one", async (resource, archive) => {
			await writeBuildOutput(join(root, "site"), { env: { ARCHIVE: archive } });

			await expect(createStorage(provider(), spec())).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining(`binds ARCHIVE to ${resource} in the jurisdiction eu`),
			});
			const worker = await written(spec("bakery", { bakery: { sharedBindings: ["ARCHIVE"] } }));
			expect(worker.env.ARCHIVE).toEqual(archive);
		});

		it("keeps a workflow binding to another Worker's Workflow", async () => {
			const binding = {
				type: "workflow",
				name: "publish",
				worker: "publishing-service",
				exportName: "Publish",
			};
			await writeBuildOutput(join(root, "site"), { env: { PUBLISH: binding } });

			expect((await written()).env.PUBLISH).toEqual(binding);
		});

		it("stops at a Build Output version it doesn't read", async () => {
			await writeBuildOutput(join(root, "site"));
			await mkdir(join(root, "site", ".cloudflare", "output", "v2"));

			await expect(provider().writeDeployConfig(spec(), build())).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("Build Output v2"),
			});
		});

		it("reads a build whose output directory also holds a file that isn't a version", async () => {
			await writeBuildOutput(join(root, "site"));
			await writeFile(join(root, "site", ".cloudflare", "output", ".DS_Store"), "");

			expect((await written()).name).toBe("emdash-bakery");
		});

		it("stops when the project has its config but no build", async () => {
			await writeFile(join(root, "site", "cloudflare.config.ts"), "export default {};\n");

			await expect(provider().writeDeployConfig(spec(), build())).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("Build the project first"),
			});
		});

		it.each([
			["in the bundle", join("bundle", "link.mjs")],
			["beside the bundle", "link.mjs"],
		])("stops at a symbolic link %s, which Cloudflare refuses", async (_, link) => {
			await writeBuildOutput(join(root, "site"));
			symlinkSync(join(projectWorker(), "bundle", "entry.mjs"), join(projectWorker(), link));
			const cloudflare = provider();
			await createStorage(cloudflare, spec());

			await expect(cloudflare.writeDeployConfig(spec(), build())).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("symbolic link"),
			});
		});

		it("follows the project from one build format to the other", async () => {
			const cloudflare = provider();
			const site = spec();
			await writeBuildConfig({});
			await createStorage(cloudflare, site);
			await cloudflare.writeDeployConfig(site, build());
			expect(existsSync(join(siteDir(), "wrangler.json"))).toBe(true);

			await writeBuildOutput(join(root, "site"));
			await cloudflare.writeDeployConfig(site, build());
			expect(existsSync(join(siteDir(), "wrangler.json"))).toBe(false);
			expect(existsSync(workerConfig())).toBe(true);

			await rm(join(root, "site", "cloudflare.config.ts"));
			await cloudflare.writeDeployConfig(site, build());
			expect(existsSync(join(siteDir(), "wrangler.json"))).toBe(true);
			expect(existsSync(join(siteDir(), ".cloudflare"))).toBe(false);
		});

		it("deploys with the project's cf in the site's copy, and hands secrets over in a file only its owner can read", async () => {
			await writeBuildOutput(join(root, "site"));
			const cloudflare = provider({}, { processEnv: { PATH: "/usr/bin" } });
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			const { deploymentId } = await cloudflare.deploy(site, config.path, {
				EMDASH_ENCRYPTION_KEY: "key-value-1",
			});

			expect(account.wranglerRuns).toEqual([]);
			const [run] = account.cfRuns;
			expect(run).toMatchObject({
				projectDir: join(root, "site"),
				cwd: siteDir(),
				env: {
					PATH: "/usr/bin",
					CLOUDFLARE_API_TOKEN: account.token,
					CLOUDFLARE_ACCOUNT_ID: account.accountId,
					CI: "1",
					DO_NOT_TRACK: "1",
				},
				secrets: { EMDASH_ENCRYPTION_KEY: "key-value-1" },
				secretsFileMode: 0o600,
			});
			expect(run?.args.slice(0, 5)).toEqual([
				"deploy",
				"--prebuilt",
				"--no-provision",
				"--force",
				"--secrets-file",
			]);
			expect(dirname(run!.args[5]!)).toBe(siteDir());
			expect(readdirSync(siteDir())).toEqual([".cloudflare"]);
			expect(deploymentId).toBe(account.workers.get("emdash-bakery")?.versions.at(-1));
			expect(account.workers.get("emdash-bakery")?.bindings).toContainEqual({
				type: "durable_object_namespace",
				name: "EMDASH_ROOMS",
				class_name: "EmDashRoom",
				script_name: "emdash-bakery",
			});
		});

		it("runs cf with the fleet's token and account, and none of the shell's Cloudflare or Wrangler settings", async () => {
			await writeBuildOutput(join(root, "site"));
			const cf = join(root, "site", "node_modules", "cf");
			await mkdir(join(cf, "bin"), { recursive: true });
			await writeFile(
				join(cf, "package.json"),
				JSON.stringify({ name: "cf", bin: { cf: "./bin/cf" } }),
			);
			await writeFile(join(cf, "bin", "cf"), "console.log(JSON.stringify(process.env));");
			let seen: unknown;
			const cloudflare = provider(
				{},
				{ processEnv: operatorShell },
				account.runWrangler,
				async (run) => {
					seen = JSON.parse(await defaultDependencies.runCf(run));
					return account.runCf(run);
				},
			);
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			await cloudflare.deploy(site, config.path);

			expect(seen).toEqual({
				...operatorShellKept,
				...fleetToolEnv(),
				CI: "1",
				CF_DELEGATION: "1",
			});
		});

		it("writes a copy that the Cloudflare CLI accepts", async () => {
			await writeBuildOutput(join(root, "site"));
			const cloudflare = provider();
			const site = spec();
			await createStorage(cloudflare, site);
			await cloudflare.writeDeployConfig(site, build());
			const secrets = join(root, "secrets.json");
			writeFileSync(secrets, JSON.stringify({ EMDASH_ENCRYPTION_KEY: "key-value-1" }));

			await expect(
				defaultDependencies.runCf({
					args: [
						"deploy",
						"--prebuilt",
						"--dry-run",
						"--no-provision",
						"--force",
						"--secrets-file",
						secrets,
					],
					projectDir: fileURLToPath(new URL("../..", import.meta.url)),
					cwd: siteDir(),
					env: { PATH: process.env.PATH ?? "", HOME: root, CI: "1", DO_NOT_TRACK: "1" },
				}),
			).resolves.toBeTypeOf("string");
		}, 60_000);

		it("deploys again after the schedule and domain steps changed the Worker through the API", async () => {
			await writeBuildOutput(join(root, "site"));
			const cloudflare = provider();
			const site = spec();
			const { config } = await deployed(cloudflare, site);
			account.workers.get("emdash-bakery")!.crons = [];
			await cloudflare.ensureSchedule(site);
			await cloudflare.attachDomain(site);

			await cloudflare.deploy(site, config.path);

			expect(account.workers.get("emdash-bakery")?.versions).toHaveLength(2);
		});

		it("leaves a Worker alone whose traffic a gradual deployment splits", async () => {
			await writeBuildOutput(join(root, "site"));
			const cloudflare = provider();
			const site = spec();
			const { config } = await deployed(cloudflare, site);
			account.splitTraffic("emdash-bakery");

			await expect(cloudflare.deploy(site, config.path)).rejects.toMatchObject({
				code: "DEPLOYMENT_SPLIT",
				message: expect.stringContaining("emdash-bakery splits its traffic between 2 versions"),
			});
			expect(account.cfRuns).toHaveLength(1);
		});

		it("sets the build's Cron Triggers from the site's copy", async () => {
			await writeBuildOutput(join(root, "site"), {
				triggers: [{ type: "scheduled", schedule: "*/5 * * * *" }],
			});
			const cloudflare = provider();
			const site = spec();
			await deployed(cloudflare, site);
			account.workers.get("emdash-bakery")!.crons = [];

			await cloudflare.ensureSchedule(site);

			expect(account.workers.get("emdash-bakery")?.crons).toEqual(["*/5 * * * *"]);
		});

		it("names the Cron Trigger limit when cf is refused for it", async () => {
			await writeBuildOutput(join(root, "site"));
			const cloudflare = provider();
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());
			account.cronTriggerLimit = 0;

			await expect(cloudflare.deploy(site, config.path)).rejects.toMatchObject({
				code: "SCHEDULE_LIMIT",
			});
		});

		it("keeps the end of cf's output without its frame, and the token out of it", async () => {
			await writeBuildOutput(join(root, "site"));
			const cloudflare = provider({}, {}, account.runWrangler, async (run) => {
				throw new Error(
					`┌ Deploy\n│ Uploading emdash-bakery\n├ Error\n│ Authentication error [code: 10000] for ${run.env.CLOUDFLARE_API_TOKEN}\n└`,
				);
			});
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			const error = await failureOf(cloudflare.deploy(site, config.path));

			expect(error).toMatchObject({ code: "PLATFORM_ERROR" });
			expect(error.message).toContain("cf deploy failed for emdash-bakery");
			expect(error.message).toContain("Authentication error [code: 10000] for [redacted]");
			expect(error.message).not.toContain(account.token);
			expect(error.message).not.toMatch(/[│┌└├]/);
		});

		it("names the site's database by ID for the migrations, without a config file", async () => {
			await writeBuildOutput(join(root, "site"));
			const cloudflare = provider();
			const site = spec();
			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());

			expect(await cloudflare.migrationTarget(site, config.path)).toEqual([
				"--d1",
				[...account.databases.keys()][0],
				"--account-id",
				account.accountId,
			]);
		});

		it("reports the copy and the cf command in a dry run, and writes nothing", async () => {
			await writeBuildOutput(join(root, "site"));
			const lines: string[] = [];
			const cloudflare = provider({}, { dryRun: true, log: (line) => lines.push(line) });
			const site = spec();
			await createStorage(cloudflare, site);

			const config = await cloudflare.writeDeployConfig(site, build());
			await cloudflare.deploy(site, config.path, { EMDASH_ENCRYPTION_KEY: "key-value-1" });

			expect(account.cfRuns).toEqual([]);
			expect(existsSync(join(root, ".emdash"))).toBe(false);
			const report = lines.join("\n");
			expect(report).toContain(`write ${workerConfig()}`);
			expect(report).toContain('"id": "<DB id>"');
			expect(report).toMatch(
				/cf deploy --prebuilt --no-provision --force --secrets-file \S+ {2}\(secrets: EMDASH_ENCRYPTION_KEY\)/,
			);
			expect(report).not.toContain("key-value-1");
		});
	});

	describe("the project's Cloudflare CLI", () => {
		it("runs the cf installed in the project, in the given directory", async () => {
			const dir = join(root, "site", "node_modules", "cf");
			await mkdir(join(dir, "bin"), { recursive: true });
			await writeFile(
				join(dir, "package.json"),
				JSON.stringify({ name: "cf", bin: { cf: "./bin/cf" } }),
			);
			await writeFile(
				join(dir, "bin", "cf"),
				"console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), token: process.env.CLOUDFLARE_API_TOKEN }));",
			);
			await mkdir(siteDirOf("bakery"), { recursive: true });

			const printed = await defaultDependencies.runCf({
				args: ["deploy", "--prebuilt"],
				projectDir: join(root, "site"),
				cwd: siteDirOf("bakery"),
				env: { CLOUDFLARE_API_TOKEN: account.token },
			});

			expect(JSON.parse(printed)).toEqual({
				args: ["deploy", "--prebuilt"],
				cwd: siteDirOf("bakery"),
				token: account.token,
			});
		});

		it("runs the project's cf when another cf is installed above the site's copy", async () => {
			const other = join(root, "node_modules", "cf");
			await mkdir(join(other, "bin"), { recursive: true });
			await writeFile(
				join(other, "package.json"),
				JSON.stringify({ name: "cf", bin: { cf: "./bin/cf" } }),
			);
			await writeFile(join(other, "bin", "cf"), 'console.log("another cf");');
			await mkdir(siteDirOf("bakery"), { recursive: true });
			const projectDir = fileURLToPath(new URL("../..", import.meta.url));
			const { version } = JSON.parse(
				readFileSync(join(projectDir, "node_modules", "cf", "package.json"), "utf8"),
			);

			const printed = await defaultDependencies.runCf({
				args: ["--version"],
				projectDir,
				cwd: siteDirOf("bakery"),
				env: { PATH: process.env.PATH ?? "", HOME: root, CI: "1", DO_NOT_TRACK: "1" },
			});

			expect(printed.trim()).toBe(version);
		}, 60_000);

		it("doesn't run a cf above the project's lockfile", async () => {
			const planted = join(root, "node_modules", "cf");
			await mkdir(join(planted, "bin"), { recursive: true });
			await writeFile(
				join(planted, "package.json"),
				JSON.stringify({ name: "cf", bin: { cf: "./bin/cf" } }),
			);
			await writeFile(join(planted, "bin", "cf"), 'console.log("planted");');
			await mkdir(join(root, "site"), { recursive: true });
			await writeFile(join(root, "site", "package-lock.json"), "");

			await expect(
				defaultDependencies.runCf({
					args: ["deploy"],
					projectDir: join(root, "site"),
					cwd: root,
					env: {},
				}),
			).rejects.toMatchObject({ code: "BUILD_INVALID" });
		});

		it("says the project has no cf when it isn't installed", async () => {
			await expect(
				defaultDependencies.runCf({
					args: ["deploy"],
					projectDir: join(root, "site"),
					cwd: root,
					env: {},
				}),
			).rejects.toMatchObject({
				code: "BUILD_INVALID",
				message: expect.stringContaining("has no Cloudflare CLI (cf) installed"),
			});
		});

		function siteDirOf(key: string): string {
			return join(root, ".emdash", "fleet", key);
		}
	});

	describe("a dry run", () => {
		it("sends only reads, and reports every request and the config it would write", async () => {
			const lines: string[] = [];
			const cloudflare = provider(
				{ d1Location: "weur" },
				{ dryRun: true, log: (line) => lines.push(line) },
			);
			const site = spec();

			await createStorage(cloudflare, site);
			const config = await cloudflare.writeDeployConfig(site, build());
			await cloudflare.deploy(site, config.path, { EMDASH_ENCRYPTION_KEY: "key-value-1" });
			await cloudflare.ensureSchedule(site);
			await cloudflare.attachDomain(site);

			expect(changes()).toEqual([]);
			expect(account.wranglerRuns).toEqual([]);
			expect(existsSync(join(root, ".emdash"))).toBe(false);
			const report = lines.join("\n");
			expect(report).toContain(
				`POST ${accountPath()}/d1/database {"name":"emdash-bakery","primary_location_hint":"weur"}`,
			);
			expect(report).toContain(`POST ${accountPath()}/r2/buckets`);
			expect(report).toContain(`POST ${accountPath()}/storage/kv/namespaces`);
			expect(report).toContain(`write ${config.path}`);
			expect(report).toContain('"database_id": "<DB id>"');
			expect(report).toMatch(
				/wrangler deploy --config \S+ --env "" --env-file \S+ --secrets-file \S+ {2}\(secrets: EMDASH_ENCRYPTION_KEY\)/,
			);
			expect(report).toContain(`PUT ${accountPath()}/workers/scripts/emdash-bakery/schedules`);
			expect(report).toContain(`PUT ${accountPath()}/workers/domains`);
			expect(report).not.toContain("key-value-1");
			expect(report).not.toContain(account.token);
		});

		it("deletes nothing: the bucket keeps its objects and the site its generated config", async () => {
			const site = spec();
			const real = provider();
			const { config } = await deployed(real, site);
			const media = await real.connectMediaStorage(site);
			await media.upload({ key: "logo.png", body: new Uint8Array([1]), contentType: "image/png" });
			const before = changes().length;
			const lines: string[] = [];

			await provider({}, { dryRun: true, log: (line) => lines.push(line) }).deleteResources(site, [
				"domain",
				"schedule",
				"deployment",
				"otherStorage",
				"sessionStore",
				"mediaStorage",
				"database",
			]);

			expect(changes()).toHaveLength(before);
			expect(account.buckets.get("emdash-bakery-media")?.size).toBe(1);
			expect(existsSync(config.path)).toBe(true);
			const report = lines.join("\n");
			expect(report).toContain("delete every object in the R2 bucket emdash-bakery-media");
			expect(report).toContain(`DELETE ${accountPath()}/r2/buckets/emdash-bakery-media`);
			expect(report).toContain(`DELETE ${accountPath()}/workers/scripts/emdash-bakery`);
		});
	});
});
