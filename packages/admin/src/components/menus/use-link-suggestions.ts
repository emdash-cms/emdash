import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import * as React from "react";

import {
	type AdminManifest,
	type ContentItem,
	fetchContent,
	fetchContentList,
	fetchRedirects,
	type TaxonomyDef,
	type TaxonomyTerm,
} from "../../lib/api";
import { getEntryTitle } from "../../lib/entryTitle.js";
import { useDebouncedValue } from "../../lib/hooks.js";
import {
	entryPath,
	entryStatusProblem,
	flattenTerms,
	termPath,
	termsQueryOptions,
	useManifest,
	useTaxonomyDefs,
} from "./menu-item-target.js";
import {
	contentItemType,
	decodePath,
	type LinkTarget,
	matchPattern,
	sitePath,
} from "./menu-link.js";

/** Something on the site a typed link could point at instead. */
export interface LinkSuggestion {
	key: string;
	target: LinkTarget;
	/** The entry or term title, or "All Posts" for a listing page. */
	title: string;
	/** The path the site links it to. */
	detail?: string;
	status?: "draft" | "scheduled";
}

export interface LinkSuggestionGroup {
	label: string;
	items: LinkSuggestion[];
}

type Found =
	| { kind: "archive"; collection: string }
	| { kind: "entry"; collection: string; entry: ContentItem }
	| { kind: "term"; taxonomy: TaxonomyDef; term: TaxonomyTerm };

