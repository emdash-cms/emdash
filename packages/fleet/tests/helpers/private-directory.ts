import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { sharedAncestor } from "../../src/remove-tree.js";

/**
 * A new directory that no other user of the machine can write to or above.
 * On Linux nothing below `/tmp` is one. It is in the cache directory, or in
 * the home directory when the cache directory is one that its group can
 * write. The caller removes it.
 */
export function privateDirectory(): string {
	const cache = join(homedir(), ".cache");
	mkdirSync(cache, { recursive: true, mode: 0o700 });
	const uid = process.getuid?.();
	const shared = uid !== undefined && sharedAncestor(realpathSync(cache), uid) !== undefined;
	return realpathSync(
		mkdtempSync(
			shared ? join(homedir(), ".emdash-fleet-test-") : join(cache, "emdash-fleet-test-"),
		),
	);
}

/** A new directory below `/tmp`, which every user of the machine can write to. */
export function sharedDirectory(): string {
	return realpathSync(mkdtempSync("/tmp/emdash-fleet-shared-test-"));
}
