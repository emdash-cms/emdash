import type { Kysely } from "kysely";

import type { Database } from "../database/types.js";
import { getI18nConfig } from "../i18n/config.js";
import { interpolateUrlPattern, localizePath } from "../i18n/resolve.js";
import { resolvePreviewPath } from "../preview/urls.js";
import { getCollectionInfoWithDb } from "../schema/query.js";
import { withBase } from "./public-url.js";

export interface PreviewPathEntry {
	id: string;
	slug: string | null;
	locale: string | null;
}

/**
 * The site path a preview link for `entry` opens, without the `_preview`
 * parameter.
 *
 * Precedence, highest first:
 *   1. `explicitPattern` (a request's `pathPattern` or `EMDASH_PREVIEW_PATH_PATTERN`),
 *      a full site path used as given;
 *   2. the collection's `url_pattern`, so preview links match the routes the
 *      sitemap and "View published" links use;
 *   3. `/{collection}/{id}`.
 *
 * Paths from 2 and 3 get Astro's `base` in front. `routeId` fills `{id}`: the
 * identifier the caller addressed the entry by, which may be its slug.
 */
export async function resolveEntryPreviewPath(
	db: Kysely<Database>,
	input: {
		collection: string;
		entry: PreviewPathEntry;
		routeId?: string;
		explicitPattern?: string | null;
	},
): Promise<string> {
	const { collection, entry } = input;
	const routeId = input.routeId ?? entry.id;

	if (!input.explicitPattern) {
		const collectionInfo = await getCollectionInfoWithDb(db, collection);
		if (collectionInfo?.urlPattern) {
			const path = interpolateUrlPattern({
				pattern: collectionInfo.urlPattern,
				collection,
				slug: entry.slug || routeId,
				id: routeId,
			});
			// `localizePath` returns null when the entry's locale isn't in the
			// configured i18n list; the un-prefixed path is still a usable link.
			const localized = await localizePath(path, entry.locale ?? "");
			return withBase(localized ?? path);
		}
	}

	// The `{locale}` segment is empty for an entry in the default locale when
	// `prefixDefaultLocale` is false, and the entry's own locale otherwise.
	const i18n = getI18nConfig();
	let localeSegment = "";
	if (entry.locale && i18n) {
		const isDefault = entry.locale === i18n.defaultLocale;
		localeSegment = isDefault && !i18n.prefixDefaultLocale ? "" : entry.locale;
	} else if (entry.locale) {
		localeSegment = entry.locale;
	}

	const path = resolvePreviewPath({
		collection,
		id: routeId,
		pathPattern: input.explicitPattern || "/{collection}/{id}",
		locale: localeSegment,
	});
	return input.explicitPattern ? path : withBase(path);
}
