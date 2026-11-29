import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { InstallPlanError, planFirstInstall, planInstall } from "../src/package-manager.js";
import { installedEmdashVersion } from "../src/upgrade.js";

let root: string;

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-pm-test-")));
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

async function write(files: Record<string, string | object>): Promise<void> {
	for (const [file, content] of Object.entries(files)) {
		// oxlint-disable-next-line no-await-in-loop -- a handful of fixture files
		await mkdir(dirname(join(root, file)), { recursive: true });
		// oxlint-disable-next-line no-await-in-loop -- a handful of fixture files
		await writeFile(
			join(root, file),
			typeof content === "string" ? content : JSON.stringify(content),
		);
	}
}

describe("planInstall", () => {
	it.each([
		["pnpm-lock.yaml", "pnpm", ["install", "--frozen-lockfile"]],
		["package-lock.json", "npm", ["ci"]],
		["npm-shrinkwrap.json", "npm", ["ci"]],
		["bun.lock", "bun", ["install", "--frozen-lockfile"]],
		["bun.lockb", "bun", ["install", "--frozen-lockfile"]],
	])(
		"installs a repository with %s through %s, from the lockfile alone",
		async (lockfile, manager, args) => {
			await write({ "package.json": {}, [lockfile]: "" });

			const plan = await planInstall(root, root);

			expect(plan).toEqual({
				manager,
				installRoot: root,
				lockfile,
				command: { command: manager, args },
			});
		},
	);

	it("tells Yarn 1 from later versions by the lockfile, or by packageManager when it names a version", async () => {
		await write({ "package.json": {}, "yarn.lock": "# yarn lockfile v1\n\n" });
		expect((await planInstall(root, root)).command.args).toEqual(["install", "--frozen-lockfile"]);

		await write({ "yarn.lock": "__metadata:\n  version: 8\n" });
		expect((await planInstall(root, root)).command.args).toEqual(["install", "--immutable"]);

		await write({ "package.json": { packageManager: "yarn@1.22.22" } });
		expect((await planInstall(root, root)).command.args).toEqual(["install", "--frozen-lockfile"]);

		await write({
			"package.json": { packageManager: "yarn@4.5.0+sha512.abc" },
			"yarn.lock": "# yarn lockfile v1\n",
		});
		expect((await planInstall(root, root)).command.args).toEqual(["install", "--immutable"]);
	});

	it("stops at a repository without a lockfile", async () => {
		await write({ "package.json": { packageManager: "pnpm@10.0.0" } });

		await expect(planInstall(root, root)).rejects.toMatchObject({
			code: "LOCKFILE_MISSING",
			message: expect.stringContaining("no lockfile"),
		});
	});

	it("stops when packageManager names another manager than the lockfile's", async () => {
		await write({ "package.json": { packageManager: "pnpm@10.0.0" }, "package-lock.json": "{}" });

		const failure = await planInstall(root, root).catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(InstallPlanError);
		expect(failure).toMatchObject({ code: "PACKAGE_MANAGER_CONFLICT" });
		expect((failure as Error).message).toContain("names pnpm");
		expect((failure as Error).message).toContain("package-lock.json, which is npm's");
	});

	it("lets packageManager choose between the lockfiles of two managers, and stops without it", async () => {
		await write({ "package.json": {}, "package-lock.json": "{}", "pnpm-lock.yaml": "" });
		await expect(planInstall(root, root)).rejects.toMatchObject({
			code: "PACKAGE_MANAGER_CONFLICT",
			message: expect.stringContaining("pnpm-lock.yaml and package-lock.json"),
		});

		await write({ "package.json": { packageManager: "npm@11.0.0" } });
		expect(await planInstall(root, root)).toMatchObject({
			manager: "npm",
			lockfile: "package-lock.json",
		});
	});

	it("stops at a package manager it can't install with", async () => {
		await write({ "package.json": { packageManager: "deno@2.0.0" }, "package-lock.json": "{}" });

		await expect(planInstall(root, root)).rejects.toMatchObject({
			code: "PACKAGE_MANAGER_CONFLICT",
			message: expect.stringContaining("deno"),
		});
	});

	it("installs a project in a subdirectory at the workspace root that holds the lockfile", async () => {
		await write({
			"package.json": { packageManager: "pnpm@10.0.0" },
			"pnpm-lock.yaml": "",
			"apps/web/package.json": {},
		});

		const plan = await planInstall(root, join(root, "apps", "web"));

		expect(plan).toMatchObject({ manager: "pnpm", installRoot: root, lockfile: "pnpm-lock.yaml" });
	});

	it("prefers the lockfile nearest to the project, and the packageManager nearest to it", async () => {
		await write({
			"package.json": { packageManager: "pnpm@10.0.0" },
			"pnpm-lock.yaml": "",
			"web/package.json": { packageManager: "npm@11.0.0" },
			"web/package-lock.json": "{}",
		});

		const plan = await planInstall(root, join(root, "web"));

		expect(plan).toMatchObject({
			manager: "npm",
			installRoot: join(root, "web"),
			lockfile: "web/package-lock.json",
		});
	});

	it("doesn't look for a lockfile above the repository", async () => {
		await write({ "package-lock.json": "{}", "repo/package.json": {} });

		await expect(planInstall(join(root, "repo"), join(root, "repo"))).rejects.toMatchObject({
			code: "LOCKFILE_MISSING",
		});
	});

	it("stops when the project's directory has no package.json", async () => {
		await write({ "package-lock.json": "{}", "package.json": {} });

		await expect(planInstall(root, join(root, "web"))).rejects.toMatchObject({
			code: "PROJECT_MISSING",
			message: expect.stringContaining("no package.json in web"),
		});
	});
});

