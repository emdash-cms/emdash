import { z } from "zod";

import { BRANCH_NAME_PATTERN } from "../config.js";
import { shortLines } from "../process.js";
import type { SiteSpec } from "../provider.js";
import { createRedactor } from "../redact.js";
import {
	RepositoryHostError,
	sendableToken,
	type GitCredentials,
	type PullRequestInput,
	type PullRequestState,
	type RepositoryHost,
	type RepositoryHostContext,
	type RepositoryRef,
} from "../repository-host.js";

const ORIGIN = "https://github.com";
const API = "https://api.github.com";
const DEFAULT_TOKEN_ENV = "GITHUB_TOKEN";
const API_VERSION = "2022-11-28";
const REQUEST_TIMEOUT_MS = 30_000;
// One branch rarely has more: a merged pull request per release, and the open one.
const PULLS_PER_READ = 20;
const NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const GIT_SUFFIX_PATTERN = /\.git$/;
// A URL treats these path segments as "this directory" and "the one above".
const DOTS_PATTERN = /^\.{1,2}$/;
// A secondary rate limit comes as 403 or 429, also while the primary limit has requests left.
const SECONDARY_LIMIT_PATTERN = /secondary rate limit|abuse detection/i;
// How long GitHub asks to wait after a refusal that names no time.
const UNTIMED_LIMIT_SECONDS = 60;
// `encodeURIComponent` leaves these as they are, and a bracket ends a Markdown link.
const UNENCODED_PATTERN = /[!'()*]/g;
// The user name GitHub documents for a token of any kind over HTTPS.
const GIT_USERNAME = "x-access-token";

const FAILED_CONCLUSIONS = new Set([
	"failure",
	"timed_out",
	"cancelled",
	"action_required",
	"startup_failure",
]);

export interface GitHubOptions {
	/** Name of the environment variable that holds the token. Default: `GITHUB_TOKEN`. */
	tokenEnv?: string;
}

export interface GitHubDependencies {
	/** Sends the requests to GitHub's API. Default: the global `fetch`. */
	fetch?: typeof globalThis.fetch;
	now?: () => number;
}

const repositorySchema = z.object({
	default_branch: z.string().regex(BRANCH_NAME_PATTERN),
	private: z.boolean(),
	visibility: z.string().optional(),
});
const userSchema = z.object({ login: z.string() });

const pullRequestSchema = z.object({
	number: z.number().int().positive(),
	title: z.string(),
	state: z.enum(["open", "closed"]),
	merged_at: z.string().nullable().optional(),
	head: z.object({
		sha: z.string().regex(/^[0-9a-f]{40,64}$/),
		/** `null` once the fork was deleted. */
		repo: z.object({ id: z.number() }).nullable(),
	}),
	base: z.object({ ref: z.string(), repo: z.object({ id: z.number() }) }),
});

const combinedStatusSchema = z.object({
	state: z.enum(["success", "pending", "failure", "error"]),
	total_count: z.number().int().nonnegative(),
});

const checkRunsSchema = z.object({
	total_count: z.number().int().nonnegative(),
	check_runs: z.array(
		z.object({ status: z.string(), conclusion: z.string().nullable().optional() }),
	),
});

const errorSchema = z.object({
	message: z.string(),
	// Some routes list plain strings here.
	errors: z.array(z.unknown()).optional(),
});

const errorItemSchema = z.object({ message: z.string() });

type Checks = PullRequestState["checks"];
type PullRequest = z.infer<typeof pullRequestSchema>;

interface Repository {
	owner: string;
	name: string;
}

interface Answer {
	status: number;
	body: unknown;
}

function parseRepository(site: SiteSpec): Repository {
	const invalid = () =>
		new RepositoryHostError(
			"REPOSITORY_INVALID",
			`The repository of "${site.key}" isn't a GitHub repository URL such as ${ORIGIN}/<owner>/<name>.`,
		);
	let url: URL;
	try {
		url = new URL(site.repository ?? "");
	} catch {
		throw invalid();
	}
	const [owner, name, ...rest] = url.pathname.split("/").filter((segment) => segment !== "");
	const bare = name?.replace(GIT_SUFFIX_PATTERN, "");
	if (
		url.origin !== ORIGIN ||
		!owner ||
		!bare ||
		rest.length > 0 ||
		!NAME_PATTERN.test(owner) ||
		!NAME_PATTERN.test(bare) ||
		DOTS_PATTERN.test(owner) ||
		DOTS_PATTERN.test(bare)
	) {
		throw invalid();
	}
	return { owner, name: bare };
}

function combine(statuses: Checks, checkRuns: Checks): Checks {
	const both = new Set([statuses, checkRuns]);
	if (both.has("failing")) return "failing";
	if (both.has("pending")) return "pending";
	// A part that can't be read may hold the one check that fails.
	if (both.has("unknown")) return "unknown";
	return both.has("passing") ? "passing" : "none";
}

/** What GitHub said, on one line and short. The token goes first: a cut through it leaves a part that no redactor knows. */
function shown(message: string, token: string): string {
	return shortLines(createRedactor([token])(message).replaceAll("\n", " "));
}

/** Rethrows a refused token and the rate limit, which stop every later request too. */
function unknownAfterFailure(error: unknown): Checks {
	if (!(error instanceof RepositoryHostError && error.code === "HOST_ERROR")) throw error;
	return "unknown";
}

class GitHubHost implements RepositoryHost {
	readonly name = "GitHub";
	readonly origin = ORIGIN;
	readonly credentialEnv: string[];
	readonly #tokenEnv: string;
	readonly #dependencies: GitHubDependencies;
	readonly #context: RepositoryHostContext | undefined;

	constructor(
		options: GitHubOptions,
		dependencies: GitHubDependencies,
		context?: RepositoryHostContext,
	) {
		this.#tokenEnv = options.tokenEnv ?? DEFAULT_TOKEN_ENV;
		this.credentialEnv = [this.#tokenEnv];
		this.#dependencies = dependencies;
		this.#context = context;
	}

	withContext(context: RepositoryHostContext): RepositoryHost {
		return new GitHubHost({ tokenEnv: this.#tokenEnv }, this.#dependencies, context);
	}

	#token(): string {
		if (!this.#context) throw new Error("Call withContext() before the repository host's methods.");
		const token = sendableToken(this.#context.env, this.#tokenEnv);
		if (!token) {
			throw new RepositoryHostError("CREDENTIAL_MISSING", `${this.#tokenEnv} isn't set.`);
		}
		return token;
	}

	gitCredentials(): GitCredentials {
		return { username: GIT_USERNAME, password: this.#token() };
	}

	fileUrl(site: SiteSpec, branch: string, path: string): string {
		const { owner, name } = parseRepository(site);
		const encoded = [branch, ...path.split("/")]
			.map((part) =>
				encodeURIComponent(part).replace(
					UNENCODED_PATTERN,
					(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
				),
			)
			.join("/");
		return `${ORIGIN}/${owner}/${name}/blob/${encoded}`;
	}

	/** Resolves for the statuses in `expected`; every other answer is an error. */
	async #request(
		method: string,
		path: string,
		expected: number[],
		body?: unknown,
	): Promise<Answer> {
		const token = this.#token();
		const fetch = this.#dependencies.fetch ?? globalThis.fetch;
		let response: Response;
		try {
			response = await fetch(`${API}${path}`, {
				method,
				headers: {
					Accept: "application/vnd.github+json",
					Authorization: `Bearer ${token}`,
					"User-Agent": "emdash-fleet",
					"X-GitHub-Api-Version": API_VERSION,
					...(body === undefined ? {} : { "Content-Type": "application/json" }),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				redirect: "manual",
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch (error) {
			const cause = error instanceof Error ? error.cause : undefined;
			const reason =
				error instanceof Error && error.name === "TimeoutError"
					? `no answer within ${REQUEST_TIMEOUT_MS / 1000} seconds`
					: cause instanceof Error && "code" in cause && typeof cause.code === "string"
						? cause.code
						: "the request failed";
			throw new RepositoryHostError("HOST_ERROR", `Couldn't reach GitHub: ${reason}.`, {
				cause: error,
			});
		}

		let parsed: unknown;
		try {
			parsed = await response.json();
		} catch {
			parsed = undefined;
		}
		const answer = { status: response.status, body: parsed };

		const said = errorSchema.safeParse(parsed);
		const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
		if (
			response.status === 429 ||
			(response.status === 403 &&
				(exhausted ||
					response.headers.has("retry-after") ||
					(said.success && SECONDARY_LIMIT_PATTERN.test(said.data.message))))
		) {
			const retryAfter = Number(response.headers.get("retry-after"));
			const reset = Number(response.headers.get("x-ratelimit-reset"));
			const now = (this.#dependencies.now ?? Date.now)() / 1000;
			const seconds =
				Number.isFinite(retryAfter) && retryAfter > 0
					? retryAfter
					: exhausted && Number.isFinite(reset) && reset > now
						? Math.ceil(reset - now)
						: UNTIMED_LIMIT_SECONDS;
			throw new RepositoryHostError(
				"RATE_LIMITED",
				`${exhausted ? "GitHub's rate limit is used up" : "GitHub is limiting the tool's requests"}; it allows requests again in ${seconds} seconds.`,
				{ retryAfterSeconds: seconds },
			);
		}
		if (expected.includes(response.status)) return answer;

		if (response.status === 301) {
			throw new RepositoryHostError(
				"HOST_ERROR",
				`GitHub says that ${path.split("?")[0]} moved: the repository was renamed or transferred. Set the entry's \`repository\` to its new address.`,
			);
		}
		const detail = said.success ? `: ${shown(said.data.message, token)}` : "";
		if (response.status === 401) {
			throw new RepositoryHostError(
				"CREDENTIAL_REFUSED",
				`GitHub refused the token in ${this.#tokenEnv}${detail}`,
			);
		}
		if (response.status === 403) {
			throw new RepositoryHostError(
				"CREDENTIAL_REFUSED",
				`The token in ${this.#tokenEnv} may not ${method === "GET" ? "read" : "change"} ${path.split("?")[0]}${detail}`,
			);
		}
		throw new RepositoryHostError(
			"HOST_ERROR",
			`GitHub answered ${method} ${path.split("?")[0]} with HTTP ${response.status}${detail}`,
		);
	}

	#unreadable(what: string): RepositoryHostError {
		return new RepositoryHostError(
			"HOST_ERROR",
			`GitHub's answer for ${what} isn't one this version reads.`,
		);
	}

	// `private` is also true for an internal repository, which every member of the enterprise can read.
	#private(repository: z.infer<typeof repositorySchema>): boolean {
		return repository.visibility === undefined
			? repository.private
			: repository.visibility === "private";
	}

	async findRepository(site: SiteSpec): Promise<RepositoryRef | null> {
		const { owner, name } = parseRepository(site);
		const found = await this.#request("GET", `/repos/${owner}/${name}`, [200, 404]);
		if (found.status === 404) return null;
		const repository = repositorySchema.safeParse(found.body);
		if (!repository.success) throw this.#unreadable("the repository");
		// GitHub answers the commit list of a repository without commits with 409.
		const commits = await this.#request(
			"GET",
			`/repos/${owner}/${name}/commits?per_page=1`,
			[200, 409],
		);
		return {
			repository: `${ORIGIN}/${owner}/${name}`,
			cloneUrl: `${ORIGIN}/${owner}/${name}.git`,
			defaultBranch: repository.data.default_branch,
			empty: commits.status === 409,
			private: this.#private(repository.data),
		};
	}

	/**
	 * Creates the repository private and without a first commit. An
	 * organization's repositories and a user's own are created on different
	 * routes, and GitHub answers the first with 404 for a user's name.
	 */
	async createRepository(site: SiteSpec): Promise<RepositoryRef> {
		const { owner, name } = parseRepository(site);
		const body = { name, private: true, auto_init: false };
		let created = await this.#request("POST", `/orgs/${owner}/repos`, [201, 404, 422], body);
		if (created.status === 404) {
			const user = userSchema.safeParse((await this.#request("GET", "/user", [200])).body);
			if (!user.success || user.data.login.toLowerCase() !== owner.toLowerCase()) {
				throw new RepositoryHostError(
					"CREDENTIAL_REFUSED",
					`The token in ${this.#tokenEnv} sees no organization ${owner} on GitHub, and ${owner} isn't the token's own account, so it can't create ${owner}/${name}.`,
				);
			}
			created = await this.#request("POST", "/user/repos", [201, 422], body);
		}
		if (created.status === 422) {
			// Another run of the same site may have created it since this one looked.
			const existing = await this.findRepository(site);
			if (existing) return { ...existing, existed: true };
			const said = errorSchema.safeParse(created.body);
			const reasons = said.success
				? [
						said.data.message,
						...(said.data.errors ?? []).map((error) => {
							if (typeof error === "string") return error;
							const item = errorItemSchema.safeParse(error);
							return item.success ? item.data.message : "";
						}),
					]
						.filter((reason) => reason !== "")
						.join(" ")
				: "";
			throw new RepositoryHostError(
				"HOST_ERROR",
				`GitHub didn't create ${owner}/${name}${reasons ? `: ${shown(reasons, this.#token())}` : ""}`,
			);
		}
		const repository = repositorySchema.safeParse(created.body);
		if (!repository.success) throw this.#unreadable("the new repository");
		return {
			repository: `${ORIGIN}/${owner}/${name}`,
			cloneUrl: `${ORIGIN}/${owner}/${name}.git`,
			defaultBranch: repository.data.default_branch,
			empty: true,
			private: this.#private(repository.data),
		};
	}

	async #statuses(repository: Repository, sha: string): Promise<Checks> {
		const { owner, name } = repository;
		const answer = await this.#request(
			"GET",
			`/repos/${owner}/${name}/commits/${sha}/status`,
			[200, 403, 404],
		);
		if (answer.status !== 200) return "unknown";
		const status = combinedStatusSchema.safeParse(answer.body);
		if (!status.success) return "unknown";
		if (status.data.total_count === 0) return "none";
		if (status.data.state === "success") return "passing";
		return status.data.state === "pending" ? "pending" : "failing";
	}

	async #checkRuns(repository: Repository, sha: string): Promise<Checks> {
		const { owner, name } = repository;
		const answer = await this.#request(
			"GET",
			`/repos/${owner}/${name}/commits/${sha}/check-runs?per_page=100`,
			[200, 403, 404],
		);
		if (answer.status !== 200) return "unknown";
		const runs = checkRunsSchema.safeParse(answer.body);
		if (!runs.success) return "unknown";
		if (runs.data.total_count === 0) return "none";
		if (runs.data.check_runs.some((run) => FAILED_CONCLUSIONS.has(run.conclusion ?? ""))) {
			return "failing";
		}
		if (runs.data.check_runs.some((run) => run.status !== "completed")) return "pending";
		// More runs than one page holds: the rest may still fail.
		return runs.data.total_count > runs.data.check_runs.length ? "unknown" : "passing";
	}

	async #checks(repository: Repository, pull: PullRequest): Promise<Checks> {
		if (pull.merged_at || pull.state !== "open") return "unknown";
		return combine(
			...(await Promise.all([
				this.#statuses(repository, pull.head.sha).catch(unknownAfterFailure),
				this.#checkRuns(repository, pull.head.sha).catch(unknownAfterFailure),
			])),
		);
	}

	#described(repository: Repository, pull: PullRequest, checks: Checks): PullRequestState {
		return {
			url: `${ORIGIN}/${repository.owner}/${repository.name}/pull/${pull.number}`,
			title: pull.title,
			state: pull.merged_at ? "merged" : pull.state,
			checks,
		};
	}

	async #state(repository: Repository, pull: PullRequest): Promise<PullRequestState> {
		return this.#described(repository, pull, await this.#checks(repository, pull));
	}

	/**
	 * The branch's pull request: the open one into `base`, else the newest open
	 * one, else the newest of any state.
	 */
	async #pull(
		repository: Repository,
		branch: string,
		state: "open" | "all",
		base: string | undefined,
	): Promise<PullRequest | undefined> {
		const { owner, name } = repository;
		const query = new URLSearchParams({
			head: `${owner}:${branch}`,
			state,
			sort: "created",
			direction: "desc",
			per_page: String(PULLS_PER_READ),
		});
		const answer = await this.#request("GET", `/repos/${owner}/${name}/pulls?${query}`, [200]);
		const pulls = z.array(pullRequestSchema).safeParse(answer.body);
		if (!pulls.success) throw this.#unreadable("the pull requests");
		// `head` names an owner, so it also finds the branch of a fork the same owner has.
		const own = pulls.data.filter((pull) => pull.head.repo?.id === pull.base.repo.id);
		const open = own.filter((pull) => pull.state === "open");
		return open.find((pull) => pull.base.ref === base) ?? open[0] ?? own[0];
	}

	async pullRequest(site: SiteSpec, branch: string): Promise<PullRequestState | null> {
		const repository = parseRepository(site);
		const pull = await this.#pull(repository, branch, "all", site.ref);
		return pull ? this.#state(repository, pull) : null;
	}

	async ensurePullRequest(site: SiteSpec, input: PullRequestInput): Promise<PullRequestState> {
		const repository = parseRepository(site);
		const { owner, name } = repository;
		const open = await this.#pull(repository, input.branch, "open", input.base);
		const answer = open
			? await this.#request("PATCH", `/repos/${owner}/${name}/pulls/${open.number}`, [200], {
					title: input.title,
					body: input.body,
					...(open.base.ref === input.base ? {} : { base: input.base }),
				})
			: await this.#request("POST", `/repos/${owner}/${name}/pulls`, [201], {
					title: input.title,
					body: input.body,
					head: input.branch,
					base: input.base,
				});
		const pull = pullRequestSchema.safeParse(answer.body);
		if (!pull.success) throw this.#unreadable("the pull request");
		let checks: Checks;
		try {
			checks = await this.#checks(repository, pull.data);
		} catch (error) {
			if (!(error instanceof RepositoryHostError)) throw error;
			// The pull request is written by now, and a later read gets its checks.
			checks = "unknown";
		}
		return this.#described(repository, pull.data, checks);
	}
}

/**
 * The GitHub repository host, with the dependencies its tests replace.
 * A config calls `github()`.
 */
export function createGitHubHost(
	options: GitHubOptions = {},
	dependencies: GitHubDependencies = {},
): RepositoryHost {
	return new GitHubHost(options, dependencies);
}

/**
 * The repository host for repositories on github.com. It finds a repository,
 * creates one for a new site, and opens, updates and reads pull requests
 * through GitHub's API, with the token in `GITHUB_TOKEN`.
 */
export function github(options: GitHubOptions = {}): RepositoryHost {
	return createGitHubHost(options);
}
