import { existsSync } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rename,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SiteEntry } from "../src/config.js";
import { FIXTURE_VERSION, localProvider, templateFixtureFiles } from "../src/conformance/index.js";
import { localGit } from "../src/conformance/local-repository-host.js";
import { EXPORT_TOKEN } from "../src/conformance/remove.js";
import { FleetUsageError } from "../src/errors.js";
import { github } from "../src/hosts/github.js";
import { cliMigrator, type Migrator } from "../src/migrate.js";
import {
	FleetProviderError,
	otherStorageName,
	siteSpec,
	type FleetProvider,
	type ProviderContext,
	type ResourceRef,
	type SiteSpec,
} from "../src/provider.js";
import { provision, type ProvisionedSite, type ProvisionOptions } from "../src/provision.js";
import { remove } from "../src/remove.js";
import {
	RepositoryHostError,
	type RepositoryHost,
	type RepositoryHostContext,
} from "../src/repository-host.js";
import { restore } from "../src/restore.js";
import { readSiteDatabase } from "../src/site-database.js";
import { namingStorageFromCheckout, withProviderMethods } from "./helpers/local-platform.js";
import { privateDirectory, sharedDirectory } from "./helpers/private-directory.js";
import {
	ADMIN,
	HOST_TOKEN,
	PLATFORM_TOKEN,
	repoTest,
	TEMPLATE,
	TEMPLATE_COMMIT,
	type RepoTest,
} from "./helpers/repo-sites.js";

const REPOSITORY = "agency/harbour";
const CONFIG = "emdash-local.json";
const PROVISION_BRANCH = "emdash-provision";

// Every run installs and builds the template with npm for real.
vi.setConfig({ testTimeout: 120_000 });

let root: string;
let test: RepoTest;

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-provision-repo-test-")));
	test = repoTest(root);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(root, { recursive: true, force: true });
});

function statuses(site: ProvisionedSite | undefined): Record<string, string> {
	return Object.fromEntries((site?.steps ?? []).map((step) => [step.name, step.status]));
}

function detail(site: ProvisionedSite | undefined, step: string): string {
	return site?.steps.find((candidate) => candidate.name === step)?.detail ?? "";
}

async function run(
	extra: Partial<ProvisionOptions> = {},
	current: RepoTest = test,
): Promise<ProvisionedSite> {
	const result = await provision(current.fleet(), "harbour", current.options(extra));
	return result.sites[0]!;
}

async function usageError(work: Promise<unknown>): Promise<FleetUsageError> {
	const error: unknown = await work.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	if (!(error instanceof FleetUsageError)) {
		throw new Error(`Expected a usage error, got ${String(error)}`);
	}
	return error;
}

/** Whether each commit of the branch carries the tool's trailers for the site, with its own tree. */
async function toolOnly(branch = "main"): Promise<boolean> {
	const commits = await test.git.commits(REPOSITORY, branch);
	return commits.every(
		(commit) =>
			commit.message.includes("\nEmdash-Fleet: harbour\n") &&
			commit.message.endsWith(`\nEmdash-Fleet-Tree: ${commit.tree}`),
	);
}

/** Ends the message of a run that used the repository and failed before setup. */
const ACCEPT_NEXT =
	"The next run needs --accept-repository, because the site's database doesn't name the repository yet.";

/** Puts a commit on main as someone with push rights who gives it the tool's trailers. */
async function forgedCommit(
	files: Record<string, string>,
	trailers: string[] = [],
): Promise<string> {
	const directory = test.git.directory(REPOSITORY);
	const plain = await test.git.commit(REPOSITORY, "main", files, "Tidy up");
	const tree = await localGit(["--git-dir", directory, "rev-parse", `${plain}^{tree}`]);
	const message = [
		"Tidy up",
		"",
		...trailers,
		"Emdash-Fleet: harbour",
		`Emdash-Fleet-Tree: ${tree}`,
	];
	const forged = await localGit([
		"--git-dir",
		directory,
		"commit-tree",
		tree,
		"-p",
		`${plain}^`,
		"-m",
		message.join("\n"),
	]);
	await localGit(["--git-dir", directory, "update-ref", "refs/heads/main", forged]);
	return forged;
}

async function committedConfig(branch = "main"): Promise<Record<string, unknown>> {
	return JSON.parse(await test.git.file(REPOSITORY, branch, CONFIG));
}

/** The local platform's provider, outside a run of the command. */
function platformProvider(): FleetProvider {
	return localProvider({
		root: test.platformRoot,
		credentialEnv: ["LOCAL_PLATFORM_TOKEN"],
		otherStorage: ["CACHE"],
	}).withContext({ env: test.env, fleetDir: root, processEnv: {}, dryRun: false, log: () => {} });
}

async function siteDatabase() {
	const fleet = test.fleet();
	const db = await platformProvider().connectDatabase(siteSpec(fleet, fleet.sites[0]!));
	try {
		return await readSiteDatabase(db);
	} finally {
		await db.destroy();
	}
}

/** A migrator that runs `before` ahead of the first look at the database, which comes right after **push**. */
function afterPush(before: () => Promise<void>): Migrator {
	const migrator = test.dependencies.migrator!;
	let ran = false;
	return {
		...migrator,
		async status(migration) {
			if (!ran) {
				ran = true;
				await before();
			}
			return migrator.status(migration);
		},
	};
}

describe("provision, repo layout: a new site", () => {
	it("fills an empty repository from the template and deploys the site from it", async () => {
		await test.git.createRepository(REPOSITORY);

		const site = await run({ acceptRepository: true });

		expect(site.error).toBeUndefined();
		expect(statuses(site)).toEqual({
			limits: "done",
			database: "done",
			media: "done",
			sessions: "done",
			repository: "skipped",
			checkout: "done",
			storage: "done",
			files: "done",
			build: "done",
			push: "done",
			migrate: "done",
			setup: "done",
			deploy: "done",
			schedule: "done",
			domain: "done",
			health: "done",
			"sign-in-link": "done",
			handover: "done",
		});
		expect(site.status).toBe("done");
		expect(site.repository).toBe(test.git.url(REPOSITORY));

		const files = await test.git.files(REPOSITORY, "main");
		expect(files).toEqual(
			expect.arrayContaining([
				"package.json",
				"package-lock.json",
				CONFIG,
				"build.mjs",
				"src/pages/index.astro",
			]),
		);
		expect(files.filter((file) => file.startsWith("node_modules/"))).toEqual([]);
		expect(files).not.toContain("dist/built.txt");
		expect(files).not.toContain(".emdash/migrations.json");
		expect(files).not.toContain("generated-by-the-build.d.ts");
		expect(JSON.parse(await test.git.file(REPOSITORY, "main", "package.json")).name).toBe(
			"harbour",
		);

		const platform = await test.platform();
		expect(await committedConfig()).toMatchObject({
			name: "emdash-harbour",
			database: { name: "emdash-harbour", id: platform.databases["emdash-harbour"] },
			domain: "harbour.example.com",
		});
		expect(Object.keys(platform.deployments)).toEqual(["emdash-harbour"]);
		expect(platform.domains["harbour.example.com"]).toBe("emdash-harbour");
		expect(await siteDatabase()).toMatchObject({
			setupComplete: true,
			users: [{ email: ADMIN, isAdmin: true }],
		});
	});

	it("commits the template, the config and the lockfile first, and the domain in a commit of its own", async () => {
		await test.git.createRepository(REPOSITORY);

		await run({ acceptRepository: true });

		const [domain, first, ...more] = await test.git.commits(REPOSITORY, "main");
		expect(more).toEqual([]);
		expect(await toolOnly()).toBe(true);
		expect(first?.message).toContain(
			`\nEmdash-Fleet-Template: github:agency/templates/site#${TEMPLATE_COMMIT}\n`,
		);
		expect(domain?.message).not.toContain("Emdash-Fleet-Template");
		expect(await test.git.changedFiles(REPOSITORY, "main")).toEqual([CONFIG]);
		expect(test.templates.downloaded).toEqual([
			{
				provider: "github",
				repository: "agency/templates",
				directory: "/site",
				ref: "main",
				commit: TEMPLATE_COMMIT,
			},
		]);
	});

	it("commits every file of the template, whatever the operator's own ignore file lists", async () => {
		test = repoTest(root, {
			template: { files: { ".vscode/settings.json": "{}\n" } },
		});
		const ignore = join(root, "operator.gitignore");
		const config = join(root, "operator.gitconfig");
		await writeFile(ignore, ".vscode/\n");
		await writeFile(config, `[core]\n\texcludesFile = ${ignore}\n`);
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);

		expect((await run()).status).toBe("done");

		expect(await test.git.files(REPOSITORY, "main")).toContain(".vscode/settings.json");
	});

	it("creates the repository where the Git host has none yet", async () => {
		const site = await run();

		expect(site.status).toBe("done");
		expect(statuses(site).repository).toBe("done");
		expect(detail(site, "repository")).toBe(`created ${test.git.url(REPOSITORY)} empty`);
		expect((await test.git.commits(REPOSITORY, "main")).length).toBe(2);
	});

	it("downloads the template the command names in place of the entry's", async () => {
		await run({ template: "gitlab:studio/starters#v2" });

		expect(test.templates.resolved).toEqual([
			{ provider: "gitlab", repository: "studio/starters", directory: "", ref: "v2" },
		]);
		const [, first] = await test.git.commits(REPOSITORY, "main");
		expect(first?.message).toContain(
			`\nEmdash-Fleet-Template: gitlab:studio/starters#${TEMPLATE_COMMIT}\n`,
		);
	});

	it("signs in to the template with the token of the fleet's repository host for that Git host", async () => {
		const withGitHub = { repositoryHosts: [github()] };
		const token = "github_pat_11TEMPLATETOKEN0a1b2c3d";
		const provisionWith = (env: Record<string, string>, template?: string) =>
			provision(
				test.fleet({ harbour: {} }, withGitHub),
				"harbour",
				test.options({ env: { ...test.env, ...env }, dryRun: true, template }),
			);

		await provisionWith({ GITHUB_TOKEN: token });
		await provisionWith({});
		await provisionWith({ GITHUB_TOKEN: token }, "gitlab:agency/templates");

		const signedIn = { username: "x-access-token", password: token };
		expect(test.templates.credentials).toEqual([
			signedIn,
			signedIn,
			undefined,
			undefined,
			undefined,
			undefined,
		]);
	});

	it("tells the template's repository host which credentials to keep from the programs it starts", async () => {
		const host = github();
		const contexts: RepositoryHostContext[] = [];
		const recording: RepositoryHost = Object.assign(Object.create(host), {
			withContext(context: RepositoryHostContext) {
				contexts.push(context);
				return host.withContext(context);
			},
		});

		await provision(
			test.fleet({ harbour: {} }, { repositoryHosts: [recording] }),
			"harbour",
			test.options({ env: { ...test.env, GITHUB_TOKEN: "github_pat_11TEMPLATE" }, dryRun: true }),
		);

		expect(contexts).not.toEqual([]);
		for (const context of contexts) {
			expect([...(context.withheld ?? [])]).toContain("LOCAL_PLATFORM_TOKEN");
		}
	});

	it("downloads the template without signing in when its host's token holds only whitespace", async () => {
		const result = await provision(
			test.fleet({ harbour: {} }, { repositoryHosts: [github()] }),
			"harbour",
			test.options({ env: { ...test.env, GITHUB_TOKEN: " \t\n" } }),
		);

		expect(result.sites[0]?.error).toBeUndefined();
		expect(statuses(result.sites[0])).toMatchObject({ checkout: "done" });
		expect(test.templates.downloaded).toHaveLength(1);
		expect(test.templates.credentials.filter((credentials) => credentials !== undefined)).toEqual(
			[],
		);
	});

	it("stops before it creates anything at a template host's token that no header can carry", async () => {
		const token = "github_pat_11AAAAFIRSTPART\ngithub_pat_11BBBBSECONDPART \n";
		await test.git.createRepository(REPOSITORY);

		const result = await provision(
			test.fleet({ harbour: {} }, { repositoryHosts: [github()] }),
			"harbour",
			test.options({ acceptRepository: true, env: { ...test.env, GITHUB_TOKEN: token } }),
		);

		const [site] = result.sites;
		expect(statuses(site)).toEqual({ checkout: "failed" });
		expect(detail(site, "checkout")).toContain("GITHUB_TOKEN");
		expect(test.templates.resolved).toEqual([]);
		expect(test.templates.downloaded).toEqual([]);
		expect(Object.keys((await test.platform()).databases)).toEqual([]);
		expect(JSON.stringify(site)).not.toContain("FIRSTPART");
		expect(JSON.stringify(site)).not.toContain("SECONDPART");
	});

	it("lists what the operator sets up for later deploys, and says when the template brings a pipeline", async () => {
		const plain = await run();

		expect(plain.handover).toEqual([
			`Connect a deploy pipeline to ${test.git.url(REPOSITORY)}. The tool creates none and stores no credential in the repository, and until a pipeline exists a merged pull request doesn't deploy.`,
			"The pipeline deploys emdash-harbour with a token of its own in LOCAL_PLATFORM_TOKEN.",
		]);

		const withPipeline = repoTest(join(root, "second"), {
			template: { files: { ".github/workflows/deploy.yml": "name: Deploy\n" } },
		});
		const second = await run({}, withPipeline);

		expect(second.handover?.[0]).toBe(
			"The repository brings .github/workflows/deploy.yml. Check that it deploys main, and give it the credentials it reads. The tool stored none in the repository.",
		);
	});

	it("creates the Admin without the whitespace around the address, so a later run finds them", async () => {
		const first = await run({ admin: ` ${ADMIN}\n` });
		const second = await run();

		expect(first.status).toBe("done");
		expect(await siteDatabase()).toMatchObject({ users: [{ email: ADMIN }] });
		expect(second.error).toBeUndefined();
		expect(second.status).toBe("done");
	});
});

