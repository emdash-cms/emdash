import { BRANCH_NAME_PATTERN } from "../config.js";
import { createGitRunner, GitError } from "../git.js";
import type { SiteSpec } from "../provider.js";
import { createRedactor } from "../redact.js";
import {
	RepositoryHostError,
	sendableToken,
	type GitCredentials,
	type RepositoryHost,
	type RepositoryHostContext,
	type RepositoryRef,
} from "../repository-host.js";

const NOT_FOUND_PATTERN =
	/not found|does not appear to be a git repository|does not exist|no such file/i;
const REFUSED_PATTERN =
	/authentication failed|permission denied|access denied|could not read (?:username|password)/i;
const HEAD_PATTERN = /^ref: refs\/heads\/(\S+)\tHEAD$/m;
const BRANCH_PATTERN = /^[0-9a-f]+\trefs\/heads\/(\S+)$/gm;
const FALLBACK_BRANCH = "main";

export interface GitHostOptions {
	/**
	 * The origin of the one server this host is for, such as
	 * `https://git.example.com`. Without it, the host handles every repository
	 * no other host claims.
	 */
	origin?: string;
	/**
	 * Name of the environment variable that holds a token for the server at
	 * `origin`. Git presents it over HTTPS, or over plain HTTP to a server on
	 * this machine. Without it, Git signs in the way the operator set it up,
	 * such as with an SSH key.
	 */
	tokenEnv?: string;
	/** The user name that goes with the token. Default: `git`. */
	username?: string;
}

function requireRepository(site: SiteSpec): string {
	if (!site.repository) {
		throw new RepositoryHostError(
			"REPOSITORY_INVALID",
			`The entry of "${site.key}" names no \`repository\`.`,
		);
	}
	return site.repository;
}

function branchName(url: string, name: string): string {
	if (!BRANCH_NAME_PATTERN.test(name)) {
		throw new RepositoryHostError(
			"HOST_ERROR",
			`${url} names a default branch this version can't use.`,
		);
	}
	return name;
}

class PlainGitHost implements RepositoryHost {
	readonly name = "git";
	readonly origin: string | null;
	readonly credentialEnv: string[];
	readonly #options: GitHostOptions;
	readonly #context: RepositoryHostContext | undefined;

	constructor(options: GitHostOptions, context?: RepositoryHostContext) {
		this.#options = options;
		this.#context = context;
		this.origin = options.origin ?? null;
		this.credentialEnv = options.tokenEnv ? [options.tokenEnv] : [];
	}

	withContext(context: RepositoryHostContext): RepositoryHost {
		return new PlainGitHost(this.#options, context);
	}

	#bound(): RepositoryHostContext {
		if (!this.#context) throw new Error("Call withContext() before the repository host's methods.");
		return this.#context;
	}

	gitCredentials(): GitCredentials | undefined {
		const name = this.#options.tokenEnv;
		const token = name ? sendableToken(this.#bound().env, name) : undefined;
		return token ? { username: this.#options.username ?? "git", password: token } : undefined;
	}

	async findRepository(site: SiteSpec): Promise<RepositoryRef | null> {
		const url = requireRepository(site);
		const remote = { url, credentials: this.gitCredentials() };
		const runner = createGitRunner({
			withheld: this.#bound().withheld,
			redact: createRedactor([remote.credentials?.password]),
		});
		let head: string;
		try {
			head = await runner.read(["ls-remote", "--symref", "--", url, "HEAD"], { remote });
		} catch (error) {
			if (!(error instanceof GitError)) throw error;
			const reason = error.output.stderr;
			if (NOT_FOUND_PATTERN.test(reason)) return null;
			throw new RepositoryHostError(
				REFUSED_PATTERN.test(reason) ? "CREDENTIAL_REFUSED" : "HOST_ERROR",
				`Couldn't read ${url}: ${error.message}`,
				{ cause: error },
			);
		}
		const named = HEAD_PATTERN.exec(head)?.[1];
		if (named) {
			return {
				repository: url,
				cloneUrl: url,
				defaultBranch: branchName(url, named),
				empty: false,
			};
		}

		const refs = await runner.read(["ls-remote", "--heads", "--", url], { remote });
		const branches = Array.from(refs.matchAll(BRANCH_PATTERN), (match) => match[1]!);
		if (branches.length > 1 && (site.ref === undefined || !branches.includes(site.ref))) {
			throw new RepositoryHostError(
				"HOST_ERROR",
				`${url} names no default branch and has ${branches.length} branches. Name the branch to use in the entry's \`ref\`.`,
			);
		}
		const only = branches.length > 1 ? site.ref : branches[0];
		return {
			repository: url,
			cloneUrl: url,
			defaultBranch: only === undefined ? FALLBACK_BRANCH : branchName(url, only),
			empty: only === undefined,
		};
	}
}

/**
 * The repository host for a Git server that has no host of its own. It finds
 * a repository with Git itself and has no API to call, so the operator
 * creates repositories and opens pull requests. `git()` handles every
 * repository no other host claims and signs in the way Git is set up.
 * `git({ origin, tokenEnv })` is for one server and signs in with a token.
 */
export function git(options: GitHostOptions = {}): RepositoryHost {
	if (options.origin !== undefined) {
		let origin: string | undefined;
		try {
			const url = new URL(options.origin);
			if (url.protocol === "https:" || url.protocol === "http:") origin = url.origin;
		} catch {
			origin = undefined;
		}
		if (origin !== options.origin) {
			throw new TypeError(
				"git({ origin }) takes a server's origin such as https://git.example.com: the scheme and the host, without a user name, a token, a path, a query or a fragment.",
			);
		}
	}
	if (options.tokenEnv !== undefined && options.origin === undefined) {
		throw new TypeError(
			"git({ tokenEnv }) needs `origin`, the server the token is for, so the token goes to no other server.",
		);
	}
	return new PlainGitHost(options);
}
