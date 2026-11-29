import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { repositoryCodeEnvironment } from "../src/child-env.js";
import { runProcess } from "../src/process.js";
import { update } from "../src/update.js";
import { testFleet } from "./helpers/repositories.js";

// Reaches the npm registry and GitHub and installs EmDash twice, so it runs on request only.
const NETWORK = process.env.EMDASH_FLEET_NETWORK_TESTS === "1";
const STABLE_PATTERN = /^\d+\.\d+\.\d+$/;
const BRANCH = "emdash-update";

describe.skipIf(!NETWORK)("update with the upgrade-emdash release the package depends on", () => {
	let root: string;

	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-real-upgrade-")));
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it(
		"opens the update pull request for a project one release behind",
		async () => {
			const packument: { "dist-tags": { latest: string }; versions: Record<string, unknown> } =
				await (
					await fetch("https://registry.npmjs.org/emdash", {
						headers: { Accept: "application/vnd.npm.install-v1+json" },
					})
				).json();
			const latest = packument["dist-tags"].latest;
			const stable = Object.keys(packument.versions).filter((version) =>
				STABLE_PATTERN.test(version),
			);
			const previous = stable[stable.indexOf(latest) - 1];
			expect(previous).toBeDefined();

			const project = join(root, "project");
			await mkdir(project);
			const manifest = `${JSON.stringify(
				{ name: "harbour-site", private: true, type: "module", dependencies: { emdash: previous } },
				null,
				"\t",
			)}\n`;
			await writeFile(join(project, "package.json"), manifest);
			const locked = await runProcess(
				"npm",
				["install", "--package-lock-only", "--ignore-scripts"],
				{
					cwd: project,
					env: repositoryCodeEnvironment(),
				},
			);
			expect(locked.code, locked.stderr).toBe(0);

			const test = testFleet(root, { harbour: {} });
			await test.git.createRepository("agency/harbour", {
				"package.json": manifest,
				"package-lock.json": await readFile(join(project, "package-lock.json"), "utf8"),
				".gitignore": "node_modules\n",
			});
			test.running.set("harbour", previous!);

			const result = await update(test.fleet, {
				select: { all: true },
				env: test.env,
				noWait: true,
				dependencies: { fetch: test.fetch },
			});

			expect(result.sites[0]?.error).toBeUndefined();
			expect(result.sites[0]?.status).toBe("waiting");
			expect(result.release).toBe(latest);
			const [pull] = await test.git.stored();
			expect(pull?.title).toBe(`Update EmDash to ${latest}`);
			expect(await test.git.changedFiles("agency/harbour", BRANCH)).toEqual(
				expect.arrayContaining([".emdash/UPGRADE.md", "package-lock.json", "package.json"]),
			);
			const updated = JSON.parse(await test.git.file("agency/harbour", BRANCH, "package.json"));
			expect(updated.dependencies.emdash).toContain(latest);
			const workOrder = await test.git.file("agency/harbour", BRANCH, ".emdash/UPGRADE.md");
			expect(workOrder).toContain(latest);
			expect(workOrder).not.toContain(root);
			expect(workOrder).not.toContain("emdash-fleet-update-");
		},
		20 * 60_000,
	);
});
