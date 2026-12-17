import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { provision, remove, resolveFleetConfig, restore } from "@emdash-cms/fleet";
import { connectionMigrator, writeProjectFixture } from "@emdash-cms/fleet/conformance";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	name as packageName,
	version as packageVersion,
} from "../../package.json" with { type: "json" };
import { createCloudflareProvider } from "../../src/fleet/provider.js";
import { writeBuildOutput } from "./build-output-fixture.js";
import { FakeCloudflare } from "./fake-cloudflare.js";

const CRON = "*/5 * * * *";
const SITE_TOKEN = "ec_pat_restore_4c1d";

async function writeWranglerBuild(projectDir: string): Promise<void> {
	await mkdir(join(projectDir, "dist", "server"), { recursive: true });
	await writeFile(
		join(projectDir, "dist", "server", "wrangler.json"),
		JSON.stringify({
			name: "shared-project",
			main: "entry.mjs",
			d1_databases: [{ binding: "DB", database_name: "shared-project" }],
			r2_buckets: [{ binding: "MEDIA", bucket_name: "shared-project-media" }],
			kv_namespaces: [{ binding: "SESSION" }],
			triggers: { crons: [CRON] },
		}),
	);
}

async function writeBuildOutputBuild(projectDir: string): Promise<void> {
	await writeBuildOutput(projectDir, { triggers: [{ type: "scheduled", schedule: CRON }] });
}

describe("reconcile --restore on Cloudflare", () => {
	let root: string;
	let account: FakeCloudflare;

	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-cloudflare-")));
		account = new FakeCloudflare();
		await writeProjectFixture(join(root, "site"));
		const installed = join(root, "site", "node_modules", packageName);
		await mkdir(installed, { recursive: true });
		await writeFile(
			join(installed, "package.json"),
			JSON.stringify({ name: packageName, version: packageVersion }),
		);
	});

	afterEach(async () => {
		account.close();
		await rm(root, { recursive: true, force: true });
	});

	it.for([
		["a Wrangler build", writeWranglerBuild],
		["a Build Output build", writeBuildOutputBuild],
	] as const)(
		"sets the Cron Trigger of %s again when the site's generated config is gone",
		async ([, writeBuild]) => {
			await writeBuild(join(root, "site"));
			let time = Date.UTC(2026, 10, 29, 9);
			const provider = createCloudflareProvider(
				{ accountId: account.accountId },
				{
					fetch: account.fetch,
					now: () => time,
					sleep: async (milliseconds) => {
						time += milliseconds;
					},
					runWrangler: account.runWrangler,
					runCf: account.runCf,
				},
			);
			const fleet = resolveFleetConfig(
				{
					name: "agency",
					provider,
					defaults: { layout: "shared", project: "./site" },
					sites: { bakery: { url: "https://bakery.example.com", tokenEnv: "SITE_TOKEN" } },
				},
				join(root, "fleet.config.ts"),
			);
			const env = { CLOUDFLARE_API_TOKEN: account.token, SITE_TOKEN };
			const bound = provider.withContext({
				env,
				fleetDir: root,
				processEnv: {},
				dryRun: false,
				log: () => {},
			});
			const provisioned = await provision(fleet, "bakery", {
				admin: "owner@example.com",
				signInLink: true,
				healthTimeoutMs: 1000,
				env,
				dependencies: {
					fetch: account.siteFetch,
					migrator: connectionMigrator((site) => bound.connectDatabase(site)),
					sleep: async () => {},
				},
			});
			expect(provisioned.sites[0]?.error).toBeUndefined();
			const worker = [...account.workers.values()][0]!;
			expect(worker.crons).toEqual([CRON]);
			const removed = await remove(fleet, "bakery", {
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
			expect(removed.sites[0]?.error).toBeUndefined();
			expect(worker.crons).toEqual([]);
			await rm(join(root, ".emdash", "fleet"), { recursive: true, force: true });

			const restored = await restore(fleet, "bakery", { env });

			expect(restored.sites[0]?.error).toBeUndefined();
			expect(restored.sites[0]?.status).toBe("done");
			expect(worker.crons).toEqual([CRON]);
		},
	);
});