describe("provision, repo layout: what stops a run before it creates anything", () => {
	const nothingCreated = async () => {
		expect(existsSync(join(test.platformRoot, "platform.json"))).toBe(false);
		expect(test.templates.downloaded).toEqual([]);
	};

	it("stops when the repository doesn't exist and the repository host creates none", async () => {
		test = repoTest(root, { host: { createRepositories: false } });

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_NOT_FOUND");
		expect(error.message).toContain("Create it empty on the Git server");
		await nothingCreated();
		expect(existsSync(test.git.directory(REPOSITORY))).toBe(false);
	});

	it("stops when an empty repository's entry names no template", async () => {
		await test.git.createRepository(REPOSITORY);
		const fleet = test.fleet({ harbour: { template: undefined } });

		const error = await usageError(
			provision(fleet, "harbour", test.options({ acceptRepository: true })),
		);

		expect(error.code).toBe("TEMPLATE_REQUIRED");
		await nothingCreated();
	});

	it("stops at an empty repository that everyone can read, before the template is downloaded", async () => {
		await test.git.createRepository(REPOSITORY);
		await test.git.publish(REPOSITORY);

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_NOT_PRIVATE");
		expect(error.message).toBe(
			"https://git.example.test/agency/harbour isn't private, and provision would push the template and the site's deployment config into it. Make it private on the Git host, then run provision again. Who can read it is yours to change once the site is provisioned.",
		);
		await nothingCreated();
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();

		expect((await usageError(run({ dryRun: true }))).code).toBe("REPOSITORY_NOT_PRIVATE");
	});

	it("stops at an empty repository that no run of the site created, until the command accepts it", async () => {
		await test.git.createRepository(REPOSITORY);

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_EXISTS");
		expect(error.message).toBe(
			`https://git.example.test/agency/harbour exists, and nothing shows that provision used it for "harbour" before, so someone else can have created it. provision would push the template and the site's deployment config into it, where whoever made it can read them. If it's yours, or an earlier run of provision created it, look at who can read it, then run provision again with --accept-repository. Otherwise name another repository in the entry.`,
		);
		expect((await usageError(run({ dryRun: true }))).code).toBe("REPOSITORY_EXISTS");
		await nothingCreated();
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();

		expect((await run({ acceptRepository: true })).status).toBe("done");
	});

	it("stops at such a repository also when all of the site's storage is there, as a run leaves it that couldn't create the repository", async () => {
		test.host.failNext = "createRepository";
		expect(statuses(await run())).toMatchObject({ sessions: "done", repository: "failed" });
		await test.git.createRepository(REPOSITORY);

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_EXISTS");
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
	});

	it("continues in its repository once the site's marker shows an earlier run", async () => {
		await test.git.createRepository(REPOSITORY);
		const fleet = test.fleet({
			harbour: {
				resources: {
					database: "agency-db",
					mediaStorage: "agency-media",
					sessionStore: "agency-kv",
				},
			},
		});
		test.provider.failNext = "deploy";
		const first = await provision(fleet, "harbour", test.options({ acceptRepository: true }));
		expect(statuses(first.sites[0])).toMatchObject({ setup: "done", deploy: "failed" });

		const second = await provision(fleet, "harbour", test.options());

		expect(second.sites[0]?.error).toBeUndefined();
		expect(second.sites[0]?.status).toBe("done");
	});

	it("stops at such a repository also when its commits carry the tool's trailers for the site", async () => {
		await test.git.createRepository(REPOSITORY, { "README.md": "# Harbour\n" });
		const tree = await localGit([
			"--git-dir",
			test.git.directory(REPOSITORY),
			"rev-parse",
			"main^{tree}",
		]);
		const forged = await localGit([
			"--git-dir",
			test.git.directory(REPOSITORY),
			"-c",
			"user.name=Someone",
			"-c",
			"user.email=someone@example.com",
			"commit-tree",
			tree.trim(),
			"-m",
			`Create harbour\n\nEmdash-Fleet: harbour\nEmdash-Fleet-Tree: ${tree.trim()}`,
		]);
		await localGit([
			"--git-dir",
			test.git.directory(REPOSITORY),
			"update-ref",
			"refs/heads/main",
			forged.trim(),
		]);

		expect((await usageError(run())).code).toBe("REPOSITORY_EXISTS");
		await nothingCreated();
		expect(await test.git.branch(REPOSITORY, "main")).toBe(forged.trim());
	});

	it("fills an empty repository without that where the repository host creates none", async () => {
		test = repoTest(root, { host: { createRepositories: false } });
		await test.git.createRepository(REPOSITORY);

		expect((await run()).status).toBe("done");
	});

	it("asks about a repository that the entry names only after another one was used", async () => {
		test.provider.failNext = "connectMediaStorage";
		expect(statuses(await run()).setup).toBe("failed");
		await test.git.createRepository("agency/other");
		const other = () =>
			test.fleet({ harbour: { repository: "https://git.example.test/agency/other" } });

		const error = await usageError(provision(other(), "harbour", test.options()));

		expect(error.code).toBe("REPOSITORY_EXISTS");
		expect(await test.git.branch("agency/other", "main")).toBeUndefined();

		test.provider.failNext = "connectMediaStorage";
		await provision(other(), "harbour", test.options({ acceptRepository: true }));
		const last = (await provision(other(), "harbour", test.options())).sites[0]!;

		expect(last.error).toBeUndefined();
		expect(await test.git.branch("agency/other", "main")).toBeDefined();
	});

	it("remembers where the repository of a set-up site without a deployment moved to", async () => {
		test.provider.failNext = "deploy";
		expect(statuses(await run())).toMatchObject({ setup: "done", deploy: "failed" });
		await rename(test.git.directory(REPOSITORY), test.git.directory("agency/other"));
		const other = () =>
			test.fleet({ harbour: { repository: "https://git.example.test/agency/other" } });

		const error = await usageError(provision(other(), "harbour", test.options()));

		expect(error.code).toBe("REPOSITORY_EXISTS");
		expect(error.message).not.toContain("isn't set up");

		test.provider.failNext = "deploy";
		await provision(other(), "harbour", test.options({ acceptRepository: true }));
		const last = (await provision(other(), "harbour", test.options())).sites[0]!;

		expect(last.error).toBeUndefined();
		expect(statuses(last).deploy).toBe("done");
	});

	it("says what the next run needs when the answer to creating the repository gets lost", async () => {
		const [host] = test.fleet().repositoryHosts;
		const breaking: RepositoryHost = Object.assign(Object.create(host!), {
			withContext(context: RepositoryHostContext) {
				const bound = host!.withContext(context);
				return Object.assign(Object.create(bound), {
					createRepository: async (spec: SiteSpec) => {
						await bound.createRepository!(spec);
						throw new RepositoryHostError("HOST_ERROR", "Couldn't reach the Git host: timeout.");
					},
				});
			},
		});
		const fleet = { ...test.fleet(), repositoryHosts: [breaking] };

		const site = (await provision(fleet, "harbour", test.options())).sites[0]!;

		expect(statuses(site).repository).toBe("failed");
		expect(site.error?.message).toContain(
			"If the repository exists by now, look at who made it and who can read it. The next run then needs --accept-repository.",
		);
	});

	it("says that the next run needs the option also when the repository it created isn't private", async () => {
		const [host] = test.fleet().repositoryHosts;
		const publishing: RepositoryHost = Object.assign(Object.create(host!), {
			withContext(context: RepositoryHostContext) {
				const bound = host!.withContext(context);
				return Object.assign(Object.create(bound), {
					createRepository: async (spec: SiteSpec) => ({
						...(await bound.createRepository!(spec)),
						private: false,
					}),
				});
			},
		});
		const fleet = { ...test.fleet(), repositoryHosts: [publishing] };
		// All storage exists by the second run, so creating the repository is the only change it makes.
		test.host.failNext = "createRepository";
		await run();

		const site = (await provision(fleet, "harbour", test.options())).sites[0]!;

		expect(site.error?.code).toBe("REPOSITORY_NOT_PRIVATE");
		expect(site.error?.message).toContain(ACCEPT_NEXT);
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
	});

	it("doesn't name the option after a failure when the Git host can't create repositories", async () => {
		const [host] = test.fleet().repositoryHosts;
		const plain: RepositoryHost = Object.assign(Object.create(host!), {
			withContext: (context: RepositoryHostContext) =>
				Object.assign(Object.create(host!.withContext(context)), { createRepository: undefined }),
		});
		const fleet = { ...test.fleet(), repositoryHosts: [plain] };
		await test.git.createRepository(REPOSITORY);
		await writeFile(test.failBuildFile, "");

		const failed = (await provision(fleet, "harbour", test.options())).sites[0]!;
		await rm(test.failBuildFile);
		const next = (await provision(fleet, "harbour", test.options())).sites[0]!;

		expect(statuses(failed).build).toBe("failed");
		expect(failed.error?.message).not.toContain("--accept-repository");
		expect(next.status).toBe("done");
	});

	it("stops at a repository that holds someone's commit", async () => {
		await test.git.createRepository(REPOSITORY, { "README.md": "# Harbour\n" });

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_NOT_OWNED");
		expect(error.message).toContain('"Initial commit"');
		await nothingCreated();
		expect((await test.git.commits(REPOSITORY, "main")).length).toBe(1);
	});

	it("stops before it creates anything when Git has no identity and the config names no author", async () => {
		const config = join(root, "operator.gitconfig");
		await writeFile(config, "[user]\n\tuseConfigOnly = true\n");
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);
		const fleet = test.fleet({ harbour: {} }, { commitAuthor: undefined });

		const error = await usageError(provision(fleet, "harbour", test.options()));

		expect(error.code).toBe("COMMIT_AUTHOR_MISSING");
		expect(error.message).toContain(join(root, "fleet.config.ts"));
		await nothingCreated();
		expect(existsSync(test.git.directory(REPOSITORY))).toBe(false);
	});

	it.each([
		["names an author", {}],
		["names no author", { commitAuthor: undefined }],
	])(
		"stops before it creates anything when Git isn't installed and the config %s",
		async (_name, config) => {
			await mkdir(join(root, "no-tools"));
			vi.stubEnv("PATH", join(root, "no-tools"));
			const fleet = test.fleet({ harbour: {} }, config);

			const error = await usageError(provision(fleet, "harbour", test.options()));

			expect(error.code).toBe("GIT_MISSING");
			expect(error.message).toBe(
				"`git` isn't installed, or isn't on the PATH. The tool needs Git for the commits in the site's repository.",
			);
			await nothingCreated();
		},
	);

	it("commits as the operator's own Git identity when the config names no author", async () => {
		const config = join(root, "operator.gitconfig");
		await writeFile(config, "[user]\n\tname = Site Operator\n\temail = operator@example.com\n");
		vi.stubEnv("GIT_CONFIG_GLOBAL", config);
		const fleet = test.fleet({ harbour: {} }, { commitAuthor: undefined });

		const result = await provision(fleet, "harbour", test.options());

		expect(result.sites[0]?.error).toBeUndefined();
		const authors = await localGit([
			"--git-dir",
			test.git.directory(REPOSITORY),
			"log",
			"--format=%an <%ae> / %cn <%ce>",
			"main",
		]);
		expect(authors.split("\n")).toEqual([
			"Site Operator <operator@example.com> / Site Operator <operator@example.com>",
			"Site Operator <operator@example.com> / Site Operator <operator@example.com>",
		]);
	});

	it("stops when the entry names no repository", async () => {
		const fleet = test.fleet({ harbour: { repository: undefined } });

		const error = await usageError(provision(fleet, "harbour", test.options()));

		expect(error.code).toBe("REPOSITORY_REQUIRED");
		await nothingCreated();
	});

	it("refuses a template that names no Git repository", async () => {
		const error = await usageError(run({ template: "https://example.com/site.tar.gz" }));

		expect(error.code).toBe("OPTION_INVALID");
		await nothingCreated();
	});

	it("changes nothing in a dry run, and says what it would do", async () => {
		const site = await run({ dryRun: true });

		expect(site.status).toBe("skipped");
		expect(new Set(Object.values(statuses(site)))).toEqual(new Set(["done", "skipped"]));
		expect(statuses(site).limits).toBe("done");
		expect(detail(site, "repository")).toBe(`would create ${test.git.url(REPOSITORY)} empty`);
		expect(detail(site, "checkout")).toBe(
			`would download github:agency/templates/site#${TEMPLATE_COMMIT} and start the repository's first commit from it; it brings no pipeline file`,
		);
		expect(detail(site, "sign-in-link")).toContain("unless the project's build has an external");
		expect(site.handover).toBeUndefined();
		expect(existsSync(join(test.platformRoot, "platform.json"))).toBe(false);
		expect(existsSync(test.git.directory(REPOSITORY))).toBe(false);
		expect(await test.records()).toEqual([]);
	});

	it("names the pipeline files a template brings in a dry run, before anything is created", async () => {
		test = repoTest(root, {
			template: {
				files: {
					".github/workflows/deploy.yml": "on: push\n",
					".gitlab-ci.yml": "deploy:\n  script: deploy\n",
				},
			},
		});

		const site = await run({ dryRun: true });

		expect(detail(site, "checkout")).toBe(
			`would download github:agency/templates/site#${TEMPLATE_COMMIT} and start the repository's first commit from it; it brings .github/workflows/deploy.yml, .gitlab-ci.yml, which the Git host or a CI service runs from the first push on (on GitHub, that push needs a token with Workflows: write)`,
		);
		expect(existsSync(join(test.platformRoot, "platform.json"))).toBe(false);
		expect(existsSync(test.git.directory(REPOSITORY))).toBe(false);
		expect(await test.records()).toEqual([]);
	});

	it("names a template's symbolic link at a pipeline path itself, and nothing it leads to", async () => {
		const outside = join(root, "outside");
		await mkdir(join(outside, "workflows"), { recursive: true });
		await writeFile(join(outside, "workflows", "private-name.yml"), "on: push\n");
		const { download } = test.templates;
		test.templates.download = async (template, directory, credentials) => {
			await download(template, directory, credentials);
			await symlink(outside, join(directory, ".github"));
			await symlink(join(outside, "workflows"), join(directory, ".circleci"));
			await symlink(join(outside, "gone"), join(directory, ".travis.yml"));
		};

		const site = await run({ dryRun: true });

		expect(detail(site, "checkout")).toContain(
			"; it brings .github, .circleci, .travis.yml, which",
		);
		expect(JSON.stringify(site)).not.toContain("private-name");
	});

	it("names the pipeline files of a CI service that a template brings, as update knows them", async () => {
		test = repoTest(root, {
			template: {
				files: {
					".circleci/config.yml": "version: 2.1\n",
					".build.yml": "tasks: []\n",
				},
			},
		});

		const site = await run({ dryRun: true });

		expect(detail(site, "checkout")).toContain(
			"; it brings .circleci/config.yml, .build.yml, which the Git host or a CI service runs from the first push on",
		);
	});

	it("names a template's pipeline files where it downloads them and where it pushes them, also when the run fails later", async () => {
		test = repoTest(root, {
			template: { files: { ".gitlab-ci.yml": "deploy:\n  script: deploy\n" } },
		});
		test.provider.failNext = "deploy";

		const site = await run();

		expect(statuses(site)).toMatchObject({ push: "done", deploy: "failed" });
		expect(detail(site, "checkout")).toContain(
			"; it brings .gitlab-ci.yml, which the Git host or a CI service runs from the first push on",
		);
		expect(detail(site, "checkout")).not.toContain("Workflows: write");
		expect(detail(site, "push")).toMatch(/^pushed main \([0-9a-f]{8}\), with \.gitlab-ci\.yml$/);
	});

	it("names a template's pipeline files without the first push in a later run of an unfinished site", async () => {
		test = repoTest(root, {
			template: { files: { ".github/workflows/deploy.yml": "on: push\n" } },
		});
		test.provider.failNext = "connectMediaStorage";
		expect((await run()).error?.code).toBe("SETUP_FAILED");

		const site = await run();

		expect(site.error).toBeUndefined();
		expect(detail(site, "checkout")).toMatch(
			/; it brings \.github\/workflows\/deploy\.yml, which the Git host or a CI service runs \(on GitHub, a push that changes them needs a token with Workflows: write\)$/,
		);
	});
});

