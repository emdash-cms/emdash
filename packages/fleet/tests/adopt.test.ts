import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { saveCredentials } from "emdash/internal/cli/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adopt } from "../src/adopt.js";
import { resolveFleetConfig } from "../src/config.js";
import { LocalGitHost, localRepositoryHost } from "../src/conformance/index.js";
import { FleetUsageError } from "../src/errors.js";
import { createGitHubHost } from "../src/hosts/github.js";
import { RepositoryHostError, type RepositoryHost } from "../src/repository-host.js";
import { FakeGitHub, GITHUB_TOKEN } from "./helpers/fake-github.js";
import { emdashSite, serve, stopServers, type TestServer } from "./helpers/sites.js";

describe("adopt with headers that emdash login stored for the site", () => {
	let configHome: string;

	beforeEach(async () => {
		configHome = await mkdtemp(join(tmpdir(), "emdash-fleet-store-"));
		vi.stubEnv("XDG_CONFIG_HOME", configHome);
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await rm(configHome, { recursive: true, force: true });
	});

	function adoptRepoSite(url: string, sent: (string | null)[], value = "fleet") {
		saveCredentials(url, {
			accessToken: "stored",
			refreshToken: "refresh",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
			customHeaders: { "CF-Access-Client-Id": value },
		});
		const fleet = resolveFleetConfig(
			{ name: "agency", sites: { harbour: { url, layout: "repo" } } },
			join(configHome, "fleet.config.ts"),
		);
		return adopt(fleet, "harbour", {
			env: {},
			fetch: async (_input, init) => {
				sent.push(new Headers(init?.headers).get("cf-access-client-id"));
				return Response.json({ data: { product: "emdash", version: "1.6.0" } });
			},
		});
	}

	it.each(["https://harbour.example.com", "http://127.0.0.1:4321"])(
		"sends them with the health request to %s",
		async (url) => {
			const sent: (string | null)[] = [];

			const result = await adoptRepoSite(url, sent);

			expect(result.sites[0]?.status).toBe("done");
			expect(sent).toEqual(["fleet"]);
		},
	);

	it("sends nothing to a site on plain http elsewhere, and says why", async () => {
		const sent: (string | null)[] = [];

		const result = await adoptRepoSite("http://harbour.example.com", sent);

		expect(sent).toEqual([]);
		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "REQUEST_NOT_SENT",
				message: expect.stringContaining("http://harbour.example.com isn't an https address"),
			},
		});
	});

	it("sends nothing when a stored header can't be sent, and says why", async () => {
		const sent: (string | null)[] = [];

		const result = await adoptRepoSite(
			"https://harbour.example.com",
			sent,
			"fleet\r\nX-Injected: 1",
		);

		expect(sent).toEqual([]);
		expect(result.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "CREDENTIAL_UNSENDABLE",
				message: expect.stringContaining("the stored header CF-Access-Client-Id"),
			},
		});
	});
});

const BRANCH = "emdash-update";
const TOKEN = "local-host-token-2a6f0c9d41";
const ENV = { LOCAL_HOST_TOKEN: TOKEN };

let root: string;
let platform: LocalGitHost;
let host: RepositoryHost;
let site: TestServer;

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

