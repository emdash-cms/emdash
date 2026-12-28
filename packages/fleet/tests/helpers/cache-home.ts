import { rmSync } from "node:fs";
import { join } from "node:path";

import { privateDirectory, sharedDirectory } from "./private-directory.js";

/**
 * Gives the tests a cache directory of their own, and a temporary directory
 * that other users can write, as on Linux. There the runs' files go to the
 * cache directory. macOS's own temporary directory is private, so a test that
 * only works with a private one would fail in CI alone.
 */
export default function setup(): () => void {
	const root = privateDirectory();
	const temporary = sharedDirectory();
	process.env.XDG_CACHE_HOME = join(root, "cache");
	process.env.TMPDIR = temporary;
	return () => {
		rmSync(root, { recursive: true, force: true });
		rmSync(temporary, { recursive: true, force: true });
	};
}