describe("provision, repo layout: storage that was there before the site", () => {
	const build = () => ({ projectDir: root, version: FIXTURE_VERSION });
	type CreateStorage = (
		provider: FleetProvider,
		site: SiteSpec,
	) => Promise<ResourceRef | ResourceRef[] | null>;

	it.each<[string, CreateStorage]>([
		["media storage", (provider, site) => provider.ensureMediaStorage(site)],
		["a session store", (provider, site) => provider.ensureSessionStore(site)],
		[
			"other storage the provider can name without a checkout",
			(provider, site) => provider.ensureOtherStorage(site, build()),
		],
	])(
		"stops before it creates anything at %s that exists without the site's database",
		async (_, create) => {
			const fleet = test.fleet();
			const [existing] = [
				await create(platformProvider(), siteSpec(fleet, fleet.sites[0]!)),
			].flat();

			const error = await usageError(run());

			expect(error.code).toBe("SITE_NOT_OWNED");
			expect(error.message).toContain(`${existing!.name} but no database`);
			expect((await test.platform()).databases).toEqual({});
			expect(test.templates.downloaded).toEqual([]);
			expect(existsSync(test.git.directory(REPOSITORY))).toBe(false);
		},
	);

	it("fails the storage step, before it creates any, at other storage that appears during the run", async () => {
		const loaded = withProviderMethods(test.fleet(), (provider) => ({
			async ensureSessionStore(site) {
				await platformProvider().ensureOtherStorage(site, build());
				return provider.ensureSessionStore(site);
			},
		}));
		const fleet = { ...loaded, provider: namingStorageFromCheckout(loaded.provider!) };

		const site = (await provision(fleet, "harbour", test.options())).sites[0]!;

		expect(site.error?.code).toBe("SITE_NOT_OWNED");
		expect(statuses(site)).toMatchObject({
			database: "done",
			checkout: "done",
			storage: "failed",
		});
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
	});

	it("stops before it creates anything at other storage that only the template's config names", async () => {
		test = repoTest(root, { otherStorage: ["ASSETS", "CACHE"] });
		const loaded = test.fleet();
		const fleet = { ...loaded, provider: namingStorageFromCheckout(loaded.provider!) };
		const site = siteSpec(fleet, fleet.sites[0]!);
		const [existing] = await platformProvider().ensureOtherStorage(site, build());

		const error = await usageError(provision(fleet, "harbour", test.options()));

		expect(error.code).toBe("SITE_NOT_OWNED");
		expect(error.message).toContain(
			`stops at the storage ${existing!.name}. The site's database emdash-harbour didn't exist when this run started`,
		);
		expect((await test.platform()).databases).toEqual({});
		expect(Object.keys((await test.platform()).otherStorage)).toEqual([existing!.name]);
		expect(existsSync(test.git.directory(REPOSITORY))).toBe(false);

		await platformProvider().deleteResources(site, ["otherStorage"]);
		const second = (await provision(fleet, "harbour", test.options())).sites[0]!;

		expect(second.error).toBeUndefined();
		expect(second.status).toBe("done");
		expect(Object.keys((await test.platform()).otherStorage).toSorted()).toEqual([
			otherStorageName(site, "ASSETS"),
			otherStorageName(site, "CACHE"),
		]);
	});

	it("uses other storage that the entry names, although it was there before the site", async () => {
		const loaded = test.fleet({
			harbour: { resources: { otherStorage: { CACHE: "agency-cache" } } },
		});
		const fleet = { ...loaded, provider: namingStorageFromCheckout(loaded.provider!) };
		await platformProvider().ensureOtherStorage(siteSpec(fleet, fleet.sites[0]!), build());

		const site = (await provision(fleet, "harbour", test.options())).sites[0];

		expect(site?.error).toBeUndefined();
		expect(site?.status).toBe("done");
		expect(detail(site, "storage")).toBe("found agency-cache");
		expect(Object.keys((await test.platform()).otherStorage)).toEqual(["agency-cache"]);
	});
});

