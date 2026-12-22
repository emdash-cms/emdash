import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { saveCredentials } from "emdash/internal/cli/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LoadedFleet } from "../src/config.js";
import { useCommands } from "../src/conformance/commands.js";
import { useConformancePlatform } from "../src/conformance/harness.js";
import { deploy, type DeployOptions } from "../src/deploy.js";
import { cliMigrator } from "../src/migrate.js";
import { FleetProviderError } from "../src/provider.js";
import { LOCAL_TOKEN, localHarness } from "./helpers/local-platform.js";
import { sharedDirectory } from "./helpers/private-directory.js";

describe("deploy", () => {
	const run = useConformancePlatform(localHarness());
	const commands = useCommands(run);
	let configHome: string;

	beforeEach(async () => {
		configHome = await mkdtemp(join(tmpdir(), "emdash-fleet-deploy-store-"));
		vi.stubEnv("XDG_CONFIG_HOME", configHome);
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await rm(configHome, { recursive: true, force: true });
	});

	async function setMarker(fleet: LoadedFleet, value: string): Promise<void> {
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			await db.insertInto("options").values({ name: "emdash:fleet", value }).execute();
		} finally {
			await db.destroy();
		}
	}

	function options(extra: Partial<DeployOptions> = {}): DeployOptions {
		return {
			select: { all: true },
			env: run.platform.env,
			timeoutMs: 1000,
			dependencies: commands.dependencies,
			...extra,
		};
	}

	async function createSites(fleet: LoadedFleet, keys: string[]): Promise<void> {
		for (const key of keys) {
			// oxlint-disable-next-line no-await-in-loop -- a few sites, one after another
			await run.createSite(fleet, key);
		}
		run.observed.calls.length = 0;
	}

	it("skips a repo site, which takes no place in a wave", async () => {
		const loaded = run.fleet({ bakery: {}, press: { layout: "repo" }, corner: {} });
		await createSites(loaded, ["bakery", "corner"]);

		const result = await deploy(loaded, options());

		expect(result.sites.map((site) => [site.key, site.status, site.wave])).toEqual([
			["bakery", "done", 1],
			["press", "skipped", undefined],
			["corner", "done", 2],
		]);
		expect(result.sites[1]?.steps).toEqual([
			{ name: "layout", status: "skipped", detail: "repo layout: its own pipeline deploys it" },
		]);
		expect(result.waves).toBe(2);
	});

	it("skips a site that has nothing on the platform yet, and goes on", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await createSites(loaded, ["corner"]);

		const result = await deploy(loaded, options());

		expect(result.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "skipped"],
			["corner", "done"],
		]);
		expect(result.sites[0]?.steps[0]?.detail).toContain("provision bakery");
	});

	it("runs the sites that an order names first, in its order", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {}, harbour: {} });
		await createSites(loaded, ["bakery", "corner", "harbour"]);

		const result = await deploy(loaded, options({ order: ["harbour", "bakery"] }));

		expect(result.sites.map((site) => [site.key, site.wave])).toEqual([
			["harbour", 1],
			["bakery", 2],
			["corner", 3],
		]);
	});

	it("reads every site in a dry run, also after one that would wait", async () => {
		const original = run.fleet({ bakery: {}, corner: {} });
		await createSites(original, ["bakery", "corner"]);
		const moved = run.fleet({
			bakery: { resources: { database: `${run.spec(original).names.database}-copy` } },
			corner: {},
		});
		await run.provider().ensureDatabase(run.spec(moved));

		const result = await deploy(moved, options({ dryRun: true }));

		expect(result.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "waiting"],
			["corner", "skipped"],
		]);
		expect(result.sites[1]?.steps.map((step) => step.name)).toContain("migrate");
		expect(result.stoppedAfter).toBeUndefined();
	});

	it("needs a selection", async () => {
		await expect(deploy(run.fleet(), options({ select: {} }))).rejects.toMatchObject({
			code: "SELECTION_REQUIRED",
		});
		expect(run.observed.calls).toEqual([]);
	});

	it("stops before any site when the project isn't built", async () => {
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		await rm(join(run.root, "site", ".emdash", "migrations.json"));

		await expect(deploy(loaded, options())).rejects.toMatchObject({ code: "BUILD_MISSING" });
		expect(run.observed.calls).toEqual([]);
	});

	it("fails a site whose database lacks a migration of the build after the deploy", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await createSites(loaded, ["bakery", "corner"]);
		commands.dependencies.migrator = {
			...commands.dependencies.migrator!,
			check: async () => ({ pending: ["900_reviews"], unknownApplied: ["899_other"] }),
		};

		const result = await deploy(loaded, options());

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "CHECK_FAILED",
				message: expect.stringMatching(
					/1 migration of the build isn't applied.*1 migration the build doesn't know/,
				),
			},
		});
		expect(result.sites[1]?.status).toBe("skipped");
	});

	it("fails a site before the deploy when its database has a migration the build doesn't know", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await createSites(loaded, ["bakery", "corner"]);
		const migrator = commands.dependencies.migrator!;
		commands.dependencies.migrator = {
			...migrator,
			status: async (migration) => ({
				...(await migrator.status(migration)),
				unknownApplied: ["899_other"],
			}),
		};

		const result = await deploy(loaded, options());

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "MIGRATE_FAILED", message: expect.stringContaining("899_other") },
		});
		expect(run.observed.calls).not.toContain("deploy");
		expect(result.sites[1]?.status).toBe("skipped");
	});

	it("sends the custom headers stored for the site while it waits for the new deployment", async () => {
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		saveCredentials(loaded.sites[0]!.url, {
			accessToken: "ec_pat_stored",
			refreshToken: "ec_refresh_stored",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "X-Proxy-Client": "fleet" },
		});
		const site = commands.dependencies.fetch!;
		commands.dependencies.fetch = async (input, init) =>
			new Headers(init?.headers).get("X-Proxy-Client") === "fleet"
				? site(input, init)
				: new Response("Sign in", { status: 403 });

		const result = await deploy(loaded, options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
	});

	it("fails the health step at once and sends nothing when a stored header can't be sent", async () => {
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		saveCredentials(loaded.sites[0]!.url, {
			accessToken: "ec_pat_stored",
			refreshToken: "ec_refresh_stored",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "X-Proxy-Client": "fleet\r\nX-Injected: 1" },
		});
		const site = commands.dependencies.fetch!;
		let requests = 0;
		commands.dependencies.fetch = async (input, init) => {
			requests++;
			return site(input, init);
		};

		const result = await deploy(loaded, options());

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "CREDENTIAL_UNSENDABLE",
				message: expect.stringContaining("the stored header X-Proxy-Client"),
			},
		});
		expect(result.sites[0]?.steps.at(-1)).toMatchObject({ name: "health", status: "failed" });
		expect(JSON.stringify(result)).not.toContain("X-Injected");
		expect(requests).toBe(0);
	});

	function unknownHost(): never {
		throw new TypeError("fetch failed", {
			cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
		});
	}

	it("reaches a site this machine's resolver doesn't know through its zone's nameservers, with the stored headers", async () => {
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		saveCredentials(loaded.sites[0]!.url, {
			accessToken: "ec_pat_stored",
			refreshToken: "ec_refresh_stored",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "X-Proxy-Client": "fleet" },
		});
		const site = commands.dependencies.fetch!;
		const asked: string[] = [];
		commands.dependencies.fetch = async () => unknownHost();
		commands.dependencies.fetchThroughZone = async (hostname) => {
			asked.push(hostname);
			return async (input, init) =>
				new Headers(init?.headers).get("X-Proxy-Client") === "fleet"
					? site(input, init)
					: new Response("Sign in", { status: 403 });
		};

		const result = await deploy(loaded, options());

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps.at(-1)).toMatchObject({
			name: "health",
			status: "done",
			detail: expect.stringContaining("asked through its zone's nameservers"),
		});
		expect(asked).toEqual([new URL(loaded.sites[0]!.url).hostname]);
	});

	it("fails the health step with the resolver's answer when the zone's nameservers don't know the site either", async () => {
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		commands.dependencies.fetch = async () => unknownHost();
		commands.dependencies.fetchThroughZone = async () => undefined;

		const result = await deploy(loaded, options({ timeoutMs: 0 }));

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "HEALTH_FAILED",
				message: expect.stringContaining("Its last answer: ENOTFOUND."),
			},
		});
	});

	it.each([
		{
			marker: JSON.stringify({ fleet: "conformance", key: "corner", origin: "provisioned" }),
			reason: 'belongs to the site "corner"',
		},
		{
			marker: JSON.stringify({ fleet: "conformance" }),
			reason: "a fleet marker this version can't read",
		},
	])("doesn't deploy to a database whose marker $reason", async ({ marker, reason }) => {
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		await setMarker(loaded, marker);

		const result = await deploy(loaded, options());

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "SITE_NOT_OWNED", message: expect.stringContaining(reason) },
		});
		expect(run.observed.calls).not.toContain("deploy");
	});

	it("keeps the provider's credential out of a failed step", async () => {
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		run.observed.failNext = "deploy";
		run.observed.failure = new Error(`the platform refused ${LOCAL_TOKEN}`);
		const reported: string[] = [];

		const result = await deploy(
			loaded,
			options({ onStep: (_key, step) => reported.push(step.detail ?? "") }),
		);

		expect(result.sites[0]?.error?.message).toBe("the platform refused [redacted]");
		expect(JSON.stringify([result, reported])).not.toContain(LOCAL_TOKEN);
	});

	it("leaves a site waiting whose deployment splits its traffic, and starts no further wave", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await createSites(loaded, ["bakery", "corner"]);
		run.observed.failNext = "deploy";
		run.observed.failure = new FleetProviderError(
			"DEPLOYMENT_SPLIT",
			"The deployment splits its traffic between 2 versions.",
		);

		const result = await deploy(loaded, options());

		expect(result.sites.map((site) => [site.key, site.status, site.error])).toEqual([
			["bakery", "waiting", undefined],
			["corner", "skipped", undefined],
		]);
		expect(result.sites[0]?.steps.at(-1)).toEqual({
			name: "deploy",
			status: "waiting",
			detail: "The deployment splits its traffic between 2 versions.",
		});
	});

	it("starts no further wave after the platform refused a request for its rate", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await createSites(loaded, ["bakery", "corner"]);
		run.observed.failNext = "inspect";
		run.observed.failure = new FleetProviderError("RATE_LIMITED", "The platform refused it.", {
			retryAfterSeconds: 30,
		});

		const result = await deploy(loaded, options());

		expect(result.sites.map((site) => [site.key, site.status, site.error?.code])).toEqual([
			["bakery", "failed", "RATE_LIMITED"],
			["corner", "skipped", undefined],
		]);
		expect(run.observed.calls).toEqual(["inspect"]);
	});

	it("listens once per stop signal for a wave of eleven sites, stops each site's migration and passes the signal on once", async () => {
		const keys = Array.from({ length: 11 }, (_, index) => `site-${index + 1}`);
		const loaded = run.fleet(Object.fromEntries(keys.map((key) => [key, {}])));
		await createSites(loaded, keys);
		const pids = join(run.root, "pids");
		await mkdir(pids);
		const emdash = join(run.root, "site", "node_modules", "emdash");
		await mkdir(emdash, { recursive: true });
		await writeFile(
			join(emdash, "package.json"),
			JSON.stringify({ name: "emdash", type: "module", exports: { "./cli": "./cli.mjs" } }),
		);
		await writeFile(
			join(emdash, "cli.mjs"),
			`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pids)} + "/" + process.pid, "");\nsetTimeout(() => {}, 60_000);\n`,
		);
		const realKill = process.kill.bind(process);
		const kill = vi
			.spyOn(process, "kill")
			.mockImplementation((pid, sent) => (pid === process.pid ? true : realKill(pid, sent)));
		const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
		const listeners = signals.map((name) => process.listenerCount(name));
		const warnings: string[] = [];
		const onWarning = (warning: Error) => warnings.push(warning.name);
		process.on("warning", onWarning);
		try {
			const deploying = deploy(
				loaded,
				options({
					waveSize: 11,
					dependencies: { ...commands.dependencies, migrator: cliMigrator },
				}),
			);
			await vi.waitFor(() => expect(readdirSync(pids)).toHaveLength(11), { timeout: 20_000 });
			const running = readdirSync(pids).map(Number);

			expect(signals.map((name) => process.listenerCount(name))).toEqual(
				listeners.map((count) => count + 1),
			);
			process.emit("SIGTERM", "SIGTERM");

			await vi.waitFor(
				() => {
					for (const pid of running) expect(() => realKill(pid, 0)).toThrow();
				},
				{ timeout: 10_000 },
			);
			const result = await deploying;
			expect(result.sites.map((site) => site.status)).toEqual(keys.map(() => "failed"));
			expect(kill.mock.calls.filter(([pid]) => pid === process.pid)).toEqual([
				[process.pid, "SIGTERM"],
			]);
			expect(signals.map((name) => process.listenerCount(name))).toEqual(listeners);
			await new Promise((resolve) => setImmediate(resolve));
			expect(warnings).not.toContain("MaxListenersExceededWarning");
		} finally {
			process.removeListener("warning", onWarning);
			kill.mockRestore();
		}
	}, 60_000);

	it("reads no further site in a dry run after the platform refused a request for its rate", async () => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await createSites(loaded, ["bakery", "corner"]);
		run.observed.failNext = "inspect";
		run.observed.failure = new FleetProviderError("RATE_LIMITED", "The platform refused it.", {
			retryAfterSeconds: 30,
		});

		const result = await deploy(loaded, options({ dryRun: true }));

		expect(result.sites.map((site) => [site.key, site.status, site.error?.code])).toEqual([
			["bakery", "failed", "RATE_LIMITED"],
			["corner", "skipped", undefined],
		]);
		expect(result.sites[1]?.steps).toEqual([
			{ name: "resources", status: "skipped", detail: "not read after the rate limit" },
		]);
		expect(run.observed.calls).toEqual(["inspect"]);
	});

	it.skipIf(process.platform === "win32")(
		"reads a dry run where other users can write above the temporary and the cache directory",
		async () => {
			const shared = sharedDirectory();
			try {
				vi.stubEnv("TMPDIR", shared);
				vi.stubEnv("XDG_CACHE_HOME", join(shared, "cache"));
				const loaded = run.fleet({ bakery: {} });
				await createSites(loaded, ["bakery"]);

				const result = await deploy(loaded, options({ dryRun: true }));

				expect(result.sites.map((site) => [site.key, site.error])).toEqual([["bakery", undefined]]);
				expect(result.sites[0]?.steps.map((step) => step.name)).toContain("migrate");
			} finally {
				await rm(shared, { recursive: true, force: true });
			}
		},
	);
});

