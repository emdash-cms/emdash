import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { saveCredentials } from "emdash/internal/cli/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LoadedFleet } from "../src/config.js";
import { useCommands } from "../src/conformance/commands.js";
import { addAdmin } from "../src/conformance/deploy.js";
import { useConformancePlatform } from "../src/conformance/harness.js";
import { FIXTURE_VERSION } from "../src/conformance/project.js";
import { deploy, type DeployOptions } from "../src/deploy.js";
import { cliMigrator } from "../src/migrate.js";
import { FleetProviderError } from "../src/provider.js";
import { provision } from "../src/provision.js";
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
			// oxlint-disable-next-line no-await-in-loop -- as above
			await addAdmin(run, fleet, key);
		}
		run.observed.calls.length = 0;
	}

	it("deploys a provisioned site without its custom domain when provision can't go on before a deploy, and provision then finishes it", async () => {
		const loaded = run.fleet();
		const site = run.spec(loaded);
		run.observed.failNext = "attachDomain";
		const stopped = await provision(loaded, "bakery", commands.options());
		const provider = run.provider();
		await provider.deleteResources(site, ["otherStorage"]);
		await provider.ensureOtherStorage(site, run.build);
		const refused = await provision(loaded, "bakery", commands.options());

		const planned = await deploy(loaded, options({ dryRun: true }));
		const result = await deploy(loaded, options());
		const finished = await provision(loaded, "bakery", commands.options());

		expect(stopped.sites[0]?.status).toBe("failed");
		expect(refused.sites[0]?.error?.message).toContain('Run `deploy` for "bakery"');
		expect(planned.sites[0]?.steps.at(-1)).toEqual({
			name: "health",
			status: "skipped",
			detail: `${site.names.deployment} has no custom domain yet, so the site wouldn't be asked. Finish the site with provision bakery after the deploy`,
		});
		expect(result.sites[0]?.status).toBe("waiting");
		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.steps.find((step) => step.name === "deploy")?.status).toBe("done");
		expect(result.sites[0]?.steps.at(-1)).toEqual({
			name: "health",
			status: "waiting",
			detail: `${site.names.deployment} has no custom domain yet, so the site wasn't asked whether the new deployment is up. Finish the site with provision bakery.`,
		});
		expect(finished.sites[0]?.error).toBeUndefined();
		expect(finished.sites[0]?.status).toBe("done");
		expect((await run.inspect(loaded)).found.domain).toBeDefined();
	});

	it("leaves a provisioned site whose setup never finished to provision, although its deployment binds other storage than the one found", async () => {
		const loaded = run.fleet();
		const site = run.spec(loaded);
		run.observed.failNext = "attachDomain";
		await provision(loaded, "bakery", commands.options());
		const provider = run.provider();
		await provider.deleteResources(site, ["otherStorage"]);
		await provider.ensureOtherStorage(site, run.build);
		const db = await provider.connectDatabase(site);
		try {
			await db.deleteFrom("options").where("name", "=", "emdash:setup_complete").execute();
		} finally {
			await db.destroy();
		}
		run.observed.calls.length = 0;

		const result = await deploy(loaded, options());

		expect(result.sites[0]?.status).toBe("waiting");
		expect(result.sites[0]?.steps.map((step) => step.name)).toEqual(["resources"]);
		expect(run.observed.calls).not.toContain("deploy");
	});

	it("leaves a site that is set up and lost its custom domain to provision", async () => {
		const loaded = run.fleet();
		await provision(loaded, "bakery", commands.options());
		await run.provider().detachDomain(run.spec(loaded));
		const before = await run.inspect(loaded);

		const result = await deploy(loaded, options());

		expect(result.sites[0]?.status).toBe("waiting");
		expect(result.sites[0]?.steps.map((step) => step.name)).toEqual(["resources"]);
		expect(result.sites[0]?.steps[0]?.detail).toContain("Finish the site with provision bakery.");
		expect(await run.inspect(loaded)).toEqual(before);
	});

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

	it.for<[string, "sign-in" | "new" | "old" | "refused" | "missing" | "broken", string]>([
		["waits when only a stored header opens it", "sign-in", "waiting"],
		["is done when it reports the new deployment without them", "new", "done"],
		["fails when it reports another deployment", "old", "failed"],
		["fails when it answers with an error of its own", "refused", "failed"],
		["fails when it has no health route", "missing", "failed"],
		["fails when it answers with a server error", "broken", "failed"],
	])(
		"asks an adopted site without a custom domain for its health without the stored headers, and %s",
		async ([, answer, status]) => {
			const loaded = run.fleet();
			await createSites(loaded, ["bakery"]);
			await run.provider().detachDomain(run.spec(loaded));
			saveCredentials(loaded.sites[0]!.url, {
				accessToken: "ec_pat_stored",
				refreshToken: "ec_refresh_stored",
				expiresAt: new Date(Date.now() + 60_000).toISOString(),
				customHeaders: { "X-Proxy-Client": "fleet" },
			});
			const sent: (string | null)[] = [];
			commands.dependencies.fetch = async (_, init) => {
				sent.push(new Headers(init?.headers).get("X-Proxy-Client"));
				if (answer === "sign-in") return new Response("Sign in", { status: 403 });
				if (answer === "refused") {
					const error = { code: "FORBIDDEN", message: "Not allowed" };
					return Response.json({ error }, { status: 403 });
				}
				if (answer === "missing") return new Response("Not found", { status: 404 });
				if (answer === "broken") return new Response("Internal Error", { status: 500 });
				const deploymentId =
					answer === "old" ? "earlier" : (await run.inspect(loaded)).found.deployment?.id;
				return Response.json({
					data: { product: "emdash", version: FIXTURE_VERSION, deploymentId },
				});
			};

			const result = await deploy(loaded, options({ timeoutMs: 0 }));

			expect(result.sites[0]?.status).toBe(status);
			expect(result.sites[0]?.steps.at(-1)).toMatchObject({ name: "health", status });
			expect(new Set(sent)).toEqual(new Set([null]));
		},
	);

	it.for<[string, Record<string, string> | undefined, boolean, string]>([
		[
			"waits at an adopted site without a custom domain, when its stored header can't be sent",
			{ "X-Proxy-Client": "fleet\nwrapped" },
			false,
			"waiting",
		],
		[
			"fails an adopted site without a custom domain, when no header is stored for it",
			undefined,
			false,
			"failed",
		],
		[
			"fails a site at its custom domain, when the proxy refuses the stored header",
			{ "X-Proxy-Client": "fleet" },
			true,
			"failed",
		],
	])("behind a sign-in page, %s", async ([, customHeaders, attached, status]) => {
		const loaded = run.fleet({ bakery: {}, corner: {} });
		await createSites(loaded, ["bakery", "corner"]);
		if (!attached) await run.provider().detachDomain(run.spec(loaded));
		if (customHeaders) {
			saveCredentials(loaded.sites[0]!.url, {
				accessToken: "ec_pat_stored",
				refreshToken: "ec_refresh_stored",
				expiresAt: new Date(Date.now() + 60_000).toISOString(),
				customHeaders,
			});
		}
		commands.dependencies.fetch = async () => new Response("Sign in", { status: 403 });

		const result = await deploy(loaded, options({ timeoutMs: 0 }));

		expect(result.sites[0]?.steps.at(-1)).toMatchObject({ name: "health", status });
		expect(result.stoppedAfter).toBe(status === "failed" ? 1 : undefined);
	});

	it("fails an adopted site that a proxy hides only after the site itself answered with errors", async () => {
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		await run.provider().detachDomain(run.spec(loaded));
		saveCredentials(loaded.sites[0]!.url, {
			accessToken: "ec_pat_stored",
			refreshToken: "ec_refresh_stored",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "X-Proxy-Client": "fleet" },
		});
		let polls = 0;
		commands.dependencies.fetch = async () => {
			polls += 1;
			if (polls === 1) return new Response("Internal Error", { status: 500 });
			if (polls === 2) throw new TypeError("fetch failed");
			return new Response("Too many requests", { status: 429 });
		};

		const result = await deploy(loaded, options({ timeoutMs: 50 }));

		expect(polls).toBeGreaterThan(2);
		expect(result.sites[0]?.steps.at(-1)).toMatchObject({ name: "health", status: "failed" });
		expect(result.sites[0]?.error?.message).toContain("Its last answer: HTTP 500");
	});

	it("doesn't show a stored header when a site sends it back in its health answer", async () => {
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		saveCredentials(loaded.sites[0]!.url, {
			accessToken: "ec_pat_stored",
			refreshToken: "ec_refresh_stored",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			customHeaders: { "X-Proxy-Client": "stored-secret-value" },
		});
		commands.dependencies.fetch = async (_, init) =>
			Response.json({
				data: { product: "emdash", version: new Headers(init?.headers).get("X-Proxy-Client") },
			});

		const result = await deploy(loaded, options({ timeoutMs: 0 }));

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "HEALTH_FAILED",
				message: expect.stringContaining("Its last answer: emdash [redacted]"),
			},
		});
		expect(JSON.stringify(result)).not.toContain("stored-secret-value");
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

	it("keeps a proxy's password out of a failed step", async () => {
		const proxy = "http://proxyuser:pa#ss-proxy-7f3e9a@proxy.example.com:3128";
		vi.stubEnv("HTTPS_PROXY", proxy);
		const loaded = run.fleet();
		await createSites(loaded, ["bakery"]);
		run.observed.failNext = "deploy";
		run.observed.failure = new Error(`fatal: Invalid proxy URL '${proxy}'`);
		const reported: string[] = [];

		const result = await deploy(
			loaded,
			options({ onStep: (_key, step) => reported.push(step.detail ?? "") }),
		);

		expect(result.sites[0]?.error?.message).toContain("Invalid proxy URL 'http://proxyuser:");
		expect(JSON.stringify([result, reported])).not.toContain("pa#ss-proxy-7f3e9a");
	});

	it("leaves a site waiting whose deployment splits its traffic, and deploys the site after it", async () => {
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
			["corner", "done", undefined],
		]);
		expect(result.stoppedAfter).toBeUndefined();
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
		const { provider } = run.platform;
		const withContext = provider.withContext.bind(provider);
		provider.withContext = (context) =>
			Object.assign(withContext(context), {
				inspect: () =>
					Promise.reject(
						new FleetProviderError("RATE_LIMITED", "The platform refused it.", {
							retryAfterSeconds: 30,
						}),
					),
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
		await addAdmin(run, run.fleet(), "bakery");
		await install("2.1.0");

		expect((await deployBakery()).sites[0]?.status).toBe("done");
	});
});
