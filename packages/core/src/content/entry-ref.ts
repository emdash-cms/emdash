/**
 * How a caller names a content entry, and the one place that turns that name
 * into a row.
 *
 * A caller names an entry by its ID or by its slug. A slug is unique only per
 * locale, so a slug reference always carries the locale it is read in.
 *
 * - An ID match always wins over a slug match.
 * - A write names exactly one row or none. A slug with no locale must match
 *   rows in one locale only; rows in several locales fail with
 *   `AMBIGUOUS_LOCALE`. An identifier shaped like an entry ID names that ID
 *   only.
 * - A read with no locale falls back across locales in one fixed order: the
 *   default locale, then locale code, then ID.
 */

import type { ContentRepository } from "../database/repositories/content.js";
import type { ContentItem } from "../database/repositories/types.js";
import { resolveConfiguredLocale } from "../i18n/config.js";

const ENTRY_ID_PATTERN = /^[0-9A-Z]{26}$/;

/**
 * A reference to one content entry.
 *
 * `{ slug, locale }` also names the entry whose ID is exactly `slug`, ahead of
 * any slug match, so entries created with a non-ULID ID stay addressable.
 * `locale: null` means "any locale": in fallback order for a read, and only
 * when the slug is in one locale for a write.
 */
export type EntryRef =
	| { readonly id: string }
	| { readonly slug: string; readonly locale: string | null };

/** Whether the reference is resolved for a read or for a write. */
export type EntryAccess = "read" | "write";

/** Whether `value` has the shape of an entry ID. New slugs may not. */
export function isEntryId(value: string): boolean {
	return ENTRY_ID_PATTERN.test(value);
}

/**
 * Build an {@link EntryRef} from caller input: an identifier (ID or slug) and
 * an optional locale. This is the only constructor of an `EntryRef` from
 * untrusted input.
 */
export function parseEntryRef(
	identifier: string,
	options: { locale?: string | null; access: EntryAccess },
): EntryRef {
	const locale = options.locale ? resolveConfiguredLocale(options.locale) : null;
	if (options.access === "write" && isEntryId(identifier)) return { id: identifier };
	return { slug: identifier, locale };
}

export interface ResolveEntryOptions {
	locale?: string | null;
	access: EntryAccess;
	includeTrashed?: boolean;
	/** Match trashed entries only. */
	onlyTrashed?: boolean;
}

/**
 * Resolve caller input to the one entry it names, or `null`. Resolve once per
 * operation and pass the returned entry (or its ID) on.
 *
 * A write throws `ContentAmbiguousLocaleError` when a slug given without a
 * locale matches rows in more than one locale.
 */
export function resolveEntry(
	repo: ContentRepository,
	collection: string,
	identifier: string,
	options: ResolveEntryOptions,
): Promise<ContentItem | null> {
	return repo.findByEntryRef(collection, parseEntryRef(identifier, options), {
		includeTrashed: options.includeTrashed === true,
		onlyTrashed: options.onlyTrashed === true,
		refuseAmbiguousLocale: options.access === "write",
	});
}

/**
 * Resolve many identifiers for a write, in a constant number of queries.
 * Returns a map from each identifier to its entry; identifiers that name no
 * entry are absent. Throws `ContentAmbiguousLocaleError` as {@link resolveEntry}
 * does; with `sameEntryAcrossLocales`, a slug whose rows are translations of one
 * entry resolves instead, and only rows from several entries throw.
 */
export function resolveEntriesForWrite(
	repo: ContentRepository,
	collection: string,
	identifiers: readonly string[],
	options: { sameEntryAcrossLocales?: boolean } = {},
): Promise<Map<string, ContentItem>> {
	return repo.findManyByEntryRefs(
		collection,
		Array.from(new Set(identifiers), (identifier) => ({
			identifier,
			ref: parseEntryRef(identifier, { access: "write" }),
		})),
		{
			refuseAmbiguousLocale: true,
			ambiguousAcross: options.sameEntryAcrossLocales ? "translationGroups" : "locales",
		},
	);
}

export const ENTRY_ID_SLUG_MESSAGE = "A slug cannot have the form of an entry ID";
