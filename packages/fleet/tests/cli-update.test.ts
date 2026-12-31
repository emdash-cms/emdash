import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HOST_TOKEN, UPDATE_BRANCH, useRepoCliFleet } from "./helpers/cli-repo-fleet.js";
import { STRIP_TYPES } from "./helpers/cli.js";
import { privateDirectory, sharedDirectory } from "./helpers/private-directory.js";
import { siteFiles } from "./helpers/repositories.js";

const DIST = new URL("../dist/", import.meta.url);

describe("emdash-fleet update", { timeout: 30_000 }, () => {
	const repo = useRepoCliFleet();

	it.each([
		{ args: ["update"], message: "--site" },
		{ args: ["update", "--all", "--wave-size", "0"], message: "--wave-size must be" },
		{ args: ["update", "--all", "--timeout", "5x"], message: "--timeout takes" },
		{ args: ["update", "--all", "--order", "missing.txt"], message: "missing.txt" },
		{
			args: ["update", "--all", "--release", "latest"],
			message: "--release takes an exact version",
		},
		{ args: ["update", "--all", "--to", "1.6.0"], message: "To pin a version, pass --release" },
		{
			args: ["update", "--all", "--pass-env", "LOCAL_HOST_TOKEN"],
			message: "holds one of the fleet's credentials",
		},
		{ args: ["update", "--all", "--dry-run"], message: "Unknown option '--dry-run'" },
	])("stops with exit code 2 for $args, and touches no repository", async ({ args, message }) => {
		const result = await repo.run(args);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain(message);
		expect(await repo.git.branch("agency/harbour", UPDATE_BRANCH)).toBeUndefined();
	});

	it("stops with exit code 2 when no repository host handles the repository, or its token is empty", async () => {
		const empty = await repo.run(["update", "--site", "harbour"], { LOCAL_HOST_TOKEN: "" });
		await repo.writeConfig({ host: false });
		const missing = await repo.run(["update", "--site", "harbour"]);

		expect(empty.code).toBe(2);
		expect(empty.stderr).toContain("LOCAL_HOST_TOKEN is set but empty");
		expect(missing.code).toBe(2);
		expect(missing.stderr).toContain(`no repository host handles ${repo.repository}`);
	});

	it("exits with 2 when every selected site was skipped", async () => {
		const result = await repo.run(["update", "--site", "bakery"]);

		expect(result.code).toBe(2);
		expect(result.stdout).toMatch(/bakery\s+skipped\s+shared layout/);
		expect(result.stderr).toContain("Nothing was updated: every selected site was skipped.");
	});

	it.each([[[]], [["--no-wait"]]])(
		"exits with 1 for a site that failed, with %j",
		async (flags) => {
			const result = await repo.run(["update", "--site", "harbour", ...flags]);

			expect(result.code).toBe(1);
			expect(result.stderr).toContain("emdash-fleet: harbour: health done:");
			expect(result.stderr).toContain(
				"emdash-fleet: harbour: repository failed: the repository has no lockfile",
			);
			expect(result.stdout).toMatch(/harbour\s+failed\s+the repository has no lockfile/);
			expect(result.stdout).not.toContain("Update pull requests:");
			for (const output of [result.stdout, result.stderr]) expect(output).not.toContain(HOST_TOKEN);
			expect(await repo.git.branch("agency/harbour", UPDATE_BRANCH)).toBeUndefined();
		},
	);

	it("exits with 1 and the host's message when a repository host can't start", async () => {
		await writeFile(
			join(repo.fleet.dir, "fleet.config.ts"),
			`import { defineFleet, RepositoryHostError } from ${JSON.stringify(new URL("index.mjs", DIST).href)};

const host = {
	name: "Example Git",
	origin: "https://git.example.com",
	credentialEnv: [],
	withContext() {
		throw new RepositoryHostError("HOST_ERROR", "Example Git can't be reached");
	},
	async findRepository() {
		return null;
	},
	async pullRequest() {
		throw new RepositoryHostError("CREDENTIAL_REFUSED", "Example Git refused the token it was given");
	},
};

export default defineFleet({
	name: "agency",
	repositoryHosts: [host],
	defaults: { layout: "repo" },
	sites: {
		harbour: { url: ${JSON.stringify(repo.fleet.site.url)}, repository: "https://git.example.com/agency/harbour.git" },
	},
});
`,
		);

		const result = await repo.run(["update", "--site", "harbour"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toBe("emdash-fleet: Example Git can't be reached\n");
	});

	it("prints the result as JSON, with the sites that no wave reached", async () => {
		await writeFile(
			join(repo.fleet.dir, "fleet.config.ts"),
			`import { defineFleet } from ${JSON.stringify(new URL("index.mjs", DIST).href)};
import { localRepositoryHost } from ${JSON.stringify(new URL("conformance/index.mjs", DIST).href)};

export default defineFleet({
	name: "agency",
	repositoryHosts: [localRepositoryHost({ root: ${JSON.stringify(join(repo.fleet.dir, "git"))} })],
	commitAuthor: { name: "Fleet Bot", email: "fleet@example.com" },
	defaults: { layout: "repo" },
	sites: {
		harbour: { url: ${JSON.stringify(repo.fleet.site.url)}, repository: ${JSON.stringify(repo.repository)} },
		lantern: { url: ${JSON.stringify(repo.fleet.site.url)}, repository: ${JSON.stringify(repo.git.url("agency/lantern"))} },
	},
});
`,
		);

		const result = await repo.run(["update", "--all", "--json"]);
		const text = await repo.run(["update", "--all"]);

		expect(result.code).toBe(1);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "update",
			summary: { failed: 1, skipped: 1 },
			waves: 1,
			stoppedAfter: 1,
			sites: [
				{
					key: "harbour",
					status: "failed",
					layout: "repo",
					wave: 1,
					error: { code: "LOCKFILE_MISSING" },
				},
				{ key: "lantern", status: "skipped", steps: [{ name: "wave", status: "skipped" }] },
			],
		});
		expect(text.stdout).toContain("No wave started after wave 1: 1 site wasn't reached.");
	});

	it("stops with exit code 2 and one line when Git isn't installed", async () => {
		const empty = join(repo.fleet.dir, "no-tools");
		await mkdir(empty);

		const result = await repo.run(["update", "--site", "harbour"], { PATH: empty });

		expect(result.code).toBe(2);
		expect(result.stderr).toBe(
			"emdash-fleet: `git` isn't installed, or isn't on the PATH. The tool needs Git for the update commits.\n",
		);
		expect(result.stdout).toBe("");
	});

	it.skipIf(process.platform === "win32")(
		"stops with exit code 2 and one line when other users can write above every directory for the run's files",
		async () => {
			const shared = sharedDirectory();
			try {
				const result = await repo.run(["update", "--site", "harbour"], {
					TMPDIR: shared,
					XDG_CACHE_HOME: join(shared, "cache"),
				});

				expect(result.code).toBe(2);
				expect(result.stderr).toMatch(/^emdash-fleet: .*every user can write to .*Set TMPDIR.*\n$/);
				expect(result.stdout).toBe("");
			} finally {
				rmSync(shared, { recursive: true, force: true });
			}
		},
	);

	describe("the run's temporary directories", () => {
		let temporary: string;

		beforeEach(() => {
			temporary = privateDirectory();
		});

		afterEach(() => {
			rmSync(temporary, { recursive: true, force: true });
		});

		function startUpdate() {
			const cli = spawn(
				process.execPath,
				[
					"--no-warnings",
					...STRIP_TYPES,
					fileURLToPath(new URL("cli.mjs", DIST)),
					"update",
					"--site",
					"harbour",
					"--no-wait",
				],
				{
					cwd: repo.fleet.dir,
					env: { ...process.env, NO_COLOR: "1", LOCAL_HOST_TOKEN: HOST_TOKEN, TMPDIR: temporary },
					stdio: "ignore",
				},
			);
			const stopped = new Promise<NodeJS.Signals | null>((resolve) => {
				cli.once("exit", (_code, signal) => resolve(signal));
			});
			return { cli, stopped };
		}

		async function left(): Promise<string[]> {
			return (await readdir(temporary)).filter((name) => name.startsWith("emdash-fleet-"));
		}

		it.skipIf(process.platform === "win32")(
			"ends the install it started when it is told to stop, and removes the checkout",
			async () => {
				const pidFile = join(repo.fleet.dir, "install.pid");
				await repo.git.commit(
					"agency/harbour",
					"main",
					siteFiles({
						postinstall: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 120_000);\n`,
					}),
					"Add the site",
				);
				const { cli, stopped } = startUpdate();
				await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), {
					timeout: 45_000,
					interval: 100,
				});
				const install = Number(await readFile(pidFile, "utf8"));

				cli.kill("SIGTERM");

				expect(await stopped).toBe("SIGTERM");
				await vi.waitFor(() => expect(() => process.kill(install, 0)).toThrow(), {
					timeout: 5_000,
					interval: 50,
				});
				expect(await left()).toEqual([]);
			},
			60_000,
		);

		it.skipIf(process.platform === "win32")(
			"removes the directory of a Git command that is still reading when it is told to stop",
			async () => {
				let asked = false;
				const server = createServer(() => {
					asked = true;
				});
				await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
				const { port } = server.address() as AddressInfo;
				await writeFile(
					join(repo.fleet.dir, "fleet.config.ts"),
					`import { defineFleet, git } from ${JSON.stringify(new URL("index.mjs", DIST).href)};

export default defineFleet({
	name: "agency",
	repositoryHosts: [git()],
	commitAuthor: { name: "Fleet Bot", email: "fleet@example.com" },
	defaults: { layout: "repo" },
	sites: {
		harbour: { url: ${JSON.stringify(repo.fleet.site.url)}, repository: "http://127.0.0.1:${port}/agency/harbour.git" },
	},
});
`,
				);
				try {
					const { cli, stopped } = startUpdate();
					await vi.waitFor(() => expect(asked).toBe(true), { timeout: 45_000, interval: 50 });
					expect(await left()).toHaveLength(2);

					cli.kill("SIGTERM");

					expect(await stopped).toBe("SIGTERM");
					expect(await left()).toEqual([]);
				} finally {
					server.closeAllConnections();
					server.close();
				}
			},
			60_000,
		);

		it("removes them when a repository host ends the process", async () => {
			await writeFile(
				join(repo.fleet.dir, "fleet.config.ts"),
				`import { defineFleet } from ${JSON.stringify(new URL("index.mjs", DIST).href)};

const host = {
	name: "Example Git",
	origin: "https://git.example.com",
	credentialEnv: [],
	withContext() {
		return this;
	},
	async findRepository() {
		process.exit(7);
	},
};

export default defineFleet({
	name: "agency",
	repositoryHosts: [host],
	commitAuthor: { name: "Fleet Bot", email: "fleet@example.com" },
	defaults: { layout: "repo" },
	sites: {
		harbour: { url: ${JSON.stringify(repo.fleet.site.url)}, repository: "https://git.example.com/agency/harbour.git" },
	},
});
`,
			);

			const result = await repo.run(["update", "--site", "harbour"], { TMPDIR: temporary });

			expect(result.code).toBe(7);
			expect(result.stderr).toContain("emdash-fleet: harbour: health done:");
			expect(await left()).toEqual([]);
		});
	});
});
