import type { APIContext } from "astro";

import { chunks } from "../utils/chunks.js";

export type RouteCache = Pick<APIContext["cache"], "enabled" | "invalidate">;

export const MAX_CACHE_PURGE_TAGS_PER_REQUEST = 100;

/**
 * Purge `tags` from Astro's route cache in batches of at most 100 tags.
 * Propagates provider errors so callers that need to report failures can handle them.
 * Returns the number of purge batches that succeeded before completion.
 */
export async function invalidateRouteCacheTagBatches(
	cache: RouteCache | undefined,
	tags: readonly string[],
	onBatchComplete?: (completedCount: number) => void,
): Promise<number> {
	if (!cache?.enabled || tags.length === 0) return 0;
	let completed = 0;
	for (const batch of chunks([...tags], MAX_CACHE_PURGE_TAGS_PER_REQUEST)) {
		// oxlint-disable-next-line no-await-in-loop -- sequential purges make partial completion deterministic
		await cache.invalidate({ tags: batch });
		completed++;
		onBatchComplete?.(completed);
	}
	return completed;
}

/**
 * Purge `tags` from Astro's route cache when a cache provider is configured.
 *
 * Never throws: callers run it after a committed write, and a rejected purge
 * must not fail that write. The pages stay cached until a later purge or their
 * `maxAge`.
 */
export async function invalidateRouteCache(
	cache: RouteCache | undefined,
	tags: string[],
): Promise<void> {
	if (!cache?.enabled || tags.length === 0) return;
	try {
		await invalidateRouteCacheTagBatches(cache, tags);
	} catch (error) {
		console.error(`[cache] Failed to invalidate route cache tags ${tags.join(", ")}:`, error);
	}
}
