import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveFleetConfig, type LoadedFleet } from "../config.js";
import type { FleetEnv } from "../env.js";
import { FleetUsageError } from "../errors.js";
import type { Migrator } from "../migrate.js";
import { siteSpec, type SiteSpec } from "../provider.js";
import { provision, type ProvisionOptions } from "../provision.js";
import type { PullRequestInput, RepositoryHost } from "../repository-host.js";
import { localProvider, localSiteFetch } from "./local-provider.js";
import { connectionMigrator, fixtureTemplates } from "./project.js";

/** One Git host, without repositories at the start, for one test. */
export interface RepositoryHostPlatform {
	/** The repository host as a fleet config names it, before `withContext`. */
	host: RepositoryHost;
	/** Values for the variables in the host's `credentialEnv`. */
	env: FleetEnv;
	/** The URL a site's `repository` names for the repository `name`. */
	repositoryUrl(name: string): string;
	/** Puts a repository on the Git host: with one commit on `main`, or `empty`. */
	createRepository(name: string, options?: { empty?: boolean }): Promise<void>;
	/** Adds a branch to a repository, one commit ahead of `main`. */
	pushBranch(name: string, branch: string): Promise<void>;
	/**
	 * Adds a commit to `main` with Git, as someone other than the tool. Omit,
	 * with `commitMessages`, for a Git host a test can't reach with Git.
	 */
	commit?(name: string, message: string): Promise<void>;
	/** The whole message of every commit on `main`, newest first. */
	commitMessages?(name: string): Promise<string[]>;
	/** Merges the pull request, as a person would on the Git host. Omit for a host without pull requests. */
	mergePullRequest?(url: string): Promise<void>;
	/** Closes the pull request without merging it. Omit for a host without pull requests. */
	closePullRequest?(url: string): Promise<void>;
	cleanup?(): Promise<void> | void;
}

export interface RepositoryHostHarness {
	/** `root` is an empty directory that is removed after the test. */
	create(root: string): Promise<RepositoryHostPlatform>;
}

const BRANCH = "emdash-update";
// `provision` installs and builds the fixture template with npm.
const PROVISION_TIMEOUT_MS = 120_000;

/**
 * The tests a repository host has to pass: finding a repository, creating
 * one where the host does that, opening, updating and reading a pull request
 * where it has those, and `provision` for a `repo` site in its repositories
 * where a test can commit to them with Git. Call it
 * from a test file with a harness that creates a Git host without
 * repositories for each test.
 */