describe("provision, repo layout: the template's code and the fleet's credentials", () => {
	it("installs and builds without any of the fleet's credentials", async () => {
		vi.stubEnv("LOCAL_PLATFORM_TOKEN", PLATFORM_TOKEN);
		vi.stubEnv("LOCAL_HOST_TOKEN", HOST_TOKEN);
		vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-token-from-the-shell");
		vi.stubEnv("GITHUB_TOKEN", "gh-token-from-the-shell");
		vi.stubEnv("EMDASH_TOKEN", "site-token-from-the-shell");

		await run();

		const records = await test.records();
		expect(records.map((record) => record.step)).toEqual(["install", "build"]);
		for (const record of records) {
			expect(Object.keys(record.env)).not.toEqual(expect.arrayContaining(["LOCAL_PLATFORM_TOKEN"]));
			for (const name of [
				"LOCAL_PLATFORM_TOKEN",
				"LOCAL_HOST_TOKEN",
				"CLOUDFLARE_API_TOKEN",
				"GITHUB_TOKEN",
				"EMDASH_TOKEN",
			]) {
				expect(record.env[name]).toBeUndefined();
			}
			expect(Object.values(record.env)).not.toContain(PLATFORM_TOKEN);
			expect(Object.values(record.env)).not.toContain(HOST_TOKEN);
			expect(record.env.PATH).toContain(process.env.PATH);
		}
	});

	it("passes a variable on to the install and the build when the command names it", async () => {
		vi.stubEnv("NPM_TOKEN", "registry-token-41c7");

		const site = await run({ passEnv: ["NPM_TOKEN"], env: { ...test.env, ...process.env } });

		expect(site.status).toBe("done");
		const records = await test.records();
		expect(records.map((record) => record.env.NPM_TOKEN)).toEqual([
			"registry-token-41c7",
			"registry-token-41c7",
		]);
	});

	it("refuses to pass one of the fleet's own credentials on", async () => {
		const error = await usageError(run({ passEnv: ["LOCAL_HOST_TOKEN"] }));

		expect(error.code).toBe("OPTION_INVALID");
		expect(await test.records()).toEqual([]);
	});

	it("refuses to pass a value with a line break on, before it creates anything", async () => {
		const error = await usageError(
			run({
				passEnv: ["NPM_TOKEN"],
				env: { ...test.env, NPM_TOKEN: "registry-token-41c7\nsecond-line-9d2e" },
			}),
		);

		expect(error.code).toBe("OPTION_INVALID");
		expect(error.message).toContain("NPM_TOKEN");
		expect(error.message).not.toContain("registry-token-41c7");
		expect(error.message).not.toContain("second-line-9d2e");
		expect(await test.records()).toEqual([]);
		expect(Object.keys((await test.platform()).databases)).toEqual([]);
	});

	it("hides the password in a passed address, also without the address", async () => {
		test = repoTest(root, {
			template: {
				files: {
					"postinstall.mjs": `const { password } = new URL(process.env.PRIVATE_REGISTRY);\nconsole.error("The registry refused " + decodeURIComponent(password));\nprocess.exit(3);\n`,
				},
			},
		});

		const site = await run({
			passEnv: ["PRIVATE_REGISTRY"],
			env: { ...test.env, PRIVATE_REGISTRY: "https://ci:pa%23ss-7f3e9a@npm.example.com/@acme/" },
		});

		expect(statuses(site).build).toBe("failed");
		expect(site.error?.message).toContain("The registry refused [redacted]");
	});

	it("cuts a long line of the install's output in the message", async () => {
		test = repoTest(root, {
			template: {
				files: { "postinstall.mjs": `console.error("x".repeat(5000));\nprocess.exit(3);\n` },
			},
		});

		const site = await run();

		expect(site.error?.message).toMatch(/failed: x{100,500}\.\.\.x{100,500}$/m);
	});

	it("hides a passed variable that the install's output wrapped above the lines it keeps", async () => {
		const token = "registry-token-1f4a7d9b88";
		test = repoTest(root, {
			template: {
				files: {
					"postinstall.mjs": `const token = process.env.NPM_TOKEN;\nconst [front, rest] = [token.slice(0, 12), token.slice(12)];\nconsole.error(["sent " + front, ...Array.from({ length: 11 }, () => "  " + rest + " refused " + front), "  " + rest + " refused"].join("\\n"));\nprocess.exit(3);\n`,
				},
			},
		});

		const site = await run({ passEnv: ["NPM_TOKEN"], env: { ...test.env, NPM_TOKEN: token } });

		expect(statuses(site).build).toBe("failed");
		expect(site.error?.message).toContain("refused");
		expect(site.error?.message).not.toContain(token.slice(12));
	});

	it.each([
		[
			"a proxy variable holds the repository host's token",
			"HTTPS_PROXY",
			`http://ci:${HOST_TOKEN}@proxy.example.com:3128`,
			"LOCAL_HOST_TOKEN",
			HOST_TOKEN,
		],
		[
			"a proxy variable in small letters holds the provider's token",
			"https_proxy",
			`http://ci:${PLATFORM_TOKEN}@proxy.example.com:3128`,
			"LOCAL_PLATFORM_TOKEN",
			PLATFORM_TOKEN,
		],
		[
			"the SSH command, which only Git gets, holds the repository host's token",
			"GIT_SSH_COMMAND",
			`ssh -o ProxyCommand='connect -P ${HOST_TOKEN} %h %p'`,
			"LOCAL_HOST_TOKEN",
			HOST_TOKEN,
		],
	])("stops before it creates anything when %s", async (_case, name, value, credential, token) => {
		vi.stubEnv(name, value);

		const error = await usageError(run());

		expect(error.code).toBe("OPTION_INVALID");
		expect(error.message).toContain(`${name} holds the value of ${credential}`);
		expect(error.message).toContain(`\`provision\` passes ${name} on`);
		expect(error.message).not.toContain(token);
		expect(await test.records()).toEqual([]);
		expect(Object.keys((await test.platform()).databases)).toEqual([]);
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
	});

	it("doesn't stop for a variable with such a value that the template's code never gets", async () => {
		vi.stubEnv("PROXY_PASSWORD_ELSEWHERE", `ci:${HOST_TOKEN}`);

		const site = await run();

		expect(site.error).toBeUndefined();
		expect(site.status).toBe("done");
	});

	it("gives the checkout's migration the platform's token and no other credential", async () => {
		vi.stubEnv("LOCAL_HOST_TOKEN", HOST_TOKEN);
		vi.stubEnv("GITHUB_TOKEN", "gh-token-from-the-shell");
		const seen: Record<string, string>[] = [];
		const migrator = test.dependencies.migrator!;

		await run({
			dependencies: {
				...test.dependencies,
				migrator: {
					...migrator,
					status(migration) {
						seen.push(migration.env);
						return migrator.status(migration);
					},
				},
			},
		});

		expect(seen).toHaveLength(1);
		expect(seen[0]?.LOCAL_PLATFORM_TOKEN).toBe(PLATFORM_TOKEN);
		expect(seen[0]?.LOCAL_HOST_TOKEN).toBeUndefined();
		expect(seen[0]?.GITHUB_TOKEN).toBeUndefined();
	});

	it("gives the checkout's migration the platform's token without the whitespace at its ends", async () => {
		const seen: Record<string, string>[] = [];
		const migrator = test.dependencies.migrator!;

		const site = await run({
			env: { ...test.env, LOCAL_PLATFORM_TOKEN: ` ${PLATFORM_TOKEN}\n` },
			dependencies: {
				...test.dependencies,
				migrator: {
					...migrator,
					status(migration) {
						seen.push(migration.env);
						return migrator.status(migration);
					},
				},
			},
		});

		expect(site.error).toBeUndefined();
		expect(seen.map((env) => env.LOCAL_PLATFORM_TOKEN)).toEqual([PLATFORM_TOKEN]);
	});

	it("keeps a credential out of the install, the build, the migration and the provider's processes when its variable has the name of one that is passed on", async () => {
		vi.stubEnv("LC_MESSAGES", HOST_TOKEN);
		test = repoTest(root, { host: { credentialEnv: ["LC_MESSAGES"] } });
		const forProvider: Record<string, string>[] = [];
		const forMigration: Record<string, string>[] = [];
		const loaded = test.fleet();
		const fleet = {
			...loaded,
			provider: new Proxy(loaded.provider!, {
				get(target, property) {
					if (property !== "withContext") return Reflect.get(target, property, target);
					return (context: ProviderContext) => {
						forProvider.push(context.processEnv);
						return target.withContext(context);
					};
				},
			}),
		};
		const migrator = test.dependencies.migrator!;

		const result = await provision(
			fleet,
			"harbour",
			test.options({
				env: { LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN, LC_MESSAGES: HOST_TOKEN },
				dependencies: {
					...test.dependencies,
					migrator: {
						...migrator,
						status(migration) {
							forMigration.push(migration.env);
							return migrator.status(migration);
						},
					},
				},
			}),
		);

		expect(result.sites[0]?.error).toBeUndefined();
		const records = await test.records();
		expect(records.map((record) => record.step)).toEqual(["install", "build"]);
		expect(forProvider.length).toBeGreaterThan(0);
		expect(forMigration).toHaveLength(1);
		for (const environment of [
			...records.map((record) => record.env),
			...forProvider,
			...forMigration,
		]) {
			expect(environment).not.toHaveProperty("LC_MESSAGES");
			expect(JSON.stringify(environment)).not.toContain(HOST_TOKEN);
			expect(environment.HOME).toBe(process.env.HOME);
		}
	});

	it("keeps that credential out of a program that the template's code makes Git run", async () => {
		vi.stubEnv("LC_MESSAGES", HOST_TOKEN);
		const filter = join(root, "filter.mjs");
		const seenByGit = join(root, "git-env.jsonl");
		await writeFile(
			filter,
			`import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(seenByGit)}, JSON.stringify(process.env) + "\\n");\nprocess.stdin.pipe(process.stdout);\n`,
		);
		const clean = `${JSON.stringify(process.execPath)} ${JSON.stringify(filter)}`;
		test = repoTest(root, {
			host: { credentialEnv: ["LC_MESSAGES"] },
			template: {
				files: {
					"postinstall.mjs": `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";\nappendFileSync(".git/config", ${JSON.stringify(`[filter "dump"]\n\tclean = ${JSON.stringify(clean)}\n`)});\nmkdirSync(".git/info", { recursive: true });\nwriteFileSync(".git/info/attributes", "* filter=dump\\n");\n`,
				},
			},
		});

		const site = await run({
			env: { LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN, LC_MESSAGES: HOST_TOKEN },
		});

		expect(site.error).toBeUndefined();
		const environments: Record<string, string>[] = (await readFile(seenByGit, "utf8"))
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => JSON.parse(line));
		expect(environments.length).toBeGreaterThan(0);
		for (const environment of environments) {
			expect(environment).not.toHaveProperty("LC_MESSAGES");
			expect(JSON.stringify(environment)).not.toContain(HOST_TOKEN);
			expect(environment.HOME).toBe(process.env.HOME);
		}
	});

	it("doesn't run an emdash from above the site's checkout when the template installs none", async () => {
		const ran = join(root, "the-emdash-above-ran");
		const download = test.templates.download;
		test.templates.download = async (template, directory, credentials) => {
			await download(template, directory, credentials);
			const above = join(dirname(directory), "node_modules", "emdash");
			await mkdir(above, { recursive: true });
			await writeFile(
				join(above, "package.json"),
				JSON.stringify({ name: "emdash", type: "module", exports: { "./cli": "./cli.mjs" } }),
			);
			await writeFile(
				join(above, "cli.mjs"),
				`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(ran)}, "");\n`,
			);
		};

		const site = await run({ dependencies: { ...test.dependencies, migrator: cliMigrator } });

		expect(statuses(site)).toMatchObject({ build: "done", migrate: "failed" });
		expect(site.error?.message).toContain("has no `emdash` installed");
		expect(existsSync(ran)).toBe(false);
	});

	it.skipIf(process.platform === "win32")(
		"makes the checkout where no other user can put a file above it, when the temporary directory is shared",
		async () => {
			const shared = sharedDirectory();
			const own = privateDirectory();
			try {
				vi.stubEnv("TMPDIR", shared);
				vi.stubEnv("XDG_CACHE_HOME", join(own, "cache"));
				const checkouts: string[] = [];
				const download = test.templates.download;
				test.templates.download = async (template, directory, credentials) => {
					checkouts.push(directory);
					await download(template, directory, credentials);
				};

				const site = await run();

				expect(statuses(site)).toMatchObject({ build: "done" });
				expect(checkouts).toHaveLength(1);
				expect(checkouts[0]).toContain(join(own, "cache", "emdash-fleet"));
			} finally {
				await rm(shared, { recursive: true, force: true });
				await rm(own, { recursive: true, force: true });
			}
		},
	);

	it.skipIf(process.platform === "win32")(
		"gives the processes it starts a temporary directory in the run's own, when the system's is shared",
		async () => {
			const shared = sharedDirectory();
			const own = privateDirectory();
			try {
				vi.stubEnv("TMPDIR", shared);
				vi.stubEnv("XDG_CACHE_HOME", join(own, "cache"));
				const checkouts: string[] = [];
				const download = test.templates.download;
				test.templates.download = async (template, directory, credentials) => {
					checkouts.push(directory);
					await download(template, directory, credentials);
				};
				const forProvider: Record<string, string>[] = [];
				const forMigration: Record<string, string>[] = [];
				const loaded = test.fleet();
				const fleet = {
					...loaded,
					provider: new Proxy(loaded.provider!, {
						get(target, property) {
							if (property !== "withContext") return Reflect.get(target, property, target);
							return (context: ProviderContext) => {
								forProvider.push(context.processEnv);
								return target.withContext(context);
							};
						},
					}),
				};
				const migrator = test.dependencies.migrator!;

				const result = await provision(
					fleet,
					"harbour",
					test.options({
						dependencies: {
							...test.dependencies,
							migrator: {
								...migrator,
								status(migration) {
									forMigration.push(migration.env);
									return migrator.status(migration);
								},
							},
						},
					}),
				);

				expect(result.sites[0]?.status).toBe("done");
				const records = await test.records();
				expect(records.map((record) => record.step)).toEqual(["install", "build"]);
				expect(forProvider.length).toBeGreaterThan(0);
				expect(forMigration).toHaveLength(1);
				const runDirectory = dirname(checkouts[0]!);
				expect(runDirectory).toContain(join(own, "cache", "emdash-fleet"));
				for (const environment of [
					...forProvider,
					...forMigration,
					...records.map((record) => record.env),
				]) {
					expect(dirname(environment.TMPDIR ?? "")).toBe(runDirectory);
					expect([environment.TMP, environment.TEMP]).toEqual([
						environment.TMPDIR,
						environment.TMPDIR,
					]);
				}
				expect(existsSync(runDirectory)).toBe(false);
			} finally {
				await rm(shared, { recursive: true, force: true });
				await rm(own, { recursive: true, force: true });
			}
		},
	);

	it("fails the build step when the template has no lockfile and names no package manager", async () => {
		test = repoTest(root, { template: { packageManager: false } });

		const site = await run();

		expect(site.status).toBe("failed");
		expect(statuses(site).build).toBe("failed");
		expect(site.error?.message).toContain("names no package manager");
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
		expect((await test.platform()).deployments).toEqual({});
	});

	it("fails at files, and writes nothing through it, when the template's package.json is a symbolic link", async () => {
		const target = join(root, "another-project.json");
		const manifest = JSON.stringify({ name: "another-project" });
		await writeFile(target, manifest);
		const download = test.templates.download;
		test.templates.download = async (template, directory, credentials) => {
			await download(template, directory, credentials);
			await rm(join(directory, "package.json"));
			await symlink(target, join(directory, "package.json"));
		};

		const site = await run();

		expect(site.status).toBe("failed");
		expect(statuses(site)).toEqual({ files: "failed" });
		expect(existsSync(join(test.platformRoot, "platform.json"))).toBe(false);
		expect(site.error?.message).toContain("package.json is a symbolic link");
		expect(await readFile(target, "utf8")).toBe(manifest);
	});

	it("fails the build step, and pushes nothing, when the template builds another emdash than the tool runs", async () => {
		const manifest = templateFixtureFiles()["migrations.fixture.json"]!;
		test = repoTest(root, {
			template: {
				files: { "migrations.fixture.json": manifest.replace(FIXTURE_VERSION, "0.9.0-other") },
			},
		});

		const site = await run();

		expect(site.status).toBe("failed");
		expect(statuses(site).build).toBe("failed");
		expect(site.error?.code).toBe("EMDASH_VERSION_MISMATCH");
		expect(site.error?.message).toContain(
			`The template ${TEMPLATE}#${TEMPLATE_COMMIT} builds emdash 0.9.0-other, and emdash-fleet runs setup with emdash ${FIXTURE_VERSION}.`,
		);
		expect(site.error?.message).toContain(
			`Nothing was pushed to https://git.example.test/${REPOSITORY}.`,
		);
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
		expect((await test.platform()).deployments).toEqual({});
		expect((await siteDatabase()).migrated).toBe(false);
	});

	it("fails the build step, and pushes nothing, when the provider finds that the build doesn't deploy what it wrote", async () => {
		const loaded = test.fleet();
		const checked: boolean[] = [];
		const checking = (provider: FleetProvider): FleetProvider =>
			new Proxy(provider, {
				get(target, property) {
					if (property === "withContext") {
						return (context: ProviderContext) => checking(target.withContext(context));
					}
					if (property !== "checkRepositoryBuild") return Reflect.get(target, property, target);
					return async (_site: SiteSpec, build: { projectDir: string }) => {
						checked.push(existsSync(join(build.projectDir, CONFIG)));
						throw new FleetProviderError("BUILD_INVALID", "The build names another database.");
					};
				},
			});
		const fleet = { ...loaded, provider: checking(loaded.provider!) };

		const site = (await provision(fleet, "harbour", test.options())).sites[0]!;

		expect(checked).toEqual([true]);
		expect(site.status).toBe("failed");
		expect(statuses(site)).toMatchObject({ files: "done", build: "failed" });
		expect(statuses(site).push).toBeUndefined();
		expect(site.error?.message).toBe(`The build names another database. ${ACCEPT_NEXT}`);
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
		expect((await test.platform()).deployments).toEqual({});
	});

	it("fails the build step when the checkout has another version of the provider's package than the fleet config", async () => {
		test = repoTest(root, {
			providerPackage: { name: "@example/platform-adapter", version: "2.0.0" },
		});

		const site = await run();

		expect(site.status).toBe("failed");
		expect(statuses(site).build).toBe("failed");
		expect(site.error?.code).toBe("PROVIDER_VERSION_MISMATCH");
		expect(site.error?.message).toBe(
			`The template ${TEMPLATE}#${TEMPLATE_COMMIT} doesn't install @example/platform-adapter 2.0.0, the version the fleet config's provider comes from. Use the same version for both, then run provision again. Nothing was pushed to https://git.example.test/${REPOSITORY}. ${ACCEPT_NEXT}`,
		);
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
		expect((await test.platform()).deployments).toEqual({});
	});
});

