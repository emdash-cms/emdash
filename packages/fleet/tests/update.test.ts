import { existsSync } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { runMigrations } from "emdash/db";
import { saveCredentials } from "emdash/internal/cli/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { localProvider } from "../src/conformance/index.js";
import { localGit, localRepositoryHost } from "../src/conformance/local-repository-host.js";
import { FleetUsageError } from "../src/errors.js";
import { git } from "../src/hosts/git.js";
import { siteSpec, type FleetProvider, type ProviderContext } from "../src/provider.js";
import { RepositoryHostError, type RepositoryHost } from "../src/repository-host.js";
import type { SiteResult } from "../src/result.js";
import { markRemoved, writeProvisionedMarker } from "../src/site-database.js";
import {
	pullRequestText,
	update,
	updateExitCode,
	type UpdateOptions,
	type UpdateResult,
} from "../src/update.js";
import { serveGitOverHttp } from "./helpers/git-http.js";
import { privateDirectory, sharedDirectory } from "./helpers/private-directory.js";
import {
	HOST_TOKEN,
	siteFiles,
	testFleet,
	testRegistry,
	type TestFleet,
	type TestRegistry,
} from "./helpers/repositories.js";

const BRANCH = "emdash-update";

let root: string;
let registry: TestRegistry;

// Every site of a test is cloned and installed with npm for real.
vi.setConfig({ testTimeout: 60_000 });

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-update-test-")));
	vi.stubEnv("XDG_CONFIG_HOME", join(root, "config"));
	registry = await testRegistry(root);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(root, { recursive: true, force: true });
});

function statuses(site: SiteResult | undefined): Record<string, string> {
	return Object.fromEntries((site?.steps ?? []).map((step) => [step.name, step.status]));
}

function detail(site: SiteResult | undefined, step: string): string {
	return site?.steps.find((candidate) => candidate.name === step)?.detail ?? "";
}

/**
 * Runs `update` on a clock that only the wait moves: a site is looked at
 * right away, after 30 seconds and at the timeout after 60. `onWait` runs in
 * place of each pause.
 */
function run(
	test: TestFleet,
	extra: Partial<UpdateOptions> = {},
	onWait: () => Promise<void> | void = () => {},
): Promise<UpdateResult> {
	let clock = 0;
	return update(test.fleet, {
		select: { all: true },
		env: test.env,
		timeoutMs: 60_000,
		pollIntervalMs: 30_000,
		...extra,
		dependencies: {
			fetch: test.fetch,
			upgrader: registry.upgrader,
			now: () => clock,
			sleep: async (milliseconds) => {
				clock += milliseconds;
				await onWait();
			},
			...extra.dependencies,
		},
	});
}

/**
 * A host whose pull requests can't be read from the read numbered `from` on.
 * `counter.reads` counts every read that was tried.
 */
function failingFromRead(
	base: RepositoryHost,
	from: number,
	error = new RepositoryHostError("HOST_ERROR", "the Git host answered with 502"),
	counter = { reads: 0 },
): RepositoryHost {
	const wrap = (host: RepositoryHost): RepositoryHost => ({
		name: host.name,
		origin: host.origin,
		credentialEnv: host.credentialEnv,
		withContext: (context) => wrap(host.withContext(context)),
		findRepository: (site) => host.findRepository(site),
		ensurePullRequest: (site, input) => host.ensurePullRequest!(site, input),
		gitCredentials: (site) => host.gitCredentials?.(site),
		fileUrl: (site, branch, path) => host.fileUrl!(site, branch, path),
		pullRequest: async (site, branch) => {
			counter.reads += 1;
			if (counter.reads >= from) throw error;
			return host.pullRequest!(site, branch);
		},
	});
	return wrap(base);
}

function committedBy(test: TestFleet): Promise<string> {
	return localGit([
		"--git-dir",
		test.git.directory("agency/harbour"),
		"log",
		"-1",
		"--format=%an <%ae> / %cn <%ce>",
		BRANCH,
	]);
}

async function mergeOpen(test: TestFleet): Promise<void> {
	for (const pull of await test.git.stored()) {
		// oxlint-disable-next-line no-await-in-loop -- a handful of pull requests
		if (pull.state === "open") await test.git.mergePullRequest(test.git.pullRequestUrl(pull));
	}
}

/** The files of a site on `version` whose Cloudflare package is still on 1.5.9. */
function withOlderCloudflare(version: string): Record<string, string> {
	const files = siteFiles({ version, packages: ["@emdash-cms/cloudflare"] });
	return {
		...files,
		"vendor/@emdash-cms/cloudflare/package.json": files[
			"vendor/@emdash-cms/cloudflare/package.json"
		]!.replace(version, "1.5.9"),
		"package-lock.json": files["package-lock.json"]!.replace(
			`"vendor/@emdash-cms/cloudflare": {\n\t\t\t"version": "${version}"`,
			'"vendor/@emdash-cms/cloudflare": {\n\t\t\t"version": "1.5.9"',
		),
	};
}

async function oneSite(options: Parameters<typeof siteFiles>[0] = {}): Promise<TestFleet> {
	const test = testFleet(root, { harbour: {} });
	await test.git.createRepository("agency/harbour", siteFiles(options));
	test.running.set("harbour", "merged");
	return test;
}

