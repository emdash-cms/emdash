import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { SiteSpec } from "../provider.js";
import {
	RepositoryHostError,
	type GitCredentials,
	type PullRequestInput,
	type PullRequestState,
	type RepositoryHost,
	type RepositoryHostContext,
	type RepositoryRef,
} from "../repository-host.js";

const DEFAULT_ORIGIN = "https://git.example.test";
const DEFAULT_BRANCH = "main";
const AUTHOR = {
	GIT_AUTHOR_NAME: "Site Owner",
	GIT_AUTHOR_EMAIL: "owner@example.com",
	GIT_COMMITTER_NAME: "Site Owner",
	GIT_COMMITTER_EMAIL: "owner@example.com",
};

const GIT_SUFFIX_PATTERN = /\.git$/;
const PUBLIC_MARKER = "emdash-fleet-public";
const REPOSITORY_PATH_PATTERN = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

export interface LocalRepositoryHostOptions {
	/** The directory that holds the repositories and the pull requests. */
	root: string;
	/** The origin of the repositories' URLs. Default: `https://git.example.test`. */
	origin?: string;
	/** Variables the host requires, as a Git host requires its token. Default: none. */
	credentialEnv?: string[];
	/** `false`: a host without pull requests, like the plain Git host. Default: `true`. */
	pullRequests?: boolean;
	/** `false`: a host that creates no repositories, like the plain Git host. Default: `true`. */
	createRepositories?: boolean;
}

interface StoredPullRequest {
	number: number;
	repository: string;
	branch: string;
	base: string;
	title: string;
	body: string;
	state: PullRequestState["state"];
	checks: PullRequestState["checks"];
}

// Two sites of one wave change the pull requests at the same time.
const storeQueues = new Map<string, Promise<unknown>>();
// Two runs of one site create its repository at the same time.
const creations = new Map<string, Promise<void>>();

// An inherited GIT_DIR or GIT_WORK_TREE, as a Git hook or `git rebase --exec` sets
// them, would point every command here at the repository of whoever runs the tests.
function withoutGitVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(env).filter(([name]) => !name.toUpperCase().startsWith("GIT_")),
	);
}

