import { beforeEach, describe, expect, it } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { git } from "../src/hosts/git.js";
import { createGitHubHost, github } from "../src/hosts/github.js";
import { siteSpec, type SiteSpec } from "../src/provider.js";
import {
	RepositoryHostError,
	repositoryHostFor,
	type RepositoryHost,
} from "../src/repository-host.js";
import { FakeGitHub, GITHUB_TOKEN, rateLimited } from "./helpers/fake-github.js";

const REPOSITORY = "example-agency/harbour-site";
const BRANCH = "emdash-update";
const INPUT = { branch: BRANCH, base: "main", title: "Update EmDash to 1.6.0", body: "The body." };

function site(repository = `https://github.com/${REPOSITORY}`): SiteSpec {
	const fleet = resolveFleetConfig(
		{
			name: "agency",
			repositoryHosts: [github()],
			sites: { harbour: { layout: "repo", url: "https://harbour.example.com", repository } },
		},
		"/fleet/fleet.config.ts",
	);
	return siteSpec(fleet, fleet.sites[0]!);
}

async function failure(run: Promise<unknown>): Promise<RepositoryHostError> {
	const error = await run.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	if (!(error instanceof RepositoryHostError))
		throw new Error(`Expected a host error, got ${String(error)}`);
	return error;
}

