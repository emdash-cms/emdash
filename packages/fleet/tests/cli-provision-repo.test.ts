import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { FIXTURE_VERSION, LocalGitHost, templateFixtureFiles } from "../src/conformance/index.js";
import { migrateStub, PLATFORM_TOKEN, useCliFleet } from "./helpers/cli-fleet.js";
import { privateDirectory } from "./helpers/private-directory.js";
import { serveTemplates, type TemplateServer } from "./helpers/template-server.js";

const DIST = new URL("../dist/", import.meta.url);
const HOST_TOKEN = "local-host-token-7e41b0c2d9";
const TEMPLATES = "example-agency/templates";
const REPOSITORY = "agency/harbour";
const PROVISION = ["provision", "harbour", "--admin", "owner@example.com"];

// Each run downloads the template with giget and installs it with npm.
vi.setConfig({ testTimeout: 120_000 });

describe("emdash-fleet provision, repo layout", () => {
	const fleet = useCliFleet();
	let git: LocalGitHost;
	let templates: TemplateServer;
	let templateHost: string;
	let tagged: string;

	const run = (args: string[], env: Record<string, string> = {}) =>
		fleet.run(args, { LOCAL_HOST_TOKEN: HOST_TOKEN, ...templates.env, ...env });

	async function writeConfig(entry: Record<string, unknown> = {}): Promise<void> {
		await writeFile(
			join(fleet.dir, "fleet.config.ts"),
			`import { defineFleet } from ${JSON.stringify(new URL("index.mjs", DIST).href)};
import { localProvider, localRepositoryHost } from ${JSON.stringify(new URL("conformance/index.mjs", DIST).href)};

export default defineFleet({
	name: "agency",
	provider: localProvider({ root: ${JSON.stringify(join(fleet.dir, "platform"))}, credentialEnv: ["LOCAL_PLATFORM_TOKEN"] }),
	repositoryHosts: [localRepositoryHost({ root: ${JSON.stringify(join(fleet.dir, "git"))}, credentialEnv: ["LOCAL_HOST_TOKEN"] })],
	commitAuthor: { name: "Fleet", email: "fleet@example.com" },
	sites: {
		harbour: ${JSON.stringify({
			layout: "repo",
			url: fleet.site.url,
			repository: git.url(REPOSITORY),
			template: `github:${TEMPLATES}/site#v1`,
			...entry,
		})},
	},
});
`,
		);
	}

	beforeEach(async () => {
		git = new LocalGitHost(join(fleet.dir, "git"));
		// The command's cache directory is in here, and holds a run's files when the temporary directory is a shared one.
		templateHost = privateDirectory();
		templates = await serveTemplates(templateHost);
		const files = {
			...templateFixtureFiles(),
			"package.json": `${JSON.stringify(
				{
					name: "template-site",
					version: "1.0.0",
					private: true,
					type: "module",
					packageManager: "npm@10.9.0",
					scripts: { build: "node build.mjs" },
					dependencies: { emdash: "file:./vendor/emdash" },
				},
				null,
				2,
			)}\n`,
			"vendor/emdash/package.json": JSON.stringify({
				name: "emdash",
				version: "1.6.0",
				type: "module",
				exports: { "./cli": "./cli.mjs" },
			}),
			"vendor/emdash/cli.mjs": migrateStub(join(fleet.dir, "migrate.log")),
		};
		await templates.git.createRepository(TEMPLATES, {
			...Object.fromEntries(Object.entries(files).map(([path, text]) => [`site/${path}`, text])),
			"README.md": "The agency's templates.\n",
		});
		await templates.tag(TEMPLATES, "v1");
		tagged = await templates.commit(TEMPLATES, "v1");
		await templates.git.commit(
			TEMPLATES,
			"main",
			{ "site/src/pages/index.astro": "<h1>Not released yet</h1>\n" },
			"Work on the next version",
		);
		await writeConfig();
	});

	afterEach(async () => {
		await templates.close();
		await rm(templateHost, { recursive: true, force: true });
	});

	it("creates the repository from the template's tagged commit and deploys the site", async () => {
		const result = await run([...PROVISION, "--print-sign-in-link"]);

		expect(result.stderr).not.toContain("failed");
		expect(result.code).toBe(0);
		expect(result.stdout).toMatch(/harbour\s+done/);
		expect(result.stdout).toContain(
			`Later deploys of harbour come from ${git.url(REPOSITORY)}, not from this tool. What is left to set up:`,
		);
		expect(result.stdout).toContain("  - Connect a deploy pipeline to");
		expect(result.stdout).toContain("Sign-in link for harbour:");

		const [domain, first, ...more] = await git.commits(REPOSITORY, "main");
		expect(more).toEqual([]);
		expect(first?.message).toContain(
			`\nEmdash-Fleet-Template: github:${TEMPLATES}/site#${tagged}\n`,
		);
		expect(domain?.message).toContain("\nEmdash-Fleet: harbour\n");
		const files = await git.files(REPOSITORY, "main");
		expect(files).toEqual(
			expect.arrayContaining(["package.json", "package-lock.json", "emdash-local.json"]),
		);
		expect(files).not.toContain("README.md");
		expect(await git.file(REPOSITORY, "main", "src/pages/index.astro")).toBe("<h1>A new site</h1>");
		const manifest = await git.file(REPOSITORY, "main", "package.json");
		expect(JSON.parse(manifest).name).toBe("harbour");
		expect(manifest).toContain('\n  "name": "harbour"');
		expect(fleet.platform().deployments["emdash-harbour"]?.version).toBe(FIXTURE_VERSION);
	});

	it("runs the checkout's emdash migrate with the platform's token and without the repository host's", async () => {
		const result = await run(PROVISION, { GITHUB_TOKEN: "gh-token-from-the-shell" });

		expect(result.code).toBe(3);
		const runs = fleet.migrateRuns();
		expect(runs.length).toBeGreaterThan(0);
		for (const migration of runs) {
			expect(migration.env.LOCAL_PLATFORM_TOKEN).toBe(PLATFORM_TOKEN);
			expect(migration.env.LOCAL_HOST_TOKEN).toBeUndefined();
			expect(migration.env.GITHUB_TOKEN).toBeUndefined();
			expect(migration.cwd).toContain("emdash-fleet-provision-");
			expect(existsSync(migration.cwd)).toBe(false);
		}
		expect(result.stdout + result.stderr).not.toContain(PLATFORM_TOKEN);
		expect(result.stdout + result.stderr).not.toContain(HOST_TOKEN);
	});

	it("takes the template from --template when the entry names none", async () => {
		await writeConfig({ template: undefined });

		const missing = await run(PROVISION);
		const result = await run([...PROVISION, "--template", `github:${TEMPLATES}/site#${tagged}`]);

		expect(missing.code).toBe(2);
		expect(missing.stderr).toContain('"harbour" names no template');
		expect(result.code).toBe(3);
		expect((await git.commits(REPOSITORY, "main")).at(-1)?.message).toContain(
			`Emdash-Fleet-Template: github:${TEMPLATES}/site#${tagged}`,
		);
	});

	it("shows in a dry run what it would do, and creates nothing", async () => {
		const result = await run([...PROVISION, "--dry-run"]);

		expect(result.code).toBe(0);
		expect(result.stdout).toMatch(/harbour\s+skipped/);
		expect(result.stderr).toContain(
			`would download github:${TEMPLATES}/site#${tagged} and start the repository's first commit from it; it brings no pipeline file`,
		);
		expect(result.stdout).toContain("create database emdash-harbour");
		expect(existsSync(join(fleet.dir, "platform", "platform.json"))).toBe(false);
		expect(existsSync(git.directory(REPOSITORY))).toBe(false);
		expect(existsSync(join(fleet.dir, "migrate.log"))).toBe(false);
		expect(templates.paths.some((path) => path.includes("/tarball/"))).toBe(true);
		expect(result.stdout + result.stderr).not.toContain(PLATFORM_TOKEN);
		expect(result.stdout + result.stderr).not.toContain(HOST_TOKEN);
	});

	it("exits with 2 at a repository that exists already, and goes on with --accept-repository", async () => {
		await git.createRepository(REPOSITORY);

		const stopped = await run([...PROVISION, "--dry-run"]);
		const accepted = await run([...PROVISION, "--dry-run", "--accept-repository"]);

		expect(stopped.code).toBe(2);
		expect(stopped.stderr).toContain("run provision again with --accept-repository");
		expect(accepted.code).toBe(0);
	});

	it.each([
		{ args: [...PROVISION, "--template", "starter"], message: "--template must name a template" },
		{
			args: [...PROVISION, "--pass-env", "LOCAL_HOST_TOKEN"],
			message: "LOCAL_HOST_TOKEN holds one of the fleet's credentials",
		},
	])("exits with 2 and creates nothing for $args", async ({ args, message }) => {
		const result = await run(args);

		expect(result.stderr).toContain(message);
		expect(result.code).toBe(2);
		expect(existsSync(join(fleet.dir, "platform", "platform.json"))).toBe(false);
		expect(existsSync(git.directory(REPOSITORY))).toBe(false);
	});

	it("stops with 2 and one line when Git isn't installed", async () => {
		const empty = join(fleet.dir, "no-tools");
		await mkdir(empty);

		const result = await run(PROVISION, { PATH: empty });

		expect(result.code).toBe(2);
		expect(result.stderr).toBe(
			"emdash-fleet: `git` isn't installed, or isn't on the PATH. The tool needs Git for the commits in the site's repository.\n",
		);
		expect(existsSync(join(fleet.dir, "platform", "platform.json"))).toBe(false);
	});

	it("removes the run's temporary directory when a repository host ends the process", async () => {
		const temporary = privateDirectory();
		onTestFinished(() => rm(temporary, { recursive: true, force: true }));
		await writeFile(
			join(fleet.dir, "fleet.config.ts"),
			`import { defineFleet } from ${JSON.stringify(new URL("index.mjs", DIST).href)};
import { localProvider } from ${JSON.stringify(new URL("conformance/index.mjs", DIST).href)};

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
	provider: localProvider({ root: ${JSON.stringify(join(fleet.dir, "platform"))}, credentialEnv: ["LOCAL_PLATFORM_TOKEN"] }),
	repositoryHosts: [host],
	commitAuthor: { name: "Fleet", email: "fleet@example.com" },
	sites: {
		harbour: { layout: "repo", url: ${JSON.stringify(fleet.site.url)}, repository: "https://git.example.com/agency/harbour.git", template: "github:${TEMPLATES}/site#v1" },
	},
});
`,
		);

		const result = await run(PROVISION, { TMPDIR: temporary });

		expect(result.code).toBe(7);
		expect((await readdir(temporary)).filter((name) => name.startsWith("emdash-fleet-"))).toEqual(
			[],
		);
	});

	it("stops with 2 when the repository host's token is empty", async () => {
		const result = await run(PROVISION, { LOCAL_HOST_TOKEN: "" });

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("LOCAL_HOST_TOKEN is set but empty");
	});
});