/** Runs Git for the local Git host and for tests that prepare repositories on it. */
export function localGit(
	args: string[],
	options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<string> {
	return new Promise((resolveOutput, reject) => {
		execFile(
			"git",
			[
				"-c",
				"init.defaultBranch=main",
				"-c",
				"commit.gpgSign=false",
				"-c",
				"core.hooksPath=/dev/null",
				...args,
			],
			{
				cwd: options.cwd,
				env: {
					...withoutGitVariables(process.env),
					...AUTHOR,
					GIT_CONFIG_NOSYSTEM: "1",
					...options.env,
				},
				maxBuffer: 16 * 1024 * 1024,
			},
			(error, stdout, stderr) => {
				if (error) reject(new Error(`git ${args[0]} failed: ${stderr.trim() || error.message}`));
				else resolveOutput(stdout.trim());
			},
		);
	});
}

/**
 * The Git host the local repository host talks to: bare repositories in a
 * directory, and pull requests in a JSON file beside them. Tests use it to
 * put repositories there and to do what people do on a Git host.
 */
export class LocalGitHost {
	readonly origin: string;
	readonly #root: string;

	constructor(root: string, origin = DEFAULT_ORIGIN) {
		this.#root = root;
		this.origin = origin;
	}

	/** The URL a site's `repository` names, for the repository `path` such as `agency/harbour`. */
	url(path: string): string {
		return `${this.origin}/${path}`;
	}

	/** Where the bare repository of `path` is on disk, which is also its clone URL. */
	directory(path: string): string {
		return join(this.#root, "repositories", `${path}.git`);
	}

	/** The repository path of a URL of this host, or `undefined`. */
	pathOf(url: string | undefined): string | undefined {
		if (!url?.startsWith(`${this.origin}/`)) return undefined;
		const path = url.slice(this.origin.length + 1).replace(GIT_SUFFIX_PATTERN, "");
		return REPOSITORY_PATH_PATTERN.test(path) ? path : undefined;
	}

	/**
	 * Creates a repository. `files` become its first commit on `main`; without
	 * them the repository stays empty.
	 */
	async createRepository(path: string, files?: Record<string, string>): Promise<void> {
		const directory = this.directory(path);
		await mkdir(dirname(directory), { recursive: true });
		await localGit(["init", "--quiet", "--bare", directory]);
		if (files) await this.commit(path, DEFAULT_BRANCH, files, "Initial commit");
	}

	/** Lets everyone read a repository, as a Git host's visibility setting does. */
	async publish(path: string): Promise<void> {
		await writeFile(join(this.directory(path), PUBLIC_MARKER), "");
	}

	isPublic(path: string): boolean {
		return existsSync(join(this.directory(path), PUBLIC_MARKER));
	}

	/**
	 * Adds a commit to a branch, as someone other than the tool. A branch that
	 * doesn't exist yet starts at `from`, or without a parent when the
	 * repository is empty. A `null` value deletes the file.
	 */
	async commit(
		path: string,
		branch: string,
		files: Record<string, string | null>,
		message: string,
		from = DEFAULT_BRANCH,
	): Promise<string> {
		const directory = this.directory(path);
		const work = await mkdtemp(join(tmpdir(), "emdash-fleet-local-host-"));
		try {
			const exists = async (name: string) =>
				(await localGit(["ls-remote", "--heads", directory, `refs/heads/${name}`])) !== "";
			await localGit(["init", "--quiet", work]);
			const start = (await exists(branch)) ? branch : (await exists(from)) ? from : undefined;
			if (start) {
				await localGit(["fetch", "--quiet", directory, `refs/heads/${start}`], { cwd: work });
				await localGit(["checkout", "--quiet", "-B", branch, "FETCH_HEAD"], { cwd: work });
			} else {
				await localGit(["checkout", "--quiet", "--orphan", branch], { cwd: work });
			}
			for (const [file, content] of Object.entries(files)) {
				const target = join(work, file);
				if (content === null) {
					// oxlint-disable-next-line no-await-in-loop -- a handful of fixture files
					await rm(target, { force: true });
					continue;
				}
				// oxlint-disable-next-line no-await-in-loop -- a handful of fixture files
				await mkdir(dirname(target), { recursive: true });
				// oxlint-disable-next-line no-await-in-loop -- a handful of fixture files
				await writeFile(target, content);
			}
			await localGit(["add", "--all"], { cwd: work });
			await localGit(["commit", "--quiet", "--allow-empty", "-m", message], { cwd: work });
			await localGit(["push", "--quiet", directory, `HEAD:refs/heads/${branch}`], { cwd: work });
			return await localGit(["rev-parse", "HEAD"], { cwd: work });
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	}

	/**
	 * Makes a branch refuse every push, as a protected branch does, or lets it
	 * take pushes again.
	 */
	async protectBranch(path: string, branch: string, on = true): Promise<void> {
		const hook = join(this.directory(path), "hooks", "pre-receive");
		if (!on) {
			await rm(hook, { force: true });
			await rm(join(dirname(hook), "protected-branches"), { force: true });
			return;
		}
		await mkdir(dirname(hook), { recursive: true });
		const list = join(dirname(hook), "protected-branches");
		const branches = new Set([
			...(await readFile(list, "utf8").catch(() => "")).split("\n").filter(Boolean),
			`refs/heads/${branch}`,
		]);
		await writeFile(list, `${[...branches].join("\n")}\n`);
		await writeFile(
			hook,
			`#!/bin/sh\nwhile read old new ref; do\n\tif grep -qxF "$ref" "$(dirname "$0")/protected-branches"; then\n\t\techo "protected branch: \${ref#refs/heads/} takes changes through a pull request" >&2\n\t\texit 1\n\tfi\ndone\n`,
		);
		await chmod(hook, 0o755);
	}

	/** Every commit of a branch, newest first: its ID, tree and whole message. */
	async commits(
		path: string,
		branch: string,
	): Promise<{ sha: string; tree: string; message: string }[]> {
		const log = await localGit([
			"--git-dir",
			this.directory(path),
			"log",
			"--format=%H%x1f%T%x1f%B%x00",
			`refs/heads/${branch}`,
		]);
		return log
			.split("\0")
			.map((record) => record.trim())
			.filter((record) => record !== "")
			.map((record) => {
				const [sha = "", tree = "", message = ""] = record.split("\x1f");
				return { sha, tree, message: message.trim() };
			});
	}

	/** The paths of every file on a branch. */
	async files(path: string, branch: string): Promise<string[]> {
		const names = await localGit([
			"--git-dir",
			this.directory(path),
			"ls-tree",
			"-r",
			"--name-only",
			`refs/heads/${branch}`,
		]);
		return names === "" ? [] : names.split("\n");
	}

	/** The commit a branch points at, or `undefined` when the repository has no such branch. */
	async branch(path: string, branch: string): Promise<string | undefined> {
		if (!existsSync(this.directory(path))) return undefined;
		const sha = await localGit([
			"--git-dir",
			this.directory(path),
			"rev-parse",
			"--verify",
			"--quiet",
			`refs/heads/${branch}`,
		]).catch(() => "");
		return sha || undefined;
	}

	/** A file's content on a branch. */
	file(path: string, branch: string, file: string): Promise<string> {
		return localGit(["--git-dir", this.directory(path), "show", `refs/heads/${branch}:${file}`]);
	}

	/** The files a branch's newest commit changes. */
	async changedFiles(path: string, branch: string): Promise<string[]> {
		const names = await localGit([
			"--git-dir",
			this.directory(path),
			"diff-tree",
			"-r",
			"--no-commit-id",
			"--name-only",
			`refs/heads/${branch}`,
		]);
		return names === "" ? [] : names.split("\n");
	}

	/** The message of a branch's newest commit, or of each commit the base doesn't have. */
	async messages(path: string, branch: string, base = DEFAULT_BRANCH): Promise<string[]> {
		const log = await localGit([
			"--git-dir",
			this.directory(path),
			"log",
			"--format=%B%x00",
			`refs/heads/${base}..refs/heads/${branch}`,
		]);
		return log
			.split("\0")
			.map((message) => message.trim())
			.filter((message) => message !== "");
	}

	get #storePath(): string {
		return join(this.#root, "pull-requests.json");
	}

	async stored(): Promise<StoredPullRequest[]> {
		try {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the file this class writes
			return JSON.parse(await readFile(this.#storePath, "utf8")) as StoredPullRequest[];
		} catch {
			return [];
		}
	}

	async #save(pulls: StoredPullRequest[]): Promise<void> {
		await mkdir(this.#root, { recursive: true });
		await writeFile(this.#storePath, JSON.stringify(pulls, null, "\t"));
	}

	pullRequestUrl(pull: Pick<StoredPullRequest, "repository" | "number">): string {
		return `${this.origin}/${pull.repository}/pulls/${pull.number}`;
	}

	#exclusive<Result>(change: () => Promise<Result>): Promise<Result> {
		const result = (storeQueues.get(this.#storePath) ?? Promise.resolve()).then(change, change);
		storeQueues.set(
			this.#storePath,
			result.catch(() => {}),
		);
		return result;
	}

	#change(url: string, change: (pull: StoredPullRequest) => void): Promise<StoredPullRequest> {
		return this.#exclusive(async () => {
			const pulls = await this.stored();
			const pull = pulls.find((candidate) => this.pullRequestUrl(candidate) === url);
			if (!pull) throw new Error(`The local Git host has no pull request ${url}.`);
			change(pull);
			await this.#save(pulls);
			return pull;
		});
	}

	/**
	 * Merges a pull request: the base moves to the branch's commit, or, with
	 * `squash`, gets one new commit with the branch's content. The branch stays.
	 */
	async mergePullRequest(url: string, options: { squash?: boolean } = {}): Promise<void> {
		const pull = await this.#change(url, (found) => {
			found.state = "merged";
		});
		const directory = this.directory(pull.repository);
		let sha = await localGit(["--git-dir", directory, "rev-parse", `refs/heads/${pull.branch}`]);
		if (options.squash) {
			sha = await localGit([
				"--git-dir",
				directory,
				"commit-tree",
				`${sha}^{tree}`,
				"-p",
				`refs/heads/${pull.base}`,
				"-m",
				pull.title,
			]);
		}
		await localGit(["--git-dir", directory, "update-ref", `refs/heads/${pull.base}`, sha]);
	}

	/** Closes a pull request without merging it. */
	async closePullRequest(url: string): Promise<void> {
		await this.#change(url, (found) => {
			found.state = "closed";
		});
	}

	async setChecks(url: string, checks: PullRequestState["checks"]): Promise<void> {
		await this.#change(url, (found) => {
			found.checks = checks;
		});
	}

	/**
	 * Opens a pull request for the branch, or changes the open one. Two calls
	 * for one branch at the same time still leave one open pull request.
	 */
	ensure(
		wanted: Pick<StoredPullRequest, "repository" | "branch" | "base" | "title" | "body">,
	): Promise<StoredPullRequest> {
		return this.#exclusive(async () => {
			const pulls = await this.stored();
			const open = pulls.find(
				(pull) =>
					pull.repository === wanted.repository &&
					pull.branch === wanted.branch &&
					pull.state === "open",
			);
			if (open) {
				Object.assign(open, wanted);
				await this.#save(pulls);
				return open;
			}
			const created: StoredPullRequest = {
				...wanted,
				number: pulls.length + 1,
				state: "open",
				checks: "none",
			};
			await this.#save([...pulls, created]);
			return created;
		});
	}
}

