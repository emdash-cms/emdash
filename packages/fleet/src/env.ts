import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";

import { FleetUsageError } from "./errors.js";
import { findOnPath } from "./executable.js";

const DEFAULT_ENV_FILES = [".env", ".env.local"];
const GIT_TIMEOUT_MS = 10_000;

const GUIDE = "https://docs.emdashcms.com/deployment/fleet/";
/** The guide's section on the token, by the name of the provider. */
const TOKEN_SECTIONS = new Map([["cloudflare", "create-the-cloudflare-token"]]);

export type FleetEnv = Record<string, string | undefined>;

/** What to do about a credential that is `unset` or set but empty, and how to create it when the guide says so. */
export function credentialAdvice(platform: string, configPath: string, unset: boolean): string {
	const section = TOKEN_SECTIONS.get(platform);
	const where = unset
		? `set it in the environment, or in .env or .env.local beside ${configPath}, or with --env-file in the file it names`
		: "give it a value where it's set. An empty variable in the environment wins over an env file";
	return `${where}.${section ? ` To create the token, see ${GUIDE}#${section}` : ""}`;
}

export type EnvVariable = { state: "unset" | "empty" } | { state: "set"; value: string };

/**
 * A variable that is set but empty is told apart from one that isn't set. An
 * empty credential is a mistake to report: a CI job gets a secret it can't
 * read as an empty string.
 */
export function envVariable(env: FleetEnv, name: string): EnvVariable {
	const value = env[name];
	if (value === undefined) return { state: "unset" };
	return value === "" ? { state: "empty" } : { state: "set", value };
}

export interface LoadFleetEnvOptions {
	/** Files to read instead of `.env` and `.env.local` beside the config, relative to `cwd`. */
	envFiles?: string[];
	/** Default: `process.cwd()`. */
	cwd?: string;
	/** Default: `process.env`. A variable set here wins over the files. */
	env?: FleetEnv;
}

export interface LoadedFleetEnv {
	/**
	 * `env` with the files' variables added, for looking single variables up.
	 * `process.env` stays as it was, and a child process gets only the variables
	 * it needs, never this whole map.
	 */
	env: FleetEnv;
	/** Absolute paths of the files that were read, in reading order. */
	files: string[];
	/** The files among them that Git couldn't be asked about, because it isn't installed. */
	unchecked: string[];
}

function errorCode(error: unknown): unknown {
	return error instanceof Error && "code" in error ? error.code : undefined;
}

function insideRepository(directory: string): boolean {
	let current = directory;
	while (true) {
		if (existsSync(join(current, ".git"))) return true;
		const parent = dirname(current);
		if (parent === current) return false;
		current = parent;
	}
}

type Tracking = "tracked" | "untracked" | "unchecked";

/** What Git needs to find its own configuration and to accept the repository's owner. */
const GIT_NAMES = new Set([
	"PATH",
	"HOME",
	"XDG_CONFIG_HOME",
	"GIT_CONFIG_GLOBAL",
	"GIT_CONFIG_SYSTEM",
	"GIT_CONFIG_NOSYSTEM",
	"SUDO_UID",
	"SYSTEMROOT",
	"USERPROFILE",
	"HOMEDRIVE",
	"HOMEPATH",
	"PROGRAMDATA",
]);

// A caller's GIT_DIR, GIT_WORK_TREE or GIT_INDEX_FILE would make Git answer
// for that repository instead of the one the file is in. The fleet's
// credentials stay out, because Git starts programs that its configuration names.
function gitEnvironment(): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(process.env).filter(([name]) => GIT_NAMES.has(name.toUpperCase())),
	);
}