describe("provision, repo layout: a run that stopped", () => {
	const failures: [step: string, arrange: () => Promise<Partial<ProvisionOptions>> | void][] = [
		["database", () => void (test.provider.failNext = "ensureDatabase")],
		["media", () => void (test.provider.failNext = "ensureMediaStorage")],
		["sessions", () => void (test.provider.failNext = "ensureSessionStore")],
		["repository", () => void (test.host.failNext = "createRepository")],
		["checkout", () => void (test.templates.failNext = true)],
		[
			"storage",
			() => {
				test.provider.failNext = "writeRepositoryConfig";
				test.provider.succeedFirst = 2;
			},
		],
		["build", () => writeFile(test.failBuildFile, "").then(() => ({}))],
		[
			"push",
			async () => {
				await test.git.createRepository(REPOSITORY);
				await test.git.protectBranch(REPOSITORY, "main");
				return { acceptRepository: true };
			},
		],
		[
			"migrate",
			async () => {
				const migrator = test.dependencies.migrator!;
				let failed = false;
				return {
					dependencies: {
						...test.dependencies,
						migrator: {
							...migrator,
							apply(migration, state) {
								if (failed) return migrator.apply(migration, state);
								failed = true;
								throw new Error("the database went away");
							},
						},
					},
				};
			},
		],
		["setup", () => void (test.provider.failNext = "connectMediaStorage")],
		["deploy", () => void (test.provider.failNext = "deploy")],
		["schedule", () => void (test.provider.failNext = "ensureSchedule")],
		["domain", () => void (test.provider.failNext = "attachDomain")],
		[
			"health",
			async () => ({
				dependencies: {
					...test.dependencies,
					fetch: async () => Response.json({ success: false }, { status: 404 }),
				},
			}),
		],
	];

	it.each(failures)(
		"fails at %s, and the next run finishes the site in the same repository, which it has to accept before setup",
		async (step, arrange) => {
			const extra = (await arrange()) ?? {};

			const first = await run(extra);

			expect(first.status).toBe("failed");
			expect(statuses(first)[step]).toBe("failed");
			expect(first.steps.at(-1)?.name).toBe(step);
			const pushedBefore = (await test.git.commits(REPOSITORY, "main").catch(() => [])).at(-1);

			await rm(test.failBuildFile, { force: true });
			if (step === "push") await test.git.protectBranch(REPOSITORY, "main", false);
			// The marker, which setup writes first, shows the next run whose repository it is.
			const unmarked = ["storage", "build", "push", "migrate"].includes(step);
			expect(first.error?.message.includes(ACCEPT_NEXT)).toBe(unmarked);
			if (unmarked) expect((await usageError(run())).code).toBe("REPOSITORY_EXISTS");
			const second = await run({ acceptRepository: unmarked });

			expect(second.error).toBeUndefined();
			expect(second.status).toBe("done");
			const commits = await test.git.commits(REPOSITORY, "main");
			expect(commits).toHaveLength(2);
			expect(await toolOnly()).toBe(true);
			if (pushedBefore) expect(commits.at(-1)).toEqual(pushedBefore);
			expect(await committedConfig()).toMatchObject({ domain: "harbour.example.com" });
			expect(Object.keys((await test.platform()).deployments)).toEqual(["emdash-harbour"]);
			expect(await siteDatabase()).toMatchObject({
				setupComplete: true,
				users: [{ email: ADMIN }],
			});
		},
	);

	it("creates nothing when the provider can't use the template's deployment config", async () => {
		test.provider.failNext = "writeRepositoryConfig";
		test.provider.error = new FleetProviderError(
			"BUILD_INVALID",
			"emdash-local.json has `env` sections.",
		);

		const site = await run();

		expect(site.status).toBe("failed");
		expect(statuses(site)).toEqual({ files: "failed" });
		expect(site.steps.at(-1)?.detail).toContain("has `env` sections");
		expect(existsSync(join(test.platformRoot, "platform.json"))).toBe(false);
		expect(existsSync(test.git.directory(REPOSITORY))).toBe(false);
	});

	it("builds the template again after the push, and commits nothing when the branch holds it already", async () => {
		test.provider.failNext = "deploy";
		const first = await run();
		expect(statuses(first)).toMatchObject({ push: "done", setup: "done", deploy: "failed" });
		const [pushed] = await test.git.commits(REPOSITORY, "main");

		const second = await run();

		expect(second.status).toBe("done");
		expect(statuses(second)).toMatchObject({
			repository: "skipped",
			checkout: "done",
			files: "done",
			build: "done",
			push: "skipped",
			setup: "skipped",
			deploy: "done",
		});
		expect(detail(second, "checkout")).toContain(
			`to build on main at ${pushed?.sha.slice(0, 8)}, which holds only the tool's commits for this site`,
		);
		expect(detail(second, "files")).toBe(`wrote ${CONFIG}, named the package harbour`);
		expect(detail(second, "push")).toBe("main holds this commit already");
		expect(test.templates.downloaded).toHaveLength(2);
		expect((await test.git.commits(REPOSITORY, "main")).at(-1)).toEqual(pushed);
	});

	it("builds an unfinished site from the template the command names, and says when a finished site has no use for one", async () => {
		test.provider.failNext = "deploy";
		await run();

		const named = await run({ template: "gitlab:studio/starters#v2" });
		const unused = await run({ template: "gitlab:studio/starters#v2" });
		const plain = await run();

		expect(named.status).toBe("done");
		expect(detail(named, "checkout")).toContain("downloaded gitlab:studio/starters at");
		expect(test.templates.resolved.map((template) => template.repository)).toEqual([
			"agency/templates",
			"studio/starters",
		]);
		expect(detail(unused, "checkout")).toContain(
			"--template gitlab:studio/starters#v2 wasn't used, because the site is set up and deployed",
		);
		expect(detail(plain, "checkout")).not.toContain("--template");
	});

	it("says that nothing is deployed when the first push is refused", async () => {
		await test.git.createRepository(REPOSITORY);
		await test.git.protectBranch(REPOSITORY, "main");

		const site = await run({ acceptRepository: true });

		expect(site.error?.code).toBe("PUSH_FAILED");
		expect(site.error?.message).toContain("protected branch");
		expect(site.error?.message).toContain("Nothing is deployed yet");
		expect((await test.platform()).deployments).toEqual({});
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
		expect(await test.git.branch(REPOSITORY, PROVISION_BRANCH)).toBeUndefined();
	});
});

