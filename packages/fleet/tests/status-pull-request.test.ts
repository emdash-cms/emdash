import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { LocalGitHost, localRepositoryHost } from "../src/conformance/index.js";
import { git } from "../src/hosts/git.js";
import { createGitHubHost } from "../src/hosts/github.js";
import { siteSpec } from "../src/provider.js";
import { RepositoryHostError, type RepositoryHost } from "../src/repository-host.js";
import { status } from "../src/status.js";
import { FakeGitHub, GITHUB_TOKEN, rateLimited } from "./helpers/fake-github.js";
import { emdashSite, serve, stopServers, type TestServer } from "./helpers/sites.js";

const BRANCH = "emdash-update";
const TOKEN = "local-host-token-2a6f0c9d41";
const ENV = { LOCAL_HOST_TOKEN: TOKEN };
const INPUT = { branch: BRANCH, base: "main", title: "Update EmDash to 1.6.0", body: "The body." };

let root: string;
let platform: LocalGitHost;
let host: RepositoryHost;
let site: TestServer;

beforeEach(async () => {
	root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-status-test-")));
	vi.stubEnv("XDG_CONFIG_HOME", join(root, "config"));
	platform = new LocalGitHost(root);
	host = localRepositoryHost({ root, credentialEnv: ["LOCAL_HOST_TOKEN"] });
	site = await serve(emdashSite({ version: "1.5.0" }));
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await stopServers();
	await rm(root, { recursive: true, force: true });
});

function fleetOf(
	sites: Record<string, { layout?: "repo" | "shared"; repository?: string; ref?: string }>,
	repositoryHosts: RepositoryHost[] = [host],
) {
	return resolveFleetConfig(
		{
			name: "agency",
			repositoryHosts,
			sites: Object.fromEntries(
				Object.entries(sites).map(([key, entry]) => [
					key,
					{ layout: "repo", url: site.url, ...entry },
				]),
			),
		},
		join(root, "fleet.config.ts"),
	);
}

async function repositoryWithBranch(path: string): Promise<string> {
	await platform.createRepository(path, { "README.md": "x\n" });
	await platform.commit(path, BRANCH, { "package.json": "{}\n" }, "Update EmDash to 1.6.0");
	return platform.url(path);
}

async function openPullRequest(fleet: ReturnType<typeof fleetOf>, key: string): Promise<string> {
	const entry = fleet.sites.find((candidate) => candidate.key === key)!;
	const opened = await host.withContext({ env: ENV }).ensurePullRequest!(
		siteSpec(fleet, entry),
		INPUT,
	);
	return opened.url;
}

