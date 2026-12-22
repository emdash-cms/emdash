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

/**
 * The first directory, from the root down to `directory`, that a user other
 * than `uid` and root owns or can create a file in. A directory that no other
 * user can enter hides every directory below it from them.
 */
export function sharedAncestor(
	directory: string,
	uid: number,
	stat: (path: string) => { uid: number; mode: number } = statSync,
): string | undefined {
	const path: string[] = [];
	for (let at = directory; ; at = dirname(at)) {
		path.unshift(at);
		if (dirname(at) === at) break;
	}
	let reachable = true;
	for (const part of path) {
		const { uid: owner, mode } = stat(part);
		if (owner !== uid && owner !== 0) return part;
		if (reachable && (mode & 0o022) !== 0) return part;
		if ((mode & 0o011) === 0) reachable = false;
	}
	return undefined;
}

/**
 * Where a run's directories are made: the system's temporary directory when
 * no other user of the machine can put a file there or above it, as on macOS,
 * and `emdash-fleet` in the operator's cache directory otherwise, as with
 * `/tmp` on Linux. Package managers, Node and Git read the directories above
 * a checkout, so a file another user puts there would run as the operator.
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
	try {
		mkdirSync(cache, { recursive: true, mode: 0o700 });
		const real = realpathSync(cache);
		const sharedAboveCache = sharedAncestor(real, uid);
		if (!sharedAboveCache) return real;
		unusable = `other users can also change ${sharedAboveCache}, which ${real} is or is below`;
	} catch (error) {
		unusable = `${cache} can't be used (${errorMessage(error)})`;
	}
	throw new FleetUsageError(
		"TEMPORARY_DIRECTORY_SHARED",
		`Other users of this machine can change ${sharedAbove}, which the temporary directory ${temporaryDir} is or is below, and ${unusable}. A file they put above a checkout would be read by the package manager, Node and Git that run in it. Set TMPDIR to a directory that only you can write and that is below no directory other users can write.`,
	);
}

/**
 * Makes a directory for a run, named `emdash-fleet-<name>-` and a random
 * ending, where no other user of the machine can write to it or above it.
 * When the tool ends before `removeTree` removed it, by a signal too, it is
 * removed then.
 */
export function makeTemporaryDirectory(name: string): string {
	const directory = realpathSync(mkdtempSync(join(runDirectoryParent(), `emdash-fleet-${name}-`)));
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