describe("the GitHub repository host", () => {
	let api: FakeGitHub;
	let host: RepositoryHost;

	beforeEach(() => {
		api = new FakeGitHub();
		api.createRepository(REPOSITORY);
		api.pushBranch(REPOSITORY, BRANCH);
		host = createGitHubHost({}, { fetch: api.fetch, now: () => 1_800_000_000_000 }).withContext({
			env: { GITHUB_TOKEN },
		});
	});

	it("sends the token as a header, and never in a URL or a body", async () => {
		await host.findRepository(site());
		await host.ensurePullRequest!(site(), INPUT);
		await host.pullRequest!(site(), BRANCH);

		expect(api.calls.length).toBeGreaterThan(4);
		for (const call of api.calls) {
			expect(call.headers.authorization).toBe(`Bearer ${GITHUB_TOKEN}`);
			expect(call.headers["x-github-api-version"]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect(call.path).not.toContain(GITHUB_TOKEN);
			expect(JSON.stringify(call.body ?? null)).not.toContain(GITHUB_TOKEN);
		}
	});

	it("reads the token from the variable the config names", async () => {
		const named = createGitHubHost({ tokenEnv: "AGENCY_GITHUB_TOKEN" }, { fetch: api.fetch });

		expect(named.credentialEnv).toEqual(["AGENCY_GITHUB_TOKEN"]);
		expect(
			await named
				.withContext({ env: { AGENCY_GITHUB_TOKEN: GITHUB_TOKEN } })
				.findRepository(site()),
		).toMatchObject({ defaultBranch: "main" });
		const error = await failure(
			named.withContext({ env: { GITHUB_TOKEN } }).findRepository(site()),
		);
		expect(error.code).toBe("CREDENTIAL_MISSING");
		expect(error.message).toContain("AGENCY_GITHUB_TOKEN");
	});

	it.each([
		["https://github.com/example-agency/harbour-site", true],
		["https://github.com.example.net/example-agency/harbour-site", false],
		["git@github.com:example-agency/harbour-site.git", false],
	])("handles %s, and so gets to send its token there: %s", (repository, claimed) => {
		const hosted = github();
		const fleet = resolveFleetConfig(
			{
				name: "agency",
				repositoryHosts: [git(), hosted],
				sites: { harbour: { layout: "repo", url: "https://harbour.example.com", repository } },
			},
			"/fleet/fleet.config.ts",
		);

		expect(repositoryHostFor(fleet, fleet.sites[0]!) === hosted).toBe(claimed);
	});

	it("links a file on a branch, and encodes what would end the link in Markdown", () => {
		expect(host.fileUrl!(site(), BRANCH, "web/.emdash/UPGRADE.md")).toBe(
			`https://github.com/${REPOSITORY}/blob/${BRANCH}/web/.emdash/UPGRADE.md`,
		);
		expect(host.fileUrl!(site(), BRANCH, "a (b)/x y.md")).toBe(
			`https://github.com/${REPOSITORY}/blob/${BRANCH}/a%20%28b%29/x%20y.md`,
		);
	});

	it("gives Git the token as a password, with the user name GitHub takes for any token", () => {
		expect(host.gitCredentials!(site())).toEqual({
			username: "x-access-token",
			password: GITHUB_TOKEN,
		});
	});

	it("gives the API and Git a token without the line break at its end", async () => {
		const bound = createGitHubHost({}, { fetch: api.fetch }).withContext({
			env: { GITHUB_TOKEN: `${GITHUB_TOKEN}\r\n` },
		});

		expect(await bound.findRepository(site())).toMatchObject({ defaultBranch: "main" });
		expect(bound.gitCredentials!(site())).toEqual({
			username: "x-access-token",
			password: GITHUB_TOKEN,
		});
	});

	it("refuses a token that holds a line break inside before it asks GitHub or Git, and doesn't quote it", async () => {
		const bound = createGitHubHost({}, { fetch: api.fetch }).withContext({
			env: { GITHUB_TOKEN: `${GITHUB_TOKEN}\nCLOUDFLARE_API_TOKEN=cf-madeup-4d1e7a90` },
		});

		const error = await failure(bound.findRepository(site()));

		expect(error.code).toBe("CREDENTIAL_UNSENDABLE");
		expect(error.message).toContain("GITHUB_TOKEN holds a line break");
		expect(error.message).not.toContain(GITHUB_TOKEN);
		expect(error.message).not.toContain("cf-madeup");
		expect(api.calls).toEqual([]);
		expect(() => bound.gitCredentials!(site())).toThrow(error.message);
	});

	it("counts a token of nothing but whitespace as not set, and asks GitHub nothing", async () => {
		const bound = createGitHubHost({}, { fetch: api.fetch }).withContext({
			env: { GITHUB_TOKEN: " \n" },
		});

		const error = await failure(bound.findRepository(site()));

		expect(error.code).toBe("CREDENTIAL_MISSING");
		expect(api.calls).toEqual([]);
	});

	it("reads a repository URL with or without .git, and returns the address without credentials", async () => {
		const found = await host.findRepository(site(`https://github.com/${REPOSITORY}.git`));

		expect(found).toEqual({
			repository: `https://github.com/${REPOSITORY}`,
			cloneUrl: `https://github.com/${REPOSITORY}.git`,
			defaultBranch: "main",
			empty: false,
			private: true,
		});
	});

	it.each([
		"https://github.com/example-agency",
		"https://github.com/example-agency/harbour-site/tree/main",
		"https://github.com/example-agency/harbour%2Fsite",
		"https://github.com/example-agency/..",
		"https://github.com/example-agency/..git",
		"https://github.com/example-agency/.",
	])("refuses %s before it sends a request", async (repository) => {
		const error = await failure(host.findRepository(site(repository)));

		expect(error.code).toBe("REPOSITORY_INVALID");
		expect(api.calls).toEqual([]);
	});

	it("asks for the pull request of the branch in this repository only", async () => {
		await host.pullRequest!(site(), BRANCH);

		const query = new URL(`https://api.github.com${api.calls[0]!.path}`).searchParams;
		expect(query.get("head")).toBe(`example-agency:${BRANCH}`);
		expect(query.get("state")).toBe("all");
	});

	describe("a branch with more than one pull request", () => {
		const elsewhere = { head: BRANCH, base: "staging", title: "Try the update on staging" };

		beforeEach(() => {
			api.pushBranch(REPOSITORY, "staging");
		});

		it("reads the open pull request, not a newer one that was closed", async () => {
			const ours = await host.ensurePullRequest!(site(), INPUT);
			api.closePullRequest(api.openPullRequest(REPOSITORY, elsewhere));

			expect(await host.pullRequest!(site(), BRANCH)).toMatchObject({
				url: ours.url,
				state: "open",
			});
		});

		it("updates the pull request into the base, not a newer one into another branch", async () => {
			const ours = await host.ensurePullRequest!(site(), INPUT);
			const theirs = api.openPullRequest(REPOSITORY, elsewhere);

			const updated = await host.ensurePullRequest!(site(), {
				...INPUT,
				title: "Update EmDash to 1.7.0",
			});

			expect(updated).toMatchObject({ url: ours.url, title: "Update EmDash to 1.7.0" });
			expect(theirs).not.toBe(ours.url);
			expect(api.repositories.get(REPOSITORY)!.pulls.map((pull) => pull.title)).toEqual([
				"Update EmDash to 1.7.0",
				"Try the update on staging",
			]);
		});

		it("reads the pull request into the entry's `ref` when two are open", async () => {
			await host.ensurePullRequest!(site(), INPUT);
			api.openPullRequest(REPOSITORY, elsewhere);
			const fleet = resolveFleetConfig(
				{
					name: "agency",
					repositoryHosts: [github()],
					sites: {
						harbour: {
							layout: "repo",
							url: "https://harbour.example.com",
							repository: `https://github.com/${REPOSITORY}`,
							ref: "main",
						},
					},
				},
				"/fleet/fleet.config.ts",
			);

			const read = await host.pullRequest!(siteSpec(fleet, fleet.sites[0]!), BRANCH);

			expect(read?.title).toBe(INPUT.title);
		});
	});

	it("leaves alone a pull request from a fork of the same owner", async () => {
		api.openPullRequest(REPOSITORY, { head: BRANCH, base: "main", title: "Not ours", fork: true });

		expect(await host.pullRequest!(site(), BRANCH)).toBeNull();
		const ours = await host.ensurePullRequest!(site(), INPUT);

		expect(await host.pullRequest!(site(), BRANCH)).toMatchObject({ url: ours.url });
		expect(api.repositories.get(REPOSITORY)!.pulls.map((pull) => pull.title)).toEqual([
			"Not ours",
			INPUT.title,
		]);
	});

	it("changes the title, the body and the base of the open pull request", async () => {
		api.pushBranch(REPOSITORY, "release");
		const first = await host.ensurePullRequest!(site(), INPUT);

		const second = await host.ensurePullRequest!(site(), {
			...INPUT,
			base: "release",
			title: "Update EmDash to 1.6.1",
			body: "Another body.",
		});

		expect(second.url).toBe(first.url);
		expect(api.repositories.get(REPOSITORY)!.pulls).toEqual([
			expect.objectContaining({
				title: "Update EmDash to 1.6.1",
				body: "Another body.",
				base: "release",
			}),
		]);
	});

	describe("checks", () => {
		const checks = async () => (await host.pullRequest!(site(), BRANCH))!.checks;
		const sha = () => api.sha(REPOSITORY, BRANCH);

		beforeEach(async () => {
			await host.ensurePullRequest!(site(), INPUT);
		});

		it("are none for a commit without a status or a check run", async () => {
			expect(await checks()).toBe("none");
		});

		it.each([
			["passing", "success", [{ status: "completed", conclusion: "success" }]],
			["passing", undefined, [{ status: "completed", conclusion: "skipped" }]],
			["passing", "success", []],
			["pending", "success", [{ status: "in_progress", conclusion: null }]],
			["pending", "pending", [{ status: "completed", conclusion: "success" }]],
			["pending", undefined, [{ status: "queued", conclusion: null }]],
			["failing", "failure", [{ status: "completed", conclusion: "success" }]],
			["failing", "success", [{ status: "completed", conclusion: "failure" }]],
			["failing", undefined, [{ status: "completed", conclusion: "timed_out" }]],
			["failing", "success", [{ status: "completed", conclusion: "cancelled" }]],
			[
				"failing",
				"pending",
				[
					{ status: "in_progress", conclusion: null },
					{ status: "completed", conclusion: "failure" },
				],
			],
		] as const)(
			"are %s for the status %s and the check runs %j",
			async (expected, status, runs) => {
				if (status) api.statuses.set(sha(), status);
				api.checkRuns.set(sha(), [...runs]);

				expect(await checks()).toBe(expected);
			},
		);

		it("are unknown, not passing, when the token can't read check runs", async () => {
			api.statuses.set(sha(), "success");
			api.checkRunsReadable = false;

			expect(await checks()).toBe("unknown");
		});

		it("are failing when the readable part fails, whatever the other part holds", async () => {
			api.statuses.set(sha(), "failure");
			api.checkRunsReadable = false;

			expect(await checks()).toBe("failing");
		});

		it("are unknown when there are more check runs than one answer holds", async () => {
			api.checkRuns.set(
				sha(),
				Array.from({ length: 101 }, () => ({ status: "completed", conclusion: "success" })),
			);

			expect(await checks()).toBe("unknown");
		});

		it("are read for the branch's newest commit", async () => {
			api.statuses.set(sha(), "failure");
			const pushed = api.pushBranch(REPOSITORY, BRANCH);
			api.statuses.set(pushed, "success");

			expect(await checks()).toBe("passing");
		});

		it("aren't read for a pull request that is merged or closed", async () => {
			const opened = (await host.pullRequest!(site(), BRANCH))!;
			api.statuses.set(sha(), "failure");
			api.mergePullRequest(opened.url);
			api.calls.length = 0;

			expect(await host.pullRequest!(site(), BRANCH)).toMatchObject({
				state: "merged",
				checks: "unknown",
			});
			expect(api.calls.map((call) => call.path.split("?")[0])).toEqual([
				`/repos/${REPOSITORY}/pulls`,
			]);
		});
	});

	describe("creating a repository", () => {
		const NEW = "https://github.com/example-agency/lantern-site";

		it("creates an organization's repository private and without a first commit", async () => {
			const created = await host.createRepository!(site(NEW));

			expect(created).toEqual({
				repository: NEW,
				cloneUrl: `${NEW}.git`,
				defaultBranch: "main",
				empty: true,
				private: true,
			});
			expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
				"POST /orgs/example-agency/repos",
			]);
			expect(api.calls[0]?.body).toEqual({
				name: "lantern-site",
				private: true,
				auto_init: false,
			});
			expect(api.repositories.get("example-agency/lantern-site")).toMatchObject({
				private: true,
			});
			expect(await host.findRepository(site(NEW))).toEqual(created);
		});

		it("creates a repository under the token's own account, whatever case the URL writes it in", async () => {
			const created = await host.createRepository!(
				site("https://github.com/Harbour-Dev/lantern-site"),
			);

			expect(created.empty).toBe(true);
			expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
				"POST /orgs/Harbour-Dev/repos",
				"GET /user",
				"POST /user/repos",
			]);
			expect([...api.repositories.keys()]).toContain("harbour-dev/lantern-site");
		});

		it("creates nothing under an account that is neither an organization of the token nor its own", async () => {
			const error = await failure(
				host.createRepository!(site("https://github.com/someone-else/lantern-site")),
			);

			expect(error.code).toBe("CREDENTIAL_REFUSED");
			expect(error.message).toContain("someone-else");
			expect(error.message).not.toContain(GITHUB_TOKEN);
			expect(api.calls.some((call) => call.path === "/user/repos")).toBe(false);
			expect([...api.repositories.keys()]).toEqual([REPOSITORY]);
		});

		it("returns the repository another run created meanwhile, with what it holds", async () => {
			const existing = await host.createRepository!(site());

			expect(existing).toMatchObject({
				repository: `https://github.com/${REPOSITORY}`,
				empty: false,
			});
			expect(api.repositories.size).toBe(1);
		});

		it.each([
			["a public repository", { private: false, visibility: "public" }, false],
			["an internal repository", { private: true, visibility: "internal" }, false],
			["a private repository", { private: true, visibility: "private" }, true],
			["a private repository on a server that sends no visibility", { private: true }, true],
			["a public repository on a server that sends no visibility", { private: false }, false],
		])(
			"says whether %s is private, found or returned in place of a new one",
			async (_name, said, expected) => {
				Object.assign(api.repositories.get(REPOSITORY)!, said);

				expect((await host.findRepository(site()))?.private).toBe(expected);
				expect((await host.createRepository!(site())).private).toBe(expected);
			},
		);

		it("says which permission is missing when the token may not create repositories", async () => {
			api.repositoriesCreatable = false;

			const error = await failure(host.createRepository!(site(NEW)));

			expect(error.code).toBe("CREDENTIAL_REFUSED");
			expect(error.message).toContain("GITHUB_TOKEN");
			expect(error.message).toContain("/orgs/example-agency/repos");
			expect(api.repositories.has("example-agency/lantern-site")).toBe(false);
		});

		it.each<[string, unknown[]]>([
			["objects", [{ resource: "Repository", field: "name", message: "name is too long" }]],
			["plain strings", ["name is too long"]],
		])(
			"reports a refusal it can't explain with GitHub's own words, from errors listed as %s",
			async (_, errors) => {
				api.next = new Response(
					JSON.stringify({ message: "Repository creation failed.", errors }),
					{ status: 422, headers: { "Content-Type": "application/json" } },
				);

				const error = await failure(host.createRepository!(site(NEW)));

				expect(error.code).toBe("HOST_ERROR");
				expect(error.message).toContain("Repository creation failed. name is too long");
			},
		);

		it("hides its token in GitHub's refusal before it keeps the start of the message", async () => {
			api.next = new Response(JSON.stringify({ message: `${"x".repeat(190)} ${GITHUB_TOKEN}` }), {
				status: 422,
				headers: { "Content-Type": "application/json" },
			});

			const error = await failure(host.createRepository!(site(NEW)));

			expect(error.code).toBe("HOST_ERROR");
			expect(error.message).not.toContain(GITHUB_TOKEN.slice(0, 8));
		});
	});

	describe("errors", () => {
		it("says how long the rate limit lasts, from the reset time", async () => {
			api.next = rateLimited({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000090" });

			const error = await failure(host.findRepository(site()));

			expect(error.code).toBe("RATE_LIMITED");
			expect(error.retryAfterSeconds).toBe(90);
			expect(api.calls).toHaveLength(1);
		});

		it("says how long a secondary rate limit lasts, from Retry-After", async () => {
			api.next = rateLimited({ "retry-after": "45" }, 429);

			const error = await failure(host.ensurePullRequest!(site(), INPUT));

			expect(error).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 45 });
			expect(api.repositories.get(REPOSITORY)!.pulls).toEqual([]);
		});

		describe("a secondary rate limit that names no time", () => {
			const limited = (status: number) =>
				new Response(
					JSON.stringify({
						message:
							"You have exceeded a secondary rate limit. Please wait a few minutes before you try again.",
					}),
					// GitHub sends the primary limit's reset time with every answer.
					{
						status,
						headers: { "x-ratelimit-remaining": "4000", "x-ratelimit-reset": "1800003600" },
					},
				);

			it.each([429, 403])("is a rate limit of a minute, answered with %i", async (status) => {
				api.next = limited(status);

				const error = await failure(host.findRepository(site()));

				expect(error).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 60 });
				expect(error.message).toContain("60 seconds");
			});

			it("is one on a read of the checks too, where another 403 only leaves them unknown", async () => {
				await host.ensurePullRequest!(site(), INPUT);
				const checked = createGitHubHost(
					{},
					{
						fetch: async (input, init) =>
							new URL(input instanceof Request ? input.url : input).pathname.includes("/check-runs")
								? limited(403)
								: api.fetch(input, init),
					},
				).withContext({ env: { GITHUB_TOKEN } });

				const error = await failure(checked.pullRequest!(site(), BRANCH));

				expect(error).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 60 });
			});

			it.each([
				["check runs", "/check-runs"],
				["statuses", "/status"],
			])(
				"leaves the checks of a pull request it just opened unknown when it meets the read of its %s",
				async (_read, ending) => {
					const checked = createGitHubHost(
						{},
						{
							fetch: async (input, init) =>
								new URL(input instanceof Request ? input.url : input).pathname.endsWith(ending)
									? limited(403)
									: api.fetch(input, init),
						},
					).withContext({ env: { GITHUB_TOKEN } });

					const opened = await checked.ensurePullRequest!(site(), INPUT);

					expect(opened).toMatchObject({ state: "open", checks: "unknown" });
					expect(opened.url).toBe(`https://github.com/${REPOSITORY}/pull/1`);
					expect(api.repositories.get(REPOSITORY)!.pulls).toHaveLength(1);
				},
			);
		});

		it.each(["/check-runs", "/status"])(
			"leaves them unknown when the read of %s fails for another reason",
			async (ending) => {
				const checked = createGitHubHost(
					{},
					{
						fetch: async (input, init) =>
							new URL(input instanceof Request ? input.url : input).pathname.endsWith(ending)
								? new Response("{}", { status: 500 })
								: api.fetch(input, init),
					},
				).withContext({ env: { GITHUB_TOKEN } });

				const opened = await checked.ensurePullRequest!(site(), INPUT);
				const read = await checked.pullRequest!(site(), BRANCH);

				for (const pull of [opened, read]) {
					expect(pull).toMatchObject({ state: "open", checks: "unknown" });
				}
			},
		);

		it.each([
			[
				"a failing check",
				() => api.statuses.set(api.sha(REPOSITORY, BRANCH), "failure"),
				{ checks: "failing" },
			],
			["a rate limit", () => {}, { code: "RATE_LIMITED" }],
		])("doesn't hide %s behind the other read's failure", async (what, prepare, expected) => {
			await host.ensurePullRequest!(site(), INPUT);
			prepare();
			const checked = createGitHubHost(
				{},
				{
					fetch: async (input, init) => {
						const { pathname } = new URL(input instanceof Request ? input.url : input);
						if (pathname.endsWith("/check-runs")) return new Response("{}", { status: 500 });
						if (pathname.endsWith("/status") && what === "a rate limit") {
							await new Promise((resolve) => setTimeout(resolve, 20));
							return rateLimited({ "retry-after": "45" }, 429);
						}
						return api.fetch(input, init);
					},
				},
			).withContext({ env: { GITHUB_TOKEN } });

			const read = await checked.pullRequest!(site(), BRANCH).catch((error: unknown) => error);

			expect(read).toMatchObject(expected);
		});

		it("names the variable of a token GitHub refuses, and not the token", async () => {
			const refused = createGitHubHost({}, { fetch: api.fetch }).withContext({
				env: { GITHUB_TOKEN: "ghp_ARevokedTokenWith36Characters0000000" },
			});

			const error = await failure(refused.findRepository(site()));

			expect(error.code).toBe("CREDENTIAL_REFUSED");
			expect(error.message).toContain("GITHUB_TOKEN");
			expect(error.message).not.toContain("ghp_");
		});

		it("says what a token without the permission may not do", async () => {
			api.next = new Response(
				JSON.stringify({ message: "Resource not accessible by personal access token" }),
				{ status: 403, headers: { "x-ratelimit-remaining": "4999" } },
			);

			const error = await failure(host.ensurePullRequest!(site(), INPUT));

			expect(error.code).toBe("CREDENTIAL_REFUSED");
			expect(error.message).toContain("Resource not accessible by personal access token");
		});

		it("doesn't follow a renamed repository's redirect with the token, and says that it moved", async () => {
			api.moved.add(REPOSITORY);

			const error = await failure(host.findRepository(site()));

			expect(error.code).toBe("HOST_ERROR");
			expect(error.message).toContain(`/repos/${REPOSITORY} moved`);
			expect(error.message).toContain("`repository`");
			expect(api.calls).toHaveLength(1);
		});

		it.each(["main&calc", "-u", "main..next", "a b"])(
			"stops at the default branch %s instead of passing it to Git",
			async (branch) => {
				api.next = new Response(JSON.stringify({ default_branch: branch, private: true }), {
					status: 200,
				});

				expect((await failure(host.findRepository(site()))).code).toBe("HOST_ERROR");
			},
		);

		it("stops at an answer it can't read instead of guessing", async () => {
			api.next = new Response(JSON.stringify({ full_name: REPOSITORY }), { status: 200 });

			expect((await failure(host.findRepository(site()))).code).toBe("HOST_ERROR");
		});

		it("keeps GitHub's message when the answer lists its errors as plain strings", async () => {
			api.next = new Response(
				JSON.stringify({ message: "Validation Failed", errors: ["The name is reserved"] }),
				{ status: 422 },
			);

			const error = await failure(host.findRepository(site()));

			expect(error.code).toBe("HOST_ERROR");
			expect(error.message).toContain("Validation Failed");
		});

		it("keeps a long or hostile error message short, and shows its end", async () => {
			const message = `${"x\n".repeat(5000)}Ask an owner to allow it.`;
			api.next = new Response(JSON.stringify({ message }), { status: 500 });

			const error = await failure(host.findRepository(site()));

			expect(error.message.length).toBeLessThan(700);
			expect(error.message).toMatch(/Ask an owner to allow it\.$/);
		});

		it("leaves no part of the token where it cuts a message", async () => {
			const message = `${"x".repeat(300 - 10)}${GITHUB_TOKEN}${"y".repeat(500)}`;
			api.next = new Response(JSON.stringify({ message }), { status: 500 });

			const error = await failure(host.findRepository(site()));

			expect(error.message).toContain("xxx[redacted]");
			expect(error.message).not.toContain(GITHUB_TOKEN.slice(0, 8));
		});

		it("reports a network failure without the request's headers", async () => {
			const unreachable = createGitHubHost(
				{},
				{
					fetch: async (_input, init) => {
						throw new TypeError(`fetch failed: ${JSON.stringify(init?.headers)}`, {
							cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.github.com"), {
								code: "ENOTFOUND",
							}),
						});
					},
				},
			).withContext({ env: { GITHUB_TOKEN } });

			const error = await failure(unreachable.findRepository(site()));

			expect(error.code).toBe("HOST_ERROR");
			expect(error.message).toContain("ENOTFOUND");
			expect(error.message).not.toContain(GITHUB_TOKEN);
		});
	});
});
