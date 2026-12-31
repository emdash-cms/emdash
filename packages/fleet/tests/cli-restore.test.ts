import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { localProvider } from "../src/conformance/index.js";
import { remove } from "../src/remove.js";
import { PLATFORM_TOKEN, useCliFleet } from "./helpers/cli-fleet.js";

describe("emdash-fleet with a removed site", { timeout: 30_000 }, () => {
	const fleet = useCliFleet();

	beforeEach(async () => {
		const provisioned = await fleet.run(["provision", "bakery", "--admin", "owner@example.com"]);
		expect(provisioned.code).toBe(3);
		const removed = await remove(
			resolveFleetConfig(
				{
					name: "agency",
					provider: localProvider({
						root: join(fleet.dir, "platform"),
						credentialEnv: ["LOCAL_PLATFORM_TOKEN"],
					}),
					defaults: { layout: "shared", project: "./site" },
					sites: { bakery: { url: fleet.site.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } },
				},
				join(fleet.dir, "fleet.config.ts"),
			),
			"bakery",
			{
				out: "exports",
				cwd: fleet.dir,
				env: { LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN, EMDASH_TOKEN_BAKERY: "ec_pat_export" },
				dependencies: {
					fetch: async (input) =>
						Response.json({
							data:
								new URL(input instanceof Request ? input.url : input).pathname ===
								"/_emdash/api/health"
									? { product: "emdash", version: "1.6.0" }
									: { items: [] },
						}),
					exporter: { export: (site) => writeFile(site.output, "package") },
				},
			},
		);
		expect(removed.sites[0]?.status).toBe("done");
	});

	it("is skipped by deploy and reconcile, and comes back only with --restore", async () => {
		const removed = fleet.platformText();
		expect(fleet.platform().domains).toEqual({});
		expect(fleet.platform().schedules).toEqual({});

		const deployed = await fleet.run(["deploy", "--all"]);
		const reconciled = await fleet.run(["reconcile", "--all"]);

		expect(deployed.code).toBe(2);
		expect(deployed.stdout).toMatch(/bakery\s+skipped\s+removed on \d{4}-/);
		expect(reconciled.code).toBe(0);
		expect(reconciled.stdout).toMatch(
			/bakery\s+skipped\s+removed on \S+: bring it back with reconcile --site bakery --restore/,
		);
		expect(fleet.platformText()).toBe(removed);

		const restored = await fleet.run(["reconcile", "--site", "bakery", "--restore"]);

		expect(restored.stderr).toContain("emdash-fleet: bakery: schedule done");
		expect(restored.stderr).toContain("emdash-fleet: bakery: domain done");
		expect(restored.stdout).toMatch(/bakery\s+done\s+back in service; it was removed on/);
		expect(restored.code).toBe(0);
		expect(Object.values(fleet.platform().domains)).toEqual(["emdash-bakery"]);
		expect(Object.keys(fleet.platform().schedules)).toEqual(["emdash-bakery"]);

		const again = await fleet.run(["deploy", "--site", "bakery"]);

		expect(again.stdout).toMatch(/bakery\s+done/);
		expect(again.code).toBe(0);
	});

	it("doesn't restore a site whose deployment is gone", async () => {
		const platform = fleet.platform();
		delete platform.deployments["emdash-bakery"];
		await fleet.writePlatform(platform);
		const before = fleet.platformText();

		const result = await fleet.run(["reconcile", "--site", "bakery", "--restore"]);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("the deployment emdash-bakery doesn't exist any more");
		expect(fleet.platformText()).toBe(before);
	});

	it("exits with 3 for a site that runs on another database, and restores it once the database is accepted", async () => {
		const platform = fleet.platform();
		const found = platform.databases["emdash-bakery"]!;
		const databases = join(fleet.dir, "platform", "databases");
		await copyFile(join(databases, "emdash-bakery.db"), join(databases, "emdash-bakery-live.db"));
		platform.databases["emdash-bakery-live"] = "5f0c1f0e-0000-4000-8000-00000000000b";
		platform.deployments["emdash-bakery"]!.database = platform.databases["emdash-bakery-live"];
		await fleet.writePlatform(platform);
		const before = fleet.platformText();

		const waiting = await fleet.run(["reconcile", "--site", "bakery", "--restore"]);

		expect(waiting.code).toBe(3);
		expect(waiting.stdout).toMatch(/bakery\s+waiting\s+the database found by name, emdash-bakery/);
		expect(waiting.stdout).toContain(`--accept-database ${found}`);
		expect(fleet.platformText()).toBe(before);

		const accepted = await fleet.run([
			"reconcile",
			"--site",
			"bakery",
			"--restore",
			"--accept-database",
			found,
		]);

		expect(accepted.code).toBe(0);
		expect(accepted.stdout).toMatch(/bakery\s+done\s+back in service/);
		expect(Object.values(fleet.platform().domains)).toEqual(["emdash-bakery"]);
	});

	it.each([
		[["reconcile", "--restore"]],
		[["reconcile", "--all", "--restore"]],
		[["reconcile", "--site", "bakery", "--site", "harbour", "--restore"]],
		[["reconcile", "--site", "bakery", "--group", "clients", "--restore"]],
		[["reconcile", "--site", "bakery", "--restore", "--abandon", "bakery"]],
	])("stops with exit code 2 for %j", async (args) => {
		const before = fleet.platformText();

		const result = await fleet.run(args);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("--restore brings back one site.");
		expect(fleet.platformText()).toBe(before);
	});
});
