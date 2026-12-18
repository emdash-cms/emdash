/**
 * Request-scoped hand-off of folded entry head metadata from the entry query
 * to `<EmDashHead>` (and body fragment hooks).
 *
 * The loader's single-entry path already queries `_emdash_collections` inside
 * `_emdash_entry_metadata`. Expanding that subselect with `url_pattern`,
 * `routable`, and `admin_config` (for `seo.schemaType`) plus capturing the
 * row's `slug`, `status`, `publishedAt`, and `locale` lets `<EmDashHead>`
 * resolve canonical URLs and collection schema types with zero extra queries.
 *
 * Kept as a leaf module (request-cache only) to avoid circular imports between
 * `loader.ts`, `query.ts`, and `page/`.
 */

import { peekRequestCache, setRequestCacheEntry } from "../request-cache.js";
import type { CollectionSeoSchemaType } from "../schema/types.js";

export interface EntryHeadMetadata {
	collection: string;
	id: string;
	slug: string | null;
	status: string;
	publishedAt: string | null;
	locale: string;
	urlPattern: string | null;
	routable: boolean;
	schemaType?: CollectionSeoSchemaType;
}

const ENTRY_HEAD_METADATA_SYMBOL: unique symbol = Symbol("emdash:entryHeadMetadata");

function entryHeadMetadataCacheKey(collection: string, id: string): string {
	return `entry-head-meta:${collection}:${id}`;
}

/** Attach folded head metadata non-enumerably to `entry.data` so object-cache snapshots carry it. */
export function setEntryHeadMetadata(
	data: Record<string, unknown>,
	metadata: EntryHeadMetadata,
): void {
	Object.defineProperty(data, ENTRY_HEAD_METADATA_SYMBOL, {
		value: metadata,
		enumerable: false,
		configurable: true,
	});
}

/** Read folded head metadata attached to `entry.data`, if present. */
export function getEntryHeadMetadata(data: Record<string, unknown>): EntryHeadMetadata | undefined {
	const value: unknown = Reflect.get(data, ENTRY_HEAD_METADATA_SYMBOL);
	if (typeof value === "object" && value !== null) {
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- symbol written exclusively by setEntryHeadMetadata
		return value as EntryHeadMetadata;
	}
	return undefined;
}

/**
 * Prime the request-scoped head metadata cache for a content entry.
 *
 * Called in `loader.ts` (fresh single-entry query) and `query.ts` (warm
 * object-cache hit). No-ops outside a request context; never overwrites an
 * already-primed entry.
 */
export function primeEntryHeadMetadata(
	collection: string,
	id: string,
	metadata: EntryHeadMetadata,
): void {
	setRequestCacheEntry(entryHeadMetadataCacheKey(collection, id), metadata);
}

/**
 * Read the head metadata primed for a content entry in this request.
 *
 * Returns `null` when nothing was primed (e.g. prerendered page or hand-rolled
 * query). Never falls back to a database query.
 */
export async function peekEntryHeadMetadata(
	collection: string,
	id: string,
): Promise<EntryHeadMetadata | null> {
	const primed = peekRequestCache<EntryHeadMetadata>(entryHeadMetadataCacheKey(collection, id));
	return primed ? await primed : null;
}
