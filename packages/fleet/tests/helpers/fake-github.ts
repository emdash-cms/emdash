import { createHash } from "node:crypto";

export const GITHUB_TOKEN = "github_pat_11TESTTOKEN0a1b2c3d4e5f";

interface FakePull {
	number: number;
	title: string;
	body: string;
	state: "open" | "closed";
	merged_at: string | null;
	head: string;
	base: string;
	/** From a fork that the repository's own owner has. */
	fork?: boolean;
}

interface FakeRepository {
	defaultBranch: string;
	branches: Map<string, string>;
	pulls: FakePull[];
	/** Default: `true`. */
	private?: boolean;
	/** What GitHub calls it. Default: no such field, as on an older GitHub Enterprise Server. */
	visibility?: string;
}

export interface RecordedCall {
	method: string;
	path: string;
	headers: Record<string, string>;
	body: unknown;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
	});
}

function notFound(): Response {
	return json(404, {
		message: "Not Found",
		documentation_url: "https://docs.github.com/rest",
		status: "404",
	});
}

/**
 * GitHub's REST API as the repository host uses it, in memory. It answers
 * the routes, parameters and errors of GitHub's documentation, and refuses a
 * request GitHub would refuse: one without the token, a user agent or an
 * Accept header, a pull request for a branch that doesn't exist, a second
 * open pull request from one branch into the same base, a second repository
 * of one name.
 */
export class FakeGitHub {
	readonly repositories = new Map<string, FakeRepository>();
	readonly calls: RecordedCall[] = [];
	/** Combined commit status by commit; a commit without one has no statuses. */
	readonly statuses = new Map<string, "success" | "pending" | "failure">();
	/** Check runs by commit. */
	readonly checkRuns = new Map<string, { status: string; conclusion: string | null }[]>();
	/** A fine-grained personal access token can't read check runs. */
	checkRunsReadable = true;
	statusesReadable = true;
	/** The organizations the token's user belongs to. */
	readonly organizations = new Set(["example-agency"]);
	/** The account the token belongs to. */
	login = "harbour-dev";
	/** A token without the Administration permission can't create repositories. */
	repositoriesCreatable = true;
	/** Answers the next request with this response, once. */
	next: Response | undefined;
	/** Repositories that were renamed: GitHub redirects their old name. */
	readonly moved = new Set<string>();

