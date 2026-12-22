import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * A new directory that no other user of the machine can write to or above.
 * On Linux nothing below `/tmp` is one. The caller removes it.
 */
export function privateDirectory(): string {
	const cache = join(homedir(), ".cache");
	mkdirSync(cache, { recursive: true, mode: 0o700 });
	return realpathSync(mkdtempSync(join(cache, "emdash-fleet-test-")));
}

/** A new directory below `/tmp`, which every user of the machine can write to. */
export function sharedDirectory(): string {
	return realpathSync(mkdtempSync("/tmp/emdash-fleet-shared-test-"));
}
