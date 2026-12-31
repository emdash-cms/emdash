import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { FIXTURE_VERSION } from "../src/conformance/project.js";
import { PLATFORM_TOKEN, SITE_TOKEN, useCliFleet } from "./helpers/cli-fleet.js";

describe("emdash-fleet deploy", { timeout: 30_000 }, () => {
	const fleet = useCliFleet();
	let database: string;

	beforeEach(async () => {
		const provisioned = await fleet.run(["provision", "bakery", "--admin", "owner@example.com"]);
		expect(provisioned.code).toBe(3);
		await rm(join(fleet.dir, "migrate.log"));
		database = join(fleet.dir, "platform", "databases", "emdash-bakery.db");
	});

	function deployment(): string | undefined {
		return fleet.platform().deployments["emdash-bakery"]?.id;
	}

	it("deploys the build, reports each step and checks the migrations after the deploy", async () => {
		const before = deployment();

		const result = await fleet.run(["deploy", "--all"]);

		expect(result.stderr).toContain("emdash-fleet: bakery: migrate skipped: no pending migrations");
		expect(result.stderr).toContain("emdash-fleet: bakery: check done");
		expect(result.stderr).toContain("emdash-fleet: harbour: layout skipped: repo layout");
		const [header, bakery, harbour] = result.stdout.trimEnd().split("\n");
		expect(header).toMatch(/^KEY\s+STATUS\s+NOTE$/);
		expect(bakery).toMatch(
			new RegExp(
				`^bakery\\s+done\\s+${fleet.site.url} reports emdash ${FIXTURE_VERSION}, deployment \\S+$`,
			),
		);
		expect(harbour).toMatch(/^harbour\s+skipped\s+repo layout: its own pipeline deploys it$/);
		expect(result.code).toBe(0);
		expect(deployment()).not.toBe(before);
		expect(fleet.migrateRuns().map((run) => run.args)).toEqual([
			["migrate", "--status", "--database", database, "--json"],
			["migrate", "--check", "--database", database, "--json"],
		]);
	});

	it("applies pending migrations against the database it read them from, without a site's token", async () => {
		await writeFile(join(fleet.dir, "site", "pending.json"), JSON.stringify(["900_reviews"]));

		const result = await fleet.run(["deploy", "--site", "bakery", "--json"]);

		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "deploy",
			sites: [{ key: "bakery", status: "done", wave: 1, version: FIXTURE_VERSION }],
			summary: { done: 1 },
			waves: 1,
		});
		expect(result.stderr).toContain("emdash-fleet: bakery: migrate done: applied 1 migration");
		const runs = fleet.migrateRuns();
		expect(runs.map((run) => run.args.slice(0, 3))).toEqual([
			["migrate", "--status", "--database"],
			["migrate", "--expected-target-fingerprint", `fingerprint-of-${database}`],
			["migrate", "--check", "--database"],
		]);
		for (const run of runs) {
			expect(run.env.LOCAL_PLATFORM_TOKEN).toBe(PLATFORM_TOKEN);
			expect(run.env).not.toHaveProperty("EMDASH_TOKEN_BAKERY");
		}
		for (const output of [result.stdout, result.stderr]) {
			expect(output).not.toContain(PLATFORM_TOKEN);
			expect(output).not.toContain(SITE_TOKEN);
		}
	});

	it("prints the pending migrations in a dry run and changes nothing", async () => {
		await writeFile(join(fleet.dir, "site", "pending.json"), JSON.stringify(["900_reviews"]));
		await rm(join(fleet.dir, ".emdash"), { recursive: true });
		const before = fleet.platformText();

		const result = await fleet.run(["deploy", "--all", "--dry-run"]);

		expect(result.stderr).toContain(
			"emdash-fleet: bakery: migrate skipped: would apply 1 migration: 900_reviews",
		);
		expect(result.stderr).toContain(
			`emdash-fleet: bakery: config skipped: would write ${join(".emdash", "fleet", "bakery", "local.json")}`,
		);
		expect(result.code).toBe(0);
		expect(fleet.platformText()).toBe(before);
		expect(existsSync(join(fleet.dir, ".emdash"))).toBe(false);
		expect(existsSync(join(fleet.dir, "site", "pending.json"))).toBe(true);
		expect(fleet.migrateRuns().map((run) => run.args[1])).toEqual(["--status"]);
	});

	it("fails the site when the check after the deploy still finds a pending migration, and starts no further wave", async () => {
		await fleet.writeConfig({ corner: true });
		await writeFile(join(fleet.dir, "site", "check-pending.json"), JSON.stringify(["900_reviews"]));

		const result = await fleet.run(["deploy", "--all"]);

		expect(result.code).toBe(1);
		expect(result.stdout).toMatch(/bakery\s+failed\s+.*1 migration of the build isn't applied/);
		expect(result.stdout).toMatch(/corner\s+skipped\s+not reached/);
		expect(result.stdout).toContain("No wave started after wave 1: 1 site wasn't reached.");
	});

	it("fails the site when the check after the deploy finds a migration the build doesn't know", async () => {
		await writeFile(join(fleet.dir, "site", "check-unknown.json"), JSON.stringify(["899_other"]));

		const result = await fleet.run(["deploy", "--site", "bakery"]);

		expect(result.code).toBe(1);
		expect(result.stdout).toMatch(
			/bakery\s+failed\s+.*is deployed, and the database has 1 migration the build doesn't know/,
		);
	});

	it("exits with 3 for a site that runs on another database, and deploys once the database is accepted", async () => {
		const platform = fleet.platform();
		const found = platform.databases["emdash-bakery"]!;
		platform.databases["emdash-bakery-old"] = "5f0c1f0e-0000-4000-8000-00000000000a";
		platform.deployments["emdash-bakery"]!.database = platform.databases["emdash-bakery-old"];
		await fleet.writePlatform(platform);
		const before = deployment();

		const waiting = await fleet.run(["deploy", "--site", "bakery"]);

		expect(waiting.code).toBe(3);
		expect(waiting.stdout).toMatch(/bakery\s+waiting\s+the database found by name, emdash-bakery/);
		expect(waiting.stdout).toContain(`--accept-database ${found}`);
		expect(deployment()).toBe(before);
		expect(existsSync(join(fleet.dir, "migrate.log"))).toBe(false);

		const accepted = await fleet.run(["deploy", "--site", "bakery", "--accept-database", found]);

		expect(accepted.code).toBe(0);
		expect(fleet.platform().deployments["emdash-bakery"]?.database).toBe(found);
	});

	it("exits with 2 when every selected site was skipped", async () => {
		const before = fleet.platformText();

		const result = await fleet.run(["deploy", "--site", "harbour"]);

		expect(result.code).toBe(2);
		expect(result.stdout).toMatch(/harbour\s+skipped\s+repo layout/);
		expect(result.stderr).toContain("Nothing was deployed: every selected site was skipped.");
		expect(fleet.platformText()).toBe(before);
	});

	it.each([
		[["deploy"], "Select the sites with --site <key>, --group <name> or --all."],
		[
			["deploy", "--all", "--wave-size", "0"],
			'--wave-size must be a whole number of 1 or more, not "0".',
		],
		[["deploy", "--all", "--timeout", "5x"], "--timeout takes seconds, minutes or hours"],
		[["deploy", "--all", "--order", "missing.txt"], "Couldn't read "],
		[["deploy", "--all", "--waves", "2"], "Unknown option '--waves'"],
		[
			["deploy", "--all", "--no-dry-run", "--dry-run"],
			"Options '--no-dry-run' and '--dry-run' can't be combined",
		],
		[
			["deploy", "--all", "--dry-run", "--no-dry-run"],
			"Options '--dry-run' and '--no-dry-run' can't be combined",
		],
	])("stops with exit code 2 for %j", async (args, message) => {
		const before = fleet.platformText();

		const result = await fleet.run(args);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain(message);
		expect(fleet.platformText()).toBe(before);
	});

	it("stops at an order file that names a site the config doesn't have", async () => {
		await writeFile(join(fleet.dir, "order.txt"), "bakery\norchard\n");

		const result = await fleet.run(["deploy", "--all", "--order", "order.txt"]);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain(`${join(fleet.dir, "order.txt")}:2:`);
		expect(result.stderr).toContain('no site "orchard"');
	});

	it("needs a provider in the config", async () => {
		await fleet.writeConfig({ provider: false });

		const result = await fleet.run(["deploy", "--all"]);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("names no provider, and `deploy` needs one");
	});
});
