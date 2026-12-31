import { dirname } from "node:path";

import { gitEnvironment } from "./child-env.js";
import { GIT_PROTOCOLS, type CommitAuthor } from "./config.js";
import type { FleetEnv } from "./env.js";
import { findOnPath } from "./executable.js";
import { outputTail, ProcessStartError, runProcess, type ProcessOutput } from "./process.js";
import { makeTemporaryDirectory, removeTree } from "./remove-tree.js";
import type { GitCredentials } from "./repository-host.js";
import { LOOPBACK_HOSTS } from "./site-http.js";

const TRAILING_LINE_BREAK_PATTERN = /\r?\n$/;
const USERNAME_VARIABLE = "EMDASH_FLEET_GIT_USERNAME";
const PASSWORD_VARIABLE = "EMDASH_FLEET_GIT_PASSWORD";
// Git runs a helper that starts with `!` through its shell. The values come
// from Git's environment, so they are in no argument and in no file.
const CREDENTIAL_HELPER = `!f() { if test "$1" = get; then printf 'username=%s\\npassword=%s\\n' "$${USERNAME_VARIABLE}" "$${PASSWORD_VARIABLE}"; fi; }; f`;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
// A hooks path that can't be a directory, so nothing can be put into it.
const NO_HOOKS = process.platform === "win32" ? "NUL" : "/dev/null";
// oxlint-disable-next-line no-control-regex -- a credential that holds a line break or NUL would corrupt Git's credential protocol
const CREDENTIAL_UNSAFE_PATTERN = /[\u0000\n\r]/;
const PLAIN_HTTP_PATTERN = /^http:/i;

export class GitError extends Error {
	override readonly name = "GitError";

	constructor(
		message: string,
		readonly output: ProcessOutput,
	) {
		super(message);
	}
}

export interface GitRemote {
	url: string;
	/** Presented to the server at the URL's origin, and to no other. */
	credentials?: GitCredentials;
}

export interface GitCommand {
	/** The repository the command runs in. */
	gitDir?: string;
	workTree?: string;
	/** The server the command talks to. Only such a command gets credentials and the SSH agent. */
	remote?: GitRemote;
	/** Added to the command's environment. */
	env?: Record<string, string>;
	input?: string;
	/** Resolve with the output for these exit codes too, instead of throwing. */
	allowExitCodes?: number[];
}

export interface GitRunnerOptions {
	/** The tool's own environment. Default: `process.env`. */
	env?: FleetEnv;
	/** Variables of that environment that Git doesn't get, such as those that hold credentials. */
	withheld?: Iterable<string>;
	author?: CommitAuthor;
	timeoutMs?: number;
	/** Hides every secret the caller knows, in what Git printed before it's cut. */
	redact(text: string): string;
}

export interface GitRunner {
	run(args: string[], command?: GitCommand): Promise<ProcessOutput>;
	/** The command's standard output, without the trailing line break. */
	read(args: string[], command?: GitCommand): Promise<string>;
}

/** The origin a credential may go to: an HTTPS server, or plain HTTP on this machine. */
function credentialOrigin(url: string): string | undefined {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return undefined;
	}
	if (parsed.protocol === "https:") return parsed.origin;
	if (parsed.protocol !== "http:") return undefined;
	if (LOOPBACK_HOSTS.has(parsed.hostname)) return parsed.origin;
	throw new Error(
		`Won't send the repository host's token to ${parsed.origin} over plain HTTP. Use the server's https address.`,
	);
}

/**
 * The protocols Git may use for one command. Plain HTTP is among them only
 * for a remote that is itself an `http` address, so an HTTPS server's
 * redirect can't lead a fetch onto it.
 */
function allowedProtocols(remote: GitRemote | undefined): string {
	const plain = isPlainHttp(remote);
	return GIT_PROTOCOLS.filter((protocol) => protocol !== "http" || plain).join(":");
}

function isPlainHttp(remote: GitRemote | undefined): boolean {
	return remote !== undefined && PLAIN_HTTP_PATTERN.test(remote.url);
}