function askGit(git: string, path: string, file: string, timeoutMs: number): Promise<Tracking> {
	return new Promise((resolveTracking, reject) => {
		execFile(
			git,
			["--literal-pathspecs", "ls-files", "--error-unmatch", "--", basename(path)],
			{ cwd: dirname(path), env: gitEnvironment(), timeout: timeoutMs },
			(error, _stdout, stderr) => {
				if (!error) return resolveTracking("tracked");
				// `ls-files --error-unmatch` exits with 1 for a path that isn't in the index.
				if (error.code === 1) return resolveTracking("untracked");
				if (error.code === "ENOENT") return resolveTracking("unchecked");
				const reason = error.killed
					? `Git didn't answer within ${timeoutMs / 1000} seconds`
					: stderr.trim().split("\n")[0] || error.message;
				reject(
					new FleetUsageError(
						"ENV_FILE_UNCHECKED",
						`Couldn't check whether ${file} is tracked by Git: ${reason}`,
						{ cause: error },
					),
				);
			},
		);
	});
}

/** Whether Git tracks `file`, or the file that it leads to when it is a link. */
export async function gitTracking(
	file: string,
	options: { timeoutMs?: number } = {},
): Promise<Tracking> {
	// Git is asked about the file where it lies and about its real path. For a
	// link, the real path is the file whose text is read. It also spells the
	// name as the file system stored it, and `ls-files` matches names
	// case-sensitively even where the file system doesn't.
	const own = join(await realpath(dirname(file)), basename(file));
	const real = await realpath(file);
	const paths = [...new Set([own, real])].filter((path) => insideRepository(dirname(path)));
	if (paths.length === 0) return "untracked";
	const git = await findOnPath("git");
	if (!git) return "unchecked";
	const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
	const answers = await Promise.all(paths.map((path) => askGit(git, path, file, timeoutMs)));
	if (answers.includes("tracked")) return "tracked";
	return answers.includes("unchecked") ? "unchecked" : "untracked";
}

async function readEnvFile(file: string, named: boolean): Promise<string | undefined> {
	try {
		// Node.js itself opens the file of an `--env-file` option, also one after the script's name.
		if (named && (await stat(file)).isFIFO()) {
			throw new Error(
				"it is a pipe, and Node.js itself empties a pipe that `--env-file` names. Write the variables to a file that only you can read, or set them in the environment",
			);
		}
		return await readFile(file, "utf8");
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			if (!named) return undefined;
			throw new FleetUsageError("ENV_FILE_NOT_FOUND", `${file} doesn't exist.`, { cause: error });
		}
		const reason = error instanceof Error ? error.message : String(error);
		throw new FleetUsageError("ENV_FILE_UNREADABLE", `Couldn't read ${file}: ${reason}`, {
			cause: error,
		});
	}
}

/**
 * Reads the fleet's env files as dotenv text, without running anything in
 * them, and returns their variables under the environment's own. A later file
 * wins over an earlier one. Stops at a file that Git tracks.
 */
export async function loadFleetEnv(
	fleet: { configPath: string },
	options: LoadFleetEnvOptions = {},
): Promise<LoadedFleetEnv> {
	const environment = options.env ?? process.env;
	const named = options.envFiles !== undefined && options.envFiles.length > 0;
	const candidates = named
		? options.envFiles!.map((file) => resolve(options.cwd ?? process.cwd(), file))
		: DEFAULT_ENV_FILES.map((file) => join(dirname(fleet.configPath), file));

	const fromFiles: FleetEnv = {};
	const files: string[] = [];
	const unchecked: string[] = [];
	for (const file of candidates) {
		// oxlint-disable-next-line no-await-in-loop -- a later file overrides an earlier one
		const text = await readEnvFile(file, named);
		if (text === undefined) continue;
		// oxlint-disable-next-line no-await-in-loop -- stops at the first tracked file
		const tracking = await gitTracking(file);
		if (tracking === "tracked") {
			throw new FleetUsageError(
				"ENV_FILE_TRACKED",
				`${file} is tracked by Git. Remove it from the repository with \`git rm --cached\`, or keep the credentials in another file and pass it with --env-file.`,
			);
		}
		if (tracking === "unchecked") unchecked.push(file);
		Object.assign(fromFiles, parseEnv(text));
		files.push(file);
	}

	const env: FleetEnv = { ...fromFiles };
	for (const [name, value] of Object.entries(environment)) {
		if (value !== undefined) env[name] = value;
	}
	return { env, files, unchecked };
}