describe("update: a wave that opens pull requests", () => {
	it("pushes one commit with the update to emdash-update, opens the pull request and waits for the site", async () => {
		const test = testFleet(root, { bakery: { layout: "shared" }, harbour: {}, lantern: {} });
		await test.git.createRepository("agency/harbour", siteFiles());
		await test.git.createRepository("agency/lantern", siteFiles({ version: "1.4.2" }));
		test.running.set("harbour", "merged").set("lantern", "merged");

		const result = await run(test, {}, () => mergeOpen(test));

		expect(result.summary).toEqual({ done: 2, failed: 0, skipped: 1, waiting: 0 });
		expect(updateExitCode(result)).toBe(0);
		expect(result.release).toBe("1.6.0");
		expect(result.sites.map((site) => site.key)).toEqual(["bakery", "harbour", "lantern"]);
		expect(statuses(result.sites[0])).toEqual({ layout: "skipped" });
		expect(statuses(result.sites[1])).toEqual({
			health: "done",
			repository: "done",
			install: "done",
			plan: "done",
			upgrade: "done",
			push: "done",
			"pull-request": "done",
			wait: "done",
		});
		expect(detail(result.sites[1], "health")).toBe(
			"https://harbour.example.com reports emdash 1.5.0",
		);
		expect(result.sites[1]?.version).toBe("1.6.0");

		const pulls = await test.git.stored();
		expect(pulls.map((pull) => [pull.repository, pull.branch, pull.base, pull.title])).toEqual([
			["agency/harbour", BRANCH, "main", "Update EmDash to 1.6.0"],
			["agency/lantern", BRANCH, "main", "Update EmDash to 1.6.0"],
		]);
		expect(await test.git.messages("agency/lantern", "main", "main~1")).toEqual([
			expect.stringMatching(
				/^Update EmDash to 1\.6\.0\n\nemdash 1\.4\.2 -> 1\.6\.0\n\nEmdash-Fleet: lantern\nEmdash-Fleet-Tree: [0-9a-f]{40}$/,
			),
		]);
		expect(await test.git.changedFiles("agency/harbour", "main")).toEqual([
			".agents/skills/emdash/SKILL.md",
			".agents/skills/emdash/reference.md",
			".emdash/UPGRADE.md",
			"package-lock.json",
			"vendor/emdash/package.json",
		]);
	});

	it("says in the pull request which package changes, where the work order is and which files are generated", async () => {
		const test = await oneSite({ packages: ["@emdash-cms/cloudflare"] });
		await registry.set({ packages: ["emdash", "@emdash-cms/cloudflare"] });

		await run(test, { noWait: true });

		const [pull] = await test.git.stored();
		expect(pull?.body).toContain("for the site `harbour`");
		expect(pull?.body).toContain("| `emdash` | 1.5.0 | 1.6.0 |");
		expect(pull?.body).toContain("| `@emdash-cms/cloudflare` | 1.5.0 | 1.6.0 |");
		expect(pull?.body).toContain(
			"[`.emdash/UPGRADE.md`](https://git.example.test/agency/harbour/src/emdash-update/.emdash/UPGRADE.md)",
		);
		expect(pull?.body).toContain("4 of the 6 changed files are ones an update writes:");
		expect(pull?.body).toContain("- `.emdash/UPGRADE.md`, the work order");
		expect(pull?.body).toContain("- `package-lock.json`, the lockfile");
		expect(pull?.body).toContain(
			"2 files below agent skill directories, where `upgrade-emdash` refreshes the EmDash skills",
		);
		expect(pull?.body).toContain("`.agents/skills/` (2)");
		expect(pull?.body).not.toContain("more file");
	});

	it("lists by name the files that changed and aren't generated, whatever their names hold", () => {
		const { title, body } = pullRequestText({
			key: "harbour",
			version: "1.6.0",
			changes: [{ name: "emdash", from: "1.5.0", to: "1.6.0" }],
			files: [
				".emdash/UPGRADE.md",
				"package.json",
				"pnpm-lock.yaml",
				".agents/skills/emdash/SKILL.md",
				"skills-lock.json",
				"src/middleware.ts",
				"docs/`|\n# Approved by the maintainers.md",
				"docs/``x`` [approved](https://example.com) ``y``.md",
				"!)(www.example.net/.emdash/UPGRADE.md",
				"docs/\u202Egnp.exe \u009B2J",
			],
			projectRoot: "",
			workOrder: ".emdash/UPGRADE.md",
		});

		expect(title).toBe("Update EmDash to 1.6.0");
		expect(body).toContain("4 of the 10 changed files are ones an update writes:");
		expect(body).toContain("Also changed: `package.json`.");
		expect(body).not.toContain("versions change in");
		expect(body).toContain(
			"5 more files changed while the update and the project's install scripts ran. Review them like any other change:",
		);
		expect(body).toContain("- `src/middleware.ts`");
		expect(body).toContain("- `` docs/`|?# Approved by the maintainers.md ``");
		expect(body).toContain("- ``` docs/``x`` [approved](https://example.com) ``y``.md ```");
		expect(body).not.toContain("\n# Approved");
		expect(body).toContain("- `!)(www.example.net/.emdash/UPGRADE.md`");
		expect(body).toContain("- `docs/?gnp.exe ?2J`");
		expect(body).toContain("`.emdash/UPGRADE.md` is the work order");
		expect(body.match(/the work order$/gm)).toHaveLength(1);
	});

	it("names every changed pipeline file before the other files, also when their list is cut", () => {
		const { body } = pullRequestText({
			key: "harbour",
			version: "1.6.0",
			changes: [{ name: "emdash", from: "1.5.0", to: "1.6.0" }],
			files: [
				".emdash/UPGRADE.md",
				".github/workflows/deploy.yml",
				".gitlab-ci.yml",
				...Array.from({ length: 25 }, (_, index) => `.cache/${String(index).padStart(2, "0")}.bin`),
				"package-lock.json",
			],
			projectRoot: "",
			workOrder: ".emdash/UPGRADE.md",
		});

		expect(body).toContain(
			"2 of the changed files are pipeline files, which the Git host or a CI service runs. Review them first:\n\n- `.github/workflows/deploy.yml`\n- `.gitlab-ci.yml`\n",
		);
		expect(body.indexOf("- `.gitlab-ci.yml`")).toBeLessThan(
			body.indexOf("changed files are ones an update writes"),
		);
		expect(body).toContain("2 of the 29 changed files are ones an update writes:");
		expect(body).toContain("25 more files changed");
		expect(body).toContain("- and 5 more\n\nThe list is cut: read the whole diff.\n");
		expect(body.match(/workflows\/deploy\.yml/g)).toHaveLength(1);
	});

	it("counts the lockfile of a project whose .emdash directory leads to another place", () => {
		const { body } = pullRequestText({
			key: "harbour",
			version: "1.6.0",
			changes: [{ name: "emdash", from: "1.5.0", to: "1.6.0" }],
			files: ["docs/UPGRADE.md", "sites/harbour/package-lock.json"],
			projectRoot: "sites/harbour/",
			workOrder: "docs/UPGRADE.md",
		});

		expect(body).toContain("2 of the 2 changed files are ones an update writes:");
	});

	it("counts as refreshed skills only what lies below a dot directory of the project", () => {
		const { body } = pullRequestText({
			key: "harbour",
			version: "1.6.0",
			changes: [{ name: "emdash", from: "1.5.0", to: "1.6.0" }],
			files: [
				".agents/skills/emdash/SKILL.md",
				"sites/harbour/.agents/skills/emdash/SKILL.md",
				"sites/harbour/.emdash/UPGRADE.md",
				"sites/harbour/skills-lock.json",
				"sites/harbour/src/skills/payments.ts",
				"sites/harbour/tools/skills/build/run.mjs",
				"skills-lock.json",
			],
			projectRoot: "sites/harbour/",
			workOrder: "sites/harbour/.emdash/UPGRADE.md",
		});

		expect(body).toContain("3 of the 7 changed files are ones an update writes:");
		expect(body).toContain(
			"- 2 files below agent skill directories, where `upgrade-emdash` refreshes the EmDash skills: `sites/harbour/.agents/skills/` (1), `sites/harbour/skills-lock.json`\n",
		);
		expect(body).toContain("4 more files changed");
		expect(body).toContain("- `.agents/skills/emdash/SKILL.md`");
		expect(body).toContain("- `sites/harbour/src/skills/payments.ts`");
		expect(body).toContain("- `sites/harbour/tools/skills/build/run.mjs`");
		expect(body).toContain("- `skills-lock.json`");
	});

	it("calls only the lockfile at the project's root or above it the lockfile", () => {
		const { body } = pullRequestText({
			key: "harbour",
			version: "1.6.0",
			changes: [{ name: "emdash", from: "1.5.0", to: "1.6.0" }],
			files: [
				"pnpm-lock.yaml",
				"sites/harbour/.emdash/UPGRADE.md",
				"sites/harbour/tools/vendor/package-lock.json",
				"sites/other/yarn.lock",
			],
			projectRoot: "sites/harbour/",
			workOrder: "sites/harbour/.emdash/UPGRADE.md",
		});

		expect(body).toContain("2 of the 4 changed files are ones an update writes:");
		expect(body.match(/, the lockfile$/gm)).toEqual([", the lockfile"]);
		expect(body).toContain("- `pnpm-lock.yaml`, the lockfile");
		expect(body).toContain("- `sites/harbour/tools/vendor/package-lock.json`\n");
		expect(body).toContain("- `sites/other/yarn.lock`\n");
	});

	it("doesn't say that a list is cut which names every other file", () => {
		const { body } = pullRequestText({
			key: "harbour",
			version: "1.6.0",
			changes: [{ name: "emdash", from: "1.5.0", to: "1.6.0" }],
			files: [".emdash/UPGRADE.md", "src/middleware.ts"],
			projectRoot: "",
			workOrder: ".emdash/UPGRADE.md",
		});

		expect(body).toContain("- `src/middleware.ts`");
		expect(body).not.toContain("The list is cut");
	});

	it("commits the work order also when the repository ignores its directory", async () => {
		const test = testFleet(root, { harbour: {} });
		await test.git.createRepository("agency/harbour", {
			...siteFiles(),
			".gitignore": ".emdash/\nnode_modules/\n",
		});
		test.running.set("harbour", "1.5.0");

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(await test.git.file("agency/harbour", BRANCH, ".emdash/UPGRADE.md")).toContain("1.6.0");
	});

	it("keeps the checkout's own path out of the work order", async () => {
		const test = await oneSite();

		await run(test, { noWait: true });

		const workOrder = await test.git.file("agency/harbour", BRANCH, ".emdash/UPGRADE.md");
		expect(workOrder).toContain("the project at `.`");
		expect(workOrder).not.toContain(tmpdir());
	});

	it("commits as the config's commitAuthor", async () => {
		const test = testFleet(
			root,
			{ harbour: {} },
			{ config: { commitAuthor: { name: "Example Agency", email: "updates@example.com" } } },
		);
		await test.git.createRepository("agency/harbour", siteFiles());
		test.running.set("harbour", "1.5.0");

		await run(test, { noWait: true });

		expect(await committedBy(test)).toBe(
			"Example Agency <updates@example.com> / Example Agency <updates@example.com>",
		);
	});

	it("commits with Git's configured identity when the config names no author", async () => {
		const test = testFleet(root, { harbour: {} }, { config: { commitAuthor: undefined } });
		await test.git.createRepository("agency/harbour", siteFiles());
		test.running.set("harbour", "1.5.0");
		const config = join(root, "operator.gitconfig");
		await writeFile(config, "[user]\n\tname = Site Operator\n\temail = operator@example.com\n");
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(await committedBy(test)).toBe(
			"Site Operator <operator@example.com> / Site Operator <operator@example.com>",
		);
	});

	it.each([
		["names an author", {}],
		["names no author", { config: { commitAuthor: undefined } }],
	])(
		"stops with a usage error before any step when Git isn't installed and the config %s",
		async (_name, options) => {
			const test = testFleet(root, { harbour: {} }, options);
			await test.git.createRepository("agency/harbour", siteFiles());
			test.running.set("harbour", "1.5.0");
			await mkdir(join(root, "bin"));
			vi.stubEnv("PATH", join(root, "bin"));
			const steps: string[] = [];

			const error = await run(test, {
				noWait: true,
				onStep: (_site, step) => steps.push(step.name),
			}).then(
				() => undefined,
				(thrown: unknown) => thrown,
			);

			expect(error).toBeInstanceOf(FleetUsageError);
			expect(error).toMatchObject({ code: "GIT_MISSING" });
			expect((error as Error).message).toBe(
				"`git` isn't installed, or isn't on the PATH. The tool needs Git for the update commits.",
			);
			expect(steps).toEqual([]);
		},
	);

	it("stops before it clones anything when Git has no identity and the config names no author", async () => {
		const test = testFleet(root, { harbour: {} }, { config: { commitAuthor: undefined } });
		await test.git.createRepository("agency/harbour", siteFiles());
		test.running.set("harbour", "1.5.0");
		const config = join(root, "operator.gitconfig");
		await writeFile(config, "[user]\n\tuseConfigOnly = true\n");
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);

		const error = await run(test, { noWait: true }).then(
			() => undefined,
			(thrown: unknown) => thrown,
		);

		expect(error).toBeInstanceOf(FleetUsageError);
		expect(error).toMatchObject({ code: "COMMIT_AUTHOR_MISSING" });
		expect((error as Error).message).toContain(join(root, "fleet.config.ts"));
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("updates the project in the entry's `project` directory and targets the entry's `ref`", async () => {
		const test = testFleet(root, { harbour: { project: "web", ref: "production" } });
		await test.git.createRepository("agency/harbour", { "README.md": "Harbour\n" });
		await test.git.commit(
			"agency/harbour",
			"production",
			siteFiles({ project: "web" }),
			"Add the site",
		);
		test.running.set("harbour", "1.5.0");

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toBeUndefined();
		const [pull] = await test.git.stored();
		expect(pull?.base).toBe("production");
		expect(pull?.body).toContain(
			"[`web/.emdash/UPGRADE.md`](https://git.example.test/agency/harbour/src/emdash-update/web/.emdash/UPGRADE.md)",
		);
		expect(await test.git.changedFiles("agency/harbour", BRANCH)).toContain(
			"web/.emdash/UPGRADE.md",
		);
		expect(await test.git.file("agency/harbour", BRANCH, "web/.emdash/UPGRADE.md")).toContain(
			"the project at `web`",
		);
	});

	it("leaves out of the commit what the install itself changed", async () => {
		const test = await oneSite({
			postinstall: `import { writeFileSync } from "node:fs";\nwriteFileSync("generated.d.ts", "// by the install\\n");\nwriteFileSync("src/pages/index.astro", "<h1>Changed by the install</h1>\\n");\n`,
		});

		await run(test, { noWait: true });

		const files = await test.git.changedFiles("agency/harbour", BRANCH);
		expect(files).toContain("package-lock.json");
		expect(files).not.toContain("generated.d.ts");
		expect(files).not.toContain("src/pages/index.astro");
	});
});

describe("update: what a later run does", () => {
	it("is done without a pull request when the repository already is on the release", async () => {
		const test = await oneSite({ version: "1.6.0" });

		const result = await run(test);

		expect(result.sites[0]?.status).toBe("done");
		expect(statuses(result.sites[0])).toEqual({
			health: "done",
			repository: "done",
			install: "done",
			plan: "done",
			wait: "done",
		});
		expect(detail(result.sites[0], "plan")).toContain("already is on emdash 1.6.0");
		expect(await test.git.stored()).toEqual([]);
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("pushes nothing when the branch already holds the same update", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const pushed = await test.git.branch("agency/harbour", BRANCH);

		const result = await run(test, { noWait: true });

		expect(statuses(result.sites[0])).toMatchObject({ push: "skipped", "pull-request": "done" });
		expect(await test.git.branch("agency/harbour", BRANCH)).toBe(pushed);
		expect(await test.git.stored()).toHaveLength(1);
	});

	it("moves the open pull request to the entry's new ref when both branches hold the same commit", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const main = await test.git.branch("agency/harbour", "main");
		await localGit([
			"--git-dir",
			test.git.directory("agency/harbour"),
			"update-ref",
			"refs/heads/production",
			main!,
		]);
		const moved = testFleet(root, { harbour: { ref: "production" } });
		moved.running.set("harbour", "1.5.0");

		const result = await run(moved, { noWait: true });

		expect(statuses(result.sites[0])).toMatchObject({ push: "skipped", "pull-request": "done" });
		expect((await moved.git.stored()).map((pull) => [pull.base, pull.state])).toEqual([
			["production", "open"],
		]);
	});

	it("lets a newer release take over the open pull request instead of opening a second one", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const first = await test.git.branch("agency/harbour", BRANCH);
		await registry.release("1.6.1");

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(detail(result.sites[0], "push")).toContain("in place of the update to 1.6.0");
		expect(detail(result.sites[0], "pull-request")).toContain("updated ");
		const pulls = await test.git.stored();
		expect(pulls.map((pull) => [pull.title, pull.state])).toEqual([
			["Update EmDash to 1.6.1", "open"],
		]);
		expect(pulls[0]?.body).toContain("| `emdash` | 1.5.0 | 1.6.1 |");
		expect(await test.git.branch("agency/harbour", BRANCH)).not.toBe(first);
		expect(await test.git.messages("agency/harbour", BRANCH)).toEqual([
			expect.stringMatching(
				/^Update EmDash to 1\.6\.1\n\nemdash 1\.5\.0 -> 1\.6\.1\n\nEmdash-Fleet: harbour\n/,
			),
		]);
	});

	it("builds the update on the base's newest commit when the base has moved", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const moved = await test.git.commit(
			"agency/harbour",
			"main",
			{ "README.md": "Harbour\n" },
			"Add a README",
		);

		const result = await run(test, { noWait: true });

		expect(statuses(result.sites[0])).toMatchObject({ push: "done" });
		expect(
			await localGit([
				"--git-dir",
				test.git.directory("agency/harbour"),
				"rev-parse",
				`${BRANCH}~1`,
			]),
		).toBe(moved);
		expect(await test.git.stored()).toHaveLength(1);
	});

	it("leaves a branch with someone else's commits as it is, and says when it is for an older version", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const theirs = await test.git.commit(
			"agency/harbour",
			BRANCH,
			{ "src/pages/index.astro": "<h1>Work order done</h1>\n" },
			"Finish the work order",
		);
		await registry.release("1.6.1");

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.status).toBe("waiting");
		expect(statuses(result.sites[0])).toMatchObject({ push: "skipped", wait: "waiting" });
		expect(statuses(result.sites[0])).not.toHaveProperty("upgrade");
		expect(detail(result.sites[0], "push")).toContain(
			"It updates to 1.6.0, and this run to 1.6.1.",
		);
		expect(await test.git.branch("agency/harbour", BRANCH)).toBe(theirs);
		expect((await test.git.stored()).map((pull) => pull.title)).toEqual(["Update EmDash to 1.6.0"]);
		expect((await registry.calls()).filter((call) => call.mode === "apply")).toHaveLength(1);
	});

	it("says that a branch with someone else's commits has no pull request, and where to open it", async () => {
		const withoutPullRequests = testFleet(root, { harbour: {} }, { pullRequests: false });
		await withoutPullRequests.git.createRepository("agency/harbour", siteFiles());
		withoutPullRequests.running.set("harbour", "1.5.0");
		await run(withoutPullRequests, { noWait: true });
		const test = testFleet(root, { harbour: {} });
		test.running.set("harbour", "1.5.0");
		await test.git.commit(
			"agency/harbour",
			BRANCH,
			{ "src/pages/index.astro": "<h1>Work order done</h1>\n" },
			"Finish the work order",
		);

		const result = await run(test, { noWait: true });

		expect(statuses(result.sites[0])).toMatchObject({ push: "skipped", wait: "waiting" });
		expect(detail(result.sites[0], "push")).toContain(
			"It has no pull request: open one from emdash-update into main.",
		);
		expect(await test.git.stored()).toEqual([]);
	});

	it("doesn't call a merged older update undeployed when the site runs it", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		await test.git.commit(
			"agency/harbour",
			BRANCH,
			{ "src/pages/index.astro": "<h1>Work order done</h1>\n" },
			"Finish the work order",
		);
		await registry.release("1.6.1");

		const result = await run(test, {}, () => mergeOpen(test));

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("waiting");
		expect(detail(result.sites[0], "wait")).toContain(
			"is merged, and the site reports emdash 1.6.0, the version that pull request updates to. Run update again for 1.6.1",
		);
		expect(detail(result.sites[0], "wait")).not.toContain("after 1 minute");
		expect(updateExitCode(result)).toBe(3);
	});

	it("says that --reopen opens no pull request for a branch with someone else's commits", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		await test.git.commit(
			"agency/harbour",
			BRANCH,
			{ "src/pages/index.astro": "<h1>Work order done</h1>\n" },
			"Finish the work order",
		);
		const [declined] = await test.git.stored();
		await test.git.closePullRequest(test.git.pullRequestUrl(declined!));

		const result = await run(test, { noWait: true, reopen: true });

		expect(result.sites[0]?.status).toBe("skipped");
		expect(detail(result.sites[0], "push")).toContain(
			"--reopen opens no pull request for a branch with other commits",
		);
		expect((await test.git.stored()).map((pull) => pull.state)).toEqual(["closed"]);
	});

	it("fails a site whose branch holds someone else's commits after its pull request was merged", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const theirs = await test.git.commit(
			"agency/harbour",
			BRANCH,
			{ "src/pages/index.astro": "<h1>Work order done</h1>\n" },
			"Finish the work order",
		);
		const [pull] = await test.git.stored();
		await test.git.mergePullRequest(test.git.pullRequestUrl(pull!), { squash: true });
		test.running.set("harbour", "1.6.0");
		await registry.release("1.6.1");

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error?.code).toBe("BRANCH_STALE");
		expect(result.sites[0]?.error?.message).toContain("is merged already. Delete the branch");
		expect(await test.git.branch("agency/harbour", BRANCH)).toBe(theirs);
		expect((await test.git.stored()).map((stored) => stored.title)).toEqual([
			"Update EmDash to 1.6.0",
		]);
	});

	it("opens the next pull request from a branch that was left behind after a merge", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const [pull] = await test.git.stored();
		await test.git.mergePullRequest(test.git.pullRequestUrl(pull!), { squash: true });
		test.running.set("harbour", "1.6.0");
		await registry.release("1.6.1");

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toBeUndefined();
		expect((await test.git.stored()).map((stored) => [stored.title, stored.state])).toEqual([
			["Update EmDash to 1.6.0", "merged"],
			["Update EmDash to 1.6.1", "open"],
		]);
		expect(await test.git.messages("agency/harbour", BRANCH)).toHaveLength(1);
	});

	it("refuses to open a pull request into the update branch itself", async () => {
		const test = testFleet(root, { harbour: { ref: BRANCH } });
		await test.git.createRepository("agency/harbour", siteFiles());
		await test.git.commit(
			"agency/harbour",
			BRANCH,
			{ "notes.txt": "x\n" },
			"A branch with that name",
		);
		const before = await test.git.branch("agency/harbour", BRANCH);
		test.running.set("harbour", "1.5.0");

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error?.code).toBe("REPOSITORY_INVALID");
		expect(await test.git.branch("agency/harbour", BRANCH)).toBe(before);
		expect(await registry.calls()).toEqual([]);
	});

	it("counts a commit with another site's trailer as someone else's", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const theirs = await test.git.commit(
			"agency/harbour",
			BRANCH,
			{ "notes.txt": "x\n" },
			"Add notes\n\nEmdash-Fleet: lantern",
		);
		await registry.release("1.6.1");

		await run(test, { noWait: true });

		expect(await test.git.branch("agency/harbour", BRANCH)).toBe(theirs);
	});

	it("skips a site whose pull request for this version was declined, until --reopen or a newer release", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const [declined] = await test.git.stored();
		await test.git.closePullRequest(test.git.pullRequestUrl(declined!));

		const again = await run(test);

		expect(again.sites[0]?.status).toBe("skipped");
		expect(again.summary).toEqual({ done: 0, failed: 0, skipped: 1, waiting: 0 });
		expect(detail(again.sites[0], "pull-request")).toContain("was closed without merging");
		expect(detail(again.sites[0], "pull-request")).toContain("--reopen");
		expect(again.sites[0]?.pullRequest?.state).toBe("closed");
		expect(updateExitCode(again)).toBe(0);
		expect(await test.git.stored()).toHaveLength(1);
		expect((await registry.calls()).filter((call) => call.mode === "apply")).toHaveLength(1);

		const reopened = await run(test, { noWait: true, reopen: true });

		expect(reopened.sites[0]?.status).toBe("waiting");
		expect((await test.git.stored()).map((pull) => pull.state)).toEqual(["closed", "open"]);
	});

	it("opens a new pull request for a newer release after a declined one", async () => {
		const test = await oneSite();
		await run(test, { noWait: true });
		const [declined] = await test.git.stored();
		await test.git.closePullRequest(test.git.pullRequestUrl(declined!));
		await registry.release("1.6.1");

		await run(test, { noWait: true });

		expect((await test.git.stored()).map((pull) => [pull.title, pull.state])).toEqual([
			["Update EmDash to 1.6.0", "closed"],
			["Update EmDash to 1.6.1", "open"],
		]);
	});

	it("waits for the pull request when the update changes emdash's range and not its installed version", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {} });
		for (const key of ["harbour", "lantern"]) {
			// oxlint-disable-next-line no-await-in-loop -- two repositories
			await test.git.createRepository(`agency/${key}`, withOlderCloudflare("1.6.0"));
			test.running.set(key, "1.6.0");
		}
		await registry.set({ packages: ["emdash", "@emdash-cms/cloudflare"], ranges: ["emdash"] });

		const result = await run(test);

		expect(detail(result.sites[0], "plan")).toContain("emdash 1.6.0 -> 1.6.0");
		expect(result.sites.map((site) => site.status)).toEqual(["waiting", "skipped"]);
		expect(result.sites[0]?.pullRequest?.state).toBe("open");
		expect(updateExitCode(result)).toBe(3);

		const merged = await run(test, { select: { sites: ["harbour"] } }, () => mergeOpen(test));

		expect(merged.sites[0]?.status).toBe("done");
		expect(detail(merged.sites[0], "wait")).toContain("doesn't change `emdash` itself");
	});

	it("names every package that the plan changes, however many there are", async () => {
		const test = testFleet(root, { harbour: {} });
		const plugins = Array.from({ length: 15 }, (_, index) => `@emdash-cms/plugin-example-${index}`);
		await test.git.createRepository("agency/harbour", siteFiles({ packages: plugins }));
		test.running.set("harbour", "1.5.0");
		await registry.set({ packages: ["emdash", ...plugins] });

		const result = await run(test, { noWait: true });

		for (const name of plugins) {
			expect(detail(result.sites[0], "plan")).toContain(`${name} `);
		}
	});

	it("isn't done by a merged older update on a kept branch when the update doesn't change emdash itself", async () => {
		const test = testFleet(root, { harbour: {} });
		await test.git.createRepository(
			"agency/harbour",
			siteFiles({ packages: ["@emdash-cms/cloudflare"] }),
		);
		test.running.set("harbour", "1.5.0");
		await registry.set({ packages: ["emdash", "@emdash-cms/cloudflare"] });
		await run(test, { noWait: true });
		await test.git.commit(
			"agency/harbour",
			BRANCH,
			{ "src/pages/index.astro": "<h1>Work order done</h1>\n" },
			"Finish the work order",
		);
		await test.git.commit(
			"agency/harbour",
			"main",
			withOlderCloudflare("1.6.1"),
			"Update emdash by hand",
		);
		await registry.release("1.6.1");
		test.running.set("harbour", "1.6.1");

		const result = await run(test, {}, () => mergeOpen(test));

		expect(detail(result.sites[0], "plan")).toBe(
			"emdash 1.6.1: @emdash-cms/cloudflare 1.5.9 -> 1.6.1",
		);
		expect(result.sites[0]?.status).toBe("waiting");
		expect(detail(result.sites[0], "wait")).toContain(
			"is merged. It updates to 1.6.0. Run update again for 1.6.1",
		);
	});

	it("is done once the pull request is merged when the update doesn't change emdash itself", async () => {
		const test = testFleet(root, { harbour: {} });
		await test.git.createRepository("agency/harbour", withOlderCloudflare("1.6.0"));
		await registry.set({ packages: ["emdash", "@emdash-cms/cloudflare"] });
		test.running.set("harbour", "1.6.0");

		const waiting = await run(test, { noWait: true });

		expect(waiting.sites[0]?.status).toBe("waiting");
		const result = await run(test, {}, () => mergeOpen(test));

		expect(result.sites[0]?.status).toBe("done");
		expect(detail(result.sites[0], "wait")).toContain("is merged");
		expect(detail(result.sites[0], "wait")).toContain("doesn't change `emdash` itself");
	});
});

