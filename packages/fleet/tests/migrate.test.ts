import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { cliMigrator, type MigrationRun } from "../src/migrate.js";
import { siteSpec } from "../src/provider.js";

describe("the emdash migrate runner", () => {
	let projectDir: string;

	beforeEach(async () => {
		projectDir = await mkdtemp(join(tmpdir(), "emdash-fleet-migrate-"));
		await writeFile(join(projectDir, "package.json"), JSON.stringify({ name: "site" }));
	});

	afterEach(async () => {
		await rm(projectDir, { recursive: true, force: true });
	});

	function migration(dir: string): MigrationRun {
		const fleet = resolveFleetConfig(
			{
				name: "agency",
				defaults: { layout: "shared", project: dir },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			join(dir, "fleet.config.ts"),
		);
		return { site: siteSpec(fleet, fleet.sites[0]!), projectDir: dir, target: [], env: {} };
	}

	it("says the project has no emdash when it isn't installed, even if another copy can be found", async () => {
		await expect(cliMigrator.status(migration(projectDir))).rejects.toThrow(
			`${projectDir} has no \`emdash\` installed`,
		);
	});

	it("runs the emdash installed in a node_modules above the project", async () => {
		const emdash = join(projectDir, "node_modules", "emdash");
		await mkdir(emdash, { recursive: true });
		await writeFile(
			join(emdash, "package.json"),
			JSON.stringify({ name: "emdash", type: "module", exports: { "./cli": "./cli.mjs" } }),
		);
		await writeFile(
			join(emdash, "cli.mjs"),
			`console.log(JSON.stringify({ target: { fingerprint: "db-1" }, pending: ["001_init"], executed: [] }));\n`,
		);
		const nested = join(projectDir, "sites", "shop");
		await mkdir(nested, { recursive: true });
		await writeFile(join(nested, "package.json"), JSON.stringify({ name: "shop" }));

		await expect(cliMigrator.status(migration(nested))).resolves.toEqual({
			pending: 1,
			names: ["001_init"],
			unknownApplied: [],
			fingerprint: "db-1",
		});
	});
});
