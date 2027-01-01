/**
 * Shared public URL resolution for content entries.
 *
 * Single in-memory resolver shared by plugin `ctx.content.getPublicUrl()`,
 * sitemaps, canonical links, `og:url`, and JSON-LD graph URLs so every surface
 * produces the same URL for the same entry.
 */

import { stripUrlFragment, withBasePath } from "../api/public-url.js";
import { resolveLocalizedContentRoutePath } from "../i18n/resolve.js";

const ABSOLUTE_HTTP_URL_RE = /^https?:\/\//i;

export interface ResolveEntryPublicUrlInput {
	collection: string;
	id: string;
	slug: string | null;
	status: string;
	publishedAt: string | null;
	locale: string;
	urlPattern: string | null;
	routable: boolean;
	siteUrl: string | null;
	basePath?: string;
	trailingSlash?: "always" | "never" | "ignore";
}

/**
 * Resolve a content entry's absolute public URL in memory.
 *
 * Returns `null` when the entry has no public URL:
 * - no valid absolute `siteUrl`,
 * - `status !== "published"`,
 * - no `slug`,
 * - `!routable`, or
 * - the entry's `locale` is not served by the site's i18n config.
 */
export async function resolveEntryPublicUrl(
	input: ResolveEntryPublicUrlInput,
): Promise<string | null> {
	const siteUrl = input.siteUrl?.trim();
	if (
		!siteUrl ||
		!ABSOLUTE_HTTP_URL_RE.test(siteUrl) ||
		!URL.canParse(siteUrl) ||
		input.status !== "published" ||
		!input.slug ||
		!input.slug.trim() ||
		!input.routable
	) {
		return null;
	}

	const path = await resolveLocalizedContentRoutePath({
		pattern: input.urlPattern,
		collection: input.collection,
		slug: input.slug,
		id: input.id,
		date: input.publishedAt,
		locale: input.locale,
		trailingSlash: input.trailingSlash,
	});
	if (path === null) return null;

	const url = new URL(`${withBasePath(siteUrl, input.basePath ?? "")}${stripUrlFragment(path)}`);
	return url.href;
}
