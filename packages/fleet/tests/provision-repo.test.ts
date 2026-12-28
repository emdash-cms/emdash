import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { RepositoryHostError } from "../src/repository-host.js";
import { restore } from "../src/restore.js";
import { readSiteDatabase } from "../src/site-database.js";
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

/**
 * The provider, made unable to name a site's other storage before the checkout,
 * like a provider that reads the bindings from the project's config.
 */
function namingStorageFromCheckout(provider: FleetProvider): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			if (property === "withContext") {
				return (context: ProviderContext) => namingStorageFromCheckout(target.withContext(context));
			}
			if (property !== "inspect") return Reflect.get(target, property, target);
			return async (site: SiteSpec) => {
				const { otherStorage: _, ...report } = await target.inspect(site);
				return report;
			};
		},
	});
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

		const site = await run();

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

		await run();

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

		expect(test.templates.credentials).toEqual([
			{ username: "x-access-token", password: token },
			undefined,
			undefined,
		]);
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
			test.options({ env: { ...test.env, GITHUB_TOKEN: token } }),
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

		const error = await usageError(provision(fleet, "harbour", test.options()));

		expect(error.code).toBe("TEMPLATE_REQUIRED");
		await nothingCreated();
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
		expect(detail(site, "checkout")).toContain(`github:agency/templates/site#${TEMPLATE_COMMIT}`);
		expect(site.handover).toBeUndefined();
		await nothingCreated();
		expect(existsSync(test.git.directory(REPOSITORY))).toBe(false);
		expect(await test.records()).toEqual([]);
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

	it("fails the storage step, before it creates any, at other storage that only the checkout names", async () => {
		test = repoTest(root, { otherStorage: ["ASSETS", "CACHE"] });
		const loaded = test.fleet();
		const fleet = { ...loaded, provider: namingStorageFromCheckout(loaded.provider!) };
		const site = siteSpec(fleet, fleet.sites[0]!);
		const [existing] = await platformProvider().ensureOtherStorage(site, build());

		const first = (await provision(fleet, "harbour", test.options())).sites[0]!;

		expect(first.status).toBe("failed");
		expect(first.error?.code).toBe("SITE_NOT_OWNED");
		expect(statuses(first)).toMatchObject({
			database: "done",
			checkout: "done",
			storage: "failed",
		});
		expect(first.steps.at(-1)?.detail).toContain(
			`stops at the storage ${existing!.name}. The site's database emdash-harbour didn't exist when this run started`,
		);
		expect(Object.keys((await test.platform()).otherStorage)).toEqual([existing!.name]);
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();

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
		expect(statuses(site)).toMatchObject({ checkout: "done", files: "failed" });
		expect(statuses(site).storage).toBeUndefined();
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
		expect(site.error?.message).toBe("The build names another database.");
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
			`The template ${TEMPLATE}#${TEMPLATE_COMMIT} doesn't install @example/platform-adapter 2.0.0, the version the fleet config's provider comes from. Use the same version for both, then run provision again. Nothing was pushed to https://git.example.test/${REPOSITORY}.`,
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
		["storage", () => void (test.provider.failNext = "writeRepositoryConfig")],
		["build", () => writeFile(test.failBuildFile, "").then(() => ({}))],
		[
			"push",
			async () => {
				await test.git.createRepository(REPOSITORY);
				await test.git.protectBranch(REPOSITORY, "main");
				return {};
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
		"fails at %s, and the next run finishes the site in the same repository",
		async (step, arrange) => {
			const extra = (await arrange()) ?? {};

			const first = await run(extra);

			expect(first.status).toBe("failed");
			expect(statuses(first)[step]).toBe("failed");
			expect(first.steps.at(-1)?.name).toBe(step);
			const pushedBefore = (await test.git.commits(REPOSITORY, "main").catch(() => [])).at(-1);

			await rm(test.failBuildFile, { force: true });
			if (step === "push") await test.git.protectBranch(REPOSITORY, "main", false);
			const second = await run();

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

	it("fails at files when the provider can't write the deployment config into the checkout", async () => {
		test.provider.failNext = "writeRepositoryConfig";
		test.provider.error = new FleetProviderError(
			"BUILD_INVALID",
			"emdash-local.json has `env` sections.",
		);

		const site = await run();

		expect(site.status).toBe("failed");
		expect(statuses(site)).toMatchObject({ checkout: "done", files: "failed" });
		expect(statuses(site).storage).toBeUndefined();
		expect(site.steps.at(-1)?.detail).toContain("has `env` sections");
	});

	it("continues after the push in the repository it pushed to, without a second first commit", async () => {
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
		expect(detail(second, "checkout")).toContain(`cloned main at ${pushed?.sha.slice(0, 8)}`);
		expect(detail(second, "files")).toBe("the deployment config is current");
		expect(detail(second, "push")).toBe("main holds this commit already");
		expect(test.templates.downloaded).toHaveLength(1);
		expect((await test.git.commits(REPOSITORY, "main")).at(-1)).toEqual(pushed);
	});

	it("says so when the command names a template for a repository that has commits already", async () => {
		test.provider.failNext = "deploy";
		await run();

		const named = await run({ template: "gitlab:studio/starters#v2" });
		const plain = await run();

		expect(named.status).toBe("done");
		expect(detail(named, "checkout")).toContain(
			"--template gitlab:studio/starters#v2 wasn't used, because the repository has commits already",
		);
		expect(detail(plain, "checkout")).not.toContain("--template");
		expect(test.templates.resolved).toHaveLength(1);
	});

	it("says that nothing is deployed when the first push is refused", async () => {
		await test.git.createRepository(REPOSITORY);
		await test.git.protectBranch(REPOSITORY, "main");

		const site = await run();

		expect(site.error?.code).toBe("PUSH_FAILED");
		expect(site.error?.message).toContain("protected branch");
		expect(site.error?.message).toContain("Nothing is deployed yet");
		expect((await test.platform()).deployments).toEqual({});
		expect(await test.git.branch(REPOSITORY, "main")).toBeUndefined();
		expect(await test.git.branch(REPOSITORY, PROVISION_BRANCH)).toBeUndefined();
	});
});

describe("provision, repo layout: whose the repository is", () => {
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

		const site = await run({ dependencies: { ...test.dependencies, templates } });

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

	it("deploys a set-up site whose branch holds their commits, and commits nothing to it", async () => {
		test.provider.failNext = "deploy";
		expect(statuses(await run())).toMatchObject({ setup: "done", deploy: "failed" });
		const theirConfig = '{ "name": "emdash-harbour", "database": "their-own" }';
		const theirs = await test.git.commit(
			REPOSITORY,
			"main",
			{ "src/pages/about.astro": "<h1>About</h1>\n", [CONFIG]: `${theirConfig}\n` },
			"Add the about page and bind our database",
		);

		const site = await run();

		expect(site.error).toBeUndefined();
		expect(site.status).toBe("done");
		expect(statuses(site)).toMatchObject({ build: "done", push: "skipped", deploy: "done" });
		expect(detail(site, "push")).toContain("main has commits of its own");
		expect(await test.git.branch(REPOSITORY, "main")).toBe(theirs);
		expect(await test.git.file(REPOSITORY, "main", CONFIG)).toBe(theirConfig);
		expect(await test.git.branch(REPOSITORY, PROVISION_BRANCH)).toBeUndefined();
		expect(Object.keys((await test.platform()).deployments)).toEqual(["emdash-harbour"]);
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

	it("finishes one site when two runs of it start at the same time", async () => {
		// Without other storage, neither run can stop at the storage step, so both reach the push.
		test = repoTest(root, { otherStorage: [] });
		const runs = await Promise.all([run(), run()]);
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
		await provision(fleet, "harbour", test.options({ env }));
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