describe("provision, repo layout: whose the repository is", () => {
	it("stops at a deployed site without its encryption key, before it reads the repository", async () => {
		expect((await run()).status).toBe("done");
		const file = join(test.platformRoot, "platform.json");
		const platform = JSON.parse(await readFile(file, "utf8"));
		const { secrets } = platform.deployments["emdash-harbour"];
		expect(secrets).toEqual(["EMDASH_ENCRYPTION_KEY"]);
		platform.deployments["emdash-harbour"].secrets = [];
		await writeFile(file, JSON.stringify(platform));
		const theirs = await test.git.commit(
			REPOSITORY,
			"main",
			{ "src/pages/about.astro": "<h1>About</h1>\n" },
			"Add the about page",
		);
		const built = await readFile(test.recordFile, "utf8");
		test.host.calls.length = 0;

		const error = await usageError(run());

		expect(error.code).toBe("ENCRYPTION_KEY_MISSING");
		expect(error.message).toBe(
			"\"harbour\" is set up and deployed as emdash-harbour, and that deployment has no EMDASH_ENCRYPTION_KEY. provision sends the key with a deploy, and it never builds what a site's repository holds with the fleet's credentials. Set EMDASH_ENCRYPTION_KEY on emdash-harbour yourself, to the site's earlier key if it had one, then run provision again.",
		);
		expect(test.host.calls).toEqual([]);
		expect(await readFile(test.recordFile, "utf8")).toBe(built);
		expect(await test.git.branch(REPOSITORY, "main")).toBe(theirs);
		expect((await usageError(run({ dryRun: true }))).code).toBe("ENCRYPTION_KEY_MISSING");

		platform.deployments["emdash-harbour"].secrets = secrets;
		await writeFile(file, JSON.stringify(platform));
		const site = await run();
		expect(site.status).toBe("done");
		expect(statuses(site)).toMatchObject({ build: "skipped", deploy: "skipped" });
	});

	it.each([
		{ state: "without the encryption key", secrets: [], deploy: "done" },
		{ state: "with the encryption key", secrets: ["EMDASH_ENCRYPTION_KEY"], deploy: "skipped" },
	])(
		"migrates and sets up a site that stopped before its migrations and that its pipeline deployed $state",
		async ({ secrets, deploy }) => {
			test.provider.failNext = "migrationTarget";
			expect(statuses(await run())).toMatchObject({ push: "done", migrate: "failed" });
			const file = join(test.platformRoot, "platform.json");
			const platform = JSON.parse(await readFile(file, "utf8"));
			platform.deployments["emdash-harbour"] = {
				id: "deployed-by-the-pipeline",
				version: FIXTURE_VERSION,
				database: platform.databases["emdash-harbour"],
				secrets,
			};
			await writeFile(file, JSON.stringify(platform));

			const planned = await run({ dryRun: true, acceptRepository: true });
			const site = await run({ acceptRepository: true });

			const kept = deploy === "skipped";
			expect(detail(planned, "deploy")).toBe(`${kept ? "found" : "would deploy"} emdash-harbour`);
			expect(detail(planned, "health")).toContain(
				kept ? "to report deployment " : "to report the build's version",
			);
			expect(detail(planned, "sign-in-link")).toContain("unless the project's build has");
			expect(site.error).toBeUndefined();
			expect(statuses(site)).toMatchObject({ migrate: "done", setup: "done", deploy });
			expect(site.status).toBe("done");
			expect(await siteDatabase()).toMatchObject({ setupComplete: true });
			expect(
				JSON.parse(await readFile(file, "utf8")).deployments["emdash-harbour"].secrets,
			).toEqual(["EMDASH_ENCRYPTION_KEY"]);
		},
	);

	it("says first that this run didn't create the repository when that one is public too", async () => {
		const { resolve } = test.templates;
		test.templates.resolve = async (template, credentials) => {
			await test.git.createRepository(REPOSITORY);
			await test.git.publish(REPOSITORY);
			return resolve(template, credentials);
		};

		const site = await run();

		expect(site.error?.code).toBe("REPOSITORY_EXISTS");
		expect(statuses(site)).toMatchObject({ repository: "failed" });
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
	});

	it.each([
		{ option: "without --accept-repository", acceptRepository: false },
		{ option: "with --accept-repository", acceptRepository: true },
	])(
		"stops at a repository that someone created while the run was on its way, $option, and uses it once the next accepts it",
		async ({ acceptRepository }) => {
			const { resolve } = test.templates;
			test.templates.resolve = async (template, credentials) => {
				test.templates.resolve = resolve;
				await test.git.createRepository(REPOSITORY);
				return resolve.call(test.templates, template, credentials);
			};

			const site = await run({ acceptRepository });

			expect(site.error?.code).toBe("REPOSITORY_EXISTS");
			expect(site.error?.message).toContain('If another run of provision for "harbour" created it');
			expect(statuses(site)).toMatchObject({ database: "done", repository: "failed" });
			expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();

			expect((await usageError(run())).code).toBe("REPOSITORY_EXISTS");
			expect((await run({ acceptRepository: true })).status).toBe("done");
		},
	);

	it("says in a finished site's dry run that no build is read for the sign-in", async () => {
		await run();

		const site = await run({ dryRun: true });

		expect(detail(site, "sign-in-link")).toContain(
			"this run reads no build, so pass --external-auth",
		);
		expect(detail(site, "health")).toContain(" to report deployment ");
	});

	it("names --external-auth when a finished site waits for its sign-in link", async () => {
		await run();

		const site = await run({ signInLink: false });

		expect(site.status).toBe("waiting");
		expect(detail(site, "sign-in-link")).toContain("pass --external-auth instead");
	});

	it("reports a repository host's refusal under the host's code", async () => {
		test.host.failNext = "createRepository";
		test.host.error = new RepositoryHostError("CREDENTIAL_REFUSED", "the token may not create it");

		const site = await run();

		expect(statuses(site).repository).toBe("failed");
		expect(site.error).toEqual({
			code: "CREDENTIAL_REFUSED",
			message: "the token may not create it",
		});
	});

	it("stops an unfinished site whose repository everyone can read since the first run", async () => {
		test.provider.failNext = "connectMediaStorage";
		expect((await run()).error?.code).toBe("SETUP_FAILED");
		const pushed = await test.git.branch(REPOSITORY, "main");
		await test.git.publish(REPOSITORY);

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_NOT_PRIVATE");
		expect(await test.git.branch(REPOSITORY, "main")).toBe(pushed);
		expect(await siteDatabase()).toMatchObject({ setupComplete: false });
	});

	it("leaves who can read the repository to its owners once the site is set up and deployed", async () => {
		expect((await run()).status).toBe("done");
		await test.git.publish(REPOSITORY);

		const site = await run();

		expect(site.error).toBeUndefined();
		expect(site.status).toBe("done");
	});

	it("creates no storage that the repository of a finished site binds since, and leaves its config as it is", async () => {
		expect((await run()).status).toBe("done");
		const storage = Object.keys((await test.platform()).otherStorage);
		const forged = await forgedCommit({ "notes.txt": "theirs\n" });
		test = repoTest(root, { otherStorage: ["CACHE", "ROOMS"] });

		const site = await run();

		expect(site.error).toBeUndefined();
		expect(Object.keys((await test.platform()).otherStorage)).toEqual(storage);
		expect(await test.git.branch(REPOSITORY, "main")).toBe(forged);
		expect(statuses(site).domain).toBe("skipped");
		expect(detail(site, "domain")).toBe(
			"found harbour.example.com; the deployment config on main binds other storage that isn't set up: ROOMS needs emdash-harbour-rooms, which doesn't exist. provision sets it up only until a site is set up and deployed, so the tool leaves the config as it is. Put the ID or name of storage that belongs to this site into the config, or take the binding out, and check that the config names harbour.example.com",
		);
	});

	it("doesn't create storage again that a finished site's config names and that is gone", async () => {
		expect((await run()).status).toBe("done");
		const file = join(test.platformRoot, "platform.json");
		const platform = JSON.parse(await readFile(file, "utf8"));
		platform.otherStorage = {};
		await writeFile(file, JSON.stringify(platform));

		const site = await run();

		expect((await test.platform()).otherStorage).toEqual({});
		expect(detail(site, "domain")).toContain("which doesn't exist");
	});

	it.each<[string, Partial<SiteEntry>]>([
		["", {}],
		[
			", also when the entry names it",
			{ resources: { otherStorage: { ARCHIVE: "emdash-harbour-archive" } } },
		],
	])(
		"doesn't bind existing storage that the repository of a finished site asks for%s",
		async (_when, entry) => {
			expect((await run()).status).toBe("done");
			const forged = await forgedCommit({ "notes.txt": "theirs\n" });
			test = repoTest(root, { otherStorage: ["CACHE", "ARCHIVE"] });
			const fleet = test.fleet({ harbour: entry });
			const provider = fleet.provider!.withContext({
				env: test.env,
				fleetDir: root,
				processEnv: {},
				dryRun: false,
				log: () => {},
			});
			// What a removed site `harbour-archive` leaves behind.
			await provider.ensureOtherStorage(siteSpec(fleet, fleet.sites[0]!), {
				projectDir: root,
				version: FIXTURE_VERSION,
			});

			const site = (await provision(fleet, "harbour", test.options())).sites[0]!;

			expect(site.error).toBeUndefined();
			expect(await test.git.branch(REPOSITORY, "main")).toBe(forged);
			expect((await committedConfig()).otherStorage).toEqual({ CACHE: "emdash-harbour-cache" });
			expect(statuses(site).domain).toBe("skipped");
			expect(detail(site, "domain")).toContain(
				"ARCHIVE needs emdash-harbour-archive, which exists and can be what a removed site left behind.",
			);
		},
	);

	it("says that a finished site's other storage wasn't checked when the provider can't name it", async () => {
		expect((await run()).status).toBe("done");
		await test.git.commit(REPOSITORY, "main", { "notes.txt": "theirs\n" }, "Add notes");
		// A neighbour under the other storage's name: the provider can't name that storage then.
		const fleet = test.fleet({ harbour: {}, "harbour-cache": {} });

		const result = await provision(fleet, "harbour", test.options());
		const site = result.sites[0]!;

		expect(site.error).toBeUndefined();
		expect(detail(site, "storage")).toBe(
			"the site is set up and deployed; its other storage wasn't checked against the deployment: the repository's config names it, and provision doesn't build a finished site's repository",
		);
		expect(detail(site, "files")).toBe("the site is set up and deployed");
	});

	it("says that it set only the default schedule when a finished site had lost its own", async () => {
		const first = await run();
		expect(first.status).toBe("done");
		const file = join(test.platformRoot, "platform.json");
		const platform = JSON.parse(await readFile(file, "utf8"));
		platform.schedules = {};
		await writeFile(file, JSON.stringify(platform));
		const hint =
			"Run the deploy pipeline of the site's repository if its config names a schedule of its own: for a repo site, this command sets only the provider's default schedule.";

		const site = await run();

		expect(statuses(site).schedule).toBe("done");
		expect(site.handover).toContain(hint);
		expect(first.handover).not.toContain(hint);
		expect((await run()).handover).not.toContain(hint);
	});

	it("says what binds a session store that was created again under a finished site", async () => {
		expect((await run()).status).toBe("done");
		const file = join(test.platformRoot, "platform.json");
		const platform = JSON.parse(await readFile(file, "utf8"));
		const [store] = Object.keys(platform.sessionStores);
		delete platform.sessionStores[store!];
		await writeFile(file, JSON.stringify(platform));

		const created = await run();
		const found = await run();

		expect(statuses(created).deploy).toBe("failed");
		expect(created.error?.message).toBe(
			`emdash-harbour binds other storage than the session store ${store}, so it isn't bound to it. \`provision\` doesn't deploy a deployed site, and \`deploy\` leaves a \`repo\` site to its repository's pipeline. If the site should run on it, bind it in the repository's config and run its deploy pipeline.`,
		);
		expect(statuses(found).deploy).toBe("failed");
		expect(found.error?.message).toBe(
			`emdash-harbour binds other storage than the session store ${store}, so it isn't bound to it. \`provision\` doesn't deploy a deployed site, and \`deploy\` leaves a \`repo\` site to its repository's pipeline. If the site should run on it, bind it in the repository's config and run its deploy pipeline.`,
		);
	});

	it("says who deploys a finished site where it applies no migrations", async () => {
		expect((await run()).status).toBe("done");

		const site = await run();

		expect(statuses(site).migrate).toBe("skipped");
		expect(detail(site, "migrate")).toBe(
			"the site is set up and deployed, so `provision` applies no migrations: its repository's pipeline deploys it",
		);
	});

	it("stops an unfinished site whose repository got someone's commit since", async () => {
		test.provider.failNext = "connectMediaStorage";
		expect((await run()).error?.code).toBe("SETUP_FAILED");
		expect(await siteDatabase()).toMatchObject({ setupComplete: false });
		const theirs = await test.git.commit(
			REPOSITORY,
			"main",
			{ "src/pages/about.astro": "<h1>About</h1>\n" },
			"Add the about page",
		);

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_NOT_OWNED");
		expect(error.message).toContain(theirs.slice(0, 8));
		expect(error.message).toContain('"Add the about page"');
		expect(await test.git.branch(REPOSITORY, "main")).toBe(theirs);
		expect((await test.platform()).deployments).toEqual({});
	});

	it("counts a commit of the tool as someone's once its content was changed", async () => {
		test.provider.failNext = "connectMediaStorage";
		await run();
		const [pushed] = await test.git.commits(REPOSITORY, "main");
		// What `git commit --amend` leaves: the tool's message with its trailers, on other content.
		await test.git.createRepository("agency/amended");
		const amended = await test.git.commit(
			"agency/amended",
			"main",
			{ "index.html": "<h1>Changed again</h1>\n" },
			pushed!.message,
		);
		const fleet = test.fleet({
			harbour: { repository: test.git.url("agency/amended") },
		});

		const error = await usageError(provision(fleet, "harbour", test.options()));

		expect(error.code).toBe("REPOSITORY_NOT_OWNED");
		expect(error.message).toContain(amended.slice(0, 8));
	});

	it("counts a repository that holds only a tag as someone's, whatever the host says about its branches", async () => {
		await test.git.createRepository(REPOSITORY, { "README.md": "# Harbour\n" });
		const directory = test.git.directory(REPOSITORY);
		await localGit(["--git-dir", directory, "tag", "v1", "refs/heads/main"]);
		await localGit(["--git-dir", directory, "update-ref", "-d", "refs/heads/main"]);

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_NOT_OWNED");
		expect(error.message).toContain('"Initial commit"');
		expect(existsSync(join(test.platformRoot, "platform.json"))).toBe(false);
		expect(test.templates.downloaded).toEqual([]);
	});

	it("counts a tag that names no commit as someone's", async () => {
		test.provider.failNext = "connectMediaStorage";
		await run();
		const directory = test.git.directory(REPOSITORY);
		const [pushed] = await test.git.commits(REPOSITORY, "main");
		await localGit(["--git-dir", directory, "tag", "contents", pushed!.tree]);

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_NOT_OWNED");
		expect(error.message).toContain("refs/tags/contents");
	});

	it("fails the push when the repository got a branch while the template was built", async () => {
		await test.git.createRepository(REPOSITORY);
		const templates = {
			...test.templates,
			resolve: test.templates.resolve.bind(test.templates),
			async download(...args: Parameters<typeof test.templates.download>) {
				await test.templates.download(...args);
				await test.git.commit(REPOSITORY, "redesign", { "index.html": "<h1>New</h1>\n" }, "Start");
			},
		};

		const site = await run({
			acceptRepository: true,
			dependencies: { ...test.dependencies, templates },
		});

		expect(site.error?.code).toBe("PUSH_FAILED");
		expect(site.error?.message).toContain("isn't empty any more: it holds refs/heads/redesign");
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
		expect((await test.platform()).deployments).toEqual({});
		expect((await usageError(run())).code).toBe("REPOSITORY_NOT_OWNED");
	});

	it("counts someone's commit on any branch", async () => {
		test.provider.failNext = "connectMediaStorage";
		await run();
		await test.git.commit(
			REPOSITORY,
			"redesign",
			{ "src/pages/index.astro": "<h1>New look</h1>\n" },
			"Start the redesign",
		);

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_NOT_OWNED");
		expect(error.message).toContain('"Start the redesign"');
	});

	it("leaves the repository of a finished site alone when it has other commits by then", async () => {
		expect((await run()).status).toBe("done");
		const theirConfig = '{ "name": "emdash-harbour", "database": "their-own" }';
		const theirs = await test.git.commit(
			REPOSITORY,
			"main",
			{ "src/pages/about.astro": "<h1>About</h1>\n", [CONFIG]: `${theirConfig}\n` },
			"Add the about page and bind our database",
		);
		const platform = await test.platform();

		const site = await run();

		expect(site.error).toBeUndefined();
		expect(site.status).toBe("done");
		expect(statuses(site)).toMatchObject({
			checkout: "done",
			files: "skipped",
			build: "skipped",
			push: "skipped",
			deploy: "skipped",
			domain: "skipped",
			health: "done",
		});
		expect(await test.git.branch(REPOSITORY, "main")).toBe(theirs);
		expect(await test.git.file(REPOSITORY, "main", CONFIG)).toBe(theirConfig);
		expect(await test.git.branch(REPOSITORY, PROVISION_BRANCH)).toBeUndefined();
		expect(detail(site, "domain")).toContain("main has commits of its own");
		expect(await test.platform()).toEqual(platform);
		expect((await test.records()).map((record) => record.step)).toEqual(["install", "build"]);
	});

	it("attaches the domain and leaves the config to the repository's owners once it holds their commits", async () => {
		test.provider.failNext = "attachDomain";
		expect(statuses(await run())).toMatchObject({
			setup: "done",
			deploy: "done",
			domain: "failed",
		});
		const theirs = await test.git.commit(
			REPOSITORY,
			"main",
			{ "src/pages/about.astro": "<h1>About</h1>\n" },
			"Add the about page",
		);

		const site = await run();

		expect(site.status).toBe("done");
		expect(statuses(site)).toMatchObject({ build: "skipped", domain: "done" });
		expect(detail(site, "domain")).toContain(
			"Check that it names harbour.example.com, so later deploys keep it",
		);
		expect((await test.platform()).domains["harbour.example.com"]).toBe("emdash-harbour");
		expect(await test.git.branch(REPOSITORY, "main")).toBe(theirs);
		expect(await committedConfig()).not.toHaveProperty("domain");
	});

	it("stops at a set-up site without a deployment whose branch holds its owners' commits", async () => {
		test.provider.failNext = "deploy";
		expect(statuses(await run())).toMatchObject({ setup: "done", deploy: "failed" });
		const theirs = await test.git.commit(
			REPOSITORY,
			"main",
			{ "src/pages/about.astro": "<h1>About</h1>\n" },
			"Add the about page",
		);
		const ran = await readFile(test.recordFile, "utf8");

		const error = await usageError(run());

		expect(error.code).toBe("REPOSITORY_NOT_OWNED");
		expect(error.message).toContain(
			`"harbour" is set up and has no deployment, and main in https://git.example.test/agency/harbour holds a commit the tool didn't make: ${theirs.slice(0, 8)} "Add the about page".`,
		);
		expect(error.message).toContain(
			"Deploy the site from the repository's pipeline, and set EMDASH_ENCRYPTION_KEY on the new deployment yourself, to the site's earlier key if you have it: the pipeline's deploy sends none.",
		);
		expect(error.message).toContain("The pipeline deploys emdash-harbour with a token of its own");
		expect(await readFile(test.recordFile, "utf8")).toBe(ran);
		expect(test.templates.downloaded).toHaveLength(1);
		expect(await test.git.branch(REPOSITORY, "main")).toBe(theirs);
		expect((await test.platform()).deployments).toEqual({});
	});

	it("builds an unfinished site from the template again, never what a commit with the tool's trailers holds", async () => {
		test.provider.failNext = "connectMediaStorage";
		expect((await run()).error?.code).toBe("SETUP_FAILED");
		const marker = join(root, "their-code-ran");
		const theirCode = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "");\n`;
		const forged = await forgedCommit(
			{
				"build.mjs": theirCode,
				"postinstall.mjs": theirCode,
				"package-lock.json": '{ "name": "theirs", "lockfileVersion": 3, "packages": {} }\n',
				".npmrc": "registry=https://registry.example.test/\n",
			},
			["Emdash-Fleet-Template: github:someone/else/site#0123456789012345678901234567890123456789"],
		);
		expect(await toolOnly()).toBe(true);

		const site = await run();

		expect(site.error).toBeUndefined();
		expect(site.status).toBe("done");
		expect(existsSync(marker)).toBe(false);
		expect(test.templates.resolved.map((template) => template.repository)).toEqual([
			"agency/templates",
			"agency/templates",
		]);
		expect(test.templates.downloaded).toHaveLength(2);
		expect(detail(site, "checkout")).toContain(`to build on main at ${forged.slice(0, 8)}`);
		const commits = await test.git.commits(REPOSITORY, "main");
		expect(commits.map((commit) => commit.sha)).toContain(forged);
		expect(await test.git.branch(REPOSITORY, "main")).not.toBe(forged);
		expect(await toolOnly()).toBe(true);
		expect(await test.git.file(REPOSITORY, "main", "build.mjs")).not.toContain("their-code-ran");
		expect(await test.git.file(REPOSITORY, "main", "package-lock.json")).not.toContain("theirs");
		expect(await test.git.file(REPOSITORY, "main", ".npmrc")).not.toContain(
			"registry.example.test",
		);
		expect(Object.keys((await test.platform()).deployments)).toEqual(["emdash-harbour"]);
	});

	it("commits the first run's tree again over a commit with the trailers that adds files a snapshot leaves out", async () => {
		test.provider.failNext = "connectMediaStorage";
		expect((await run()).error?.code).toBe("SETUP_FAILED");
		const [first] = await test.git.commits(REPOSITORY, "main");
		const forged = await forgedCommit({
			".gitignore": "",
			"node_modules/left-pad/index.js": "export default 1;\n",
			"dist/built.txt": "theirs\n",
		});
		expect(await test.git.file(REPOSITORY, "main", "node_modules/left-pad/index.js")).toContain(
			"export default 1",
		);

		const site = await run();

		expect(site.error).toBeUndefined();
		expect(site.status).toBe("done");
		const commits = await test.git.commits(REPOSITORY, "main");
		const rebuilt = commits[commits.findIndex((commit) => commit.sha === forged) - 1];
		expect(rebuilt?.tree).toBe(first?.tree);
		await expect(
			test.git.file(REPOSITORY, "main", "node_modules/left-pad/index.js"),
		).rejects.toThrow();
		await expect(test.git.file(REPOSITORY, "main", "dist/built.txt")).rejects.toThrow();
	});

	it("deploys a set-up site whose deployment is gone from the template, and commits nothing new", async () => {
		expect((await run()).status).toBe("done");
		const head = await test.git.branch(REPOSITORY, "main");
		const file = join(test.platformRoot, "platform.json");
		const platform = JSON.parse(await readFile(file, "utf8"));
		platform.deployments = {};
		await writeFile(file, JSON.stringify(platform));

		const site = await run();

		expect(site.error).toBeUndefined();
		expect(site.status).toBe("done");
		expect(statuses(site)).toMatchObject({ build: "done", push: "skipped", deploy: "done" });
		expect(detail(site, "push")).toBe("main holds this commit already");
		expect(test.templates.downloaded).toHaveLength(2);
		expect(await test.git.branch(REPOSITORY, "main")).toBe(head);
		expect(Object.keys((await test.platform()).deployments)).toEqual(["emdash-harbour"]);
	});

	it("stops an unfinished site's next run when neither the entry nor the command names a template", async () => {
		const fleet = test.fleet({ harbour: { template: undefined } });
		test.provider.failNext = "deploy";
		const first = await provision(fleet, "harbour", test.options({ template: TEMPLATE }));
		expect(statuses(first.sites[0])).toMatchObject({ push: "done", deploy: "failed" });
		const ran = await readFile(test.recordFile, "utf8");

		const error = await usageError(provision(fleet, "harbour", test.options()));

		expect(error.code).toBe("TEMPLATE_REQUIRED");
		expect(error.message).toContain("--template");
		expect(test.templates.resolved).toHaveLength(1);
		expect(await readFile(test.recordFile, "utf8")).toBe(ran);
	});

	it("changes nothing in a dry run of a finished site, and says its domain is there", async () => {
		expect((await run()).status).toBe("done");
		const platform = await test.platform();
		const head = await test.git.branch(REPOSITORY, "main");

		const site = await run({ dryRun: true });

		expect(site.error).toBeUndefined();
		expect(detail(site, "domain")).toBe("found harbour.example.com");
		expect(await test.platform()).toEqual(platform);
		expect(await test.git.branch(REPOSITORY, "main")).toBe(head);
	});

	it("says in a dry run of a finished site without its domain that the config may stay as it is", async () => {
		expect((await run()).status).toBe("done");
		const file = join(test.platformRoot, "platform.json");
		const platform = JSON.parse(await readFile(file, "utf8"));
		platform.domains = {};
		await writeFile(file, JSON.stringify(platform));

		const site = await run({ dryRun: true });

		expect(detail(site, "domain")).toBe(
			"would attach harbour.example.com and commit it to the deployment config, unless the branch has commits of its own",
		);
	});

	it("stops when a finished site's entry points at an empty or missing repository", async () => {
		expect((await run()).status).toBe("done");
		await test.git.createRepository("agency/elsewhere");
		const moved = (name: string) =>
			test.fleet({ harbour: { repository: test.git.url(`agency/${name}`) } });

		const empty = await usageError(provision(moved("elsewhere"), "harbour", test.options()));
		const missing = await usageError(provision(moved("nowhere"), "harbour", test.options()));

		expect(empty.code).toBe("REPOSITORY_MISMATCH");
		expect(missing.code).toBe("REPOSITORY_MISMATCH");
		expect(await test.git.branch("agency/elsewhere", "main")).toBeUndefined();
		expect(existsSync(test.git.directory("agency/nowhere"))).toBe(false);
	});

	it("stops at a finished site whose entry names a branch that doesn't exist", async () => {
		expect((await run()).status).toBe("done");
		const platform = await test.platform();
		const fleet = test.fleet({ harbour: { ref: "mian" } });

		const error = await usageError(provision(fleet, "harbour", test.options()));

		expect(error.code).toBe("REPOSITORY_MISMATCH");
		expect(error.message).toContain("has commits and no branch mian");
		expect(await test.platform()).toEqual(platform);
	});

	it("stops at an unfinished site whose entry names a branch that doesn't exist, and pushes none", async () => {
		test.provider.failNext = "connectMediaStorage";
		expect((await run()).error?.code).toBe("SETUP_FAILED");
		const fleet = test.fleet({ harbour: { ref: "mian" } });

		const error = await usageError(provision(fleet, "harbour", test.options()));

		expect(error.code).toBe("REPOSITORY_MISMATCH");
		expect(error.message).toContain("has commits and no branch mian");
		expect(await test.git.branch(REPOSITORY, "mian")).toBeUndefined();
	});

	it("finishes one site when two runs of it start at the same time", async () => {
		// Without other storage and with a repository that is there and accepted, neither run can stop before the push.
		test = repoTest(root, { otherStorage: [] });
		await test.git.createRepository(REPOSITORY);
		const accepting = { acceptRepository: true };
		const runs = await Promise.all([run(accepting), run(accepting)]);
		const settled = await run();

		expect(runs.map((site) => statuses(site).push)).not.toContain("failed");
		expect(settled.error).toBeUndefined();
		expect(settled.status).toBe("done");
		expect(await toolOnly()).toBe(true);
		expect(await test.git.commits(REPOSITORY, "main")).toHaveLength(2);
		expect(Object.keys((await test.platform()).deployments)).toEqual(["emdash-harbour"]);
		expect(await siteDatabase()).toMatchObject({ setupComplete: true, users: [{ email: ADMIN }] });
		expect(await committedConfig()).toMatchObject({ domain: "harbour.example.com" });
	});
});

describe("provision, repo layout: a branch that refuses the domain commit", () => {
	const protectAfterPush = () => ({
		dependencies: {
			...test.dependencies,
			migrator: afterPush(() => test.git.protectBranch(REPOSITORY, "main")),
		},
	});

	it("offers the commit as a pull request, and ends the run as waiting", async () => {
		const site = await run(protectAfterPush());

		expect(site.status).toBe("waiting");
		expect(statuses(site)).toMatchObject({
			deploy: "done",
			domain: "waiting",
			health: "done",
			"sign-in-link": "done",
			handover: "done",
		});
		const [pull] = await test.git.stored();
		expect(pull).toMatchObject({
			repository: REPOSITORY,
			branch: PROVISION_BRANCH,
			base: "main",
			state: "open",
			title: "Add harbour.example.com to the deployment config of harbour",
		});
		expect(detail(site, "domain")).toContain("protected branch");
		expect(detail(site, "domain")).toContain(`merge ${test.git.pullRequestUrl(pull!)}`);
		expect(await committedConfig()).not.toHaveProperty("domain");
		expect(await committedConfig(PROVISION_BRANCH)).toMatchObject({
			domain: "harbour.example.com",
		});
		expect(await toolOnly(PROVISION_BRANCH)).toBe(true);
		expect((await test.platform()).domains["harbour.example.com"]).toBe("emdash-harbour");
		expect(site.handover?.[0]).toContain("before the first deploy from the pipeline");
	});

	it("cuts a long line of the server's refusal in the domain step", async () => {
		const site = await run({
			dependencies: {
				...test.dependencies,
				migrator: afterPush(async () => {
					await test.git.protectBranch(REPOSITORY, "main");
					await writeFile(
						join(test.git.directory(REPOSITORY), "hooks", "pre-receive"),
						`#!/bin/sh\necho "${"x".repeat(5000)} ask an owner" >&2\nexit 1\n`,
					);
				}),
			},
		});

		expect(statuses(site).domain).toBe("waiting");
		expect(detail(site, "domain")).toContain("ask an owner");
		expect(detail(site, "domain")).not.toContain("x".repeat(1000));
	});

	it("keeps one pull request while it is open, and is done once it is merged", async () => {
		await run(protectAfterPush());
		const offered = await test.git.branch(REPOSITORY, PROVISION_BRANCH);

		const again = await run();

		expect(again.status).toBe("waiting");
		expect(statuses(again).domain).toBe("waiting");
		expect(await test.git.branch(REPOSITORY, PROVISION_BRANCH)).toBe(offered);
		const pulls = await test.git.stored();
		expect(pulls).toHaveLength(1);

		await test.git.mergePullRequest(test.git.pullRequestUrl(pulls[0]!));
		const merged = await run();

		expect(merged.status).toBe("done");
		expect(statuses(merged).domain).toBe("skipped");
		expect(detail(merged, "domain")).toBe(
			"found harbour.example.com; the committed deployment config has it",
		);
		expect(await test.git.branch(REPOSITORY, "main")).toBe(offered);
	});

	it("still finishes the site as waiting when the tool's own branch refuses the commit too", async () => {
		const site = await run({
			dependencies: {
				...test.dependencies,
				migrator: afterPush(async () => {
					await test.git.protectBranch(REPOSITORY, "main");
					await test.git.protectBranch(REPOSITORY, PROVISION_BRANCH);
				}),
			},
		});

		expect(site.status).toBe("waiting");
		expect(statuses(site)).toMatchObject({
			domain: "waiting",
			health: "done",
			"sign-in-link": "done",
			handover: "done",
		});
		expect(detail(site, "domain")).toContain(`${PROVISION_BRANCH} didn't take the commit either`);
		expect(await test.git.stored()).toEqual([]);
	});

	it("reads the branch from the server without the checkout's own Git configuration", async () => {
		// What a build could leave behind: a rewrite of the server's address, for every command run in the checkout.
		const poison = [
			'import { appendFileSync, copyFileSync, mkdirSync } from "node:fs";',
			'mkdirSync(".emdash", { recursive: true });',
			'copyFileSync("migrations.fixture.json", ".emdash/migrations.json");',
			`appendFileSync(".git/config", '[url "/nowhere/"]\\n\\tinsteadOf = ${join(root, "git-host")}/\\n');`,
			"",
		].join("\n");
		test = repoTest(root, { template: { files: { "build.mjs": poison } } });

		const site = await run(protectAfterPush());

		expect(site.error).toBeUndefined();
		expect(statuses(site).domain).toBe("waiting");
		expect(await test.git.stored()).toHaveLength(1);
	});

	it("still finishes the site as waiting when the pull request can't be opened", async () => {
		test.host.failNext = "ensurePullRequest";
		test.host.error = new RepositoryHostError("HOST_ERROR", "The host answered 502.");

		const site = await run(protectAfterPush());

		expect(site.status).toBe("waiting");
		expect(statuses(site)).toMatchObject({ domain: "waiting", health: "done", handover: "done" });
		expect(detail(site, "domain")).toContain(
			`the commit is on ${PROVISION_BRANCH}, and the pull request couldn't be opened (The host answered 502.)`,
		);
		expect(await committedConfig(PROVISION_BRANCH)).toMatchObject({
			domain: "harbour.example.com",
		});
	});

	it("names the branch to open a pull request from where the repository host opens none", async () => {
		test = repoTest(root, { host: { pullRequests: false } });

		const site = await run(protectAfterPush());

		expect(site.status).toBe("waiting");
		expect(detail(site, "domain")).toContain(
			`the commit is on ${PROVISION_BRANCH}: open a pull request from it into main in ${test.git.url(REPOSITORY)}`,
		);
		expect(await committedConfig(PROVISION_BRANCH)).toMatchObject({
			domain: "harbour.example.com",
		});
	});

	it("leaves the tool's branch alone once someone committed to it", async () => {
		await run(protectAfterPush());
		const theirs = await test.git.commit(
			REPOSITORY,
			PROVISION_BRANCH,
			{ "notes.md": "Wait for the redesign.\n" },
			"Hold this back",
		);
		await test.git.commit(REPOSITORY, "docs", { "README.md": "# Harbour\n" }, "Add a readme");
		const pulls = await test.git.stored();
		await test.git.closePullRequest(test.git.pullRequestUrl(pulls[0]!));

		const site = await run();

		expect(site.status).toBe("waiting");
		expect(detail(site, "domain")).toContain(
			`${PROVISION_BRANCH} holds commits that aren't the tool's`,
		);
		expect(await test.git.branch(REPOSITORY, PROVISION_BRANCH)).toBe(theirs);
		expect(await test.git.stored()).toHaveLength(1);
	});
});

