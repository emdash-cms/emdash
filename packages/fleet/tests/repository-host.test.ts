import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import {
	LocalGitHost,
	localGit,
	localRepositoryHost,
} from "../src/conformance/local-repository-host.js";
import { FleetUsageError } from "../src/errors.js";
import { findOnPath } from "../src/executable.js";
import { git } from "../src/hosts/git.js";
import { github } from "../src/hosts/github.js";
import { siteSpec } from "../src/provider.js";
import {
	RepositoryHostError,
	repositoryHostFor,
	requireRepositoryHosts,
} from "../src/repository-host.js";
import { serveGitOverHttp, type GitHttpServer } from "./helpers/git-http.js";

const PATH = "/fleet/fleet.config.ts";

function fleetOf(config: Record<string, unknown>) {
	return resolveFleetConfig({ name: "agency", defaults: { layout: "repo" }, ...config }, PATH);
}

function usageError(run: () => unknown): FleetUsageError {
	try {
		run();
	} catch (error) {
		if (error instanceof FleetUsageError) return error;
		throw error;
	}
	throw new Error("expected a usage error");
}

describe("which repository host handles a site", () => {
	const hosted = localRepositoryHost({
		root: "/tmp/none",
		origin: "https://github.com",
		credentialEnv: ["GITHUB_TOKEN"],
	});
	const selfHosted = localRepositoryHost({
		root: "/tmp/none",
		origin: "https://git.example.com",
		credentialEnv: ["SELF_HOSTED_TOKEN"],
	});
	const plain = git();
	const tokened = git({ origin: "https://code.example.org", tokenEnv: "CODE_TOKEN" });
	const site = (repository?: string) => ({
		url: "https://site.example.com",
		...(repository ? { repository } : {}),
	});

	function hostOf(repository: string | undefined, repositoryHosts = [plain, hosted, selfHosted]) {
		const fleet = fleetOf({ repositoryHosts, sites: { harbour: site(repository) } });
		return repositoryHostFor(fleet, fleet.sites[0]!);
	}

	it("picks the host by the origin of the repository's URL", () => {
		expect(hostOf("https://github.com/example-agency/harbour-site")).toBe(hosted);
		expect(hostOf("https://git.example.com/agency/harbour-site.git")).toBe(selfHosted);
	});

	it.each([
		"https://github.com.example.net/example-agency/harbour-site",
		"https://github.com:8443/example-agency/harbour-site",
		"git@github.com:example-agency/harbour-site.git",
		"ssh://git@github.com/example-agency/harbour-site.git",
		"/srv/git/harbour-site.git",
	])("gives %s to the plain Git host, which sends no token of another host", (repository) => {
		expect(hostOf(repository)).toBe(plain);
	});

	it("gives a Git server's token to that server's repositories only", () => {
		const hosts = [plain, hosted, tokened];

		expect(hostOf("https://code.example.org/agency/harbour-site.git", hosts)).toBe(tokened);
		expect(hostOf("https://code.example.org.example.net/agency/harbour-site.git", hosts)).toBe(
			plain,
		);
		expect(
			hostOf("https://git.example.net/agency/harbour-site.git", [hosted, tokened]),
		).toBeUndefined();
	});

	it.each([
		[{ tokenEnv: "GIT_TOKEN" }, "needs `origin`"],
		[
			{ origin: "https://code.example.org/agency", tokenEnv: "GIT_TOKEN" },
			"takes a server's origin",
		],
		[{ origin: "git@code.example.org" }, "takes a server's origin"],
	])("refuses git(%j)", (options, message) => {
		expect(() => git(options)).toThrow(message);
	});

	it.each([
		["as its password", "https://deploy:code-token-8d2f6a1c@code.example.org"],
		["in its query", "https://code.example.org/?private_token=code-token-8d2f6a1c"],
		["in its path", "https://code.example.org/oauth2/code-token-8d2f6a1c"],
		["in its fragment", "https://code.example.org/#code-token-8d2f6a1c"],
	])("doesn't repeat a token that stands in git()'s origin %s", (_case, origin) => {
		let message = "";
		try {
			git({ origin });
		} catch (error) {
			message = error instanceof Error ? error.message : "";
		}

		expect(message).toContain("takes a server's origin");
		expect(message).not.toContain("code-token-8d2f6a1c");
	});

	it("has no host for a URL nobody claims, and none for a site without a repository", () => {
		expect(
			hostOf("https://git.example.net/agency/harbour-site.git", [hosted, selfHosted]),
		).toBeUndefined();
		expect(hostOf(undefined)).toBeUndefined();
	});

	it("stops with the config's path when no host handles a selected site", () => {
		const fleet = fleetOf({
			repositoryHosts: [hosted],
			sites: { harbour: site("https://git.example.net/agency/harbour-site.git") },
		});

		const error = usageError(() =>
			requireRepositoryHosts(fleet, fleet.sites, "update", { env: { GITHUB_TOKEN: "t" } }),
		);

		expect(error.code).toBe("REPOSITORY_HOST_MISSING");
		expect(error.message).toContain(PATH);
		expect(error.message).toContain('"harbour"');
	});

	it("stops when the token of a host that a selected site uses isn't set, and names the variable", () => {
		const fleet = fleetOf({
			repositoryHosts: [hosted, selfHosted],
			sites: {
				harbour: site("https://github.com/example-agency/harbour-site"),
				lantern: site("https://git.example.com/agency/lantern-site.git"),
			},
		});
		const env = { GITHUB_TOKEN: "github-token-value" };

		const error = usageError(() => requireRepositoryHosts(fleet, fleet.sites, "update", { env }));

		expect(error.code).toBe("CREDENTIAL_MISSING");
		expect(error.message).toContain("SELF_HOSTED_TOKEN");
		expect(error.message).not.toContain("github-token-value");
		expect(requireRepositoryHosts(fleet, [fleet.sites[0]!], "update", { env }).size).toBe(1);
	});

	it("says where the guide explains the GitHub token", () => {
		const fleet = fleetOf({
			repositoryHosts: [github()],
			sites: { harbour: site("https://github.com/example-agency/harbour-site") },
		});

		const error = usageError(() =>
			requireRepositoryHosts(fleet, fleet.sites, "update", { env: {} }),
		);

		expect(error.message).toContain(
			"https://docs.emdashcms.com/deployment/fleet/#create-the-github-token",
		);
	});

	it("counts a host's token of nothing but whitespace as not set", () => {
		const fleet = fleetOf({
			repositoryHosts: [hosted],
			sites: { harbour: site("https://github.com/example-agency/harbour-site") },
		});

		const error = usageError(() =>
			requireRepositoryHosts(fleet, fleet.sites, "update", { env: { GITHUB_TOKEN: " \n" } }),
		);

		expect(error.code).toBe("CREDENTIAL_MISSING");
		expect(error.message).toContain("GITHUB_TOKEN is set but empty");
		expect(error.message).toContain("give it a value where it's set");
	});

	it("returns each host's token values for redaction, once per host", () => {
		const fleet = fleetOf({
			repositoryHosts: [hosted],
			sites: {
				harbour: site("https://github.com/example-agency/harbour-site"),
				lantern: site("https://github.com/example-agency/lantern-site"),
			},
		});

		const runs = requireRepositoryHosts(fleet, fleet.sites, "update", {
			env: { GITHUB_TOKEN: "github-token-value" },
		});

		expect(runs.get("harbour")).toBe(runs.get("lantern"));
		expect(runs.get("harbour")!.credentials).toEqual(["github-token-value"]);
	});
});

