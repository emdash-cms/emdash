import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { cliMigrator, type MigrationRun } from "../src/migrate.js";
import { FleetProviderError, siteSpec } from "../src/provider.js";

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

	async function installEmdash(cli: string) {
		const emdash = join(projectDir, "node_modules", "emdash");
		await mkdir(emdash, { recursive: true });
		await writeFile(
			join(emdash, "package.json"),
			JSON.stringify({ name: "emdash", type: "module", exports: { "./cli": "./cli.mjs" } }),
		);
		await writeFile(join(emdash, "cli.mjs"), cli);
	}

	it.each([
		"D1 API request failed: HTTP 429",
		"Rate limit exceeded",
		"The API answered Too Many Requests",
	])("reports a failure for the platform's rate limit as RATE_LIMITED: %s", async (said) => {
		await installEmdash(`console.error(${JSON.stringify(said)});\nprocess.exit(1);\n`);

		await expect(cliMigrator.status(migration(projectDir))).rejects.toMatchObject({
			code: "RATE_LIMITED",
			message: expect.stringContaining(said),
		});
	});

	it("reports any other failure with what emdash migrate printed", async () => {
		await installEmdash(
			`console.error("Migration 0429_add_index failed after 429.1 ms: no such table");\nprocess.exit(1);\n`,
		);

		const failure = await cliMigrator
			.status(migration(projectDir))
			.catch((error: unknown) => error);

		expect(failure).not.toBeInstanceOf(FleetProviderError);
		expect(failure).toMatchObject({
			message:
				"emdash migrate failed: Migration 0429_add_index failed after 429.1 ms: no such table",
		});
	});

	const STATUS_REPORT = `console.log(JSON.stringify({ target: { fingerprint: "db-1" }, pending: ["001_init"], executed: [] }));\n`;

	async function nestedProject(marker?: string): Promise<string> {
		const nested = join(projectDir, "sites", "shop");
		await mkdir(nested, { recursive: true });
		await writeFile(join(nested, "package.json"), JSON.stringify({ name: "shop" }));
		if (marker) await writeFile(join(nested, marker), "");
		return nested;
	}

	it("runs the emdash hoisted to the root of the project's workspace", async () => {
		await installEmdash(STATUS_REPORT);
		await writeFile(join(projectDir, "pnpm-lock.yaml"), "");
		const nested = await nestedProject();

		await expect(cliMigrator.status(migration(nested))).resolves.toEqual({
			pending: 1,
			fingerprint: "db-1",
		});
	});

	it.each(["package-lock.json", ".git"])(
		"doesn't run an emdash above the project's %s",
		async (marker) => {
			await installEmdash(STATUS_REPORT);
			const nested = await nestedProject(marker);

			await expect(cliMigrator.status(migration(nested))).rejects.toThrow(
				`${nested} has no \`emdash\` installed`,
			);
		},
	);
});
