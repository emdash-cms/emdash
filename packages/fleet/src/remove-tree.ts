import { chmodSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { chmod, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { atEnd } from "./process.js";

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
 * Makes a directory for a run in the system's temporary directory, named
 * `emdash-fleet-<name>-` and a random ending. When the tool ends before
 * `removeTree` removed it, by a signal too, it is removed then.
 */
export function makeTemporaryDirectory(name: string): string {
	const directory = realpathSync(mkdtempSync(join(tmpdir(), `emdash-fleet-${name}-`)));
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
