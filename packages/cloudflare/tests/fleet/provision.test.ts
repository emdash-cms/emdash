import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	abandon,
	provision,
	reconcile,
	remove as removeSite,
	resolveFleetConfig,
	restore,
	siteSpec,
	type ProvisionOptions,
} from "@emdash-cms/fleet";
import { connectionMigrator, writeProjectFixture } from "@emdash-cms/fleet/conformance";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	name as packageName,
	version as packageVersion,
} from "../../package.json" with { type: "json" };
import { createCloudflareProvider } from "../../src/fleet/provider.js";
import { writeBuildOutput } from "./build-output-fixture.js";
import { FakeCloudflare } from "./fake-cloudflare.js";

describe("provision on Cloudflare", () => {
	let root: string;
	let account: FakeCloudflare;
	let time: number;
	let waited: number;

	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-cloudflare-")));
		account = new FakeCloudflare();
		time = Date.UTC(2026, 10, 28, 9);
		waited = 0;
		await writeProjectFixture(join(root, "site"));
		const installed = join(root, "site", "node_modules", packageName);
		await mkdir(installed, { recursive: true });
		await writeFile(
			join(installed, "package.json"),
			JSON.stringify({ name: packageName, version: packageVersion }),
		);
		await mkdir(join(root, "site", "dist", "server"), { recursive: true });
		await writeFile(
			join(root, "site", "dist", "server", "wrangler.json"),
			JSON.stringify({
				name: "shared-project",
				main: "entry.mjs",
				d1_databases: [{ binding: "DB", database_name: "shared-project" }],
				r2_buckets: [{ binding: "MEDIA", bucket_name: "shared-project-media" }],
				kv_namespaces: [{ binding: "SESSION" }],
			}),
		);
	});

	afterEach(async () => {
		account.close();
		await rm(root, { recursive: true, force: true });
	});

	function setup(requests = 1100, runWrangler = account.runWrangler, runCf = account.runCf) {
		const provider = createCloudflareProvider(
			{ accountId: account.accountId, requestBudget: { requests, windowSeconds: 300 } },
			{
				fetch: account.fetch,
				now: () => time,
				sleep: async (milliseconds) => {
					waited += milliseconds;
					time += milliseconds;
				},
				runWrangler,
				runCf,
			},
		);
		const fleet = resolveFleetConfig(
			{
				name: "agency",
				provider,
				defaults: { layout: "shared", project: "./site" },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			join(root, "fleet.config.ts"),
		);
		const env = { CLOUDFLARE_API_TOKEN: account.token };
		const bound = provider.withContext({
			env,
			fleetDir: root,
			processEnv: {},
			dryRun: false,
			log: () => {},
		});
		const options: ProvisionOptions = {
			admin: "owner@example.com",
			signInLink: true,
			healthTimeoutMs: 1000,
			env,
			dependencies: {
				fetch: account.siteFetch,
				migrator: connectionMigrator((site) => bound.connectDatabase(site)),
				sleep: async () => {},
			},
		};
		return { fleet, options, bound };
	}

	it("stops at a refused request, names the wait, and finishes on the next run", async () => {
		const { fleet, options } = setup();
		account.rateLimitNext(
			(call) => call.method === "POST" && call.path.endsWith("/storage/kv/namespaces"),
			120,
		);

		const first = await provision(fleet, "bakery", options);

		expect(first.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "RATE_LIMITED",
				message: expect.stringContaining("Run the command again in 120 seconds"),
			},
		});
		expect(first.sites[0]?.steps.map((step) => `${step.name} ${step.status}`)).toEqual([
			"limits done",
			"database done",
			"media done",
			"sessions failed",
		]);
		expect(account.workers.size).toBe(0);
		expect(
			account.calls.filter(
				(call) => call.path.endsWith("/storage/kv/namespaces") && call.method === "POST",
			),
		).toHaveLength(1);

		const second = await provision(fleet, "bakery", options);
		expect(second.sites[0]?.error).toBeUndefined();
		expect(second.sites[0]?.status).toBe("done");
		const config = await readFile(
			join(root, ".emdash", "fleet", "bakery", "wrangler.json"),
			"utf8",
		);
		expect(JSON.parse(config)).toMatchObject({
			routes: [{ pattern: "bakery.example.com", custom_domain: true }],
		});
	});

	it.each([
		{ site: "a new site", hasDatabase: false },
		{ site: "a site with a database and no deployment", hasDatabase: true },
	])(
		"creates nothing for $site when the build binds its database under another name",
		async ({ hasDatabase }) => {
			await writeFile(
				join(root, "site", "dist", "server", "wrangler.json"),
				JSON.stringify({
					name: "shared-project",
					main: "entry.mjs",
					d1_databases: [{ binding: "DATABASE", database_name: "shared-project" }],
				}),
			);
			const { fleet, options, bound } = setup();
			if (hasDatabase) await bound.ensureDatabase(siteSpec(fleet, fleet.sites[0]!));
			const before = account.calls.length;

			const result = await provision(fleet, "bakery", options).catch((error: unknown) => error);

			expect(JSON.stringify(result) + String(result)).toContain("binds no D1 database as DB");
			const changes = account.calls
				.slice(before)
				.filter((call) => call.method !== "GET" && !call.path.endsWith("/query"));
			expect(changes).toEqual([]);
		},
	);

	it("creates nothing for a new site whose Build Output holds a symbolic link", async () => {
		await writeBuildOutput(join(root, "site"));
		const bundle = join(
			root,
			"site",
			".cloudflare",
			"output",
			"v1",
			"workers",
			"default",
			"bundle",
		);
		await symlink(join(bundle, "entry.mjs"), join(bundle, "link.mjs"));
		const { fleet, options } = setup();

		const result = await provision(fleet, "bakery", options).catch((error: unknown) => error);

		expect(JSON.stringify(result) + String(result)).toContain("symbolic link");
		expect(account.calls.filter((call) => call.method !== "GET")).toEqual([]);
	});

	it("stops at a refused database query without a public URL, and finishes on the next run", async () => {
		const { fleet, options } = setup();
		let queries = 0;
		account.rateLimitNext((call) => call.path.endsWith("/query") && ++queries === 700, 30);

		const first = await provision(fleet, "bakery", options);

		expect(first.sites[0]?.error?.code).toBe("RATE_LIMITED");
		expect(account.domains.size).toBe(0);

		const second = await provision(fleet, "bakery", options);
		expect(second.sites[0]?.error).toBeUndefined();
		expect(second.sites[0]?.status).toBe("done");
	});

	it("waits for room in the request budget before the migrations start", async () => {
		const { fleet, options } = setup(650);

		const result = await provision(fleet, "bakery", options);

		expect(result.sites[0]?.error).toBeUndefined();
		expect(waited).toBeGreaterThanOrEqual(300_000);
	});

	it.each([
		[
			"an R2 bucket",
			{ r2_buckets: [{ binding: "UPLOADS", bucket_name: "shared-project-uploads" }] },
			() => account.buckets.delete("emdash-bakery-uploads"),
			undefined,
		],
		[
			"a KV namespace",
			{ kv_namespaces: [{ binding: "CACHE" }] },
			() => {
				for (const [id, title] of account.namespaces) {
					if (title === "emdash-bakery-cache") account.namespaces.delete(id);
				}
			},
			"binds other storage than the storage emdash-bakery-cache, so it isn't bound to it.",
		],
	] as const)(
		"creates %s anew for a deployed site, and fails only when the Worker isn't bound to it",
		async (_, extra, remove, problem) => {
			const config = join(root, "site", "dist", "server", "wrangler.json");
			const base = JSON.parse(await readFile(config, "utf8")) as Record<string, unknown[]>;
			const fields = Object.entries(extra).map(([field, entries]) => [
				field,
				[...(base[field] ?? []), ...entries],
			]);
			await writeFile(config, JSON.stringify({ ...base, ...Object.fromEntries(fields) }));
			const { fleet, options } = setup();
			expect((await provision(fleet, "bakery", options)).sites[0]?.status).toBe("done");
			remove();

			const result = await provision(fleet, "bakery", options);

			expect(result.sites[0]?.status).toBe(problem ? "failed" : "done");
			if (problem) expect(result.sites[0]?.error?.message).toContain(problem);
			expect(result.sites[0]?.steps.find((step) => step.name === "storage")?.status).toBe("done");
			expect(account.wranglerRuns).toHaveLength(1);
		},
	);

	it("provisions a site from Cloudflare's Build Output with the project's cf", async () => {
		await rm(join(root, "site", "dist"), { recursive: true, force: true });
		await writeBuildOutput(join(root, "site"));
		const { fleet, options } = setup();

		const result = await provision(fleet, "bakery", options);

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect(account.wranglerRuns).toEqual([]);
		expect(account.cfRuns).toHaveLength(1);
		expect([...account.domains.values()]).toMatchObject([
			{ hostname: "bakery.example.com", service: [...account.workers.keys()][0] },
		]);
	});

	it("leaves a site waiting when a gradual deployment splits its Worker's traffic", async () => {
		await rm(join(root, "site", "dist"), { recursive: true, force: true });
		await writeBuildOutput(join(root, "site"));
		const { fleet, options } = setup();
		expect((await provision(fleet, "bakery", options)).sites[0]?.status).toBe("done");
		const [name, worker] = [...account.workers][0]!;
		worker.secrets.delete("EMDASH_ENCRYPTION_KEY");
		account.splitTraffic(name);

		const result = await provision(fleet, "bakery", options);

		expect(result.sites[0]?.status).toBe("waiting");
		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.steps).toEqual([
			{
				name: "limits",
				status: "waiting",
				detail: expect.stringContaining(`${name} splits its traffic between 2 versions`),
			},
		]);
		expect(account.cfRuns).toHaveLength(1);
	});

	it("keeps the token and the key out of the result when Wrangler's output repeats them", async () => {
		let key: string | undefined;
		const { fleet, options } = setup(1100, async (run) => {
			const output = await account.runWrangler(run);
			key = account.wranglerRuns.at(-1)?.secrets?.EMDASH_ENCRYPTION_KEY;
			throw new Error(`${output}\nupload failed with ${run.env.CLOUDFLARE_API_TOKEN} and ${key}`);
		});

		const result = await provision(fleet, "bakery", options);

		expect(key).toMatch(/^emdash_enc_v1_/);
		expect(result.sites[0]?.error?.message).toContain(
			"upload failed with [redacted] and [redacted]",
		);
		expect(JSON.stringify(result)).not.toContain(account.token);
		expect(JSON.stringify(result)).not.toContain(key);
	});

	it("doesn't list a database an entry names as its other storage as an unnamed site", async () => {
		await writeFile(
			join(root, "site", "dist", "server", "wrangler.json"),
			JSON.stringify({
				name: "shared-project",
				main: "entry.mjs",
				d1_databases: [
					{ binding: "DB", database_name: "shared-project" },
					{ binding: "ANALYTICS", database_name: "shared-project-analytics" },
				],
				r2_buckets: [{ binding: "MEDIA", bucket_name: "shared-project-media" }],
				kv_namespaces: [{ binding: "SESSION" }],
			}),
		);
		const { fleet, options } = setup();
		const named = resolveFleetConfig(
			{
				...fleet.config,
				sites: {
					bakery: {
						url: "https://bakery.example.com",
						resources: { otherStorage: { ANALYTICS: "emdash-stats" } },
					},
				},
			},
			fleet.configPath,
		);
		expect((await provision(named, "bakery", options)).sites[0]?.status).toBe("done");

		const result = await reconcile(named, { select: { all: true }, env: options.env });

		expect(Array.from(account.databases.values(), (database) => database.name)).toContain(
			"emdash-stats",
		);
		expect(result.unnamed).toEqual([]);
	});

	it("refuses to abandon a site whose Worker is bound to no database", async () => {
		const { fleet, options } = setup();
		expect((await provision(fleet, "bakery", options)).sites[0]?.status).toBe("done");
		const [name, worker] = [...account.workers][0]!;
		worker.bindings = worker.bindings.filter((binding) => binding.type !== "d1");
		let asked = false;

		await expect(
			abandon(fleet, "bakery", {
				env: options.env,
				confirm: async () => {
					asked = true;
					return true;
				},
			}),
		).rejects.toMatchObject({
			code: "ABANDON_REFUSED",
			message: expect.stringContaining("is bound to no database"),
		});
		expect(asked).toBe(false);
		expect(account.workers.has(name)).toBe(true);
	});

	it("refuses to abandon a site whose other storage it can't tell, without the build or the generated config", async () => {
		const { fleet, options } = setup();
		expect((await provision(fleet, "bakery", options)).sites[0]?.status).toBe("done");
		await rm(join(root, ".emdash"), { recursive: true, force: true });
		await rm(join(root, "site", "dist"), { recursive: true, force: true });
		let asked = false;

		await expect(
			abandon(fleet, "bakery", {
				env: options.env,
				confirm: async () => {
					asked = true;
					return true;
				},
			}),
		).rejects.toMatchObject({
			code: "ABANDON_REFUSED",
			message: expect.stringContaining("can't tell which other storage the site has"),
		});
		expect(asked).toBe(false);
		expect(account.databases.size).toBe(1);
	});

	it.for([
		[
			"a Wrangler build",
			async (cron: string) => {
				const path = join(root, "site", "dist", "server", "wrangler.json");
				const config = JSON.parse(await readFile(path, "utf8"));
				await writeFile(path, JSON.stringify({ ...config, triggers: { crons: [cron] } }));
			},
		],
		[
			"a Build Output build",
			async (cron: string) => {
				await rm(join(root, "site", "dist"), { recursive: true, force: true });
				await writeBuildOutput(join(root, "site"), {
					triggers: [{ type: "scheduled", schedule: cron }],
				});
			},
		],
	] as const)(
		"restores the Cron Trigger of %s when the site's generated config is gone",
		async ([, writeBuild]) => {
			const cron = "*/5 * * * *";
			await writeBuild(cron);
			const { fleet: base, options } = setup();
			const fleet = resolveFleetConfig(
				{
					name: "agency",
					provider: base.provider!,
					defaults: { layout: "shared", project: "./site" },
					sites: { bakery: { url: "https://bakery.example.com", tokenEnv: "SITE_TOKEN" } },
				},
				join(root, "fleet.config.ts"),
			);
			const env = { ...options.env, SITE_TOKEN: "ec_pat_restore_4c1d" };
			expect((await provision(fleet, "bakery", { ...options, env })).sites[0]?.status).toBe("done");
			const worker = [...account.workers.values()][0]!;
			expect(worker.crons).toEqual([cron]);
			const removed = await removeSite(fleet, "bakery", {
				out: "exports",
				cwd: root,
				env,
				dependencies: {
					fetch: async (input, init) =>
						new URL(input instanceof Request ? input.url : input).pathname ===
						"/_emdash/api/admin/transfer/exports"
							? Response.json({ data: { items: [] } })
							: account.siteFetch(input, init),
					exporter: { export: (site) => writeFile(site.output, "package") },
				},
			});
			expect(removed.sites[0]?.status).toBe("done");
			expect(worker.crons).toEqual([]);
			await rm(join(root, ".emdash", "fleet"), { recursive: true, force: true });

			const restored = await restore(fleet, "bakery", { env });

			expect(restored.sites[0]?.error).toBeUndefined();
			expect(restored.sites[0]?.status).toBe("done");
			expect(worker.crons).toEqual([cron]);
		},
	);
});
