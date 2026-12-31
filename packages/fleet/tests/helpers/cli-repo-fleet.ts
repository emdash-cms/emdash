import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { beforeEach, expect } from "vitest";

import { resolveFleetConfig } from "../../src/config.js";
import { LocalGitHost, localRepositoryHost } from "../../src/conformance/index.js";
import { siteSpec } from "../../src/provider.js";
import { useCliFleet, type CliFleet } from "./cli-fleet.js";
import type { runCli } from "./cli.js";

const DIST = new URL("../../dist/", import.meta.url);

export const HOST_TOKEN = "local-host-token-7e41b0c2d9";
export const UPDATE_BRANCH = "emdash-update";

export interface RepoCliFleet {
	readonly fleet: CliFleet;
	/** The Git host that holds `agency/harbour`, the repository of the `repo` site `harbour`. */
	readonly git: LocalGitHost;
	/** The repository the config names for `harbour`; set it, then call `writeConfig`. */
	repository: string;
	writeConfig(options?: { host?: boolean }): Promise<void>;
	/** Runs the CLI with the repository host's token set. */
	run(args: string[], env?: Record<string, string | undefined>): ReturnType<typeof runCli>;
	/** Pushes an update branch and opens its pull request. Returns the pull request's URL. */
	openPullRequest(): Promise<string>;
}

/**
 * A fleet with the provisioned `shared` site `bakery` and the `repo` site
 * `harbour`, whose repository is on a local Git host.
 */
export function useRepoCliFleet(): RepoCliFleet {
	const fleet = useCliFleet();
	let git: LocalGitHost;

	const repo: RepoCliFleet = {
		fleet,
		get git() {
			return git;
		},
		repository: "",
		async writeConfig(options = {}) {
			await writeFile(
				join(fleet.dir, "fleet.config.ts"),
				`import { defineFleet } from ${JSON.stringify(new URL("index.mjs", DIST).href)};
import { localProvider, localRepositoryHost } from ${JSON.stringify(new URL("conformance/index.mjs", DIST).href)};

export default defineFleet({
	name: "agency",
	provider: localProvider({ root: ${JSON.stringify(join(fleet.dir, "platform"))}, credentialEnv: ["LOCAL_PLATFORM_TOKEN"] }),
	repositoryHosts: [${
		options.host === false
			? ""
			: `localRepositoryHost({ root: ${JSON.stringify(join(fleet.dir, "git"))}, credentialEnv: ["LOCAL_HOST_TOKEN"] })`
	}],
	commitAuthor: { name: "Fleet Bot", email: "fleet@example.com" },
	defaults: { layout: "shared", project: "./site" },
	sites: {
		bakery: { url: ${JSON.stringify(fleet.site.url)}, tokenEnv: "EMDASH_TOKEN_BAKERY" },
		harbour: { layout: "repo", url: ${JSON.stringify(fleet.site.url)}, repository: ${JSON.stringify(repo.repository)} },
	},
});
`,
			);
		},
		run: (args, env = {}) => fleet.run(args, { LOCAL_HOST_TOKEN: HOST_TOKEN, ...env }),
		async openPullRequest() {
			await git.commit(
				"agency/harbour",
				UPDATE_BRANCH,
				{ "package.json": "{}\n" },
				"Update EmDash to 1.6.0",
			);
			const host = localRepositoryHost({
				root: join(fleet.dir, "git"),
				credentialEnv: ["LOCAL_HOST_TOKEN"],
			});
			const loaded = resolveFleetConfig(
				{
					name: "agency",
					repositoryHosts: [host],
					sites: { harbour: { layout: "repo", url: fleet.site.url, repository: repo.repository } },
				},
				join(fleet.dir, "fleet.config.ts"),
			);
			const opened = await host.withContext({ env: { LOCAL_HOST_TOKEN: HOST_TOKEN } })
				.ensurePullRequest!(siteSpec(loaded, loaded.sites[0]!), {
				branch: UPDATE_BRANCH,
				base: "main",
				title: "Update EmDash to 1.6.0",
				body: "The body.",
			});
			return opened.url;
		},
	};

	beforeEach(async () => {
		git = new LocalGitHost(join(fleet.dir, "git"));
		await git.createRepository("agency/harbour", { "package.json": `{"name":"harbour-site"}\n` });
		repo.repository = git.url("agency/harbour");
		await repo.writeConfig();
		const provisioned = await fleet.run(["provision", "bakery", "--admin", "owner@example.com"]);
		expect(provisioned.code).toBe(3);
	});

	return repo;
}
