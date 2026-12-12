import {
	CacheNamespace,
	invalidateCollectionCache,
	invalidateObjectCache,
} from "../object-cache/index.js";
import { resetRegisteredCollectionsCache } from "../schema/collection-slugs-cache.js";
import { invalidateSchemaCache } from "../schema/zod-generator.js";
import { invalidateSiteSettingsCache } from "../settings/index.js";

/**
 * Clear every object-cache namespace and isolate-local cache for EmDash content
 * and site chrome, without touching database state such as redirect artifacts.
 */
export async function invalidateAllContentObjectCaches(
	collectionSlugs: readonly string[],
): Promise<void> {
	for (const namespace of Object.values(CacheNamespace)) {
		invalidateObjectCache(namespace);
	}
	for (const slug of collectionSlugs) {
		invalidateCollectionCache(slug);
		invalidateSchemaCache(slug);
	}
	invalidateSiteSettingsCache();
	resetRegisteredCollectionsCache();
	const { invalidateTermCache, invalidateTaxonomyDefsCache } =
		await import("../taxonomies/index.js");
	const { invalidateBylineCache } = await import("../bylines/index.js");
	const { invalidateRedirectCache } = await import("../redirects/cache.js");
	const { invalidateUrlPatternCache } = await import("../query.js");
	invalidateTermCache();
	invalidateTaxonomyDefsCache();
	invalidateBylineCache();
	invalidateRedirectCache();
	invalidateUrlPatternCache();
}