/**
 * Runs Git for the tool. Every command runs with hooks turned off and
 * without the tool's credentials. A command that names a `remote` with
 * credentials gets them through a credential helper that answers only for
 * that remote's origin, in place of the operator's own helpers, so the token
 * is in no URL, no argument and no config file, and no helper stores it.
 *
 * Git is the program an absolute `PATH` entry names, and every command runs
 * in a directory made for it: a checkout holds files of the repository's
 * choosing, and a program is also looked for in the directory it starts in.
 * For a command without a repository the search for one stops at that
 * directory, so it reads no repository's configuration.
 */
export function createGitRunner(options: GitRunnerOptions): GitRunner {
	const withheld = [...(options.withheld ?? [])];
	const identity: Record<string, string> = options.author
		? {
				GIT_AUTHOR_NAME: options.author.name,
				GIT_AUTHOR_EMAIL: options.author.email,
				GIT_COMMITTER_NAME: options.author.name,
				GIT_COMMITTER_EMAIL: options.author.email,
			}
		: {};

	let program: string | undefined;

	const run = async (args: string[], command: GitCommand = {}): Promise<ProcessOutput> => {
		program ??= await findOnPath("git", options.env ?? process.env);
		if (!program) throw new ProcessStartError("git", true, { cause: undefined });
		const config = [
			"-c",
			`core.hooksPath=${NO_HOOKS}`,
			"-c",
			"core.fsmonitor=false",
			// The operator's own ignore file would decide what a commit of the tool holds.
			"-c",
			"core.excludesFile=",
			"-c",
			"commit.gpgSign=false",
			"-c",
			"gc.auto=0",
			"-c",
			"protocol.ext.allow=never",
		];
		// A plain-HTTP remote is a server on this machine. A redirect or a proxy
		// would carry the request, and its token, to another one.
		if (isPlainHttp(command.remote)) {
			config.push("-c", "http.followRedirects=false", "-c", "http.proxy=");
		}
		const env: Record<string, string> = {
			GIT_TERMINAL_PROMPT: "0",
			GIT_ALLOW_PROTOCOL: allowedProtocols(command.remote),
			GIT_NO_REPLACE_OBJECTS: "1",
			LC_ALL: "C",
			...identity,
			...command.env,
		};
		const credentials = command.remote?.credentials;
		const origin = credentials && command.remote ? credentialOrigin(command.remote.url) : undefined;
		if (credentials && origin) {
			if (
				CREDENTIAL_UNSAFE_PATTERN.test(credentials.username) ||
				CREDENTIAL_UNSAFE_PATTERN.test(credentials.password)
			) {
				throw new Error("The repository host's credential holds a line break.");
			}
			config.push(
				"-c",
				"credential.helper=",
				"-c",
				`credential.${origin}.helper=${CREDENTIAL_HELPER}`,
			);
			env[USERNAME_VARIABLE] = credentials.username;
			env[PASSWORD_VARIABLE] = credentials.password;
		}
		const location = [
			...(command.gitDir ? [`--git-dir=${command.gitDir}`] : []),
			...(command.workTree ? [`--work-tree=${command.workTree}`] : []),
		];
		// Git reads nothing above this directory: it gets its repository through
		// `--git-dir`, or the ceiling ends its search here.
		const ownDir = makeTemporaryDirectory("git", { private: false });
		if (!command.gitDir) env.GIT_CEILING_DIRECTORIES = dirname(ownDir);
		let output: ProcessOutput;
		try {
			output = await runProcess(program, [...config, ...location, ...args], {
				cwd: ownDir,
				env: gitEnvironment(options.env, env, {
					remote: command.remote !== undefined,
					withheld,
				}),
				input: command.input,
				timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
			});
		} finally {
			await removeTree(ownDir);
		}
		if (output.truncated) {
			throw new GitError(`git ${args[0]} printed more than the tool reads`, output);
		}
		if (output.code !== 0 && !command.allowExitCodes?.includes(output.code ?? -1)) {
			const reason = output.timedOut
				? "took too long"
				: outputTail(output, options.redact) || `exit code ${output.code}`;
			throw new GitError(`git ${args[0]} failed: ${reason}`, output);
		}
		return output;
	};

	return {
		run,
		async read(args, command) {
			return (await run(args, command)).stdout.replace(TRAILING_LINE_BREAK_PATTERN, "");
		},
	};
}