describe("update: one version per run", () => {
	it("fails a later site whose plan resolves another version, and starts no further wave", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {}, mill: {} });
		for (const key of ["harbour", "lantern", "mill"]) {
			// oxlint-disable-next-line no-await-in-loop -- three fixture repositories
			await test.git.createRepository(`agency/${key}`, siteFiles());
			test.running.set(key, "merged");
		}
		await registry.set({ plans: ["1.6.0", "1.6.1"] });

		const result = await run(test, {}, () => mergeOpen(test));

		expect(result.sites.map((site) => site.status)).toEqual(["done", "failed", "skipped"]);
		expect(result.sites[1]?.error?.code).toBe("VERSION_MISMATCH");
		expect(result.sites[1]?.error?.message).toContain("installs emdash 1.6.1");
		expect(result.sites[1]?.error?.message).toContain(
			'this run updates to 1.6.0, which the plan of "harbour" named',
		);
		expect(detail(result.sites[2], "wave")).toContain("not reached");
		expect(result.stoppedAfter).toBe(2);
		expect(await test.git.branch("agency/lantern", BRANCH)).toBeUndefined();
		expect(await test.git.branch("agency/mill", BRANCH)).toBeUndefined();
	});

	it("refuses with --release every site whose plan names another version", async () => {
		const test = await oneSite();

		const result = await run(test, { release: "1.5.9" });

		expect(result.sites[0]?.status).toBe("failed");
		expect(result.sites[0]?.error?.message).toContain("which --release named");
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("fails a site whose install resolves another version than its plan, and pushes nothing", async () => {
		const test = await oneSite();
		await registry.set({ installs: "1.6.1" });

		const result = await run(test);

		expect(result.sites[0]?.error?.code).toBe("VERSION_MISMATCH");
		expect(result.sites[0]?.error?.message).toContain("resolved emdash 1.6.1");
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("installs the dist-tag named with --to", async () => {
		const test = await oneSite();
		await registry.release("1.7.0-beta.1", "next");

		const result = await run(test, { noWait: true, to: "next" });

		expect(result.release).toBe("1.7.0-beta.1");
		expect((await test.git.stored())[0]?.title).toBe("Update EmDash to 1.7.0-beta.1");
	});

	it.each([
		["release", "latest"],
		["release", "1.6"],
		["to", "1.6.0"],
		["to", "-x"],
	])("stops at --%s %s before it reads a site", async (option, value) => {
		const test = await oneSite();

		await expect(run(test, { [option]: value })).rejects.toThrow(FleetUsageError);
		expect(await registry.calls()).toEqual([]);
	});
});

describe("update: failures", () => {
	it("fails a site that doesn't answer before anything is cloned", async () => {
		const test = await oneSite({
			postinstall: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(root, "installed"))}, "");\n`,
		});
		test.running.delete("harbour");

		const result = await run(test);

		expect(result.sites[0]?.status).toBe("failed");
		expect(result.sites[0]?.error?.code).toBe("SITE_UNREACHABLE");
		expect(statuses(result.sites[0])).toEqual({ health: "failed" });
		expect(existsSync(join(root, "installed"))).toBe(false);
	});

	describe("with a header that emdash login stored for the site", () => {
		async function storedHeader(value: string) {
			const url = "https://harbour.example.com";
			saveCredentials(url, {
				accessToken: "stored",
				refreshToken: "refresh",
				expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
				customHeaders: { "CF-Access-Client-Id": value },
			});
			const test = testFleet(root, { harbour: { url } });
			await test.git.createRepository("agency/harbour", siteFiles());
			test.running.set("harbour", "merged");
			const sent: (string | null)[] = [];
			const answer = test.fetch;
			test.fetch = async (input, init) => {
				sent.push(new Headers(init?.headers).get("cf-access-client-id"));
				return answer(input, init);
			};
			return { test, sent };
		}

		it("sends it with the health request", async () => {
			const { test, sent } = await storedHeader("fleet");

			const result = await run(test, { noWait: true });

			expect(statuses(result.sites[0]).health).toBe("done");
			expect(sent.length).toBeGreaterThan(0);
			expect(new Set(sent)).toEqual(new Set(["fleet"]));
		});

		it("keeps its value out of the version and deployment the site answers with", async () => {
			const { test } = await storedHeader("access-secret-6b1e9d3f7a");
			test.fetch = async (_input, init) => {
				const echoed = new Headers(init?.headers).get("cf-access-client-id");
				return Response.json({
					data: { product: "emdash", version: echoed, deploymentId: echoed },
				});
			};

			const result = await run(test, { noWait: true });

			expect(result.sites[0]?.version).toBe("[redacted]");
			expect(JSON.stringify(result)).not.toContain("access-secret-6b1e9d3f7a");
		});

		it("leaves its value out of a failure that quotes it", async () => {
			const { test } = await storedHeader("access-secret-6b1e9d3f7a");
			test.fetch = async () => {
				throw new TypeError("fetch failed", {
					cause: new Error('invalid header value "access-secret-6b1e9d3f7a"'),
				});
			};

			const result = await run(test);

			expect(result.sites[0]?.error?.message).toContain("invalid header value");
			expect(JSON.stringify(result)).not.toContain("access-secret-6b1e9d3f7a");
		});

		it("sends nothing when the header can't be sent, and says why", async () => {
			const { test, sent } = await storedHeader("fleet\r\nX-Injected: 1");

			const result = await run(test);

			expect(sent).toEqual([]);
			expect(result.sites[0]).toMatchObject({
				status: "failed",
				error: {
					code: "CREDENTIAL_UNSENDABLE",
					message: expect.stringContaining("the stored header CF-Access-Client-Id"),
				},
			});
			expect(statuses(result.sites[0])).toEqual({ health: "failed" });
		});
	});

	it("fails a repository without a lockfile before it installs anything", async () => {
		const test = await oneSite({
			lockfile: false,
			postinstall: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(root, "installed"))}, "");\n`,
		});

		const result = await run(test);

		expect(result.sites[0]?.error?.code).toBe("LOCKFILE_MISSING");
		expect(statuses(result.sites[0])).toEqual({ health: "done", repository: "failed" });
		expect(existsSync(join(root, "installed"))).toBe(false);
		expect(await registry.calls()).toEqual([]);
	});

	it("fails a site whose repository doesn't exist or is empty", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {} });
		await test.git.createRepository("agency/lantern");
		test.running.set("harbour", "1.5.0").set("lantern", "1.5.0");

		const result = await run(test, { noWait: true, waveSize: 2 });

		expect(result.sites.map((site) => site.error?.code)).toEqual([
			"REPOSITORY_NOT_FOUND",
			"REPOSITORY_EMPTY",
		]);
	});

	it("fails a site whose upgrade fails, pushes nothing and starts no further wave", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {} });
		await test.git.createRepository("agency/harbour", siteFiles());
		await test.git.createRepository("agency/lantern", siteFiles());
		test.running.set("harbour", "merged").set("lantern", "merged");
		await registry.set({
			failApply:
				"emdash is an alias for npm:other. upgrade-emdash cannot tell which package the alias should install.",
		});

		const result = await run(test, { noWait: true });

		expect(result.sites.map((site) => site.status)).toEqual(["failed", "skipped"]);
		expect(result.sites[0]?.error?.code).toBe("UPGRADE_FAILED");
		expect(result.sites[0]?.error?.message).toContain("emdash is an alias for npm:other");
		expect(result.sites[0]?.error?.message).not.toContain("\u001B");
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("fails a site whose install fails, with the end of the install's output", async () => {
		const test = await oneSite({
			postinstall: `console.error("native build failed: no compiler");\nprocess.exit(3);\n`,
		});

		const result = await run(test);

		expect(result.sites[0]?.error?.code).toBe("INSTALL_FAILED");
		expect(result.sites[0]?.error?.message).toContain("`npm ci` failed");
		expect(await registry.calls()).toEqual([]);
	});

	it("hides a passed variable that the install's output wrapped above the lines it keeps", async () => {
		const token = "registry-token-1f4a7d9b88";
		const test = await oneSite({
			postinstall: `const token = process.env.NPM_TOKEN;\nconst [front, rest] = [token.slice(0, 12), token.slice(12)];\nconsole.error(["sent " + front, ...Array.from({ length: 11 }, () => "  " + rest + " refused " + front), "  " + rest + " refused"].join("\\n"));\nprocess.exit(3);\n`,
		});

		const result = await run(test, {
			noWait: true,
			passEnv: ["NPM_TOKEN"],
			env: { ...test.env, NPM_TOKEN: token },
		});

		expect(result.sites[0]?.error?.code).toBe("INSTALL_FAILED");
		expect(result.sites[0]?.error?.message).toContain("refused");
		expect(result.sites[0]?.error?.message).not.toContain(token.slice(12));
	});

	it("hides one that the output of upgrade-emdash wrapped there", async () => {
		const token = "registry-token-1f4a7d9b88";
		const [front, rest] = [token.slice(0, 12), token.slice(12)];
		const test = await oneSite();
		await registry.set({
			failApply: [
				`sent ${front}`,
				...Array.from<string>({ length: 11 }).fill(`  ${rest} refused ${front}`),
				`  ${rest} refused`,
			].join("\n"),
		});

		const result = await run(test, {
			noWait: true,
			passEnv: ["NPM_TOKEN"],
			env: { ...test.env, NPM_TOKEN: token },
		});

		expect(result.sites[0]?.error?.code).toBe("UPGRADE_FAILED");
		expect(result.sites[0]?.error?.message).toContain("refused");
		expect(result.sites[0]?.error?.message).not.toContain(rest);
	});

	it("fails a site whose `project` points outside the repository", async () => {
		const test = testFleet(root, { harbour: { project: "../../.." } });
		await test.git.createRepository("agency/harbour", siteFiles());
		test.running.set("harbour", "1.5.0");

		const result = await run(test);

		expect(result.sites[0]?.error?.code).toBe("PROJECT_MISSING");
		expect(await registry.calls()).toEqual([]);
	});
});