describe("adopt: a repo site's repository", () => {
	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-adopt-test-")));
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

	const adoptOne = (fleet: ReturnType<typeof fleetOf>, env: Record<string, string> = ENV) =>
		adopt(fleet, "harbour", { env });

	it("finds the repository and says where update pull requests go", async () => {
		const repository = await repositoryWithBranch("agency/harbour");

		const found = await adoptOne(fleetOf({ harbour: { repository } }));
		const pinned = await adoptOne(fleetOf({ harbour: { repository, ref: "production" } }));

		expect(found.sites[0]).toMatchObject({ status: "done", version: "1.5.0" });
		expect(found.sites[0]!.steps.at(-1)).toEqual({
			name: "repository",
			status: "done",
			detail: `found ${repository}; update pull requests go to main`,
		});
		expect(pinned.sites[0]!.steps.at(-1)!.detail).toContain("go to production");
	});

	it("fails when there is no repository at the URL, and when it has no commit", async () => {
		await platform.createRepository("agency/empty");

		const missing = await adoptOne(
			fleetOf({ harbour: { repository: platform.url("agency/none") } }),
		);
		const empty = await adoptOne(
			fleetOf({ harbour: { repository: platform.url("agency/empty") } }),
		);

		expect(missing.sites[0]).toMatchObject({
			status: "failed",
			error: {
				code: "ADOPT_CHECK_FAILED",
				message: `found no repository at ${platform.url("agency/none")}`,
			},
		});
		expect(empty.sites[0]!.error).toMatchObject({ code: "ADOPT_CHECK_FAILED" });
		expect(empty.sites[0]!.error!.message).toContain("has no commit yet");
	});

	it("doesn't ask the repository host about a URL that isn't an EmDash site", async () => {
		const api = new FakeGitHub();
		const fleet = fleetOf(
			{ harbour: { repository: "https://github.com/example-agency/harbour-site" } },
			[createGitHubHost({}, { fetch: api.fetch })],
		);
		await site.close();
		site = await serve((_request, response) => {
			response.writeHead(200, { "Content-Type": "text/html" });
			response.end("<h1>Not EmDash</h1>");
		});
		const elsewhere = resolveFleetConfig(
			{
				name: "agency",
				repositoryHosts: fleet.repositoryHosts,
				sites: {
					harbour: {
						layout: "repo",
						url: site.url,
						repository: "https://github.com/example-agency/harbour-site",
					},
				},
			},
			join(root, "fleet.config.ts"),
		);

		const result = await adopt(elsewhere, "harbour", { env: { GITHUB_TOKEN } });

		expect(result.sites[0]!.status).toBe("failed");
		expect(result.sites[0]!.steps.map((step) => step.name)).toEqual(["health"]);
		expect(api.calls).toEqual([]);
	});

	it("reports the host's refusal with its code, and keeps the token out of it", async () => {
		const api = new FakeGitHub();
		const fleet = fleetOf(
			{ harbour: { repository: "https://github.com/example-agency/harbour-site" } },
			[createGitHubHost({}, { fetch: api.fetch })],
		);
		api.next = new Response(JSON.stringify({ message: `Bad credentials ${GITHUB_TOKEN}` }), {
			status: 401,
		});

		const result = await adoptOne(fleet, { GITHUB_TOKEN });

		expect(result.sites[0]!.error).toMatchObject({ code: "CREDENTIAL_REFUSED" });
		expect(JSON.stringify(result)).not.toContain(GITHUB_TOKEN);
	});

	describe("a host's answer with long lines that hold its token", () => {
		const token = "zqxjv-9f3k7d1b5m2p8r4t6w0y";
		const answer = Array.from(
			{ length: 8 },
			(_, shift) => "x".repeat(shift * 3) + token.repeat(40) + "y".repeat(100_000),
		).join("\n");

		const adoptWith = (findRepository: RepositoryHost["findRepository"]) => {
			const example: RepositoryHost = {
				name: "Example Git",
				origin: "https://git.example.com",
				credentialEnv: ["EXAMPLE_TOKEN"],
				withContext: () => example,
				findRepository,
			};
			const fleet = fleetOf(
				{ harbour: { repository: "https://git.example.com/agency/harbour.git" } },
				[example],
			);
			return adoptOne(fleet, { EXAMPLE_TOKEN: token });
		};

		it("is cut in an error only after the token is taken out of it", async () => {
			const result = await adoptWith(async () => {
				throw new RepositoryHostError("HOST_ERROR", answer);
			});

			expect(result.sites[0]!.error).toMatchObject({ code: "HOST_ERROR" });
			expect(result.sites[0]!.error!.message).toContain("[redacted]");
			expect(JSON.stringify(result).length).toBeLessThan(20_000);
			expect(JSON.stringify(result)).not.toContain("zqx");
		});

		it("is cut in a step's detail only after the token is taken out of it", async () => {
			const result = await adoptWith(async () => ({
				repository: answer,
				cloneUrl: "https://git.example.com/agency/harbour.git",
				defaultBranch: "main",
				empty: false,
			}));

			expect(result.sites[0]!.status).toBe("done");
			expect(result.sites[0]!.steps.at(-1)!.detail).toContain("found [redacted]");
			expect(JSON.stringify(result).length).toBeLessThan(20_000);
			expect(JSON.stringify(result)).not.toContain("zqx");
		});
	});

	it("stops before any request when no host handles the repository or its token isn't set", async () => {
		const repository = await repositoryWithBranch("agency/harbour");

		await expect(adoptOne(fleetOf({ harbour: { repository } }), {})).rejects.toMatchObject({
			code: "CREDENTIAL_MISSING",
		});
		await expect(adoptOne(fleetOf({ harbour: { repository } }, []))).rejects.toThrow(
			FleetUsageError,
		);
		expect(site.requests).toEqual([]);
	});

	it("skips the check for an entry without a repository", async () => {
		const result = await adoptOne(fleetOf({ harbour: {} }), {});

		expect(result.sites[0]!.status).toBe("done");
		expect(result.sites[0]!.steps.at(-1)).toMatchObject({ name: "repository", status: "skipped" });
	});
});