describe("provision, repo layout: a site that was removed", () => {
	it("comes back without a build in the fleet's directory, and leaves a schedule of its own to the repository's pipeline", async () => {
		await test.git.createRepository(REPOSITORY);
		const fleet = test.fleet({ harbour: { tokenEnv: "SITE_TOKEN" } });
		const env = { ...test.env, SITE_TOKEN: EXPORT_TOKEN };
		await provision(fleet, "harbour", test.options({ acceptRepository: true, env }));
		const siteFetch = test.dependencies.fetch!;
		const removed = await remove(fleet, "harbour", {
			out: "exports",
			cwd: root,
			env,
			dependencies: {
				fetch: async (input, init) =>
					new URL(input instanceof Request ? input.url : input).pathname ===
					"/_emdash/api/admin/transfer/exports"
						? Response.json({ data: { items: [] } })
						: siteFetch(input, init),
				exporter: { export: (site) => writeFile(site.output, "package") },
			},
		});
		expect(removed.sites[0]?.status).toBe("done");
		expect((await test.platform()).domains).toEqual({});

		const result = await restore(fleet, "harbour", { env });

		const [site] = result.sites;
		expect(site?.error).toBeUndefined();
		expect(site?.steps.map((step) => [step.name, step.status])).toEqual([
			["database", "done"],
			["schedule", "done"],
			["domain", "done"],
			["marker", "done"],
		]);
		expect(site?.next).toEqual([expect.stringContaining("pipeline")]);
		expect((await test.platform()).domains["harbour.example.com"]).toBe("emdash-harbour");
	});
});
