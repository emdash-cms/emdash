import { credentialVariables } from "./child-env.js";
import type { FleetSite, LoadedFleet } from "./config.js";
import { credentialAdvice, type FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import type { SiteSpec } from "./provider.js";
import { isHeaderValue, trimHttpWhitespace } from "./site-http.js";

export interface RepositoryRef {
	repository: string;
	cloneUrl: string;
	defaultBranch: string;
	empty: boolean;
	/**
	 * Whether only the people the host gave access can read it. Left out by a
	 * host that doesn't say, such as a plain Git server.
	 */
	private?: boolean;
	/** Set by `createRepository()` for a repository that was there already, so the call created none. */
	existed?: true;
}

export interface PullRequestState {
	url: string;
	title: string;
	state: "open" | "merged" | "closed";
	/** `unknown`: not read, because the token can't read them, their read failed, or the pull request isn't open. */
	checks: "none" | "pending" | "passing" | "failing" | "unknown";
}

export interface PullRequestInput {
	branch: string;
	base: string;
	title: string;
	body: string;
}

export interface RepositoryHostContext {
	/** Where the host looks up the variables in its `credentialEnv`. */
	env: FleetEnv;
	/** Names of the variables that hold any of the fleet's credentials, for a host to keep out of a program it starts. */
	withheld?: Iterable<string>;
}

/** What Git presents to the server when it clones and pushes over HTTP. */
export interface GitCredentials {
	username: string;
	password: string;
}

/** The adapter for one Git host: what `repo` sites need beyond plain Git. */
export interface RepositoryHost {
	readonly name: string;
	/** The Git host's origin, such as `https://github.com`. `null`: the plain Git host, for any URL no other host claims. */
	readonly origin: string | null;
	/** Variables that hold the host's token: redacted in output, kept out of installs and builds. */
	readonly credentialEnv: string[];
	/**
	 * The host for one command run. The config holds a host without a context,
	 * and its other methods can be called only on the host this returns.
	 */
	withContext(context: RepositoryHostContext): RepositoryHost;
	/** `null`: no such repository. */
	findRepository(site: SiteSpec): Promise<RepositoryRef | null>;
	/**
	 * Creates the repository empty, or returns the one that is there with
	 * `existed`. Without it, the operator creates the repository.
	 */
	createRepository?(site: SiteSpec): Promise<RepositoryRef>;
	/**
	 * Opens the pull request for `branch`, or sets the title, the text and the
	 * base branch of the open one. Without it, the operator opens it.
	 */
	ensurePullRequest?(site: SiteSpec, input: PullRequestInput): Promise<PullRequestState>;
	/** The newest pull request for `branch`, or `null`. */
	pullRequest?(site: SiteSpec, branch: string): Promise<PullRequestState | null>;
	/**
	 * What Git signs in with when it clones the site's repository and pushes to
	 * it. Without it, or when it returns `undefined`, Git uses the operator's
	 * own setup, such as an SSH key.
	 */
	gitCredentials?(site: SiteSpec): GitCredentials | undefined;
	/** The web address of a file on a branch, for links in a pull request's text. */
	fileUrl?(site: SiteSpec, branch: string, path: string): string;
}

export type RepositoryHostErrorCode =
	/** The Git host refused a request for its rate; `retryAfterSeconds` says for how long, when it said. */
	| "RATE_LIMITED"
	/** The Git host refused the token, or the token may not do this. */
	| "CREDENTIAL_REFUSED"
	| "CREDENTIAL_MISSING"
	/** The token holds a line break or another character that no header can carry. */
	| "CREDENTIAL_UNSENDABLE"
	| "REPOSITORY_INVALID"
	| "HOST_ERROR";

/** An error a repository host reports. Its message is safe to print: it holds no credential. */
export class RepositoryHostError extends Error {
	override readonly name = "RepositoryHostError";
	readonly retryAfterSeconds?: number;

	constructor(
		readonly code: RepositoryHostErrorCode,
		message: string,
		options?: { cause?: unknown; retryAfterSeconds?: number },
	) {
		super(message, options?.cause === undefined ? undefined : { cause: options.cause });
		this.retryAfterSeconds = options?.retryAfterSeconds;
	}
}

/**
 * A repository host's token as a header and Git's credential helper can carry
 * it: the value of the variable `name` without the whitespace at its ends, or
 * `undefined` when the variable is unset or holds nothing else. Throws when
 * the value holds a line break inside or another character that no header
 * can carry.
 */
export function sendableToken(env: FleetEnv, name: string): string | undefined {
	const token = trimHttpWhitespace(env[name] ?? "");
	if (!token) return undefined;
	if (isHeaderValue(token)) return token;
	throw new RepositoryHostError(
		"CREDENTIAL_UNSENDABLE",
		`${name} holds a line break or another character that no token has. Check its value, and its quotes if it comes from an env file.`,
	);
}

function httpOrigin(repository: string): string | undefined {
	try {
		const url = new URL(repository);
		return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined;
	} catch {
		return undefined;
	}
}

// Git takes a backslash as part of a user name, and an address without `://` as an SSH one.
const HTTP_ADDRESS_PATTERN = /^https?:\/\/[^\\]*$/i;

/**
 * Git presents the host's credential to the clone address's origin, so that
 * has to be the host's own, in Git's reading too.
 */
export function cloneAddressFits(cloneUrl: string, origin: string): boolean {
	try {
		const url = new URL(cloneUrl);
		if (url.protocol !== "https:" && url.protocol !== "http:") return true;
		return url.origin === origin && HTTP_ADDRESS_PATTERN.test(cloneUrl);
	} catch {
		return true;
	}
}

/**
 * The repository host that handles a site's `repository`: the one whose
 * origin is the URL's, or else the plain Git host when the config lists one.
 */
export function repositoryHostFor(fleet: LoadedFleet, site: FleetSite): RepositoryHost | undefined {
	if (!site.repository) return undefined;
	const origin = httpOrigin(site.repository);
	return (
		fleet.repositoryHosts.find((host) => host.origin !== null && host.origin === origin) ??
		fleet.repositoryHosts.find((host) => host.origin === null)
	);
}

export interface RepositoryHostRun {
	/** The site's repository host, bound to this run. */
	host: RepositoryHost;
	/** The values of the host's credentials, for redaction. */
	credentials: string[];
}

/**
 * The repository hosts of the given sites, each bound to this run. Stops
 * when no host handles a site's repository or a host's token isn't set.
 */
export function requireRepositoryHosts(
	fleet: LoadedFleet,
	sites: readonly FleetSite[],
	command: string,
	context: RepositoryHostContext,
): Map<string, RepositoryHostRun> {
	const bound = new Map<RepositoryHost, RepositoryHostRun>();
	const runs = new Map<string, RepositoryHostRun>();
	for (const site of sites) {
		const host = repositoryHostFor(fleet, site);
		if (!host) {
			throw new FleetUsageError(
				"REPOSITORY_HOST_MISSING",
				`${fleet.configPath}: no repository host handles ${site.repository}, the repository of "${site.key}". Add the Git host to \`repositoryHosts\`, such as github(), or git() for any other Git server.`,
			);
		}
		let run = bound.get(host);
		if (!run) {
			const credentials: string[] = [];
			for (const name of host.credentialEnv) {
				const value = context.env[name] ?? "";
				if (!trimHttpWhitespace(value)) {
					throw new FleetUsageError(
						"CREDENTIAL_MISSING",
						`${name} ${context.env[name] === undefined ? "isn't set" : "is set but empty"}. \`${command}\` needs it for the ${host.name} repository host: ${credentialAdvice(host.name, fleet.configPath, context.env[name] === undefined)}`,
					);
				}
				credentials.push(value);
			}
			run = {
				host: host.withContext({ ...context, withheld: credentialVariables(fleet) }),
				credentials,
			};
			bound.set(host, run);
		}
		runs.set(site.key, run);
	}
	return runs;
}
