import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveFleetConfig } from "../config.js";
import type { FleetEnv } from "../env.js";
import { siteSpec, type SiteSpec } from "../provider.js";
import type { PullRequestInput, RepositoryHost } from "../repository-host.js";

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

/**
 * The tests a repository host has to pass: finding a repository and, for a
 * host that has pull requests, opening, updating and reading one. Call it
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
