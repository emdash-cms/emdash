/**
 * Finds a project's seed file on disk.
 *
 * Node.js only: the runtime reads the seed the build embedded instead (see
 * `./load.ts`).
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { defaultSeed } from "./default.js";
import type { SeedFile } from "./types.js";

export type UserSeedSource = ".emdash/seed.json" | "package.json" | "seed/seed.json";

export type ResolvedSeed =
	| {
			source: UserSeedSource;
			seed: SeedFile;
			/** The seed file's text, as read. */
			json: string;
			path: string;
			/** Directory the seed's `$media` file paths are relative to. */
			mediaBasePath: string;
	  }
	| { source: "default"; seed: SeedFile };

function packageSeedPath(projectRoot: string): string | null {
	try {
		const pkg: { emdash?: { seed?: string } } = JSON.parse(
			readFileSync(resolve(projectRoot, "package.json"), "utf-8"),
		);
		return pkg.emdash?.seed ? resolve(projectRoot, pkg.emdash.seed) : null;
	} catch {
		return null;
	}
}

/**
 * Resolves the seed of the project at `projectRoot`: `.emdash/seed.json`, then
 * the file `emdash.seed` in `package.json` names, then `seed/seed.json`, then
 * the built-in default seed. A file that is missing or isn't valid JSON is
 * passed over.
 */
export function resolveSeed(projectRoot: string): ResolvedSeed {
	const candidates: [UserSeedSource, () => string | null][] = [
		[".emdash/seed.json", () => resolve(projectRoot, ".emdash", "seed.json")],
		["package.json", () => packageSeedPath(projectRoot)],
		["seed/seed.json", () => resolve(projectRoot, "seed", "seed.json")],
	];

	for (const [source, locate] of candidates) {
		const path = locate();
		if (!path) continue;
		try {
			const json = readFileSync(path, "utf-8");
			const seed: SeedFile = JSON.parse(json);
			return { source, seed, json, path, mediaBasePath: dirname(path) };
		} catch {
			// Missing or unreadable: try the next source.
		}
	}

	return { source: "default", seed: defaultSeed };
}