export function describeRepositoryHostConformance(
	name: string,
	harness: RepositoryHostHarness,
): void {
	describe(`repository host conformance: ${name}`, () => {
		let root: string;
		let platform: RepositoryHostPlatform;
		let host: RepositoryHost;

		beforeEach(async () => {
			root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-host-conformance-")));
			platform = await harness.create(root);
			host = platform.host.withContext({ env: platform.env });
		});

		afterEach(async () => {
			await platform.cleanup?.();
			await rm(root, { recursive: true, force: true });
		});

		const site = (repository: string): SiteSpec => {
			const fleet = resolveFleetConfig(
				{
					name: "conformance",
					repositoryHosts: [platform.host],
					sites: {
						harbour: {
							layout: "repo",
							url: "https://harbour.example.com",
							repository: platform.repositoryUrl(repository),
						},
					},
				},
				join(root, "fleet.config.ts"),
			);
			return siteSpec(fleet, fleet.sites[0]!);
		};
		const input = (title: string): PullRequestInput => ({
			branch: BRANCH,
			base: "main",
			title,
			body: `${title}, in more words.`,
		});

		it("names itself, its origin and the variables of its credentials", () => {
			expect(host.name).not.toBe("");
			expect(host.origin === null || new URL(host.origin).origin === host.origin).toBe(true);
			for (const variable of host.credentialEnv) expect(platform.env[variable]).toBeTruthy();
		});

		it("finds a repository, with its default branch and an address Git can clone", async () => {
			await platform.createRepository("harbour-site");

			const found = await host.findRepository(site("harbour-site"));

			expect(found).toMatchObject({ defaultBranch: "main", empty: false });
			expect(found?.cloneUrl).not.toBe("");
			expect(found?.repository).not.toBe("");
		});

		it("finds no repository where there is none", async () => {
			await platform.createRepository("harbour-site");

			expect(await host.findRepository(site("another-site"))).toBeNull();
		});

		it("says when a repository has no commit yet", async () => {
			await platform.createRepository("harbour-site", { empty: true });

			expect(await host.findRepository(site("harbour-site"))).toMatchObject({ empty: true });
		});

		describe("creating a repository", () => {
			beforeEach((context) => {
				if (host.createRepository === undefined) context.skip();
			});

			it("creates a repository without commits, and finds it afterwards", async () => {
				expect(await host.findRepository(site("harbour-site"))).toBeNull();

				const created = await host.createRepository!(site("harbour-site"));

				expect(created.empty).toBe(true);
				expect(created.cloneUrl).not.toBe("");
				expect(await host.findRepository(site("harbour-site"))).toEqual(created);
			});

			it("creates a repository that isn't open to everyone, when the host says who can read one", async () => {
				const created = await host.createRepository!(site("harbour-site"));

				expect(created.private).not.toBe(false);
				expect((await host.findRepository(site("harbour-site")))?.private).not.toBe(false);
			});

			it("returns a repository that exists as it is and says that it was there, instead of creating a second one", async () => {
				await platform.createRepository("harbour-site");
				const found = await host.findRepository(site("harbour-site"));

				expect(await host.createRepository!(site("harbour-site"))).toEqual({
					...found,
					existed: true,
				});
				expect(await host.findRepository(site("harbour-site"))).toMatchObject({ empty: false });
			});

			it("creates one repository when two runs ask for it at the same time", async () => {
				const [first, second] = await Promise.all([
					host.createRepository!(site("harbour-site")),
					host.createRepository!(site("harbour-site")),
				]);

				expect({ ...second, existed: undefined }).toEqual({ ...first, existed: undefined });
				expect([first, second].filter((created) => created.existed)).toHaveLength(1);
				expect(await host.findRepository(site("harbour-site"))).toMatchObject({ empty: true });
			});
		});

		describe("a new site's repository", () => {
			let fleet: LoadedFleet;
			let migrator: Migrator;
			const options = (dependencies: { migrator?: Migrator } = {}): ProvisionOptions => ({
				admin: "owner@example.com",
				acceptRepository: true,
				signInLink: true,
				env: platform.env,
				healthTimeoutMs: 1000,
				dependencies: {
					fetch: localSiteFetch(join(root, "platform")),
					migrator,
					sleep: async () => {},
					templates: fixtureTemplates(),
					...dependencies,
				},
			});
			const toolsCommits = async () =>
				(await platform.commitMessages!("harbour-site")).filter((message) =>
					message.includes("\nEmdash-Fleet: harbour\n"),
				);

			beforeEach((context) => {
				if (platform.commit === undefined || platform.commitMessages === undefined) {
					context.skip();
				}
				const provider = localProvider({ root: join(root, "platform"), credentialEnv: [] });
				fleet = resolveFleetConfig(
					{
						name: "conformance",
						provider,
						repositoryHosts: [platform.host],
						commitAuthor: { name: "Fleet", email: "fleet@example.com" },
						sites: {
							harbour: {
								layout: "repo",
								url: "https://harbour.example.com",
								repository: platform.repositoryUrl("harbour-site"),
								template: "github:example/templates/site",
							},
						},
					},
					join(root, "fleet.config.ts"),
				);
				const bound = provider.withContext({
					env: platform.env,
					fleetDir: root,
					processEnv: {},
					dryRun: false,
					log: () => {},
				});
				migrator = connectionMigrator((spec) => bound.connectDatabase(spec));
			});

			it(
				"fills an empty repository from the template",
				async () => {
					await platform.createRepository("harbour-site", { empty: true });

					const result = await provision(fleet, "harbour", options());

					expect(result.sites[0]?.error).toBeUndefined();
					expect(result.sites[0]?.status).toBe("done");
					const messages = await platform.commitMessages!("harbour-site");
					expect(messages).toHaveLength(2);
					expect(await toolsCommits()).toEqual(messages);
					expect((await host.findRepository(site("harbour-site")))?.empty).toBe(false);
				},
				PROVISION_TIMEOUT_MS,
			);

			it(
				"stops at an empty repository that the site's first run didn't create, where the host creates repositories",
				async (context) => {
					if (host.createRepository === undefined) context.skip();
					await platform.createRepository("harbour-site", { empty: true });

					const error: unknown = await provision(fleet, "harbour", {
						...options(),
						acceptRepository: false,
					}).then(
						() => undefined,
						(thrown: unknown) => thrown,
					);

					expect(error).toBeInstanceOf(FleetUsageError);
					expect(error).toMatchObject({ code: "REPOSITORY_EXISTS" });
					expect(await host.findRepository(site("harbour-site"))).toMatchObject({ empty: true });
				},
				PROVISION_TIMEOUT_MS,
			);

			it(
				"continues a run that stopped in a repository that holds only the tool's commits",
				async () => {
					await platform.createRepository("harbour-site", { empty: true });
					const stopped = await provision(
						fleet,
						"harbour",
						options({
							migrator: {
								...migrator,
								apply: async () => {
									throw new Error("the database went away");
								},
							},
						}),
					);
					expect(stopped.sites[0]?.error?.code).toBe("MIGRATE_FAILED");
					const pushed = await platform.commitMessages!("harbour-site");
					expect(pushed).toHaveLength(1);

					const result = await provision(fleet, "harbour", options());

					expect(result.sites[0]?.error).toBeUndefined();
					expect(result.sites[0]?.status).toBe("done");
					const messages = await platform.commitMessages!("harbour-site");
					expect(messages).toHaveLength(2);
					expect(messages[1]).toBe(pushed[0]);
					expect(await toolsCommits()).toEqual(messages);
				},
				PROVISION_TIMEOUT_MS,
			);

			it(
				"stops at a repository with someone else's commits, and leaves it as it is",
				async () => {
					await platform.createRepository("harbour-site", { empty: true });
					await platform.commit!("harbour-site", "Start the site by hand");

					const error: unknown = await provision(fleet, "harbour", options()).then(
						() => undefined,
						(thrown: unknown) => thrown,
					);

					expect(error).toBeInstanceOf(FleetUsageError);
					expect(error).toMatchObject({ code: "REPOSITORY_NOT_OWNED" });
					expect(await platform.commitMessages!("harbour-site")).toEqual([
						"Start the site by hand",
					]);
				},
				PROVISION_TIMEOUT_MS,
			);
		});

		describe("pull requests", () => {
			const pullRequests = () =>
				host.ensurePullRequest !== undefined &&
				host.pullRequest !== undefined &&
				platform.mergePullRequest !== undefined &&
				platform.closePullRequest !== undefined;

			beforeEach(async (context) => {
				if (!pullRequests()) context.skip();
				await platform.createRepository("harbour-site");
				await platform.pushBranch("harbour-site", BRANCH);
			});

			it("has none for a branch nobody opened one for", async () => {
				expect(await host.pullRequest!(site("harbour-site"), BRANCH)).toBeNull();
			});

			it("opens a pull request and reads it back", async () => {
				const opened = await host.ensurePullRequest!(
					site("harbour-site"),
					input("Update EmDash to 1.6.0"),
				);

				expect(opened).toMatchObject({ title: "Update EmDash to 1.6.0", state: "open" });
				expect(["http:", "https:"]).toContain(new URL(opened.url).protocol);
				expect(await host.pullRequest!(site("harbour-site"), BRANCH)).toEqual(opened);
			});

			it("updates the open pull request instead of opening a second one", async () => {
				const first = await host.ensurePullRequest!(
					site("harbour-site"),
					input("Update EmDash to 1.6.0"),
				);

				const second = await host.ensurePullRequest!(
					site("harbour-site"),
					input("Update EmDash to 1.6.1"),
				);

				expect(second).toMatchObject({
					url: first.url,
					title: "Update EmDash to 1.6.1",
					state: "open",
				});
				expect(await host.pullRequest!(site("harbour-site"), BRANCH)).toMatchObject({
					url: first.url,
					title: "Update EmDash to 1.6.1",
				});
			});

			it("reads a merged pull request as merged", async () => {
				const opened = await host.ensurePullRequest!(
					site("harbour-site"),
					input("Update EmDash to 1.6.0"),
				);
				await platform.mergePullRequest!(opened.url);

				expect(await host.pullRequest!(site("harbour-site"), BRANCH)).toMatchObject({
					url: opened.url,
					state: "merged",
				});
			});

			it("reads a pull request closed without merging as closed", async () => {
				const opened = await host.ensurePullRequest!(
					site("harbour-site"),
					input("Update EmDash to 1.6.0"),
				);
				await platform.closePullRequest!(opened.url);

				expect(await host.pullRequest!(site("harbour-site"), BRANCH)).toMatchObject({
					url: opened.url,
					state: "closed",
				});
			});

			it("opens a new pull request after a closed one, and reads the newest", async () => {
				const declined = await host.ensurePullRequest!(
					site("harbour-site"),
					input("Update EmDash to 1.6.0"),
				);
				await platform.closePullRequest!(declined.url);

				const reopened = await host.ensurePullRequest!(
					site("harbour-site"),
					input("Update EmDash to 1.6.1"),
				);

				expect(reopened.url).not.toBe(declined.url);
				expect(reopened.state).toBe("open");
				expect(await host.pullRequest!(site("harbour-site"), BRANCH)).toMatchObject({
					url: reopened.url,
					title: "Update EmDash to 1.6.1",
				});
			});

			it("keeps the pull requests of two repositories apart", async () => {
				await platform.createRepository("lantern-site");
				await platform.pushBranch("lantern-site", BRANCH);
				const harbour = await host.ensurePullRequest!(
					site("harbour-site"),
					input("Update EmDash to 1.6.0"),
				);

				expect(await host.pullRequest!(site("lantern-site"), BRANCH)).toBeNull();
				const lantern = await host.ensurePullRequest!(
					site("lantern-site"),
					input("Update EmDash to 1.6.0"),
				);
				expect(lantern.url).not.toBe(harbour.url);
			});
		});
	});
}