describe("status: the update pull request of a repo site", () => {
	it("reports the open pull request with its checks", async () => {
		const fleet = fleetOf({
			harbour: { repository: await repositoryWithBranch("agency/harbour") },
		});
		const url = await openPullRequest(fleet, "harbour");
		await platform.setChecks(url, "failing");

		const result = await status(fleet, { env: ENV });

		expect(result.sites[0]).toMatchObject({
			status: "done",
			version: "1.5.0",
			pullRequest: { url, title: "Update EmDash to 1.6.0", state: "open", checks: "failing" },
		});
		expect(result.sites[0]!.steps.at(-1)).toEqual({ name: "pull-request", status: "done" });
	});

	it("tells the repository host which variables hold the fleet's credentials", async () => {
		const withContext = vi.spyOn(host, "withContext");
		const fleet = fleetOf(
			{ harbour: { repository: await repositoryWithBranch("agency/harbour") } },
			[host, git({ origin: "https://git.example.com", tokenEnv: "GIT_SERVER_TOKEN" })],
		);

		await status(fleet, { env: ENV });

		const [context] = withContext.mock.calls[0]!;
		expect([...context.withheld!]).toEqual(
			expect.arrayContaining(["LOCAL_HOST_TOKEN", "GIT_SERVER_TOKEN"]),
		);
	});

	it.each(["merged", "closed", "never opened"] as const)(
		"reports none for a pull request that is %s",
		async (state) => {
			const fleet = fleetOf({
				harbour: { repository: await repositoryWithBranch("agency/harbour") },
			});
			if (state !== "never opened") {
				const url = await openPullRequest(fleet, "harbour");
				await (state === "merged"
					? platform.mergePullRequest(url)
					: platform.closePullRequest(url));
			}

			const result = await status(fleet, { env: ENV });

			expect(result.sites[0]!.pullRequest).toBeUndefined();
			expect(result.sites[0]!.steps.at(-1)).toEqual({
				name: "pull-request",
				status: "done",
				detail: "no open update pull request",
			});
		},
	);

	it("reads the pull request of a site that doesn't answer", async () => {
		const fleet = fleetOf({
			harbour: { repository: await repositoryWithBranch("agency/harbour") },
		});
		const url = await openPullRequest(fleet, "harbour");
		await site.close();

		const result = await status(fleet, { env: ENV, timeoutMs: 500 });

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: { code: "SITE_UNREACHABLE" },
			pullRequest: { url },
		});
	});

	it("leaves the pull request out, and asks no host, when the host's token isn't set", async () => {
		const api = new FakeGitHub();
		const fleet = fleetOf(
			{ harbour: { repository: "https://github.com/example-agency/harbour-site" } },
			[createGitHubHost({}, { fetch: api.fetch })],
		);

		const result = await status(fleet, { env: {} });

		expect(result.sites[0]).toMatchObject({ status: "done", version: "1.5.0" });
		expect(result.sites[0]!.steps.at(-1)).toEqual({
			name: "pull-request",
			status: "skipped",
			detail: "GITHUB_TOKEN isn't set",
		});
		expect(api.calls).toEqual([]);
	});

	it.each([
		["is empty", "", "GITHUB_TOKEN is set but empty"],
		["holds only whitespace", " \n", "GITHUB_TOKEN is set but holds only whitespace"],
	])(
		"stops before it asks any site when the host's token variable %s",
		async (_case, value, said) => {
			const api = new FakeGitHub();
			const fleet = fleetOf(
				{ harbour: { repository: "https://github.com/example-agency/harbour-site" } },
				[createGitHubHost({}, { fetch: api.fetch })],
			);

			await expect(status(fleet, { env: { GITHUB_TOKEN: value } })).rejects.toMatchObject({
				code: "CREDENTIAL_MISSING",
				message: expect.stringContaining(said),
			});
			expect(site.requests).toEqual([]);
			expect(api.calls).toEqual([]);
		},
	);

	it("reads the selected sites when only a site outside the selection is on the host with the empty token", async () => {
		const api = new FakeGitHub();
		const fleet = fleetOf(
			{
				bakery: { layout: "shared" },
				harbour: { repository: "https://github.com/example-agency/harbour-site" },
			},
			[createGitHubHost({}, { fetch: api.fetch })],
		);

		const result = await status(fleet, {
			env: { GITHUB_TOKEN: "" },
			select: { sites: ["bakery"] },
		});

		expect(result.sites.map((entry) => entry.key)).toEqual(["bakery"]);
		expect(result.sites[0]).toMatchObject({ status: "done", version: "1.5.0" });
		expect(api.calls).toEqual([]);
	});

	it("says why it reads no pull request on a host without them, or without a host", async () => {
		const repository = platform.directory("harbour");
		await platform.createRepository("harbour", { "README.md": "x\n" });

		const plain = await status(fleetOf({ harbour: { repository } }, [git()]), { env: {} });
		const none = await status(fleetOf({ harbour: { repository } }, [host]), { env: ENV });

		expect(plain.sites[0]!.steps.at(-1)).toMatchObject({
			status: "skipped",
			detail: "the git repository host has no pull requests",
		});
		expect(none.sites[0]!.steps.at(-1)).toMatchObject({
			status: "skipped",
			detail: `no repository host handles ${repository}`,
		});
		expect(plain.sites[0]!.status).toBe("done");
	});

	it("has no pull-request step for a shared site or a repo site without a repository", async () => {
		const fleet = fleetOf({ bakery: { layout: "shared" }, harbour: {} });

		const result = await status(fleet, { env: ENV });

		for (const entry of result.sites) {
			expect(entry.steps.map((step) => step.name)).not.toContain("pull-request");
		}
	});

	it("leaves a site waiting whose host refuses the token, without the token in the message", async () => {
		const api = new FakeGitHub();
		const fleet = fleetOf(
			{ harbour: { repository: "https://github.com/example-agency/harbour-site" } },
			[createGitHubHost({}, { fetch: api.fetch })],
		);
		api.createRepository("example-agency/harbour-site");
		api.next = new Response(JSON.stringify({ message: `no access for ${GITHUB_TOKEN}` }), {
			status: 403,
		});

		const result = await status(fleet, { env: { GITHUB_TOKEN } });

		expect(result.sites[0]).toMatchObject({ status: "waiting", version: "1.5.0" });
		expect(result.sites[0]!.steps.at(-1)).toMatchObject({
			name: "pull-request",
			status: "waiting",
		});
		expect(result.sites[0]!.steps.at(-1)!.detail).toContain("no access for [redacted]");
		expect(JSON.stringify(result)).not.toContain(GITHUB_TOKEN);
	});

	it("leaves a site waiting whose host's token holds a line break, asks the host nothing and names the variable only", async () => {
		const api = new FakeGitHub();
		const fleet = fleetOf(
			{ harbour: { repository: "https://github.com/example-agency/harbour-site" } },
			[createGitHubHost({}, { fetch: api.fetch })],
		);

		const result = await status(fleet, {
			env: { GITHUB_TOKEN: `${GITHUB_TOKEN}\nOTHER_TOKEN=madeup-8c3e1f72` },
		});

		expect(result.sites[0]).toMatchObject({ status: "waiting", version: "1.5.0" });
		expect(result.sites[0]!.steps.at(-1)).toMatchObject({
			name: "pull-request",
			status: "waiting",
		});
		expect(result.sites[0]!.steps.at(-1)!.detail).toContain("GITHUB_TOKEN holds a line break");
		expect(JSON.stringify(result)).not.toContain("madeup-8c3e1f72");
		expect(JSON.stringify(result)).not.toContain(GITHUB_TOKEN);
		expect(api.calls).toEqual([]);
	});

	it("keeps a site done whose pull request can't be read for another reason, and says why", async () => {
		const api = new FakeGitHub();
		const fleet = fleetOf(
			{ harbour: { repository: "https://github.com/example-agency/harbour-site" } },
			[createGitHubHost({}, { fetch: api.fetch })],
		);
		api.next = new Response(JSON.stringify({ message: "Server Error" }), { status: 502 });

		const result = await status(fleet, { env: { GITHUB_TOKEN } });

		expect(result.sites[0]!.status).toBe("done");
		expect(result.sites[0]!.steps.at(-1)).toMatchObject({
			name: "pull-request",
			status: "skipped",
		});
		expect(result.sites[0]!.steps.at(-1)!.detail).toContain(
			"couldn't read the update pull request",
		);
		expect(result.sites[0]!.steps.at(-1)!.detail).toContain("502");
	});

	it("leaves a proxy's password out of the reason a pull request couldn't be read", async () => {
		const proxy = "http://proxyuser:pa#ss-proxy-7f3e9a@proxy.example.com:3128";
		vi.stubEnv("HTTPS_PROXY", proxy);
		const example: RepositoryHost = {
			name: "Example Git",
			origin: "https://git.example.com",
			credentialEnv: ["EXAMPLE_TOKEN"],
			withContext: () => example,
			findRepository: async () => null,
			pullRequest: async () => {
				throw new RepositoryHostError("HOST_ERROR", `fatal: Invalid proxy URL '${proxy}'`);
			},
		};
		const fleet = fleetOf(
			{ harbour: { repository: "https://git.example.com/agency/harbour.git" } },
			[example],
		);

		const result = await status(fleet, { env: { EXAMPLE_TOKEN: "example-token-5c1d7e" } });

		expect(result.sites[0]!.steps.at(-1)!.detail).toContain("Invalid proxy URL 'http://proxyuser:");
		expect(JSON.stringify(result)).not.toContain("pa#ss-proxy-7f3e9a");
	});

	it("fails the site that meets the host's rate limit, and asks that host for no other site", async () => {
		const api = new FakeGitHub();
		const repository = (name: string) => ({
			repository: `https://github.com/example-agency/${name}`,
		});
		const fleet = fleetOf(
			{
				harbour: repository("harbour-site"),
				lantern: repository("lantern-site"),
				mill: repository("mill-site"),
			},
			[createGitHubHost({}, { fetch: api.fetch })],
		);
		api.next = rateLimited({ "retry-after": "60" }, 429);

		const result = await status(fleet, { env: { GITHUB_TOKEN }, concurrency: 1 });

		expect(result.sites.map((entry) => entry.status)).toEqual(["failed", "done", "done"]);
		expect(result.sites[0]!.error).toMatchObject({ code: "RATE_LIMITED" });
		expect(result.sites[0]!.error!.message).toContain("60 seconds");
		expect(result.sites[2]!.steps.at(-1)).toEqual({
			name: "pull-request",
			status: "skipped",
			detail: "not read after the rate limit",
		});
		expect(api.calls).toHaveLength(1);
	});
});
