import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
} from "node:fs";
import { chmod, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

import { FleetUsageError } from "./errors.js";
import { atEnd } from "./process.js";
import { errorMessage } from "./redact.js";

const temporary = new Map<string, () => void>();

async function makeWritable(directory: string): Promise<void> {
	await chmod(directory, 0o700).catch(() => {});
	const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
	await Promise.all(
		entries
			.filter((entry) => entry.isDirectory())
			.map((entry) => makeWritable(join(directory, entry.name))),
	);
}

function makeWritableNow(directory: string): void {
	try {
		chmodSync(directory, 0o700);
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			if (entry.isDirectory()) makeWritableNow(join(directory, entry.name));
		}
	} catch {
		// What can't be read is left to the removal, which reports nothing either.
	}
}

function removeNow(directory: string): void {
	const options = { recursive: true, force: true, maxRetries: 3, retryDelay: 50 };
	try {
		rmSync(directory, options);
	} catch {
		makeWritableNow(directory);
		rmSync(directory, options);
	}
}

export interface SharedDirectory {
	path: string;
	/** Who else can create a file in it: the user who owns it, its group, or every user. */
	writer: "owner" | "group" | "everyone";
}

/**
 * The first directory, from the root down to `directory`, that a user other
 * than `uid` and root owns or can create a file in. A directory that no other
 * user can enter hides every directory below it from them. A group that can
 * write counts as other users, because its members can't be read from here.
 */
export function sharedAncestor(
	directory: string,
	uid: number,
	stat: (path: string) => { uid: number; mode: number } = statSync,
): SharedDirectory | undefined {
	const path: string[] = [];
	for (let at = directory; ; at = dirname(at)) {
		path.unshift(at);
		if (dirname(at) === at) break;
	}
	let reachable = true;
	for (const part of path) {
		const { uid: owner, mode } = stat(part);
		if (owner !== uid && owner !== 0) return { path: part, writer: "owner" };
		if (reachable && (mode & 0o002) !== 0) return { path: part, writer: "everyone" };
		if (reachable && (mode & 0o020) !== 0) return { path: part, writer: "group" };
		if ((mode & 0o011) === 0) reachable = false;
	}
	return undefined;
}

function whyShared(shared: SharedDirectory, directory: string): string {
	const who =
		shared.writer === "owner"
			? `${shared.path} belongs to another user`
			: shared.writer === "group"
				? `the group of ${shared.path} can write to it`
				: `every user can write to ${shared.path}`;
	return shared.path === directory ? who : `${who}, and ${directory} is below it`;
}

/**
 * Where a run's directories are made: the system's temporary directory when
 * no other user of the machine can put a file there or above it, as on macOS,
 * and `emdash-fleet` in the operator's cache directory otherwise, as with
 * `/tmp` on Linux. Package managers and Node read the directories above a
 * checkout, so a file another user puts there would run as the operator.
 */
function runDirectoryParent(): string {
	const temporaryDir = realpathSync(tmpdir());
	const uid = process.getuid?.();
	// Windows has no owners or modes to read, and a temporary directory per user.
	if (uid === undefined) return temporaryDir;
	const sharedAbove = sharedAncestor(temporaryDir, uid);
	if (!sharedAbove) return temporaryDir;

	const cacheHome = process.env.XDG_CACHE_HOME;
	const cache = join(
		cacheHome && isAbsolute(cacheHome) ? cacheHome : join(homedir(), ".cache"),
		"emdash-fleet",
	);
	let unusable: string;
	let ownGroupWritable: string | undefined;
	try {
		mkdirSync(cache, { recursive: true, mode: 0o700 });
		const real = realpathSync(cache);
		const sharedAboveCache = sharedAncestor(real, uid);
		if (!sharedAboveCache) return real;
		unusable = whyShared(sharedAboveCache, real);
		if (sharedAboveCache.writer === "group" && statSync(sharedAboveCache.path).uid === uid) {
			ownGroupWritable = sharedAboveCache.path;
		}
	} catch (error) {
		unusable = `${cache} can't be made (${errorMessage(error)})`;
	}
	const advice = ownGroupWritable
		? `Take the group's write permission away from ${ownGroupWritable}, also when you are that group's only member, because the tool can't read who is in a group. Or set`
		: "Set";
	throw new FleetUsageError(
		"TEMPORARY_DIRECTORY_SHARED",
		`No directory for the run's files is out of reach of this machine's other users. The temporary directory isn't: ${whyShared(sharedAbove, temporaryDir)}. The cache directory isn't: ${unusable}. A file above a directory of the run would be read by a package manager or Node that runs in it. ${advice} TMPDIR to a directory that only you can write and that is below no directory others can write. Set it in the environment the command starts in, not in an env file.`,
	);
}

/**
 * Makes a directory for a run, named `emdash-fleet-<name>-` and a random
 * ending, where no other user of the machine can write to it or above it.
 * With `private: false` it is in the system's temporary directory wherever
 * that is, for a directory that no program looks above. When the tool ends
 * before `removeTree` removed it, by a signal too, it is removed then.
 */
export function makeTemporaryDirectory(name: string, options: { private?: boolean } = {}): string {
	const parent = options.private === false ? realpathSync(tmpdir()) : runDirectoryParent();
	const directory = realpathSync(mkdtempSync(join(parent, `emdash-fleet-${name}-`)));
	temporary.set(
		directory,
		atEnd(() => removeNow(directory)),
	);
	return directory;
}

/**
 * Removes a directory that a repository's code wrote into, also when that
 * code left directories without write permission. What still can't be removed
 * stays in the temporary directory; it holds no credential.
 */
export async function removeTree(directory: string): Promise<void> {
	try {
		await rm(directory, { recursive: true, force: true });
	} catch {
		await makeWritable(directory);
		await rm(directory, { recursive: true, force: true }).catch(() => {});
	}
	temporary.get(directory)?.();
	temporary.delete(directory);
}