	readonly fetch: typeof globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const text = await request.text();
		const call: RecordedCall = {
			method: request.method,
			path: `${url.pathname}${url.search}`,
			headers: Object.fromEntries(request.headers),
			body: text === "" ? undefined : JSON.parse(text),
		};
		this.calls.push(call);
		if (url.origin !== "https://api.github.com") throw new TypeError("fetch failed");
		if (request.redirect !== "manual") throw new Error("The host follows redirects.");
		if (!request.headers.get("user-agent")) {
			return new Response("Request forbidden by administrative rules.", { status: 403 });
		}
		if (this.next) {
			const response = this.next;
			this.next = undefined;
			return response;
		}
		if (request.headers.get("authorization") !== `Bearer ${GITHUB_TOKEN}`) {
			return json(401, { message: "Bad credentials", status: "401" });
		}
		if (!request.headers.get("accept")?.includes("application/vnd.github+json")) {
			return json(415, { message: "Unsupported Media Type" });
		}
		return this.#route(request.method, url, call.body);
	};

	sha(repository: string, branch: string): string {
		return this.repositories.get(repository)!.branches.get(branch)!;
	}

	createRepository(repository: string, options: { empty?: boolean } = {}): void {
		const branches = new Map<string, string>();
		if (!options.empty) branches.set("main", this.#commit(`${repository}:main`));
		this.repositories.set(repository, { defaultBranch: "main", branches, pulls: [] });
	}

	pushBranch(repository: string, branch: string): string {
		const repo = this.repositories.get(repository)!;
		const sha = this.#commit(`${repository}:${branch}:${repo.branches.size}:${repo.pulls.length}`);
		repo.branches.set(branch, sha);
		return sha;
	}

	#commit(seed: string): string {
		return createHash("sha1").update(seed).digest("hex");
	}

	#pull(url: string): FakePull {
		const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(url);
		const pull = this.repositories
			.get(match?.[1] ?? "")
			?.pulls.find((candidate) => candidate.number === Number(match?.[2]));
		if (!pull) throw new Error(`The fake GitHub has no pull request ${url}.`);
		return pull;
	}

	/** A pull request that someone opened on GitHub, not through the API under test. */
	openPullRequest(
		repository: string,
		input: { head: string; base: string; title: string; fork?: boolean },
	): string {
		const repo = this.repositories.get(repository)!;
		const pull: FakePull = {
			number: repo.pulls.length + 1,
			body: "",
			state: "open",
			merged_at: null,
			...input,
		};
		repo.pulls.push(pull);
		return `https://github.com/${repository}/pull/${pull.number}`;
	}

	mergePullRequest(url: string): void {
		const pull = this.#pull(url);
		pull.state = "closed";
		pull.merged_at = "2026-11-29T10:00:00Z";
	}

	closePullRequest(url: string): void {
		this.#pull(url).state = "closed";
	}

	#open(repo: FakeRepository, head: string, base: string): FakePull | undefined {
		return repo.pulls.find(
			(pull) => !pull.fork && pull.head === head && pull.base === base && pull.state === "open",
		);
	}

	#present(repository: string, repo: FakeRepository, pull: FakePull): unknown {
		const [owner] = repository.split("/");
		const id = [...this.repositories.keys()].indexOf(repository) + 1;
		return {
			number: pull.number,
			html_url: `https://github.com/${repository}/pull/${pull.number}`,
			title: pull.title,
			body: pull.body,
			state: pull.state,
			merged_at: pull.merged_at,
			head: {
				ref: pull.head,
				label: `${owner}:${pull.head}`,
				sha: repo.branches.get(pull.head),
				repo: { id: pull.fork ? 1000 + id : id },
			},
			base: { ref: pull.base, repo: { id } },
		};
	}

	#create(owner: string, body: unknown): Response {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the request body of this route
		const input = (body ?? {}) as { name?: string; private?: boolean; auto_init?: boolean };
		if (!this.repositoriesCreatable) {
			return json(403, {
				message: "Resource not accessible by personal access token",
				documentation_url: "https://docs.github.com/rest/repos/repos",
				status: "403",
			});
		}
		const invalid = (message: string) =>
			json(422, {
				message: "Repository creation failed.",
				errors: [{ resource: "Repository", code: "custom", field: "name", message }],
				documentation_url: "https://docs.github.com/rest/repos/repos",
				status: "422",
			});
		if (!input.name) return invalid("name is too short (minimum is 1 character)");
		const repository = `${owner}/${input.name}`;
		const taken = [...this.repositories.keys()].some(
			(existing) => existing.toLowerCase() === repository.toLowerCase(),
		);
		if (taken) return invalid("name already exists on this account");
		const branches = new Map<string, string>();
		if (input.auto_init) branches.set("main", this.#commit(`${repository}:main`));
		this.repositories.set(repository, {
			defaultBranch: "main",
			branches,
			pulls: [],
			private: input.private ?? false,
		});
		return json(201, {
			name: input.name,
			full_name: repository,
			private: input.private ?? false,
			html_url: `https://github.com/${repository}`,
			clone_url: `https://github.com/${repository}.git`,
			default_branch: "main",
			size: 0,
		});
	}

	#route(method: string, url: URL, body: unknown): Response {
		if (method === "GET" && url.pathname === "/user") {
			return json(200, { login: this.login, type: "User" });
		}
		if (method === "POST" && url.pathname === "/user/repos") {
			return this.#create(this.login, body);
		}
		const organization = /^\/orgs\/([^/]+)\/repos$/.exec(url.pathname)?.[1];
		if (method === "POST" && organization !== undefined) {
			const known = [...this.organizations].find(
				(name) => name.toLowerCase() === organization.toLowerCase(),
			);
			return known ? this.#create(known, body) : notFound();
		}
		const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
		if (!match) return notFound();
		const [, owner, name, rest = ""] = match;
		const repository = `${owner}/${name}`;
		if (this.moved.has(repository)) {
			const target = "https://api.github.com/repositories/1296269";
			return json(
				301,
				{
					message: "Moved Permanently",
					url: target,
					documentation_url:
						"https://docs.github.com/rest/guides/best-practices-for-using-the-rest-api#follow-redirects",
				},
				{ Location: target },
			);
		}
		const repo = this.repositories.get(repository);
		if (!repo) return notFound();
		const route = `${method} ${rest}`;

		if (route === "GET ") {
			return json(200, {
				name,
				full_name: repository,
				html_url: `https://github.com/${repository}`,
				clone_url: `https://github.com/${repository}.git`,
				default_branch: repo.defaultBranch,
				private: repo.private ?? true,
				...(repo.visibility === undefined ? {} : { visibility: repo.visibility }),
				size: 0,
			});
		}
		if (route === "GET /commits") {
			if (repo.branches.size === 0)
				return json(409, { message: "Git Repository is empty.", status: "409" });
			return json(200, [{ sha: repo.branches.get(repo.defaultBranch) }]);
		}
		if (route === "GET /pulls") {
			const head = url.searchParams.get("head");
			const state = url.searchParams.get("state") ?? "open";
			const descending = (url.searchParams.get("direction") ?? "desc") === "desc";
			if ((url.searchParams.get("sort") ?? "created") !== "created") {
				return json(422, { message: "Validation Failed" });
			}
			const pulls = repo.pulls
				.filter((pull) => head === null || head === `${owner}:${pull.head}`)
				.filter((pull) => state === "all" || pull.state === state)
				.toSorted((a, b) => (descending ? b.number - a.number : a.number - b.number))
				.slice(0, Number(url.searchParams.get("per_page") ?? 30));
			return json(
				200,
				pulls.map((pull) => this.#present(repository, repo, pull)),
			);
		}
		if (route === "POST /pulls") {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the request body of this route
			const input = body as { title?: string; body?: string; head?: string; base?: string };
			const invalid = (message: string) =>
				json(422, {
					message: "Validation Failed",
					errors: [{ resource: "PullRequest", message }],
					status: "422",
				});
			if (!input.title || !input.head || !input.base) return invalid("missing_field");
			if (!repo.branches.has(input.head)) return invalid("head: invalid");
			if (!repo.branches.has(input.base)) return invalid("base: invalid");
			if (this.#open(repo, input.head, input.base)) {
				return invalid(`A pull request already exists for ${owner}:${input.head}.`);
			}
			const pull: FakePull = {
				number: repo.pulls.length + 1,
				title: input.title,
				body: input.body ?? "",
				state: "open",
				merged_at: null,
				head: input.head,
				base: input.base,
			};
			repo.pulls.push(pull);
			return json(201, this.#present(repository, repo, pull));
		}
		const pullMatch = /^PATCH \/pulls\/(\d+)$/.exec(route);
		if (pullMatch) {
			const pull = repo.pulls.find((candidate) => candidate.number === Number(pullMatch[1]));
			if (!pull) return notFound();
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the request body of this route
			const input = body as { title?: string; body?: string; base?: string };
			if (input.base !== undefined && !repo.branches.has(input.base)) {
				return json(422, { message: "Validation Failed", status: "422" });
			}
			const taken = input.base === undefined ? undefined : this.#open(repo, pull.head, input.base);
			if (taken && taken !== pull) {
				return json(422, {
					message: "Validation Failed",
					errors: [
						{
							resource: "PullRequest",
							message: `A pull request already exists for base branch '${input.base}' and head branch '${pull.head}'`,
						},
					],
					status: "422",
				});
			}
			Object.assign(pull, input);
			return json(200, this.#present(repository, repo, pull));
		}
		const statusMatch = /^GET \/commits\/([0-9a-f]{40})\/status$/.exec(route);
		if (statusMatch) {
			if (!this.statusesReadable) {
				return json(403, { message: "Resource not accessible by personal access token" });
			}
			const state = this.statuses.get(statusMatch[1]!);
			return json(200, {
				state: state ?? "pending",
				total_count: state ? 1 : 0,
				statuses: state ? [{ state, context: "ci" }] : [],
				sha: statusMatch[1],
			});
		}
		const checksMatch = /^GET \/commits\/([0-9a-f]{40})\/check-runs$/.exec(route);
		if (checksMatch) {
			if (!this.checkRunsReadable) {
				return json(403, { message: "Resource not accessible by personal access token" });
			}
			const runs = this.checkRuns.get(checksMatch[1]!) ?? [];
			const limit = Number(url.searchParams.get("per_page") ?? 30);
			return json(200, { total_count: runs.length, check_runs: runs.slice(0, limit) });
		}
		return notFound();
	}
}

export function rateLimited(headers: Record<string, string>, status = 403): Response {
	return json(
		status,
		{
			message: "API rate limit exceeded for installation.",
			documentation_url: "https://docs.github.com/rest",
		},
		headers,
	);
}