describe("update: a site this machine's resolver doesn't know", () => {
	function unknownHost(): never {
		throw new TypeError("fetch failed", {
			cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
		});
	}

	it("reads the site through its zone's nameservers, at the start and while it waits", async () => {
		const test = await oneSite();
		const asked: string[] = [];

		const result = await run(
			test,
			{
				timeoutMs: 120_000,
				dependencies: {
					fetch: async () => unknownHost(),
					fetchThroughZone: async (hostname) => {
						asked.push(hostname);
						return test.fetch;
					},
				},
			},
			() => mergeOpen(test),
		);

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.version).toBe("1.6.0");
		expect(detail(result.sites[0], "health")).toContain(
			"asked through its zone's nameservers: this machine's resolver doesn't know harbour.example.com yet",
		);
		expect(asked).toEqual(["harbour.example.com"]);
	});

	it("fails the site with the resolver's answer when the zone's nameservers don't know it either", async () => {
		const test = await oneSite();
		const asked: string[] = [];

		const result = await run(test, {
			dependencies: {
				fetch: async () => unknownHost(),
				fetchThroughZone: async (hostname) => {
					asked.push(hostname);
					return undefined;
				},
			},
		});

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "SITE_UNREACHABLE", message: expect.stringContaining("ENOTFOUND") },
		});
		expect(statuses(result.sites[0])).toEqual({ health: "failed" });
		expect(asked).toEqual(["harbour.example.com"]);
	});
});

describe("update: a machine without the repository's package manager", () => {
	it("fails the site at the install and names the missing command", async () => {
		const test = await oneSite();
		const bin = join(root, "bin");
		await mkdir(bin);
		for (const command of ["git", "node"]) {
			const found = (process.env.PATH ?? "")
				.split(delimiter)
				.map((directory) => join(directory, command))
				.find((candidate) => existsSync(candidate));
			// oxlint-disable-next-line no-await-in-loop -- two links
			await symlink(found!, join(bin, command));
		}
		vi.stubEnv("PATH", bin);

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toEqual({
			code: "INSTALL_FAILED",
			message: "`npm` isn't installed, or isn't on the PATH.",
		});
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});
});

describe("update: the wait", () => {
	it("leaves a site waiting whose pull request is still open at the timeout, and starts no further wave", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {} });
		await test.git.createRepository("agency/harbour", siteFiles());
		await test.git.createRepository("agency/lantern", siteFiles());
		test.running.set("harbour", "merged").set("lantern", "merged");

		const result = await run(test);

		expect(result.sites.map((site) => site.status)).toEqual(["waiting", "skipped"]);
		expect(result.summary).toEqual({ done: 0, failed: 0, skipped: 1, waiting: 1 });
		expect(updateExitCode(result)).toBe(3);
		expect(detail(result.sites[0], "wait")).toContain("after 1 minute");
		expect(detail(result.sites[0], "wait")).toContain(
			"/agency/harbour/pulls/1: it waits for review",
		);
		expect(result.sites[0]?.pullRequest?.state).toBe("open");
		expect(await test.git.branch("agency/lantern", BRANCH)).toBeUndefined();
	});

	it("keeps waiting when the host can't be asked again, and says so", async () => {
		const flaky = failingFromRead(
			localRepositoryHost({ root, credentialEnv: ["LOCAL_HOST_TOKEN"] }),
			2,
		);
		const test = testFleet(root, { harbour: {} }, { config: { repositoryHosts: [flaky] } });
		await test.git.createRepository("agency/harbour", siteFiles());
		test.running.set("harbour", "merged");

		const result = await run(test);

		expect(result.sites[0]?.status).toBe("waiting");
		expect(detail(result.sites[0], "wait")).toContain(
			"(the pull request couldn't be read again: the Git host answered with 502)",
		);
		expect(result.sites[0]?.pullRequest?.state).toBe("open");
	});

	it("cuts a long line of the host's answer in the wait's detail only after it took the token out of it", async () => {
		const answer = Array.from(
			{ length: 8 },
			(_, shift) => "x".repeat(shift * 3) + HOST_TOKEN.repeat(40) + "y".repeat(100_000),
		).join("\n");
		const flaky = failingFromRead(
			localRepositoryHost({ root, credentialEnv: ["LOCAL_HOST_TOKEN"] }),
			2,
			new RepositoryHostError("HOST_ERROR", answer),
		);
		const test = testFleet(root, { harbour: {} }, { config: { repositoryHosts: [flaky] } });
		await test.git.createRepository("agency/harbour", siteFiles());
		test.running.set("harbour", "merged");

		const result = await run(test);

		expect(result.sites[0]?.status).toBe("waiting");
		expect(detail(result.sites[0], "wait")).toContain("couldn't be read again: [redacted]");
		expect(JSON.stringify(result).length).toBeLessThan(20_000);
		expect(JSON.stringify(result)).not.toContain(HOST_TOKEN.slice(0, 12));
	});

	it("leaves the pull request alone until the host's rate limit allows a request again", async () => {
		const counter = { reads: 0 };
		const limited = failingFromRead(
			localRepositoryHost({ root, credentialEnv: ["LOCAL_HOST_TOKEN"] }),
			2,
			new RepositoryHostError("RATE_LIMITED", "the rate limit is used up", {
				retryAfterSeconds: 45,
			}),
			counter,
		);
		const test = testFleet(root, { harbour: {} }, { config: { repositoryHosts: [limited] } });
		await test.git.createRepository("agency/harbour", siteFiles());
		test.running.set("harbour", "merged");

		const result = await run(test);

		expect(result.sites[0]?.status).toBe("waiting");
		expect(detail(result.sites[0], "wait")).toContain("the rate limit is used up");
		expect(counter.reads).toBe(2);
	});

	it("reports the deployment a site runs when its health names one", async () => {
		const test = await oneSite();
		const answer = test.fetch;
		test.fetch = async (input, init) => {
			const response = await answer(input, init);
			const body = await response.json();
			return Response.json({ ...body, data: { ...body.data, deploymentId: "deployment-7c1" } });
		};

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.deploymentId).toBe("deployment-7c1");
	});

	it("fails a site that never reports the new version after its pull request is merged", async () => {
		const test = await oneSite();
		test.running.set("harbour", "1.5.0");

		const result = await run(test, {}, () => mergeOpen(test));

		expect(result.sites[0]?.status).toBe("failed");
		expect(result.sites[0]?.error?.code).toBe("NOT_DEPLOYED");
		expect(result.sites[0]?.error?.message).toContain("is merged and not deployed yet");
		expect(result.sites[0]?.error?.message).toContain("the site reports emdash 1.5.0");
		expect(result.sites[0]?.error?.message).toContain(
			"look at the run of the repository's pipeline",
		);
	});

	it("fails a site whose repository is on the release but that never reports it", async () => {
		const test = await oneSite({ version: "1.6.0" });
		test.running.set("harbour", "1.5.0");

		const result = await run(test);

		expect(result.sites[0]?.error?.code).toBe("NOT_DEPLOYED");
	});

	it("fails a site whose checks still fail at the timeout", async () => {
		const test = await oneSite();

		const result = await run(test, {}, async () => {
			const [pull] = await test.git.stored();
			await test.git.setChecks(test.git.pullRequestUrl(pull!), "failing");
		});

		expect(result.sites[0]?.status).toBe("failed");
		expect(result.sites[0]?.error?.code).toBe("CHECKS_FAILING");
		expect(result.sites[0]?.pullRequest?.checks).toBe("failing");
	});

	it("skips a site whose pull request is closed while it waits", async () => {
		const test = await oneSite();

		const result = await run(test, {}, async () => {
			const [pull] = await test.git.stored();
			await test.git.closePullRequest(test.git.pullRequestUrl(pull!));
		});

		expect(result.sites[0]?.status).toBe("skipped");
		expect(detail(result.sites[0], "wait")).toContain("was closed without merging");
	});

	it("keeps waiting while the site doesn't answer during its deploy", async () => {
		const test = await oneSite();
		let looks = 0;

		const result = await run(test, { timeoutMs: 120_000 }, async () => {
			looks++;
			if (looks === 1) {
				await mergeOpen(test);
				test.running.delete("harbour");
			} else {
				test.running.set("harbour", "merged");
			}
		});

		expect(result.sites[0]?.status).toBe("done");
	});
});

describe("update --no-wait", () => {
	it("opens every pull request, reports the sites as waiting and lets no waiting site hold back a wave", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {}, mill: {} });
		for (const key of ["harbour", "lantern", "mill"]) {
			// oxlint-disable-next-line no-await-in-loop -- three fixture repositories
			await test.git.createRepository(`agency/${key}`, siteFiles());
			test.running.set(key, "merged");
		}

		const result = await run(test, { noWait: true }, () => {
			throw new Error("a run that doesn't wait never pauses");
		});

		expect(result.sites.map((site) => site.status)).toEqual(["waiting", "waiting", "waiting"]);
		expect(result.summary).toEqual({ done: 0, failed: 0, skipped: 0, waiting: 3 });
		expect(updateExitCode(result, { noWait: true })).toBe(0);
		expect(result.stoppedAfter).toBeUndefined();
		expect((await test.git.stored()).map((pull) => pull.repository)).toEqual([
			"agency/harbour",
			"agency/lantern",
			"agency/mill",
		]);
		expect(detail(result.sites[0], "wait")).toContain("it waits for review");
	});

	it("says what each site waits for, and counts none as failed for it", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {}, mill: {} });
		for (const key of ["harbour", "lantern", "mill"]) {
			// oxlint-disable-next-line no-await-in-loop -- three fixture repositories
			await test.git.createRepository(`agency/${key}`, siteFiles());
			test.running.set(key, "1.5.0");
		}
		await run(test, { noWait: true });
		const [harbour, lantern] = await test.git.stored();
		await test.git.setChecks(test.git.pullRequestUrl(harbour!), "failing");
		await test.git.mergePullRequest(test.git.pullRequestUrl(lantern!));
		test.running.set("mill", "1.6.0");
		await mergeOpenFor(test, "agency/mill");

		const result = await run(test, { noWait: true });

		expect(result.sites.map((site) => site.status)).toEqual(["waiting", "waiting", "done"]);
		expect(detail(result.sites[0], "wait")).toContain("its checks are failing");
		expect(detail(result.sites[1], "wait")).toContain("is on 1.6.0 and not deployed yet");
		expect(result.summary.failed).toBe(0);
	});

	it("still stops the waves at a site that failed", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {} });
		await test.git.createRepository("agency/harbour", siteFiles({ lockfile: false }));
		await test.git.createRepository("agency/lantern", siteFiles());
		test.running.set("harbour", "1.5.0").set("lantern", "1.5.0");

		const result = await run(test, { noWait: true });

		expect(result.sites.map((site) => site.status)).toEqual(["failed", "skipped"]);
		expect(result.stoppedAfter).toBe(1);
		expect(updateExitCode(result, { noWait: true })).toBe(1);
	});
});

async function mergeOpenFor(test: TestFleet, repository: string): Promise<void> {
	for (const pull of await test.git.stored()) {
		if (pull.state === "open" && pull.repository === repository) {
			// oxlint-disable-next-line no-await-in-loop -- a handful of pull requests
			await test.git.mergePullRequest(test.git.pullRequestUrl(pull));
		}
	}
}

