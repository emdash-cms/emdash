import { rmSync } from "node:fs";
import { join } from "node:path";

import { privateDirectory } from "./private-directory.js";

/**
 * Gives the tests a cache directory of their own. Where the temporary
 * directory is one that other users can write, as on Linux, the runs' files
 * go to the cache directory, which would be the developer's own.
 */
export default function setup(): () => void {
	const root = privateDirectory();
	process.env.XDG_CACHE_HOME = join(root, "cache");
	return () => rmSync(root, { recursive: true, force: true });
}