const SCHEME = /^[a-z][a-z\d+.-]*:/i;
const QUERY_OR_FRAGMENT = /[?#]/;
const GROUP_SIZE = 5;

function visibleCollections(manifest: AdminManifest | undefined) {
	return Object.entries(manifest?.collections ?? {})
		.filter(([, collection]) => !collection.hidden)
		.map(([slug, collection]) => ({ slug, ...collection }));
}

function toSuggestion(
	found: Found,
	manifest: AdminManifest | undefined,
	listingTitle: (label: string) => string,
): LinkSuggestion {
	if (found.kind === "archive") {
		const label = manifest?.collections[found.collection]?.label ?? found.collection;
		return {
			key: `archive:${found.collection}`,
			target: {
				type: "collection",
				referenceCollection: found.collection,
				referenceId: null,
				title: label,
				detail: `/${found.collection}/`,
			},
			title: listingTitle(label),
			detail: `/${found.collection}/`,
		};
	}
	if (found.kind === "term") {
		return {
			key: `term:${found.taxonomy.name}:${found.term.id}`,
			target: {
				type: "taxonomy",
				referenceCollection: found.taxonomy.name,
				referenceId: found.term.translationGroup ?? found.term.id,
				title: found.term.label,
				detail: termPath(found.taxonomy.name, found.term.slug),
			},
			title: found.term.label,
			detail: termPath(found.taxonomy.name, found.term.slug),
		};
	}
	const { collection, entry } = found;
	const title = getEntryTitle(entry, manifest?.collections[collection]?.titleField);
	const detail = entryPath(collection, entry, manifest) ?? undefined;
	return {
		key: `entry:${collection}:${entry.id}`,
		target: {
			type: contentItemType(collection),
			referenceCollection: collection,
			referenceId: entry.translationGroup ?? entry.id,
			title,
			detail,
		},
		title,
		detail,
		status: entryStatusProblem(entry.status),
	};
}

/** The words to search for in a typed link: a path searches by its last segment. */
function searchTerm(text: string): string {
	const trimmed = text.trim();
	if (!trimmed || trimmed.startsWith("#") || SCHEME.test(trimmed)) return "";
	const segments = trimmed.split(QUERY_OR_FRAGMENT)[0]!.split("/");
	return segments.findLast((segment) => segment !== "") ?? "";
}

/**
 * Entries, terms and listing pages that match what the editor typed into a
 * link field. Nothing is searched until `enabled`, so opening a saved link
 * doesn't send searches nobody sees. With `starter`, an empty field lists the
 * most recently updated entries of each collection and every listing page.
 */
export function useLinkSuggestions(
	text: string,
	locale: string | undefined,
	enabled: boolean,
	starter = false,
): LinkSuggestionGroup[] {
	const { t } = useLingui();
	const manifest = useManifest();
	const taxonomies = useTaxonomyDefs(locale);
	const term = useDebouncedValue(enabled ? searchTerm(text) : "", 250);
	const collections = React.useMemo(() => visibleCollections(manifest), [manifest]);

	const listsRecent = enabled && starter && text.trim() === "" && term === "";
	const entryResults = useQueries({
		queries: collections.map((collection) => ({
			queryKey: ["menu-link-search", collection.slug, term, locale],
			queryFn: () =>
				term
					? fetchContentList(collection.slug, { search: term, limit: GROUP_SIZE, locale })
					: fetchContentList(collection.slug, {
							limit: GROUP_SIZE,
							locale,
							orderBy: "updatedAt",
							order: "desc",
						}),
			enabled: term !== "" || listsRecent,
			staleTime: 30_000,
			placeholderData: <T>(previous: T) => previous,
		})),
	});
	const termResults = useQueries({
		queries: taxonomies.map((taxonomy) => ({
			...termsQueryOptions(taxonomy.name, locale),
			enabled: term !== "",
		})),
	});

	if (term === "" && !listsRecent) return [];
	const listingTitle = (label: string) => t`All ${label}`;
	const needle = term.toLocaleLowerCase();
	const groups: LinkSuggestionGroup[] = [];
	collections.forEach((collection, index) => {
		const items = (entryResults[index]?.data?.items ?? []).map((entry) =>
			toSuggestion({ kind: "entry", collection: collection.slug, entry }, manifest, listingTitle),
		);
		if (items.length > 0) groups.push({ label: collection.label, items });
	});
	taxonomies.forEach((taxonomy, index) => {
		if (term === "") return;
		const items = flattenTerms(termResults[index]?.data ?? [])
			.filter(
				({ term: candidate }) =>
					candidate.label.toLocaleLowerCase().includes(needle) || candidate.slug.includes(needle),
			)
			.slice(0, GROUP_SIZE)
			.map(({ term: match }) =>
				toSuggestion({ kind: "term", taxonomy, term: match }, manifest, listingTitle),
			);
		if (items.length > 0) groups.push({ label: taxonomy.label, items });
	});
	const listings = collections
		.filter(
			(collection) =>
				collection.label.toLocaleLowerCase().includes(needle) || collection.slug.includes(needle),
		)
		.map((collection) =>
			toSuggestion({ kind: "archive", collection: collection.slug }, manifest, listingTitle),
		);
	if (listings.length > 0) groups.push({ label: t`Listing pages`, items: listings });
	return groups;
}

async function redirectDestination(path: string, origin: string): Promise<string | null> {
	try {
		const { items } = await fetchRedirects({ search: path, limit: 100 });
		const redirect = items.find(
			(candidate) =>
				candidate.enabled &&
				!candidate.isPattern &&
				decodePath(sitePath(candidate.source, origin) ?? "") === decodePath(path),
		);
		return redirect ? sitePath(redirect.destination, origin) : null;
	} catch {
		return null;
	}
}

interface FindContext {
	manifest: AdminManifest;
	taxonomies: TaxonomyDef[];
	locale?: string;
	origin: string;
	queryClient: QueryClient;
}

/**
 * What a site path shows: a listing page, a term or an entry. A path that
 * redirects is followed once, so a link typed before an entry's slug changed
 * still finds the entry.
 */
async function findOnSite(
	path: string,
	context: FindContext,
	followRedirect = true,
): Promise<Found | null> {
	const { manifest, taxonomies, locale, origin, queryClient } = context;
	const prefix = locale && manifest.i18n ? `/${locale}` : "";
	const withoutPrefix = (candidate: string) =>
		prefix && candidate.startsWith(`${prefix}/`) ? candidate.slice(prefix.length) : candidate;
	const paths = [...new Set([path, withoutPrefix(path)])];
	const decodedPaths = new Set(paths.map(decodePath));
	const collections = visibleCollections(manifest);

	for (const candidate of paths) {
		const archive = collections.find((collection) => candidate === `/${collection.slug}`);
		if (archive) return { kind: "archive", collection: archive.slug } satisfies Found;
	}

	for (const candidate of paths) {
		const [name, slug, ...rest] = candidate.split("/").filter(Boolean);
		const taxonomy = slug && rest.length === 0 && taxonomies.find((def) => def.name === name);
		if (!taxonomy) continue;
		try {
			// oxlint-disable-next-line no-await-in-loop -- at most one path per locale prefix
			const terms = await queryClient.fetchQuery(termsQueryOptions(taxonomy.name, locale));
			const match = flattenTerms(terms).find(({ term }) => term.slug === slug);
			if (match) return { kind: "term", taxonomy, term: match.term } satisfies Found;
		} catch {
			// The path may still be an entry's.
		}
	}

	const lookups = paths.flatMap((candidate) =>
		collections.flatMap((collection) => {
			const match = matchPattern(candidate, collection.slug, collection.urlPattern);
			const identifier = match?.slug ?? match?.id;
			if (!identifier || identifier === "." || identifier === "..") return [];
			return [{ collection: collection.slug, identifier }];
		}),
	);
	// A pattern's date tokens match any segment, and the lookup falls back from
	// slug to id, so an entry only counts when the site would link it to this path.
	const entries = await Promise.all(
		lookups.map(async ({ collection, identifier }) => {
			try {
				const entry = await fetchContent(collection, encodeURIComponent(identifier), { locale });
				const linked = sitePath(entryPath(collection, entry, manifest) ?? "", origin);
				return linked && decodedPaths.has(decodePath(withoutPrefix(linked)))
					? { collection, entry }
					: null;
			} catch {
				return null;
			}
		}),
	);
	const entry = entries.find((result) => result !== null);
	if (entry) return { kind: "entry", ...entry } satisfies Found;

	if (!followRedirect) return null;
	const destination = await redirectDestination(path, origin);
	return destination ? findOnSite(destination, context, false) : null;
}

/** What on the site a typed URL already goes to, so the editor can link to it directly. */
export function useLinkMatch(url: string, locale?: string): LinkSuggestion | undefined {
	const { t } = useLingui();
	const manifest = useManifest();
	const taxonomies = useTaxonomyDefs(locale);
	const queryClient = useQueryClient();
	const origin = window.location.origin;
	const path = useDebouncedValue(sitePath(url, origin), 250);
	const { data } = useQuery({
		queryKey: ["menu-link-match", path, locale, taxonomies.map((taxonomy) => taxonomy.name)],
		queryFn: () =>
			findOnSite(path!, { manifest: manifest!, taxonomies, locale, origin, queryClient }),
		enabled: !!manifest && !!path && path !== "/",
		retry: false,
		staleTime: 60_000,
	});
	if (!data || sitePath(url, origin) !== path) return undefined;
	return toSuggestion(data, manifest, (label) => t`All ${label}`);
}