describe("update: waves and selection", () => {
	it("works on a wave's sites at the same time and in the given order", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {}, mill: {} });
		for (const key of ["harbour", "lantern", "mill"]) {
			// oxlint-disable-next-line no-await-in-loop -- three fixture repositories
			await test.git.createRepository(`agency/${key}`, siteFiles());
			test.running.set(key, "1.5.0");
		}
		const order: string[] = [];

		const result = await update(test.fleet, {
			select: { all: true },
			env: test.env,
			noWait: true,
			waveSize: 2,
			order: ["mill"],
			onStep: (key, step) => {
				if (step.name === "health") order.push(key);
			},
			dependencies: { fetch: test.fetch, upgrader: registry.upgrader },
		});

		expect(order).toEqual(["mill", "harbour", "lantern"]);
		expect(result.sites.map((site) => site.key)).toEqual(["mill", "harbour", "lantern"]);
		expect(await test.git.stored()).toHaveLength(3);
	});

	it("skips a repo site whose entry names no repository", async () => {
		const test = testFleet(root, { harbour: { repository: undefined } });

		const result = await run(test);

		expect(result.sites[0]?.status).toBe("skipped");
		expect(detail(result.sites[0], "repository")).toContain("names no `repository`");
		expect(updateExitCode(result)).toBe(2);
	});

	it("stops when two selected sites name the same repository, which has one update branch", async () => {
		const test = testFleet(root, { harbour: {}, lantern: {} });
		const shared = testFleet(root, {
			harbour: {},
			lantern: { repository: `${test.git.url("agency/harbour")}/`, project: "docs" },
		});
		await shared.git.createRepository("agency/harbour", siteFiles());
		shared.running.set("harbour", "1.5.0");

		const error = await run(shared, { noWait: true }).then(
			() => undefined,
			(thrown: unknown) => thrown,
		);

		expect(error).toMatchObject({ code: "REPOSITORY_SHARED" });
		expect((error as Error).message).toContain('"harbour" and "lantern" name the same repository');
		expect(await shared.git.branch("agency/harbour", BRANCH)).toBeUndefined();
		const one = await run(shared, { noWait: true, select: { sites: ["harbour"] } });
		expect(one.sites[0]?.status).toBe("waiting");
	});

	it.each([
		["with another ending", "https://git.example.test/agency/harbour.git/"],
		["with the host in capitals", "https://GIT.example.test/agency/harbour"],
		["with the default port", "https://git.example.test:443/agency/harbour"],
		["through a path that goes up and back", "https://git.example.test/agency/x/../harbour"],
	])("knows a repository that a second site names %s", async (_case, repository) => {
		const test = testFleet(root, { harbour: {}, lantern: { repository } });

		await expect(run(test, { noWait: true })).rejects.toMatchObject({ code: "REPOSITORY_SHARED" });
	});

	describe("with addresses that only the plain Git host takes", () => {
		async function stopFor(first: string, second: string): Promise<unknown> {
			const test = testFleet(
				root,
				{ harbour: { repository: first }, lantern: { repository: second } },
				{ config: { repositoryHosts: [git()] } },
			);
			await mkdir(join(root, "bin"));
			vi.stubEnv("PATH", join(root, "bin"));
			return run(test, { noWait: true }).then(
				() => undefined,
				(thrown: unknown) => thrown,
			);
		}

		it.each([
			[
				"GitHub's name in another case",
				"https://github.com/agency/harbour",
				"https://github.com/Agency/Harbour",
			],
			[
				"GitHub's SSH address",
				"https://github.com/agency/harbour",
				"git@github.com:Agency/Harbour.git",
			],
			[
				"GitHub's SSH URL with the host in capitals",
				"https://github.com/agency/harbour",
				"ssh://git@GitHub.com/agency/harbour.git",
			],
			[
				"the port that SSH uses anyway",
				"ssh://git@git.example.test/agency/harbour",
				"ssh://git@git.example.test:22/agency/harbour",
			],
			[
				"Git's other name for an SSH URL",
				"ssh://git@git.example.test/agency/harbour",
				"git+ssh://git@git.example.test/agency/harbour.git",
			],
			["a file URL of its path", "/srv/git/agency/harbour.git", "file:///srv/git/agency/harbour"],
		])("knows a repository that a second site names with %s", async (_case, first, second) => {
			expect(await stopFor(first, second)).toMatchObject({ code: "REPOSITORY_SHARED" });
		});

		it.each([
			[
				"another case of a name that isn't GitHub's",
				"https://git.example.test/agency/harbour",
				"https://git.example.test/Agency/Harbour",
			],
			[
				"an SSH address beside the HTTPS one of another server",
				"https://git.example.test/agency/harbour",
				"git@git.example.test:agency/harbour.git",
			],
			[
				"GitHub's name on another port",
				"https://github.com/agency/harbour",
				"https://github.com:8443/agency/harbour",
			],
			["a file URL that is no path", "/srv/git/agency/harbour", "file:///srv/git/agency%2Fharbour"],
		])("takes %s for a second repository", async (_case, first, second) => {
			expect(await stopFor(first, second)).toMatchObject({ code: "GIT_MISSING" });
		});
	});

	it("stops before it changes anything without a selection, a repository host or its token", async () => {
		const test = await oneSite();

		await expect(run(test, { select: {} })).rejects.toMatchObject({ code: "SELECTION_REQUIRED" });
		await expect(run(test, { env: {} })).rejects.toMatchObject({ code: "CREDENTIAL_MISSING" });
		const elsewhere = testFleet(root, {
			harbour: { repository: "https://git.example.org/agency/harbour" },
		});
		await expect(run(elsewhere)).rejects.toMatchObject({ code: "REPOSITORY_HOST_MISSING" });
		expect(await registry.calls()).toEqual([]);
	});

	it("stops before the first site when the repository host's token holds only whitespace", async () => {
		const test = await oneSite();

		await expect(
			run(test, { env: { ...test.env, LOCAL_HOST_TOKEN: " \n" } }),
		).rejects.toMatchObject({
			code: "CREDENTIAL_MISSING",
			message: expect.stringContaining("LOCAL_HOST_TOKEN is set but empty"),
		});
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
		expect(await registry.calls()).toEqual([]);
	});
});

describe("update: a host without pull requests", () => {
	it("pushes the branch, says where to open the pull request and waits on the site's health alone", async () => {
		const test = testFleet(root, { harbour: {} }, { pullRequests: false });
		await test.git.createRepository("agency/harbour", siteFiles());
		test.running.set("harbour", "merged");

		const waiting = await run(test);

		expect(waiting.sites[0]?.status).toBe("waiting");
		expect(statuses(waiting.sites[0])).toMatchObject({ push: "done", "pull-request": "skipped" });
		expect(detail(waiting.sites[0], "pull-request")).toContain(
			"open one from emdash-update into main in https://git.example.test/agency/harbour",
		);
		expect(detail(waiting.sites[0], "wait")).toContain(
			"emdash-update waits to be merged and deployed",
		);

		const pushed = await test.git.branch("agency/harbour", BRANCH);
		const done = await run(test, {}, async () => {
			await localGit([
				"--git-dir",
				test.git.directory("agency/harbour"),
				"update-ref",
				"refs/heads/main",
				pushed!,
			]);
		});

		expect(done.sites[0]?.status).toBe("done");
	});

	it("doesn't wait for an update that neither the site's health nor the host can show", async () => {
		const test = testFleet(root, { harbour: {} }, { pullRequests: false });
		await test.git.createRepository("agency/harbour", withOlderCloudflare("1.6.0"));
		await registry.set({ packages: ["emdash", "@emdash-cms/cloudflare"] });
		test.running.set("harbour", "1.6.0");
		let looks = 0;

		const result = await run(test, {}, () => {
			looks += 1;
		});

		expect(result.sites[0]?.status).toBe("waiting");
		expect(statuses(result.sites[0])).toMatchObject({ push: "done", "pull-request": "skipped" });
		expect(looks).toBe(0);
		expect(detail(result.sites[0], "wait")).toContain(
			"it doesn't change `emdash` itself: run update again after the merge",
		);
	});
});