describe("installedEmdashVersion", () => {
	async function install(directory: string, version: string): Promise<void> {
		const module = join(directory, "node_modules", "emdash");
		await mkdir(module, { recursive: true });
		await writeFile(join(module, "package.json"), JSON.stringify({ name: "emdash", version }));
	}

	it("reads the version from the project, or from the workspace root above it", async () => {
		const repository = join(root, "repository");
		await install(join(repository, "sites", "web"), "1.6.0");
		await mkdir(join(repository, "sites", "docs"), { recursive: true });
		await install(repository, "1.5.0");

		expect(await installedEmdashVersion(join(repository, "sites", "web"), repository)).toBe(
			"1.6.0",
		);
		expect(await installedEmdashVersion(join(repository, "sites", "docs"), repository)).toBe(
			"1.5.0",
		);
	});

	it("doesn't read a version from above the repository", async () => {
		const repository = join(root, "repository");
		await mkdir(repository);
		await install(root, "1.4.0");

		expect(await installedEmdashVersion(repository, repository)).toBeUndefined();
	});
});

describe("planFirstInstall", () => {
	it.each([
		["npm@10.9.0", "npm", ["install"], "package-lock.json"],
		["pnpm@10.4.1", "pnpm", ["install", "--no-frozen-lockfile"], "pnpm-lock.yaml"],
		["yarn@4.6.0", "yarn", ["install"], "yarn.lock"],
		["bun@1.2.0", "bun", ["install"], "bun.lock"],
	])(
		"installs a template without a lockfile with %s, and names the lockfile that writes",
		async (packageManager, manager, args, lockfile) => {
			await write({ "package.json": { packageManager } });

			expect(await planFirstInstall(root, root)).toEqual({
				manager,
				installRoot: root,
				lockfile,
				command: { command: manager, args },
				first: true,
			});
		},
	);

	it("installs from the lockfile when the repository has one, and fails when it doesn't match", async () => {
		await write({ "package.json": { packageManager: "pnpm@10.4.1" }, "pnpm-lock.yaml": "" });

		expect(await planFirstInstall(root, root)).toMatchObject({
			manager: "pnpm",
			command: { command: "pnpm", args: ["install", "--frozen-lockfile"] },
			first: false,
		});
	});

	it("installs beside the package.json that names the manager, for a project in a subdirectory", async () => {
		await write({ "package.json": { packageManager: "pnpm@10.4.1" }, "web/package.json": {} });

		expect(await planFirstInstall(root, join(root, "web"))).toMatchObject({
			installRoot: root,
			lockfile: "pnpm-lock.yaml",
			first: true,
		});
	});

	it("stops when the template has neither a lockfile nor a package manager's name", async () => {
		await write({ "package.json": {} });

		const error: unknown = await planFirstInstall(root, root).catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(InstallPlanError);
		expect(error).toMatchObject({ code: "PACKAGE_MANAGER_MISSING" });
	});

	it("stops at a package manager it can't run, and at a lockfile of another manager", async () => {
		await write({ "package.json": { packageManager: "deno@2.1.0" } });
		await expect(planFirstInstall(root, root)).rejects.toMatchObject({
			code: "PACKAGE_MANAGER_CONFLICT",
			message: expect.stringContaining("deno"),
		});

		await write({ "package.json": { packageManager: "pnpm@10.4.1" }, "package-lock.json": "{}" });
		await expect(planFirstInstall(root, root)).rejects.toMatchObject({
			code: "PACKAGE_MANAGER_CONFLICT",
		});
	});
});
