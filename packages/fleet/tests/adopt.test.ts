import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { runMigrations } from "emdash/db";
import { saveCredentials } from "emdash/internal/cli/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adopt } from "../src/adopt.js";
import { resolveFleetConfig } from "../src/config.js";
import { useConformancePlatform } from "../src/conformance/harness.js";
import { LocalGitHost, localProvider, localRepositoryHost } from "../src/conformance/index.js";
import { FleetUsageError } from "../src/errors.js";
import { createGitHubHost } from "../src/hosts/github.js";
import { siteSpec } from "../src/provider.js";
import { RepositoryHostError, type RepositoryHost } from "../src/repository-host.js";
import { markRemoved } from "../src/site-database.js";
import { FakeGitHub, GITHUB_TOKEN } from "./helpers/fake-github.js";
import { localHarness, reporting } from "./helpers/local-platform.js";
import { emdashSite, serve, stopServers, type TestServer } from "./helpers/sites.js";

describe("adopt on the local test platform", () => {
	const run = useConformancePlatform(localHarness());

	it("doesn't adopt a site whose database holds tables that aren't EmDash's, and sends nothing to it", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		const path = join(run.root, "databases", `${run.spec(fleet).names.database}.db`);
		await rm(path);
		const db = new DatabaseSync(path);
		db.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY)");
		db.close();
		const sent: string[] = [];

		const result = await adopt(fleet, "bakery", {
			env: run.platform.env,
			fetch: async (input, init) => {
				sent.push(input instanceof Request ? input.url : input.toString());
				return run.platform.fetchSite(input, init);
			},
		});

		expect(result.sites[0]?.steps.find((step) => step.name === "marker")).toMatchObject({
			status: "failed",
			detail: expect.stringContaining("holds tables that aren't an EmDash site's"),
		});
		expect(sent).toEqual([]);
	});

	it("shortens a removal date that the site's database holds", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		const db = await run.provider().connectDatabase(run.spec(fleet));
		try {
			await markRemoved(db, run.spec(fleet), "2026-12-01".repeat(1_000));
		} finally {
			await db.destroy();
		}

		const result = await adopt(fleet, "bakery", { env: run.platform.env });

		expect(result.sites[0]?.error?.code).toBe("SITE_REMOVED");
		expect(result.sites[0]?.error?.message.length).toBeLessThan(1_000);
	});

	it("names every storage the site isn't bound to, however long the list is", async () => {
		const fleet = run.fleet();
		await run.createSite(fleet);
		const names = Array.from(
			{ length: 12 },
			(_, index) => `emdash-bakery-${"x".repeat(40)}-${index}`,
		);
		const provider = reporting(fleet.provider!, (report) => ({
			...report,
			staleBindings: names.map((name) => ({ kind: "otherStorage", name })),
		}));

		const result = await adopt({ ...fleet, provider }, "bakery", {
			env: run.platform.env,
			fetch: run.platform.fetchSite,
		});

		expect(result.sites[0]?.status).toBe("failed");
		for (const name of names) {
			expect(result.sites[0]?.error?.message).toContain(name);
			expect(result.sites[0]?.steps.at(-1)?.detail).toContain(name);
		}
	});
});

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

	it("keeps a stored header's value out of the version and deployment the site answers with", async () => {
		const url = "https://harbour.example.com";
		const secret = "access-client-secret-0123456789abcdef";
		saveCredentials(url, {
			accessToken: "stored",
			refreshToken: "refresh",
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
			customHeaders: { "CF-Access-Client-Secret": secret },
		});
		const fleet = resolveFleetConfig(
			{ name: "agency", sites: { harbour: { url, layout: "repo" } } },
			join(configHome, "fleet.config.ts"),
		);

		const result = await adopt(fleet, "harbour", {
			env: {},
			fetch: async (_input, init) => {
				const echoed = new Headers(init?.headers).get("cf-access-client-secret");
				return Response.json({
					data: { product: "emdash", version: echoed, deploymentId: echoed },
				});
			},
		});

		expect(result.sites[0]?.status).toBe("done");
		expect(JSON.stringify(result)).not.toContain(secret);
	});

	it.each(["https://harbour.example.com", "http://127.0.0.1:4321"])(
		"sends them with the health request to %s",
		async (url) => {
			const sent: (string | null)[] = [];

			const result = await adoptRepoSite(url, sent);

			expect(result.sites[0]?.status).toBe("done");
			expect(sent).toEqual(["fleet"]);
		},
	);

	describe("when the provider's credential is set", () => {
		const PLATFORM_TOKEN = "local-platform-token-3e9b7c1a55";
		const REMOVED_AT = "2026-11-29T10:00:00.000Z";
		const URL = "https://harbour.example.com";

		/**
		 * A `repo` site of a fleet with a provider, and its database when
		 * `withDatabase` is set: `"bare"` leaves it without EmDash's tables.
		 */
		async function repoSiteWithProvider(
			withDatabase: boolean | "bare",
			removed: boolean,
			header = "fleet",
			answer = async () => Response.json({ data: { product: "emdash", version: "1.6.0" } }),
		) {
			saveCredentials(URL, {
				accessToken: "stored",
				refreshToken: "refresh",
				expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
				customHeaders: { "CF-Access-Client-Id": header },
			});
			const fleet = resolveFleetConfig(
				{
					name: "agency",
					provider: localProvider({
						root: join(configHome, "platform"),
						credentialEnv: ["LOCAL_PLATFORM_TOKEN"],
					}),
					sites: { harbour: { url: URL, layout: "repo" } },
				},
				join(configHome, "fleet.config.ts"),
			);
			if (withDatabase) {
				const spec = siteSpec(fleet, fleet.sites[0]!);
				const provider = fleet.provider!.withContext({
					env: { LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
					fleetDir: configHome,
					processEnv: {},
					dryRun: false,
					log: () => {},
				});
				await provider.ensureDatabase(spec);
				const db = await provider.connectDatabase(spec);
				try {
					if (withDatabase !== "bare") await runMigrations(db);
					if (removed) await markRemoved(db, spec, REMOVED_AT);
				} finally {
					await db.destroy();
				}
			}
			const sent: (string | null)[] = [];
			const result = await adopt(fleet, "harbour", {
				env: { LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
				fetch: async (_input, init) => {
					sent.push(new Headers(init?.headers).get("cf-access-client-id"));
					return answer();
				},
			});
			return { result, sent };
		}

		it("sends nothing to a site that the fleet removed", async () => {
			const { result, sent } = await repoSiteWithProvider(true, true);

			expect(sent).toEqual([]);
			expect(result.sites[0]).toMatchObject({
				status: "failed",
				error: {
					code: "SITE_REMOVED",
					message: `the site was removed on ${REMOVED_AT}. To bring it back, run reconcile --site harbour --restore`,
				},
			});
		});

		it("asks a site whose database it couldn't read without them", async () => {
			const { result, sent } = await repoSiteWithProvider(false, false);

			expect(sent).toEqual([null]);
			expect(result.sites[0]?.status).toBe("done");
			expect(result.sites[0]?.steps[0]).toMatchObject({
				name: "marker",
				status: "skipped",
				detail: expect.stringContaining("asked without the headers stored for it"),
			});
		});

		it("asks a site whose database has none of EmDash's tables without them", async () => {
			const { result, sent } = await repoSiteWithProvider("bare", false);

			expect(sent).toEqual([null]);
			expect(result.sites[0]?.steps[0]).toMatchObject({
				name: "marker",
				status: "skipped",
				detail: expect.stringContaining("doesn't have EmDash's tables"),
			});
		});

		it("asks such a site also when its stored header couldn't be sent anyway", async () => {
			const { result, sent } = await repoSiteWithProvider(false, false, "fleet\r\nX-Injected: 1");

			expect(sent).toEqual([null]);
			expect(result.sites[0]?.status).toBe("done");
		});

		it("says that the stored headers weren't sent when such a site answers only with them", async () => {
			const { result, sent } = await repoSiteWithProvider(
				false,
				false,
				"fleet",
				async () => new Response("Forbidden", { status: 403 }),
			);

			expect(sent).toEqual([null]);
			expect(result.sites[0]).toMatchObject({
				status: "failed",
				error: {
					code: "ADOPT_CHECK_FAILED",
					message: expect.stringMatching(
						/answered HTTP 403, not as an EmDash site; the headers stored for the site weren't sent, because its database wasn't read/,
					),
				},
			});
		});

		it("says so too when such a site doesn't answer", async () => {
			const { result } = await repoSiteWithProvider(false, false, "fleet", async () => {
				throw new TypeError("fetch failed", {
					cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
				});
			});

			expect(result.sites[0]?.error?.message).toMatch(
				/didn't answer: .*; the headers stored for the site weren't sent, because its database wasn't read/,
			);
		});

		it("says so too when the only stored header couldn't be sent anyway", async () => {
			const { result, sent } = await repoSiteWithProvider(
				false,
				false,
				"fleet\r\nX-Injected: 1",
				async () => new Response("Forbidden", { status: 403 }),
			);

			expect(sent).toEqual([null]);
			expect(result.sites[0]?.error?.message).toContain(
				"the headers stored for the site weren't sent",
			);
		});

		it("leaves that out for a site that has no stored headers", async () => {
			const bare = resolveFleetConfig(
				{
					name: "agency",
					provider: localProvider({
						root: join(configHome, "platform"),
						credentialEnv: ["LOCAL_PLATFORM_TOKEN"],
					}),
					sites: { quay: { url: "https://quay.example.com", layout: "repo" } },
				},
				join(configHome, "fleet.config.ts"),
			);
			const other = await adopt(bare, "quay", {
				env: { LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN },
				fetch: async () => new Response("Forbidden", { status: 403 }),
			});

			expect(other.sites[0]?.error?.message).toBe(
				"https://quay.example.com answered HTTP 403, not as an EmDash site",
			);
		});

		it("stops before any request when that credential is set but empty", async () => {
			const fleet = resolveFleetConfig(
				{
					name: "agency",
					provider: localProvider({
						root: join(configHome, "platform"),
						credentialEnv: ["LOCAL_PLATFORM_TOKEN"],
					}),
					sites: { harbour: { url: URL, layout: "repo" } },
				},
				join(configHome, "fleet.config.ts"),
			);
			let asked = 0;

			await expect(
				adopt(fleet, "harbour", {
					env: { LOCAL_PLATFORM_TOKEN: "" },
					fetch: async () => {
						asked += 1;
						return Response.json({ data: { product: "emdash", version: "1.6.0" } });
					},
				}),
			).rejects.toMatchObject({
				code: "CREDENTIAL_MISSING",
				message: expect.stringContaining("`adopt` reads with it whether the site was removed"),
			});
			expect(asked).toBe(0);
		});

		it("sends them to a site whose database says that it is in service", async () => {
			const { result, sent } = await repoSiteWithProvider(true, false);

			expect(sent).toEqual(["fleet"]);
			expect(result.sites[0]?.status).toBe("done");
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

	it("stops when a variable that Git gets holds one of the fleet's credentials", async () => {
		vi.stubEnv("HTTPS_PROXY", `http://proxy:${TOKEN}@proxy.example.com`);
		const repository = await repositoryWithBranch("agency/harbour");

		await expect(adoptOne(fleetOf({ harbour: { repository } }))).rejects.toMatchObject({
			code: "OPTION_INVALID",
			message: expect.stringContaining("`adopt` passes HTTPS_PROXY on"),
		});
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

		it("leaves a proxy's password out of an error that quotes the proxy's address", async () => {
			const proxy = "http://proxyuser:pa#ss-proxy-7f3e9a@proxy.example.com:3128";
			vi.stubEnv("HTTPS_PROXY", proxy);

			const result = await adoptWith(async () => {
				throw new RepositoryHostError("HOST_ERROR", `fatal: Invalid proxy URL '${proxy}'`);
			});

			expect(result.sites[0]!.error!.message).toContain("Invalid proxy URL 'http://proxyuser:");
			expect(JSON.stringify(result)).not.toContain("pa#ss-proxy-7f3e9a");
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