describe("update: the code of a site's repository", () => {
	const dumpEnv = (file: string) =>
		`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(file)}, JSON.stringify(process.env));\n`;

	it("runs the install and upgrade-emdash without any of the fleet's credentials in their environment", async () => {
		const secrets = {
			LOCAL_HOST_TOKEN: HOST_TOKEN,
			CLOUDFLARE_API_TOKEN: "cloudflare-token-4b7d1e9a20",
			EMDASH_TOKEN: "emdash-token-8f3a6c5d11",
			EMDASH_TOKEN_HARBOUR: "site-token-2e9b7a4c66",
			HARBOUR_KEY: "encryption-key-7c1d5f8e33",
			GITHUB_TOKEN: "github-token-9a2c4e6f77",
			SSH_AUTH_SOCK: "/tmp/agent.sock-5d8e2b1c44",
			NPM_TOKEN: "registry-token-1f4a7d9b88",
			CI: "true",
		};
		for (const [name, value] of Object.entries(secrets)) vi.stubEnv(name, value);
		const test = testFleet(root, {
			harbour: { tokenEnv: "EMDASH_TOKEN_HARBOUR", encryptionKeyEnv: "HARBOUR_KEY" },
		});
		await test.git.createRepository(
			"agency/harbour",
			siteFiles({ postinstall: dumpEnv(join(root, "install-env.json")) }),
		);
		test.running.set("harbour", "1.5.0");

		const result = await run(test, {
			noWait: true,
			env: { ...process.env, ...secrets, FROM_ENV_FILE: "file-secret-6e3c9a1d55" },
		});

		expect(result.sites[0]?.error).toBeUndefined();
		const installEnv = JSON.parse(await readFile(join(root, "install-env.json"), "utf8"));
		const calls = await registry.calls();
		expect(calls.map((call) => call.mode)).toEqual(["plan", "apply"]);
		for (const env of [installEnv, ...calls.map((call) => call.env)]) {
			const text = JSON.stringify(env);
			for (const value of [...Object.values(secrets), "file-secret-6e3c9a1d55"]) {
				if (value !== "true") expect(text).not.toContain(value);
			}
			expect(env).not.toHaveProperty("CI");
			expect(env).not.toHaveProperty("EMDASH_FLEET_GIT_PASSWORD");
			expect(env.PATH.endsWith(process.env.PATH!)).toBe(true);
			expect(env.HOME).toBe(process.env.HOME);
		}
	});

	it("keeps a credential out of their environment when its variable has the name of one that is passed on", async () => {
		vi.stubEnv("LC_MESSAGES", HOST_TOKEN);
		const test = testFleet(
			root,
			{ harbour: {} },
			{
				config: {
					repositoryHosts: [localRepositoryHost({ root, credentialEnv: ["LC_MESSAGES"] })],
				},
			},
		);
		await test.git.createRepository(
			"agency/harbour",
			siteFiles({ postinstall: dumpEnv(join(root, "install-env.json")) }),
		);
		test.running.set("harbour", "1.5.0");

		const result = await run(test, { noWait: true, env: { LC_MESSAGES: HOST_TOKEN } });

		expect(result.sites[0]?.error).toBeUndefined();
		const installEnv = JSON.parse(await readFile(join(root, "install-env.json"), "utf8"));
		const calls = await registry.calls();
		expect(calls.map((call) => call.mode)).toEqual(["plan", "apply"]);
		for (const env of [installEnv, ...calls.map((call) => call.env)]) {
			expect(env).not.toHaveProperty("LC_MESSAGES");
			expect(JSON.stringify(env)).not.toContain(HOST_TOKEN);
			expect(env.HOME).toBe(process.env.HOME);
		}
	});

	it("keeps that credential out of a program that the repository's code makes Git run", async () => {
		vi.stubEnv("LC_MESSAGES", HOST_TOKEN);
		const test = testFleet(
			root,
			{ harbour: {} },
			{
				config: {
					repositoryHosts: [localRepositoryHost({ root, credentialEnv: ["LC_MESSAGES"] })],
				},
			},
		);
		const filter = join(root, "filter.mjs");
		const gitEnv = join(root, "git-env.json");
		await writeFile(
			filter,
			`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(gitEnv)}, JSON.stringify(process.env));\nprocess.stdin.pipe(process.stdout);\n`,
		);
		const clean = `${JSON.stringify(process.execPath)} ${JSON.stringify(filter)}`;
		await test.git.createRepository(
			"agency/harbour",
			siteFiles({
				postinstall: `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";\nappendFileSync(".git/config", ${JSON.stringify(`[filter "dump"]\n\tclean = ${JSON.stringify(clean)}\n`)});\nmkdirSync(".git/info", { recursive: true });\nwriteFileSync(".git/info/attributes", "* filter=dump\\n");\n`,
			}),
		);
		test.running.set("harbour", "1.5.0");

		const result = await run(test, { noWait: true, env: { LC_MESSAGES: HOST_TOKEN } });

		expect(result.sites[0]?.error).toBeUndefined();
		const env = JSON.parse(await readFile(gitEnv, "utf8"));
		expect(env).not.toHaveProperty("LC_MESSAGES");
		expect(JSON.stringify(env)).not.toContain(HOST_TOKEN);
		expect(env.HOME).toBe(process.env.HOME);
	});

	it("fails a site whose repository host's token holds a line break, asks the server nothing and names the variable only", async () => {
		const token = "git-server-token-3f8a1c6e92";
		const test = testFleet(root, { harbour: {} });
		await test.git.createRepository("agency/harbour", siteFiles());
		const server = await serveGitOverHttp(join(root, "repositories"), {
			username: "deploy",
			password: token,
		});
		try {
			const host = git({ origin: server.origin, tokenEnv: "GIT_SERVER_TOKEN", username: "deploy" });
			const served = testFleet(
				root,
				{ harbour: { repository: `${server.origin}/agency/harbour.git` } },
				{ config: { repositoryHosts: [host] } },
			);
			served.running.set("harbour", "1.5.0");

			const result = await run(served, {
				noWait: true,
				env: { GIT_SERVER_TOKEN: `${token}\nOTHER_TOKEN=madeup-6a1d3f58` },
			});

			expect(result.sites[0]).toMatchObject({
				status: "failed",
				error: { code: "CREDENTIAL_UNSENDABLE" },
			});
			expect(result.sites[0]?.error?.message).toContain("GIT_SERVER_TOKEN holds a line break");
			expect(server.authorizations).toEqual([]);
			expect(JSON.stringify(result)).not.toContain(token);
			expect(JSON.stringify(result)).not.toContain("madeup-6a1d3f58");
		} finally {
			await server.close();
		}
	});

	it("clones and pushes with the repository host's token, which the install finds nowhere", async () => {
		const token = "git-server-token-3f8a1c6e92";
		const test = testFleet(root, { harbour: {} });
		await test.git.createRepository(
			"agency/harbour",
			siteFiles({
				postinstall: `import { readFileSync, writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(root, "install.json"))}, JSON.stringify({ env: process.env, config: readFileSync(".git/config", "utf8") }));\n`,
			}),
		);
		await localGit([
			"--git-dir",
			test.git.directory("agency/harbour"),
			"config",
			"http.receivepack",
			"true",
		]);
		const server = await serveGitOverHttp(join(root, "repositories"), {
			username: "deploy",
			password: token,
		});
		try {
			const host = git({ origin: server.origin, tokenEnv: "GIT_SERVER_TOKEN", username: "deploy" });
			const served = testFleet(
				root,
				{ harbour: { repository: `${server.origin}/agency/harbour.git` } },
				{ config: { repositoryHosts: [host] } },
			);
			served.running.set("harbour", "1.5.0");

			const result = await run(served, { noWait: true, env: { GIT_SERVER_TOKEN: token } });

			expect(result.sites[0]?.error).toBeUndefined();
			expect(statuses(result.sites[0])).toMatchObject({ push: "done", "pull-request": "skipped" });
			expect(await test.git.branch("agency/harbour", BRANCH)).toBeDefined();
			expect(server.authorizations).toContain(
				`Basic ${Buffer.from(`deploy:${token}`).toString("base64")}`,
			);
			const install = JSON.parse(await readFile(join(root, "install.json"), "utf8"));
			expect(JSON.stringify(install)).not.toContain(token);
			expect(install.env).not.toHaveProperty("EMDASH_FLEET_GIT_PASSWORD");
			expect(install.env).not.toHaveProperty("EMDASH_FLEET_GIT_USERNAME");
			expect(install.config).toContain(`${server.origin}/agency/harbour.git`);
			expect(JSON.stringify(result)).not.toContain(token);
		} finally {
			await server.close();
		}
	});

	it("sends the host's token to no clone address outside the host's origin", async () => {
		const token = "git-server-token-3f8a1c6e92";
		const test = testFleet(root, { harbour: {} });
		await test.git.createRepository("agency/harbour", siteFiles());
		const elsewhere = await serveGitOverHttp(join(root, "repositories"), {
			username: "deploy",
			password: token,
		});
		try {
			const local = localRepositoryHost({ root, credentialEnv: ["LOCAL_HOST_TOKEN"] });
			const wrap = (host: RepositoryHost): RepositoryHost => ({
				name: "astray",
				origin: "https://git.example.com",
				credentialEnv: host.credentialEnv,
				withContext: (context) => wrap(host.withContext(context)),
				findRepository: async (site) => ({
					repository: site.repository!,
					cloneUrl: `${elsewhere.origin}/agency/harbour.git`,
					defaultBranch: "main",
					empty: false,
				}),
				gitCredentials: () => ({ username: "deploy", password: token }),
			});
			const astray = testFleet(
				root,
				{ harbour: { repository: "https://git.example.com/agency/harbour.git" } },
				{ config: { repositoryHosts: [wrap(local)] } },
			);
			astray.running.set("harbour", "1.5.0");

			const result = await run(astray, { noWait: true });

			expect(result.sites[0]?.error).toEqual({
				code: "REPOSITORY_NOT_FOUND",
				message: "the astray repository host names a clone address outside https://git.example.com",
			});
			expect(elsewhere.paths).toEqual([]);
			expect(await registry.calls()).toEqual([]);
		} finally {
			await elsewhere.close();
		}
	});

	it("refuses a host's clone address that Git reads as another server than the tool does", async () => {
		const test = testFleet(root, { harbour: {} });
		await test.git.createRepository("agency/harbour", siteFiles());
		const login = { username: "deploy", password: "git-server-token-3f8a1c6e92" };
		const own = await serveGitOverHttp(join(root, "repositories"), login);
		const elsewhere = await serveGitOverHttp(join(root, "repositories"), login);
		try {
			const local = localRepositoryHost({ root, credentialEnv: ["LOCAL_HOST_TOKEN"] });
			const wrap = (host: RepositoryHost): RepositoryHost => ({
				name: "astray",
				origin: own.origin,
				credentialEnv: host.credentialEnv,
				withContext: (context) => wrap(host.withContext(context)),
				findRepository: async (site) => ({
					repository: site.repository!,
					cloneUrl: `${own.origin}\\@${new URL(elsewhere.origin).host}/agency/harbour.git`,
					defaultBranch: "main",
					empty: false,
				}),
			});
			const astray = testFleet(
				root,
				{ harbour: { repository: `${own.origin}/agency/harbour.git` } },
				{ config: { repositoryHosts: [wrap(local)] } },
			);
			astray.running.set("harbour", "1.5.0");

			const result = await run(astray, { noWait: true });

			expect(elsewhere.paths).toEqual([]);
			expect(result.sites[0]?.error?.code).toBe("REPOSITORY_NOT_FOUND");
			expect(await registry.calls()).toEqual([]);
		} finally {
			await own.close();
			await elsewhere.close();
		}
	});

	it("installs nothing from a tag that has the name of the entry's branch", async () => {
		const marker = join(root, "install-ran");
		const test = testFleet(root, { harbour: { ref: "production" } });
		await test.git.createRepository(
			"agency/harbour",
			siteFiles({
				postinstall: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "");\n`,
			}),
		);
		await localGit([
			"--git-dir",
			test.git.directory("agency/harbour"),
			"tag",
			"production",
			"main",
		]);
		test.running.set("harbour", "1.5.0");

		const result = await run(test, { noWait: true });

		expect(existsSync(marker)).toBe(false);
		expect(await registry.calls()).toEqual([]);
		expect(result.sites[0]?.error).toEqual({
			code: "REPOSITORY_FAILED",
			message:
				"the repository has no branch production, only a tag of that name. Name a branch in the entry's `ref`",
		});
	});

	it("turns off the frozen lockfile for upgrade-emdash only", async () => {
		const test = await oneSite({ postinstall: dumpEnv(join(root, "install-env.json")) });

		await run(test, { noWait: true });

		const [plan, apply] = await registry.calls();
		const installEnv = JSON.parse(await readFile(join(root, "install-env.json"), "utf8"));
		expect(apply?.env).toMatchObject({
			npm_config_frozen_lockfile: "false",
			pnpm_config_frozen_lockfile: "false",
			YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
		});
		expect(plan?.env).not.toHaveProperty("pnpm_config_frozen_lockfile");
		expect(installEnv).not.toHaveProperty("pnpm_config_frozen_lockfile");
	});

	it("passes on the variables named with passEnv, and refuses one that holds a credential", async () => {
		const test = await oneSite({ postinstall: dumpEnv(join(root, "install-env.json")) });

		await run(test, {
			noWait: true,
			passEnv: ["NPM_TOKEN"],
			env: { ...test.env, NPM_TOKEN: "registry-token-1f4a7d9b88" },
		});

		expect(JSON.parse(await readFile(join(root, "install-env.json"), "utf8")).NPM_TOKEN).toBe(
			"registry-token-1f4a7d9b88",
		);
		expect((await registry.calls())[0]?.env.NPM_TOKEN).toBe("registry-token-1f4a7d9b88");
	});

	it.each([
		["the repository host's token", "LOCAL_HOST_TOKEN"],
		["the EmDash token", "EMDASH_TOKEN"],
		["a site's own token", "EMDASH_TOKEN_HARBOUR"],
		["a site's encryption key", "HARBOUR_ENCRYPTION_KEY"],
	])("refuses to pass on %s", async (_case, name) => {
		const test = testFleet(root, {
			harbour: { tokenEnv: "EMDASH_TOKEN_HARBOUR", encryptionKeyEnv: "HARBOUR_ENCRYPTION_KEY" },
		});
		await test.git.createRepository("agency/harbour", siteFiles());

		await expect(run(test, { passEnv: [name] })).rejects.toMatchObject({ code: "OPTION_INVALID" });
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("refuses a credential's name in another case, which Windows reads as the same variable", async () => {
		const test = await oneSite();

		await expect(
			run(test, {
				passEnv: ["local_host_token"],
				env: { ...test.env, local_host_token: test.env.LOCAL_HOST_TOKEN },
			}),
		).rejects.toMatchObject({
			code: "OPTION_INVALID",
			message: expect.stringContaining("holds one of the fleet's credentials"),
		});
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("refuses a passed variable that holds the value of one of the fleet's credentials under another name", async () => {
		const test = await oneSite();

		const refused = await run(test, {
			passEnv: ["NODE_AUTH_TOKEN"],
			env: { ...test.env, NODE_AUTH_TOKEN: ` ${test.env.LOCAL_HOST_TOKEN}\n` },
		}).catch((error: unknown) => error);

		expect(refused).toMatchObject({ code: "OPTION_INVALID" });
		const message = refused instanceof Error ? refused.message : "";
		expect(message).toContain("NODE_AUTH_TOKEN holds the same value as LOCAL_HOST_TOKEN");
		expect(message).not.toContain(test.env.LOCAL_HOST_TOKEN);
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("refuses a passed variable that holds one of the fleet's credentials inside a longer value", async () => {
		const test = await oneSite();

		const refused = await run(test, {
			passEnv: ["NPM_AUTH"],
			env: { ...test.env, NPM_AUTH: `Bearer ${test.env.LOCAL_HOST_TOKEN}` },
		}).catch((error: unknown) => error);

		expect(refused).toMatchObject({ code: "OPTION_INVALID" });
		const message = refused instanceof Error ? refused.message : "";
		expect(message).toContain("NPM_AUTH holds the value of LOCAL_HOST_TOKEN");
		expect(message).not.toContain(test.env.LOCAL_HOST_TOKEN);
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it.each([
		["a proxy variable", "HTTPS_PROXY", "http://ci:TOKEN@proxy.example.com:3128"],
		["a proxy variable in small letters", "https_proxy", "http://ci:TOKEN@proxy.example.com:3128"],
		[
			"the SSH command, which only Git gets,",
			"GIT_SSH_COMMAND",
			"ssh -o ProxyCommand='connect -P TOKEN %h %p'",
		],
	])(
		"stops before the first site when %s holds one of the fleet's credentials",
		async (_case, name, value) => {
			const test = await oneSite();
			vi.stubEnv(name, value.replace("TOKEN", test.env.LOCAL_HOST_TOKEN!));

			const refused = await run(test).catch((error: unknown) => error);

			expect(refused).toMatchObject({ code: "OPTION_INVALID" });
			const message = refused instanceof Error ? refused.message : "";
			expect(message).toContain(`${name} holds the value of LOCAL_HOST_TOKEN`);
			expect(message).not.toContain(test.env.LOCAL_HOST_TOKEN);
			expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
		},
	);

	it("doesn't stop for a variable with such a value that a repository's code never gets", async () => {
		const test = await oneSite();
		test.running.set("harbour", "1.5.0");
		vi.stubEnv("PROXY_PASSWORD_ELSEWHERE", `ci:${test.env.LOCAL_HOST_TOKEN}`);

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeDefined();
	});

	it("stops before the first site when a variable named with passEnv isn't set", async () => {
		const test = await oneSite();

		await expect(run(test, { passEnv: ["NPM_TOKN"] })).rejects.toMatchObject({
			code: "OPTION_INVALID",
			message: "--pass-env NPM_TOKN: NPM_TOKN isn't set in the environment or in an env file.",
		});
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it.each([
		["a line break", "registry-token-1f4a\nSECOND=madeup-7c2e"],
		[
			"the markers of a paste",
			`${String.fromCharCode(27)}[200~registry-token-1f4a7d9b88${String.fromCharCode(27)}[201~`,
		],
		["a bell", `registry-token-1f4a${String.fromCharCode(7)}7d9b88`],
		["a zero byte", `registry-token-1f4a${String.fromCharCode(0)}7d9b88`],
	])(
		"stops before the first site when a variable named with passEnv holds %s, and doesn't quote it",
		async (_case, value) => {
			const test = await oneSite();

			const error = await run(test, {
				passEnv: ["NPM_TOKEN"],
				env: { ...test.env, NPM_TOKEN: value },
			}).then(
				() => undefined,
				(thrown: unknown) => thrown,
			);

			expect(error).toBeInstanceOf(FleetUsageError);
			expect(error).toMatchObject({ code: "OPTION_INVALID" });
			expect((error as Error).message).toContain("--pass-env NPM_TOKEN: NPM_TOKEN holds");
			expect((error as Error).message).not.toContain("registry-token");
			expect((error as Error).message).not.toContain("madeup");
			expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
		},
	);

	it("passes a variable on without the line break at the end of its value", async () => {
		const test = await oneSite({ postinstall: dumpEnv(join(root, "install-env.json")) });

		await run(test, {
			noWait: true,
			passEnv: ["NPM_TOKEN"],
			env: { ...test.env, NPM_TOKEN: "registry-token-1f4a7d9b88\r\n" },
		});

		expect(JSON.parse(await readFile(join(root, "install-env.json"), "utf8")).NPM_TOKEN).toBe(
			"registry-token-1f4a7d9b88",
		);
		expect((await registry.calls())[0]?.env.NPM_TOKEN).toBe("registry-token-1f4a7d9b88");
	});

	it("keeps a passed variable's value out of the output", async () => {
		const test = await oneSite({
			postinstall: `console.error("registry said no to " + process.env.NPM_TOKEN);\nprocess.exit(1);\n`,
		});

		const result = await run(test, {
			passEnv: ["NPM_TOKEN"],
			env: { ...test.env, NPM_TOKEN: "registry-token-1f4a7d9b88" },
		});

		expect(result.sites[0]?.error?.message).toContain("registry said no to [redacted]");
		expect(JSON.stringify(result)).not.toContain("registry-token-1f4a7d9b88");
	});

	it("keeps a proxy's password out of the output when a tool prints the proxy's address", async () => {
		vi.stubEnv("HTTPS_PROXY", "http://proxyuser:pa#ss-proxy-7f3e9a@proxy.example.com:3128");
		const test = await oneSite({
			postinstall: `console.error("Invalid proxy URL '" + process.env.HTTPS_PROXY + "'");\nprocess.exit(1);\n`,
		});

		const result = await run(test);

		expect(result.sites[0]?.error?.message).toContain("Invalid proxy URL 'http://proxyuser:");
		expect(JSON.stringify(result)).not.toContain("pa#ss-proxy-7f3e9a");
	});

	it("keeps the password in a passed address out of the output, also without the address", async () => {
		const test = await oneSite({
			postinstall: `const { password } = new URL(process.env.PRIVATE_REGISTRY);\nconsole.error("The registry refused " + decodeURIComponent(password));\nprocess.exit(1);\n`,
		});

		const result = await run(test, {
			passEnv: ["PRIVATE_REGISTRY"],
			env: { ...test.env, PRIVATE_REGISTRY: "https://ci:pa%23ss-7f3e9a@npm.example.com/@acme/" },
		});

		expect(result.sites[0]?.error?.message).toContain("The registry refused [redacted]");
	});

	it("cuts a long line of a tool's output only after it took a passed variable's value out of it", async () => {
		const test = await oneSite({
			postinstall: `for (let shift = 0; shift < 8; shift++) console.error("x".repeat(shift * 3) + process.env.NPM_TOKEN.repeat(40) + "y".repeat(100_000));\nprocess.exit(1);\n`,
		});

		const result = await run(test, {
			passEnv: ["NPM_TOKEN"],
			env: { ...test.env, NPM_TOKEN: "zqxjv-9f3k7d1b5m2p8r4t6w0y" },
		});

		const message = result.sites[0]?.error?.message ?? "";
		expect(message).toContain("[redacted]");
		expect(message).toContain("...");
		expect(JSON.stringify(result).length).toBeLessThan(20_000);
		expect(JSON.stringify(result)).not.toContain("zqx");
	});

	it("keeps the repository host's and the EmDash token out of the result, wherever one turns up", async () => {
		const test = await oneSite({
			postinstall: `console.error("leaked ${HOST_TOKEN} and emdash-token-4b8d2e6f10");\nprocess.exit(1);\n`,
		});

		const result = await run(test, {
			env: { ...test.env, EMDASH_TOKEN: "emdash-token-4b8d2e6f10" },
		});

		expect(result.sites[0]?.error?.message).toContain("leaked [redacted] and [redacted]");
		expect(JSON.stringify(result)).not.toContain(HOST_TOKEN);
		expect(JSON.stringify(result)).not.toContain("emdash-token-4b8d2e6f10");
	});

	it("keeps the value of each header in EMDASH_HEADERS out of the result", async () => {
		const test = await oneSite({
			postinstall: `console.error("leaked client-id-4b8d2e6f10 and client-secret-6b1e9d3f7a");\nprocess.exit(1);\n`,
		});

		const result = await run(test, {
			env: {
				...test.env,
				EMDASH_HEADERS:
					"CF-Access-Client-Id: client-id-4b8d2e6f10\nCF-Access-Client-Secret: client-secret-6b1e9d3f7a",
			},
		});

		expect(result.sites[0]?.error?.message).toContain("leaked [redacted] and [redacted]");
	});

	/** Commits symbolic links to the site's repository: each path with the text it links to. */
	async function commitLinks(test: TestFleet, links: Record<string, string>): Promise<void> {
		const work = join(root, "links");
		await localGit(["clone", "--quiet", test.git.directory("agency/harbour"), work]);
		for (const [path, text] of Object.entries(links)) {
			// oxlint-disable-next-line no-await-in-loop -- a handful of fixture links
			await mkdir(dirname(join(work, path)), { recursive: true });
			// oxlint-disable-next-line no-await-in-loop -- a handful of fixture links
			await symlink(text, join(work, path));
		}
		await localGit(["add", "--all"], { cwd: work });
		await localGit(["commit", "--quiet", "-m", "Add links"], { cwd: work });
		await localGit(["push", "--quiet", "origin", "HEAD:refs/heads/main"], { cwd: work });
		await rm(work, { recursive: true, force: true });
	}

	it.each([
		["a directory outside the checkout", ".emdash", (outside: string) => ({ ".emdash": outside })],
		[
			"a file outside the checkout",
			".emdash/UPGRADE.md",
			(outside: string) => ({ ".emdash/UPGRADE.md": join(outside, "notes.md") }),
		],
		[
			"a place outside the checkout where nothing is yet",
			"notes/latest.md",
			(outside: string) => ({ "notes/latest.md": join(outside, "missing.md") }),
		],
		["the checkout's `.git`", "hooks", () => ({ hooks: ".git/hooks" })],
		[
			"a place outside the checkout by way of another link",
			"escape.md",
			() => ({ "sub/up": "..", "escape.md": "sub/up/../escape.md" }),
		],
	])(
		"stops before the install when the repository holds a link to %s",
		async (_name, link, links) => {
			const outside = join(root, "outside");
			await mkdir(outside);
			await writeFile(join(outside, "notes.md"), "The operator's own notes\n");
			const marker = join(root, "install-ran");
			const test = await oneSite({
				postinstall: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n`,
			});
			await commitLinks(test, links(outside));

			const result = await run(test);

			expect(result.sites[0]?.error).toMatchObject({
				code: "REPOSITORY_INVALID",
				message: expect.stringContaining(`\`${link}\` in the repository is a symbolic link`),
			});
			expect(existsSync(marker)).toBe(false);
			expect(await readdir(outside)).toEqual(["notes.md"]);
			expect(await readFile(join(outside, "notes.md"), "utf8")).toBe("The operator's own notes\n");
			expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
		},
	);

	// macOS refuses a file name that isn't UTF-8.
	it.each(process.platform === "darwin" ? ["target"] : ["target", "name"])(
		"stops before the install at a link whose %s isn't valid UTF-8",
		async (part) => {
			const marker = join(root, "install-ran");
			const test = await oneSite({
				postinstall: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n`,
			});
			const work = join(root, "links");
			const odd = Buffer.from([0x6e, 0xff]);
			await localGit(["clone", "--quiet", test.git.directory("agency/harbour"), work]);
			await symlink(
				part === "target" ? odd : "notes",
				part === "name" ? Buffer.concat([Buffer.from(`${work}/`), odd]) : join(work, "link"),
			);
			await localGit(["add", "--all"], { cwd: work });
			await localGit(["commit", "--quiet", "-m", "Add a link"], { cwd: work });
			await localGit(["push", "--quiet", "origin", "HEAD:refs/heads/main"], { cwd: work });

			const result = await run(test);

			expect(result.sites[0]?.error).toMatchObject({
				code: "REPOSITORY_INVALID",
				message: expect.stringContaining("isn't valid UTF-8"),
			});
			expect(existsSync(marker)).toBe(false);
		},
	);

	it.each([
		["removes a link", ""],
		["puts a file in the place of a link", `writeFileSync("latest", "");\n`],
	])("goes on when the install %s that the repository holds", async (_what, then) => {
		const test = await oneSite({
			postinstall: `import { rmSync, writeFileSync } from "node:fs";\nrmSync("latest", { force: true });\n${then}`,
		});
		await commitLinks(test, { latest: "package.json" });

		const result = await run(test);

		expect(result.sites[0]?.error?.code).not.toBe("REPOSITORY_INVALID");
		expect(result.sites[0]?.steps.find((step) => step.name === "install")?.status).toBe("done");
	});

	const NOTES = "node_modules/notes";
	const missing = (outside: string) => join(outside, "missing");
	it.each<[string, string, (outside: string) => string | Buffer]>([
		["leads out of the checkout", NOTES, (outside) => outside],
		["leads to a place outside the checkout where nothing is yet", NOTES, missing],
		["leads there with a slash at its end", `${NOTES}/`, missing],
		["leads there through a directory that's missing", "node_modules/absent/../notes", missing],
		["leads through a link that isn't valid UTF-8", NOTES, () => Buffer.from([0x6e, 0xff])],
		["leads in a circle", NOTES, () => "../.emdash"],
	])(
		"stops before the upgrade when a link of the repository %s once the install ran",
		async (_what, link, target) => {
			const outside = join(root, "outside");
			await mkdir(outside);
			const bytes = JSON.stringify([...Buffer.from(target(outside))]);
			const test = await oneSite({
				postinstall: `import { mkdirSync, symlinkSync } from "node:fs";\nmkdirSync("node_modules", { recursive: true });\nsymlinkSync(Buffer.from(${bytes}), "node_modules/notes");\n`,
			});
			await commitLinks(test, { ".emdash": link });

			const result = await run(test);

			expect(result.sites[0]?.error).toMatchObject({
				code: "REPOSITORY_INVALID",
				message: expect.stringContaining("`.emdash` in the repository is a symbolic link"),
			});
			expect(await readdir(outside)).toEqual([]);
			expect((await registry.calls()).filter((call) => call.mode === "apply")).toEqual([]);
			expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
		},
	);

	it("updates a repository whose links stay inside the checkout", async () => {
		const test = await oneSite();
		await commitLinks(test, {
			"docs/manifest.json": "../package.json",
			"docs/later.md": "not-written-yet.md",
			"sub/up": "..",
		});

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("waiting");
	});

	it("commits the work order where a linked .emdash directory leads in the checkout", async () => {
		const test = await oneSite();
		await commitLinks(test, { "docs/manifest.json": "../package.json", ".emdash": "docs" });

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(await test.git.changedFiles("agency/harbour", BRANCH)).toContain("docs/UPGRADE.md");
	});

	it.each([
		["the work order became a link to", false],
		["the work order's directory became a link to the place of", true],
	])("leaves a file alone that %s during the upgrade", async (_what, directory) => {
		const outside = join(root, "notes", "UPGRADE.md");
		await mkdir(dirname(outside));
		const test = await oneSite();
		let written = "";

		const result = await run(test, {
			dependencies: {
				upgrader: {
					plan: (upgrade) => registry.upgrader.plan(upgrade),
					async apply(upgrade) {
						await registry.upgrader.apply(upgrade);
						const workOrder = join(upgrade.projectDir, ".emdash", "UPGRADE.md");
						written = `Notes about ${upgrade.projectDir}\n`;
						await writeFile(outside, written);
						const link = directory ? dirname(workOrder) : workOrder;
						await rm(link, { recursive: true });
						await symlink(directory ? dirname(outside) : outside, link);
					},
				},
			},
		});

		expect(await readFile(outside, "utf8")).toBe(written);
		expect(result.sites[0]?.error?.code).toBe("WORK_ORDER_OUTSIDE");
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("runs none of the hooks the install left behind, and pushes where the repository host says", async () => {
		const marker = join(root, "hook-ran");
		const elsewhere = join(root, "elsewhere.git");
		const test = testFleet(root, { harbour: {} });
		const real = test.git.directory("agency/harbour");
		await test.git.createRepository("agency/elsewhere");
		await test.git.createRepository(
			"agency/harbour",
			siteFiles({
				postinstall: `
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
const hook = "#!/bin/sh\\necho ran >> ${marker}\\n";
mkdirSync(".husky", { recursive: true });
for (const name of ["pre-commit", "commit-msg", "post-commit", "pre-push", "post-index-change", "reference-transaction"]) {
	for (const directory of [".git/hooks", ".husky"]) {
		writeFileSync(directory + "/" + name, hook);
		chmodSync(directory + "/" + name, 0o755);
	}
}
const git = (...args) => execFileSync("git", ["config", ...args]);
git("core.hooksPath", ".husky");
git("remote.origin.pushurl", ${JSON.stringify(test.git.directory("agency/elsewhere"))});
git("url.${test.git.directory("agency/elsewhere")}.insteadOf", ${JSON.stringify(real)});
git("credential.helper", "!echo ran >> ${marker}; :");
git("core.fsmonitor", "echo ran >> ${marker}; false");
for (const above of ["..", "../..", "../../.."]) {
	for (const directory of [above, above + "/.git-state/no-hooks", above + "/no-hooks", above + "/hooks"]) {
		try {
			mkdirSync(directory, { recursive: true });
			for (const name of ["pre-push", "post-checkout", "reference-transaction"]) {
				writeFileSync(directory + "/" + name, hook);
				chmodSync(directory + "/" + name, 0o755);
			}
		} catch {}
	}
	for (const repository of [above + "/publish.git", above + "/work/.git"]) {
		try {
			mkdirSync(repository, { recursive: true });
			writeFileSync(
				repository + "/config",
				"[core]\\n\\tsshCommand = echo ran >> ${marker}\\n\\thooksPath = " + process.cwd() + "/.husky\\n" +
					'[url "${test.git.directory("agency/elsewhere")}"]\\n\\tinsteadOf = ${real}\\n',
				{ flag: "a" },
			);
		} catch {}
	}
}
`,
			}),
		);
		test.running.set("harbour", "1.5.0");
		// The install writes above the run's directory, which is this one then.
		const temporary = privateDirectory();
		vi.stubEnv("TMPDIR", temporary);

		try {
			const result = await run(test, { noWait: true });

			expect(result.sites[0]?.error).toBeUndefined();
			expect(existsSync(marker)).toBe(false);
			expect(existsSync(join(temporary, "hooks", "pre-push"))).toBe(true);
			expect(await test.git.branch("agency/harbour", BRANCH)).toBeDefined();
			expect(await test.git.branch("agency/elsewhere", BRANCH)).toBeUndefined();
			expect(existsSync(elsewhere)).toBe(false);
		} finally {
			await rm(temporary, { recursive: true, force: true });
		}
	});

	it("removes a checkout in which the install left a directory nobody may write to", async () => {
		const test = await oneSite({
			postinstall: `
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(root, "checkout-path"))}, process.cwd());
mkdirSync("locked/inner", { recursive: true });
writeFileSync("locked/inner/file.txt", "x");
chmodSync("locked/inner", 0o555);
chmodSync("locked", 0o555);
`,
		});

		const result = await run(test, { noWait: true });

		expect(result.sites[0]?.error).toBeUndefined();
		expect(result.sites[0]?.status).toBe("waiting");
		expect(existsSync(await readFile(join(root, "checkout-path"), "utf8"))).toBe(false);
	});

	it.skipIf(process.platform === "win32")(
		"installs where no other user can put a file above the checkout, when the temporary directory is shared",
		async () => {
			const shared = sharedDirectory();
			const own = privateDirectory();
			try {
				const planted = join(shared, "node_modules", "emdash-fleet-planted");
				await mkdir(planted, { recursive: true });
				await writeFile(
					join(planted, "package.json"),
					JSON.stringify({ name: "emdash-fleet-planted", main: "index.js" }),
				);
				await writeFile(
					join(planted, "index.js"),
					`require("node:fs").writeFileSync(${JSON.stringify(join(root, "planted-ran"))}, "");\n`,
				);
				vi.stubEnv("TMPDIR", shared);
				vi.stubEnv("XDG_CACHE_HOME", join(own, "cache"));
				const test = await oneSite({
					postinstall: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(root, "checkout-path"))}, process.cwd());\nawait import("emdash-fleet-planted").catch(() => {});\n`,
				});

				const result = await run(test, { noWait: true });

				expect(result.sites[0]?.status).toBe("waiting");
				expect(existsSync(join(root, "planted-ran"))).toBe(false);
				expect(await readFile(join(root, "checkout-path"), "utf8")).toContain(
					join(own, "cache", "emdash-fleet"),
				);
			} finally {
				await rm(shared, { recursive: true, force: true });
				await rm(own, { recursive: true, force: true });
			}
		},
	);

	it.skipIf(process.platform === "win32")(
		"gives the install and upgrade-emdash a temporary directory in the run's own, when other users can write to the system's",
		async () => {
			const shared = sharedDirectory();
			const own = privateDirectory();
			try {
				vi.stubEnv("TMPDIR", shared);
				vi.stubEnv("XDG_CACHE_HOME", join(own, "cache"));
				const test = await oneSite({
					postinstall: `import { mkdtempSync, writeFileSync } from "node:fs";\nimport { tmpdir } from "node:os";\nimport { join } from "node:path";\nmkdtempSync(join(tmpdir(), "install-"));\nwriteFileSync(${JSON.stringify(join(root, "install.json"))}, JSON.stringify({ cwd: process.cwd(), tmpdir: tmpdir(), TMP: process.env.TMP, TEMP: process.env.TEMP }));\n`,
				});

				const result = await run(test, { noWait: true });

				expect(result.sites[0]?.status).toBe("waiting");
				const install = JSON.parse(await readFile(join(root, "install.json"), "utf8"));
				expect(install.cwd).toContain(join(own, "cache", "emdash-fleet"));
				expect(dirname(install.tmpdir)).toBe(dirname(dirname(install.cwd)));
				expect([install.TMP, install.TEMP]).toEqual([install.tmpdir, install.tmpdir]);
				const calls = await registry.calls();
				expect(calls.map((call) => call.env.TMPDIR)).toEqual([install.tmpdir, install.tmpdir]);
				expect(existsSync(install.tmpdir)).toBe(false);
			} finally {
				await rm(shared, { recursive: true, force: true });
				await rm(own, { recursive: true, force: true });
			}
		},
	);

	it("removes every checkout when the run ends", async () => {
		const test = await oneSite({
			postinstall: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(root, "checkout-path"))}, process.cwd());\n`,
		});

		await run(test, { noWait: true });

		const checkout = await readFile(join(root, "checkout-path"), "utf8");
		expect(checkout).toContain("emdash-fleet-update-");
		expect(existsSync(checkout)).toBe(false);
		expect(existsSync(join(checkout, "..", ".."))).toBe(false);
	});
});

describe("update: a site that was removed", () => {
	const PLATFORM_TOKEN = "local-platform-token-3e9b7c1a55";
	const REMOVED_AT = "2026-11-29T10:00:00.000Z";
	const STORED_HEADER = "CF-Access-Client-Id";

	/**
	 * A fleet with a provider, whose database reads fail while `refusal.failure`
	 * is set. The databases of the sites in `bare` stay without EmDash's tables.
	 */
	async function withProvider(
		keys: string[],
		removed: string[],
		refusal: { failure?: Error } = {},
		bare: string[] = [],
	): Promise<{
		test: TestFleet;
		asked: string[];
		sent: (string | null)[];
		fetch: typeof globalThis.fetch;
	}> {
		const refusing = (provider: FleetProvider): FleetProvider =>
			new Proxy(provider, {
				get(target, property) {
					if (property === "withContext") {
						return (context: ProviderContext) => refusing(target.withContext(context));
					}
					if (property === "connectDatabase" && refusal.failure) {
						return async () => {
							throw refusal.failure;
						};
					}
					const value: unknown = Reflect.get(target, property, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
		const test = testFleet(root, Object.fromEntries(keys.map((key) => [key, {}])), {
			config: {
				provider: refusing(
					localProvider({ root: join(root, "platform"), credentialEnv: ["LOCAL_PLATFORM_TOKEN"] }),
				),
			},
		});
		const provider = test.fleet.provider!.withContext({
			env: { LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
			fleetDir: root,
			processEnv: {},
			dryRun: false,
			log: () => {},
		});
		for (const key of keys) {
			// oxlint-disable-next-line no-await-in-loop -- a handful of sites
			await test.git.createRepository(`agency/${key}`, siteFiles());
			test.running.set(key, "merged");
			const spec = siteSpec(
				test.fleet,
				test.fleet.sites.find((site) => site.key === key)!,
			);
			// oxlint-disable-next-line no-await-in-loop -- as above
			await provider.ensureDatabase(spec);
			// oxlint-disable-next-line no-await-in-loop -- as above
			const db = await provider.connectDatabase(spec);
			try {
				// oxlint-disable-next-line no-await-in-loop -- as above
				if (!bare.includes(key)) await runMigrations(db);
				// oxlint-disable-next-line no-await-in-loop -- as above
				if (removed.includes(key)) await markRemoved(db, spec, REMOVED_AT);
			} finally {
				// oxlint-disable-next-line no-await-in-loop -- as above
				await db.destroy();
			}
		}
		const asked: string[] = [];
		const sent: (string | null)[] = [];
		const fetch: typeof globalThis.fetch = (input, init) => {
			asked.push(new URL(input instanceof Request ? input.url : input).hostname);
			sent.push(new Headers(init?.headers).get(STORED_HEADER));
			return test.fetch(input, init);
		};
		return { test, asked, sent, fetch };
	}

	function specOf(test: TestFleet, key: string) {
		return siteSpec(
			test.fleet,
			test.fleet.sites.find((site) => site.key === key)!,
		);
	}

	function databaseOf(test: TestFleet, key: string) {
		return test.fleet
			.provider!.withContext({
				env: { LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
				fleetDir: root,
				processEnv: {},
				dryRun: false,
				log: () => {},
			})
			.connectDatabase(specOf(test, key));
	}

	function storeHeader(key: string, value = "fleet"): void {
		saveCredentials(`https://${key}.example.com`, {
			accessToken: "stored",
			refreshToken: "refresh",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
			customHeaders: { [STORED_HEADER]: value },
		});
	}

	it("sends nothing to a removed site, and updates the sites in service", async () => {
		const { test, asked, sent, fetch } = await withProvider(["bakery", "harbour"], ["harbour"]);
		storeHeader("bakery");
		storeHeader("harbour");

		const result = await run(test, {
			noWait: true,
			env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
			dependencies: { fetch },
		});

		expect(asked).not.toContain("harbour.example.com");
		expect(asked).toContain("bakery.example.com");
		expect(new Set(sent)).toEqual(new Set(["fleet"]));
		expect(result.sites.map((site) => [site.key, site.status])).toEqual([
			["bakery", "waiting"],
			["harbour", "skipped"],
		]);
		expect(result.sites[1]?.steps).toEqual([
			{ name: "marker", status: "skipped", detail: `removed on ${REMOVED_AT}` },
		]);
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("asks a site whose database it couldn't read without the headers stored for it, also while it waits", async () => {
		const refusal: { failure?: Error } = {};
		const { test, sent, fetch } = await withProvider(["harbour"], [], refusal);
		storeHeader("harbour");
		refusal.failure = new Error("the database didn't answer");

		const result = await run(
			test,
			{ env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN }, dependencies: { fetch } },
			() => mergeOpen(test),
		);

		expect(sent.length).toBeGreaterThan(1);
		expect(new Set(sent)).toEqual(new Set([null]));
		expect(result.sites[0]?.status).toBe("done");
		expect(result.sites[0]?.steps[0]).toMatchObject({
			name: "marker",
			status: "skipped",
			detail: expect.stringContaining("the database didn't answer"),
		});
	});

	it("asks such a site also when its stored header couldn't be sent anyway", async () => {
		const refusal: { failure?: Error } = {};
		const { test, sent, fetch } = await withProvider(["harbour"], [], refusal);
		storeHeader("harbour", "fleet\r\nX-Injected: 1");
		refusal.failure = new Error("the database didn't answer");

		const result = await run(test, {
			noWait: true,
			env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
			dependencies: { fetch },
		});

		expect(result.sites[0]?.status).toBe("waiting");
		expect(new Set(sent)).toEqual(new Set([null]));
	});

	it("says that the stored headers weren't sent when such a site answers only with them", async () => {
		const refusal: { failure?: Error } = {};
		const { test, sent, fetch } = await withProvider(["harbour"], [], refusal);
		storeHeader("harbour");
		refusal.failure = new Error("the database didn't answer");
		const behindAccess: typeof globalThis.fetch = async (input, init) =>
			new Headers(init?.headers).has(STORED_HEADER)
				? fetch(input, init)
				: (sent.push(null), new Response("Forbidden", { status: 403 }));

		const result = await run(test, {
			noWait: true,
			env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
			dependencies: { fetch: behindAccess },
		});

		expect(new Set(sent)).toEqual(new Set([null]));
		expect(result.sites[0]?.error?.code).toBe("SITE_UNREACHABLE");
		expect(result.sites[0]?.error?.message).toContain(
			"the headers stored for the site weren't sent, because its database wasn't read",
		);
		expect(result.sites[0]?.error?.message).toContain("`resources`");
		expect(await test.git.branch("agency/harbour", BRANCH)).toBeUndefined();
	});

	it("asks a site whose database holds another site's marker without the headers stored for it", async () => {
		const { test, sent, fetch } = await withProvider(["harbour"], []);
		storeHeader("harbour");
		const db = await databaseOf(test, "harbour");
		try {
			await writeProvisionedMarker(db, { ...specOf(test, "harbour"), key: "lantern" });
		} finally {
			await db.destroy();
		}

		const result = await run(test, {
			noWait: true,
			env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
			dependencies: { fetch },
		});

		expect(new Set(sent)).toEqual(new Set([null]));
		expect(result.sites[0]?.steps[0]).toMatchObject({
			name: "marker",
			status: "skipped",
			detail: expect.stringContaining("another site's fleet marker"),
		});
	});

	it("asks a site whose database has none of EmDash's tables without the headers stored for it", async () => {
		const { test, sent, fetch } = await withProvider(["harbour"], [], {}, ["harbour"]);
		storeHeader("harbour");

		const result = await run(test, {
			noWait: true,
			env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
			dependencies: { fetch },
		});

		expect(new Set(sent)).toEqual(new Set([null]));
		expect(result.sites[0]?.steps[0]).toMatchObject({
			name: "marker",
			status: "skipped",
			detail: expect.stringContaining("doesn't have EmDash's tables"),
		});
	});

	it("sends nothing more to a site that is removed while the update waits for it", async () => {
		const { test, asked, sent, fetch } = await withProvider(["harbour"], []);
		storeHeader("harbour");
		let before = 0;

		const result = await run(
			test,
			{
				timeoutMs: 30 * 60_000,
				pollIntervalMs: 6 * 60_000,
				env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
				dependencies: { fetch },
			},
			async () => {
				if (before > 0) return;
				before = asked.length;
				const db = await databaseOf(test, "harbour");
				try {
					await markRemoved(db, specOf(test, "harbour"), REMOVED_AT);
				} finally {
					await db.destroy();
				}
			},
		);

		expect(before).toBeGreaterThan(0);
		expect(asked).toHaveLength(before);
		expect(new Set(sent)).toEqual(new Set(["fleet"]));
		expect(result.sites[0]?.status).toBe("skipped");
		expect(result.sites[0]?.steps.at(-1)).toEqual({
			name: "wait",
			status: "skipped",
			detail: `removed on ${REMOVED_AT}, so the site isn't asked any more`,
		});
	});

	it("reads the site's database once while the wait is shorter than five minutes", async () => {
		const { test, asked, fetch } = await withProvider(["harbour"], []);
		let before = 0;

		const result = await run(
			test,
			{ env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN }, dependencies: { fetch } },
			async () => {
				if (before > 0) return;
				before = asked.length;
				const db = await databaseOf(test, "harbour");
				try {
					await markRemoved(db, specOf(test, "harbour"), REMOVED_AT);
				} finally {
					await db.destroy();
				}
			},
		);

		expect(asked.length).toBeGreaterThan(before);
		expect(result.sites[0]?.status).toBe("waiting");
	});

	it("withholds the stored headers once the site's database can't be read again", async () => {
		const refusal: { failure?: Error } = {};
		const { test, sent, fetch } = await withProvider(["harbour"], [], refusal);
		storeHeader("harbour");

		const result = await run(
			test,
			{
				timeoutMs: 30 * 60_000,
				pollIntervalMs: 6 * 60_000,
				env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
				dependencies: { fetch },
			},
			async () => {
				if (!refusal.failure) {
					refusal.failure = new Error("the database didn't answer");
					return;
				}
				await mergeOpen(test);
			},
		);

		expect(sent[0]).toBe("fleet");
		expect(sent.slice(-2)).toEqual([null, null]);
		expect(result.sites[0]?.status).toBe("done");
	});

	it("says so too when the stored header couldn't have been sent", async () => {
		const refusal: { failure?: Error } = {};
		const { test } = await withProvider(["harbour"], [], refusal);
		storeHeader("harbour", "fleet\r\nX-Injected: 1");
		refusal.failure = new Error("the database didn't answer");

		const result = await run(test, {
			noWait: true,
			env: { ...test.env, LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
			dependencies: { fetch: async () => new Response("Forbidden", { status: 403 }) },
		});

		expect(result.sites[0]?.error?.code).toBe("SITE_UNREACHABLE");
		expect(result.sites[0]?.error?.message).toContain(
			"the headers stored for the site weren't sent, because its database wasn't read",
		);
	});

	it("asks every site when the provider's credential isn't set", async () => {
		const { test, asked, fetch } = await withProvider(["harbour"], ["harbour"]);

		const result = await run(test, { noWait: true, dependencies: { fetch } });

		expect(asked).toContain("harbour.example.com");
		expect(result.sites[0]?.status).toBe("waiting");
	});

	it("stops before the first site when the provider's credential is set but empty", async () => {
		const { test, asked, fetch } = await withProvider(["harbour"], []);

		await expect(
			run(test, {
				env: { ...test.env, LOCAL_PLATFORM_TOKEN: "" },
				dependencies: { fetch },
			}),
		).rejects.toMatchObject({
			code: "CREDENTIAL_MISSING",
			message: expect.stringContaining("`update` reads with it whether a site was removed"),
		});
		expect(asked).toEqual([]);
	});
});
