/**
 * Seed file loading
 *
 * Imports seed data from the virtual module, which embeds the user's seed file
 * (or the default seed) at Vite build time. This avoids runtime filesystem access,
 * which doesn't work in workerd/miniflare where process.cwd() returns "/".
 */

import type { SeedFile } from "./types.js";

interface SeedModule {
	seed: SeedFile;
	userSeed: SeedFile | null;
	mediaBasePath?: string;
	mediaFiles?: Record<string, string>;
}

async function getSeedModule(): Promise<SeedModule> {
	// @ts-ignore - virtual module, only available within Vite runtime
	return import("virtual:emdash/seed") as Promise<SeedModule>;
}

/**
 * Load the seed file (user seed or default).
 */
export async function loadSeed(): Promise<SeedFile> {
	const { seed } = await getSeedModule();
	return seed;
}

/**
 * Load the user's seed file, or null if none exists.
 */
export async function loadUserSeed(): Promise<SeedFile | null> {
	const { userSeed } = await getSeedModule();
	return userSeed ?? null;
}

/**
 * Load the directory containing the user's seed file, if one was found.
 */
export async function loadSeedMediaBasePath(): Promise<string | undefined> {
	const { mediaBasePath } = await getSeedModule();
	return mediaBasePath;
}

/** Load local media embedded on the build host for filesystem-free seed application. */
export async function loadSeedMediaFiles(): Promise<Record<string, string> | undefined> {
	const { mediaFiles } = await getSeedModule();
	return mediaFiles;
}