describe("the plain Git host", () => {
	const TOKEN = "plain-git-token-77c1e09a";
	let root: string;
	let platform: LocalGitHost;
	let server: GitHttpServer;

	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-plain-git-")));
		platform = new LocalGitHost(root);
		await platform.createRepository("harbour", { "README.md": "Harbour\n" });
		server = await serveGitOverHttp(join(root, "repositories"), {
			username: "deploy",
			password: TOKEN,
		});
	});

	afterEach(async () => {
		await server.close();
		await rm(root, { recursive: true, force: true });
	});

	function specOf(repository: string, host = git()) {
		const fleet = fleetOf({
			repositoryHosts: [host],
			sites: { harbour: { url: "https://harbour.example.com", repository } },
		});
		return siteSpec(fleet, fleet.sites[0]!);
	}

	async function hostError(run: Promise<unknown>): Promise<RepositoryHostError> {
		const error = await run.then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		if (!(error instanceof RepositoryHostError))
			throw new Error(`Expected a host error, got ${String(error)}`);
		return error;
	}

	it("has no pull requests and no API", () => {
		const host = git();

		expect(host.origin).toBeNull();
		expect(host.credentialEnv).toEqual([]);
		expect(host.ensurePullRequest).toBeUndefined();
		expect(host.pullRequest).toBeUndefined();
	});

	it("reads the default branch from the server, whatever it is called", async () => {
		await localGit(["--git-dir", platform.directory("harbour"), "branch", "-m", "main", "trunk"]);
		await localGit([
			"--git-dir",
			platform.directory("harbour"),
			"symbolic-ref",
			"HEAD",
			"refs/heads/trunk",
		]);
		const url = platform.directory("harbour");

		const found = await git().withContext({ env: {} }).findRepository(specOf(url));

		expect(found).toEqual({ repository: url, cloneUrl: url, defaultBranch: "trunk", empty: false });
	});

	describe("a server whose HEAD names a branch that doesn't exist", () => {
		async function withoutDefault(branches: string[]): Promise<string> {
			const directory = platform.directory("harbour");
			for (const branch of branches) {
				// oxlint-disable-next-line no-await-in-loop -- a handful of branches, one after another
				await localGit(["--git-dir", directory, "branch", branch, "main"]);
			}
			await localGit(["--git-dir", directory, "symbolic-ref", "HEAD", "refs/heads/gone"]);
			return directory;
		}

		it("takes the only branch as the default", async () => {
			const url = await withoutDefault([]);

			const found = await git().withContext({ env: {} }).findRepository(specOf(url));

			expect(found).toMatchObject({ defaultBranch: "main", empty: false });
		});

		it("picks none of several branches, and asks for `ref`", async () => {
			const url = await withoutDefault(["develop"]);

			const error = await hostError(git().withContext({ env: {} }).findRepository(specOf(url)));

			expect(error.code).toBe("HOST_ERROR");
			expect(error.message).toContain("names no default branch and has 2 branches");
			expect(error.message).toContain("`ref`");
		});

		it("goes on with the branch the entry's `ref` names", async () => {
			const url = await withoutDefault(["develop"]);
			const fleet = fleetOf({
				repositoryHosts: [git()],
				sites: { harbour: { url: "https://harbour.example.com", repository: url, ref: "main" } },
			});

			const found = await git()
				.withContext({ env: {} })
				.findRepository(siteSpec(fleet, fleet.sites[0]!));

			expect(found).toMatchObject({ defaultBranch: "main", empty: false });
		});
	});

	it("stops at a default branch whose name Git or a shell could read as something else", async () => {
		const directory = platform.directory("harbour");
		await localGit(["--git-dir", directory, "branch", "-m", "main", "main&calc"]);
		await localGit(["--git-dir", directory, "symbolic-ref", "HEAD", "refs/heads/main&calc"]);

		const error = await hostError(git().withContext({ env: {} }).findRepository(specOf(directory)));

		expect(error.code).toBe("HOST_ERROR");
		expect(error.message).toContain("default branch");
	});

	it("signs in over HTTP with the token and the user name of its options", async () => {
		const host = git({ origin: server.origin, tokenEnv: "GIT_SERVER_TOKEN", username: "deploy" });
		const url = `${server.origin}/harbour.git`;

		const found = await host
			.withContext({ env: { GIT_SERVER_TOKEN: TOKEN } })
			.findRepository(specOf(url, host));

		expect(found).toMatchObject({ cloneUrl: url, defaultBranch: "main" });
		expect(host.credentialEnv).toEqual(["GIT_SERVER_TOKEN"]);
	});

	it("signs in with a token that has a line break at its end", async () => {
		const host = git({ origin: server.origin, tokenEnv: "GIT_SERVER_TOKEN", username: "deploy" });
		const url = `${server.origin}/harbour.git`;

		const found = await host
			.withContext({ env: { GIT_SERVER_TOKEN: `${TOKEN}\n` } })
			.findRepository(specOf(url, host));

		expect(found).toMatchObject({ cloneUrl: url, defaultBranch: "main" });
	});

	it("refuses a token with a line break inside as a host error, and doesn't quote it", async () => {
		const host = git({ origin: server.origin, tokenEnv: "GIT_SERVER_TOKEN", username: "deploy" });

		const error = await hostError(
			host
				.withContext({ env: { GIT_SERVER_TOKEN: `${TOKEN}\nOTHER_TOKEN=madeup-5b2c8e17` } })
				.findRepository(specOf(`${server.origin}/harbour.git`, host)),
		);

		expect(error.code).toBe("CREDENTIAL_UNSENDABLE");
		expect(error.message).toContain("GIT_SERVER_TOKEN holds a line break");
		expect(error.message).not.toContain(TOKEN);
		expect(error.message).not.toContain("madeup-5b2c8e17");
	});

	it("reports a refused token as one, without the token and without waiting for a prompt", async () => {
		const host = git({ origin: server.origin, tokenEnv: "GIT_SERVER_TOKEN", username: "deploy" });

		const error = await hostError(
			host
				.withContext({ env: { GIT_SERVER_TOKEN: "a-wrong-token-9d2f" } })
				.findRepository(specOf(`${server.origin}/harbour.git`, host)),
		);

		expect(error.code).toBe("CREDENTIAL_REFUSED");
		expect(error.message).not.toContain("a-wrong-token-9d2f");
	});

	it("takes the token out of an answer that quotes it", async () => {
		const quoting = createServer((request, response) => {
			const [, sent] = (request.headers.authorization ?? "").split(" ");
			if (!sent) {
				response.writeHead(401, { "WWW-Authenticate": 'Basic realm="git"' });
				response.end();
				return;
			}
			response.writeHead(500, { "Content-Type": "text/plain" });
			response.end(`no luck with ${Buffer.from(sent, "base64").toString("utf8")}`);
		});
		await new Promise<void>((done) => quoting.listen(0, "127.0.0.1", done));
		try {
			const origin = `http://127.0.0.1:${(quoting.address() as AddressInfo).port}`;
			const host = git({ origin, tokenEnv: "GIT_SERVER_TOKEN", username: "deploy" });

			const error = await hostError(
				host
					.withContext({ env: { GIT_SERVER_TOKEN: TOKEN } })
					.findRepository(specOf(`${origin}/harbour.git`, host)),
			);

			expect(error.message).toContain("no luck with deploy:");
			expect(error.message).not.toContain(TOKEN);
		} finally {
			await new Promise((done) => quoting.close(done));
		}
	});

	it("keeps the fleet's other credentials out of the environment of the Git it runs", async () => {
		const bin = join(root, "bin");
		const seen = join(root, "git-env");
		await mkdir(bin);
		await writeFile(
			join(bin, "git"),
			`#!/bin/sh\nenv > '${seen}'\nexec '${await findOnPath("git", process.env)}' "$@"\n`,
		);
		await chmod(join(bin, "git"), 0o755);
		vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
		vi.stubEnv("LC_MESSAGES", "another-hosts-token-41d7");
		try {
			const fleet = fleetOf({
				repositoryHosts: [
					git(),
					localRepositoryHost({
						root: "/tmp/none",
						origin: "https://github.com",
						credentialEnv: ["LC_MESSAGES"],
					}),
				],
				sites: {
					harbour: {
						url: "https://harbour.example.com",
						repository: platform.directory("harbour"),
					},
				},
			});
			const site = fleet.sites[0]!;
			const hosts = requireRepositoryHosts(fleet, [site], "update", { env: {} });

			const found = await hosts.get("harbour")!.host.findRepository(siteSpec(fleet, site));

			expect(found).toMatchObject({ defaultBranch: "main" });
			const environment = await readFile(seen, "utf8");
			expect(environment).toContain("GIT_TERMINAL_PROMPT=0");
			expect(environment).not.toContain("another-hosts-token-41d7");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("reports a server that asks for a sign-in the config doesn't provide", async () => {
		const error = await hostError(
			git()
				.withContext({ env: {} })
				.findRepository(specOf(`${server.origin}/harbour.git`)),
		);

		expect(error.code).toBe("CREDENTIAL_REFUSED");
	});

	it("reports a server it can't reach as an error, not as a missing repository", async () => {
		const error = await hostError(
			git().withContext({ env: {} }).findRepository(specOf("http://127.0.0.1:1/harbour.git")),
		);

		expect(error.code).toBe("HOST_ERROR");
	});
});