class LocalRepositoryHost implements RepositoryHost {
	readonly name = "local";
	readonly origin: string;
	readonly credentialEnv: string[];
	readonly #options: LocalRepositoryHostOptions;
	readonly #platform: LocalGitHost;
	readonly #context: RepositoryHostContext | undefined;
	ensurePullRequest?: RepositoryHost["ensurePullRequest"];
	pullRequest?: RepositoryHost["pullRequest"];
	createRepository?: RepositoryHost["createRepository"];

	constructor(options: LocalRepositoryHostOptions, context?: RepositoryHostContext) {
		this.#options = options;
		this.#platform = new LocalGitHost(options.root, options.origin);
		this.origin = this.#platform.origin;
		this.credentialEnv = options.credentialEnv ?? [];
		this.#context = context;
		if (options.pullRequests !== false) {
			this.ensurePullRequest = (site, input) => this.#ensure(site, input);
			this.pullRequest = (site, branch) => this.#newest(site, branch);
		}
		if (options.createRepositories !== false) {
			this.createRepository = (site) => this.#create(site);
		}
	}

	withContext(context: RepositoryHostContext): RepositoryHost {
		return new LocalRepositoryHost(this.#options, context);
	}

	#path(site: SiteSpec): string {
		if (!this.#context) throw new Error("Call withContext() before the repository host's methods.");
		for (const name of this.credentialEnv) {
			if (!this.#context.env[name]) {
				throw new RepositoryHostError("CREDENTIAL_MISSING", `${name} isn't set.`);
			}
		}
		const path = this.#platform.pathOf(site.repository);
		if (!path) {
			throw new RepositoryHostError(
				"REPOSITORY_INVALID",
				`The repository of "${site.key}" isn't a URL of ${this.origin}.`,
			);
		}
		return path;
	}

	gitCredentials(): GitCredentials | undefined {
		return undefined;
	}

	fileUrl(site: SiteSpec, branch: string, path: string): string {
		return `${this.origin}/${this.#path(site)}/src/${branch}/${path}`;
	}

	async findRepository(site: SiteSpec): Promise<RepositoryRef | null> {
		const path = this.#path(site);
		const directory = this.#platform.directory(path);
		if (!existsSync(directory)) return null;
		const heads = await localGit(["--git-dir", directory, "for-each-ref", "refs/heads"]);
		return {
			repository: this.#platform.url(path),
			cloneUrl: directory,
			defaultBranch: DEFAULT_BRANCH,
			empty: heads === "",
			private: !this.#platform.isPublic(path),
		};
	}

	async #create(site: SiteSpec): Promise<RepositoryRef> {
		const path = this.#path(site);
		const directory = this.#platform.directory(path);
		let creating = creations.get(directory);
		const existed = creating !== undefined || existsSync(directory);
		if (!creating) {
			creating = existed ? Promise.resolve() : this.#platform.createRepository(path);
			creations.set(directory, creating);
			void creating.finally(() => creations.delete(directory)).catch(() => {});
		}
		await creating;
		const created = await this.findRepository(site);
		if (!created) {
			throw new RepositoryHostError("HOST_ERROR", `Couldn't create ${this.#platform.url(path)}.`);
		}
		return existed ? { ...created, existed } : created;
	}