describe("deploy with a provider that names its package", () => {
	const ADAPTER = "fleet-test-adapter";
	const run = useConformancePlatform(
		localHarness({ package: { name: ADAPTER, version: "2.1.0" } }),
	);
	const commands = useCommands(run);

	async function install(version: string): Promise<void> {
		const directory = join(run.root, "site", "node_modules", ADAPTER);
		await mkdir(directory, { recursive: true });
		await writeFile(join(directory, "package.json"), JSON.stringify({ name: ADAPTER, version }));
	}

	function deployBakery() {
		return deploy(run.fleet(), {
			select: { all: true },
			env: run.platform.env,
			timeoutMs: 1000,
			dependencies: commands.dependencies,
		});
	}

	it("stops before any site when the project has another version of it installed", async () => {
		await run.createSite(run.fleet());
		run.observed.calls.length = 0;
		await install("2.0.0");

		await expect(deployBakery()).rejects.toMatchObject({
			code: "PROVIDER_VERSION_MISMATCH",
			message: expect.stringMatching(/fleet-test-adapter 2\.1\.0.*fleet-test-adapter 2\.0\.0/),
		});
		expect(run.observed.calls).toEqual([]);
	});

	it("stops when the project doesn't have it installed", async () => {
		await run.createSite(run.fleet());

		await expect(deployBakery()).rejects.toMatchObject({
			code: "PROVIDER_VERSION_MISMATCH",
			message: expect.stringContaining("no fleet-test-adapter installed"),
		});
	});

	it("deploys when the project has the same version installed", async () => {
		await run.createSite(run.fleet());
		await install("2.1.0");

		expect((await deployBakery()).sites[0]?.status).toBe("done");
	});
});
