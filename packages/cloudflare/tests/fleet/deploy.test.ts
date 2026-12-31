import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deploy, provision, resolveFleetConfig, type DeployOptions } from "@emdash-cms/fleet";
import { connectionMigrator, writeProjectFixture } from "@emdash-cms/fleet/conformance";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { name as packageName, version } from "../../package.json" with { type: "json" };
import { createCloudflareProvider } from "../../src/fleet/provider.js";
import { writeBuildOutput } from "./build-output-fixture.js";
import { FakeCloudflare } from "./fake-cloudflare.js";

describe("deploy on Cloudflare", () => {
	let root: string;
	let account: FakeCloudflare;

	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-cloudflare-")));
		account = new FakeCloudflare();
		await writeProjectFixture(join(root, "site"));
	});

	afterEach(async () => {
		account.close();
		await rm(root, { recursive: true, force: true });
	});

	it("stops before any request when the project has another version of @emdash-cms/cloudflare installed", async () => {
		const installed = join(root, "site", "node_modules", "@emdash-cms", "cloudflare");
		await mkdir(installed, { recursive: true });
		await writeFile(
			join(installed, "package.json"),
			JSON.stringify({ name: "@emdash-cms/cloudflare", version: "0.9.0" }),
		);
		const fleet = resolveFleetConfig(
			{
				name: "agency",
				provider: createCloudflareProvider(
					{ accountId: account.accountId },
					{
						fetch: account.fetch,
						now: () => 0,
						sleep: async () => {},
						runWrangler: account.runWrangler,
						runCf: account.runCf,
					},
				),
				defaults: { layout: "shared", project: "./site" },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			join(root, "fleet.config.ts"),
		);

		await expect(
			deploy(fleet, { select: { all: true }, env: { CLOUDFLARE_API_TOKEN: account.token } }),
		).rejects.toMatchObject({
			code: "PROVIDER_VERSION_MISMATCH",
			message: expect.stringContaining(
				`@emdash-cms/cloudflare ${version}, and the project in ${join(root, "site")} has @emdash-cms/cloudflare 0.9.0 installed`,
			),
		});
		expect(account.calls).toEqual([]);
	});

	describe("with a build in Cloudflare's Build Output", () => {
		beforeEach(async () => {
			const installed = join(root, "site", "node_modules", packageName);
			await mkdir(installed, { recursive: true });
			await writeFile(
				join(installed, "package.json"),
				JSON.stringify({ name: packageName, version }),
			);
			await writeBuildOutput(join(root, "site"));
		});

		/** A fleet whose one site, `bakery`, is provisioned, and the options to deploy to it. */
		async function provisioned() {
			const provider = createCloudflareProvider(
				{ accountId: account.accountId },
				{
					fetch: account.fetch,
					now: () => 0,
					sleep: async () => {},
					runWrangler: account.runWrangler,
					runCf: account.runCf,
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
			const options: DeployOptions = {
				select: { all: true },
				timeoutMs: 1000,
				env,
				dependencies: {
					fetch: account.siteFetch,
					migrator: connectionMigrator((site) => bound.connectDatabase(site)),
					sleep: async () => {},
				},
			};
			const created = await provision(fleet, "bakery", {
				admin: "owner@example.com",
				signInLink: true,
				healthTimeoutMs: 1000,
				env,
				dependencies: options.dependencies,
			});
			expect(created.sites[0]?.status).toBe("done");
			const [name, worker] = [...account.workers][0]!;
			return { fleet, options, name, worker };
		}

		it("deploys the site's copy of the build with the project's cf", async () => {
			const { fleet, options, name, worker } = await provisioned();
			const before = worker.versions.at(-1);

			const result = await deploy(fleet, options);

			expect(result.sites[0]?.error).toBeUndefined();
			expect(result.sites[0]).toMatchObject({
				status: "done",
				deploymentId: worker.versions.at(-1),
			});
			expect(worker.versions.at(-1)).not.toBe(before);
			expect(account.wranglerRuns).toEqual([]);
			expect(account.cfRuns).toHaveLength(2);
			expect(account.cfRuns[1]).toMatchObject({
				args: ["deploy", "--prebuilt", "--no-provision", "--force"],
				cwd: join(root, ".emdash", "fleet", "bakery"),
				projectDir: join(root, "site"),
				worker: { name, domains: ["bakery.example.com"] },
			});
		});

		it("leaves a site waiting at its database step when a gradual deployment splits its Worker's traffic", async () => {
			const { fleet, options, name, worker } = await provisioned();
			const running = worker.versions.at(-1);
			account.splitTraffic(name);

			const result = await deploy(fleet, options);

			expect(result.sites[0]?.status).toBe("waiting");
			expect(result.sites[0]?.error).toBeUndefined();
			expect(result.sites[0]?.steps.at(-1)).toMatchObject({
				name: "database",
				status: "waiting",
				detail: expect.stringContaining(`${name} splits its traffic between 2 versions`),
			});
			expect(account.cfRuns).toHaveLength(1);
			expect(worker.versions.at(-1)).toBe(running);
		});
	});
});