	#state(pull: StoredPullRequest): PullRequestState {
		return {
			url: this.#platform.pullRequestUrl(pull),
			title: pull.title,
			state: pull.state,
			checks: pull.state === "open" ? pull.checks : "unknown",
		};
	}

	async #ensure(site: SiteSpec, input: PullRequestInput): Promise<PullRequestState> {
		const repository = this.#path(site);
		for (const branch of [input.branch, input.base]) {
			// oxlint-disable-next-line no-await-in-loop -- two branches
			if (!(await this.#platform.branch(repository, branch))) {
				throw new RepositoryHostError(
					"HOST_ERROR",
					`${this.#platform.url(repository)} has no branch ${branch}.`,
				);
			}
		}
		return this.#state(await this.#platform.ensure({ repository, ...input }));
	}

	async #newest(site: SiteSpec, branch: string): Promise<PullRequestState | null> {
		const repository = this.#path(site);
		const newest = (await this.#platform.stored()).findLast(
			(pull) => pull.repository === repository && pull.branch === branch,
		);
		return newest ? this.#state(newest) : null;
	}
}

/**
 * A repository host for tests: repositories are bare Git repositories in a
 * directory, and pull requests are records in a file. `new LocalGitHost(root)`
 * gives a test the Git host behind it.
 */
export function localRepositoryHost(options: LocalRepositoryHostOptions): RepositoryHost {
	return new LocalRepositoryHost(options);
}
