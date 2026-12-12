import { useLingui } from "@lingui/react/macro";
import type { Icon } from "@phosphor-icons/react";
import {
	Article,
	File as FileIcon,
	FolderSimple,
	LinkSimple,
	Stack,
	Tag,
	TextT,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import {
	ApiResponseError,
	type AdminManifest,
	type ContentItem,
	fetchContent,
	fetchManifest,
	fetchTaxonomyDefs,
	fetchTerms,
	fetchTranslations,
	fetchTrashedContent,
	type MenuItem,
	type TaxonomyDef,
	type TaxonomyTerm,
} from "../../lib/api";
import { getEntryTitle } from "../../lib/entryTitle.js";
import { resolveTaxonomyDefinitions } from "../../lib/taxonomy-definitions.js";
import { contentUrl } from "../../lib/url.js";

export type MenuItemKind = "page" | "entry" | "archive" | "term" | "link" | "heading";

/** A menu item's link problem that hides it on the site. */
export type MenuItemProblem = "draft" | "scheduled" | "trashed" | "missing";

/** Why the site leaves out an entry with this status, which shows only published entries. */
export function entryStatusProblem(status: string): "draft" | "scheduled" | undefined {
	if (status === "published") return undefined;
	return status === "scheduled" ? "scheduled" : "draft";
}

const MENU_ITEM_KIND_ICONS: Record<MenuItemKind, Icon> = {
	page: FileIcon,
	entry: Article,
	archive: Stack,
	term: Tag,
	link: LinkSimple,
	heading: TextT,
};

/** A custom item with no URL, or only `#`, groups the items under it. */
export function isHeadingUrl(url: string | null | undefined): boolean {
	const trimmed = url?.trim() ?? "";
	return trimmed === "" || trimmed === "#";
}

/** The fields of a menu item that decide what it links to. */
export type MenuItemLinkFields = Pick<
	MenuItem,
	"type" | "referenceCollection" | "referenceId" | "customUrl" | "target"
>;

/** The collection and id a content menu item points at, if it points at one. */
function getContentReference(item: MenuItemLinkFields): { collection: string; id: string } | null {
	if (!item.referenceId) return null;
	if (item.type === "page" || item.type === "post") {
		return { collection: item.referenceCollection || `${item.type}s`, id: item.referenceId };
	}
	if (item.type === "collection" && item.referenceCollection) {
		return { collection: item.referenceCollection, id: item.referenceId };
	}
	return null;
}

export function getMenuItemKind(item: MenuItemLinkFields): MenuItemKind {
	if (item.type === "custom") return isHeadingUrl(item.customUrl) ? "heading" : "link";
	if (item.type === "taxonomy") return "term";
	if (item.type === "collection" && !item.referenceId) return "archive";
	const reference = getContentReference(item);
	return reference?.collection === "pages" ? "page" : "entry";
}

/** The path the site links an entry to, or null when the entry has no slug. */
export function entryPath(
	collection: string,
	entry: Pick<ContentItem, "id" | "slug" | "locale" | "publishedAt">,
	manifest: AdminManifest | undefined,
): string | null {
	if (!entry.slug) return null;
	return contentUrl(collection, entry.slug, manifest?.collections[collection]?.urlPattern, {
		locale: entry.locale,
		i18n: manifest?.i18n,
		id: entry.id,
		date: entry.publishedAt,
	});
}

/** The path the site links a taxonomy term to. */
export function termPath(taxonomy: string, termSlug: string): string {
	return `/${taxonomy}/${termSlug}`;
}

/**
 * Rechecks what menu items link to when the editor opens. Entries and terms can
 * be published, trashed or renamed elsewhere in the admin while the editor is
 * closed, and their cached state would otherwise show for up to a minute.
 */
export function useFreshMenuTargets() {
	const queryClient = useQueryClient();
	React.useEffect(() => {
		for (const key of ["menu-item-entry", "menu-item-trash", "menu-term-index"]) {
			void queryClient.invalidateQueries({ queryKey: [key] });
		}
	}, [queryClient]);
}

export function useManifest() {
	return useQuery({ queryKey: ["manifest"], queryFn: fetchManifest }).data;
}

export function useTaxonomyDefs(locale?: string): TaxonomyDef[] {
	const manifest = useManifest();
	const { data = [] } = useQuery({
		queryKey: ["taxonomy-defs"],
		queryFn: () => fetchTaxonomyDefs(),
	});
	return resolveTaxonomyDefinitions(data, locale, manifest?.i18n?.defaultLocale);
}

/** Terms of a taxonomy, flattened in tree order with their depth. */
export function flattenTerms(terms: readonly TaxonomyTerm[], depth = 0) {
	const result: Array<{ term: TaxonomyTerm; depth: number }> = [];
	for (const term of terms) {
		result.push({ term, depth });
		result.push(...flattenTerms(term.children ?? [], depth + 1));
	}
	return result;
}

export function termsQueryOptions(taxonomy: string, locale?: string) {
	return {
		queryKey: [
			"taxonomy-terms",
			taxonomy,
			locale,
			{ includeCounts: false, resolveFallback: false },
		] as const,
		queryFn: () => fetchTerms(taxonomy, { locale, includeCounts: false }),
	};
}

interface TermMatch {
	taxonomy: TaxonomyDef;
	term: TaxonomyTerm;
}

/** Finds the term a taxonomy item points at. Older items don't record their taxonomy. */
function useTermMatch(item: MenuItemLinkFields, locale?: string) {
	const defs = useTaxonomyDefs(locale);
	const enabled = item.type === "taxonomy" && !!item.referenceId && defs.length > 0;
	const candidates = item.referenceCollection
		? defs.filter((def) => def.name === item.referenceCollection)
		: defs;
	const { data, isLoading } = useQuery({
		queryKey: ["menu-term-index", candidates.map((def) => def.name), locale],
		queryFn: async () => {
			const lists = await Promise.all(
				candidates.map(async (def) => ({
					def,
					terms: flattenTerms(await fetchTerms(def.name, { locale, includeCounts: false })),
				})),
			);
			const index = new Map<string, TermMatch>();
			for (const { def, terms } of lists) {
				for (const { term } of terms) {
					index.set(term.id, { taxonomy: def, term });
					if (term.translationGroup) index.set(term.translationGroup, { taxonomy: def, term });
				}
			}
			return index;
		},
		enabled,
		staleTime: 60_000,
	});
	return {
		match: item.referenceId ? data?.get(item.referenceId) : undefined,
		isLoading: enabled && isLoading,
		resolved: enabled && !!data,
	};
}

/** Ids and translation groups of every trashed entry in a collection. */
async function fetchTrashedIds(collection: string, locale?: string) {
	const ids = new Set<string>();
	let cursor: string | undefined;
	do {
		// oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's cursor
		const page = await fetchTrashedContent(collection, { limit: 100, cursor, locale });
		for (const trashed of page.items) {
			ids.add(trashed.id);
			if (trashed.translationGroup) ids.add(trashed.translationGroup);
		}
		cursor = page.nextCursor;
	} while (cursor);
	return ids;
}

function sameLocale(a: string | null | undefined, b: string) {
	return a?.toLowerCase() === b.toLowerCase();
}

/**
 * The entry an item links to in the menu's locale. Items store the entry's
 * translation group, which the content endpoint resolves to the source row in
 * any locale. Like the site, this prefers the menu locale's translation and
 * falls back to the source when only the source is published.
 */
async function fetchMenuEntry(collection: string, group: string, locale?: string) {
	const source = await fetchContent(collection, group, { locale });
	if (!locale || sameLocale(source.locale, locale)) return source;
	const { translations } = await fetchTranslations(collection, source.id);
	const translation = translations.find((row) => sameLocale(row.locale, locale));
	if (!translation) return source;
	const localized = await fetchContent(collection, translation.id, { locale });
	return localized.status !== "published" && source.status === "published" ? source : localized;
}

function useContentMatch(item: MenuItemLinkFields, locale?: string) {
	const reference = getContentReference(item);
	const entry = useQuery({
		queryKey: ["menu-item-entry", reference?.collection, reference?.id, locale],
		queryFn: () => fetchMenuEntry(reference!.collection, reference!.id, locale),
		enabled: !!reference,
		retry: false,
		staleTime: 60_000,
	});
	const notFound = entry.error instanceof ApiResponseError && entry.error.status === 404;
	const trash = useQuery({
		queryKey: ["menu-item-trash", reference?.collection, locale],
		queryFn: () => fetchTrashedIds(reference!.collection, locale),
		enabled: !!reference && notFound,
		retry: false,
		staleTime: 60_000,
	});
	let problem: MenuItemProblem | undefined;
	if (entry.data) problem = entryStatusProblem(entry.data.status);
	else if (notFound && trash.data) {
		problem = reference && trash.data.has(reference.id) ? "trashed" : "missing";
	} else if (notFound && trash.isError) problem = "missing";
	return { reference, entry: entry.data, problem };
}

/** Where in the admin to fix what an item links to. */
export type MenuItemSource =
	| { type: "entry"; collection: string; id: string; locale: string }
	| { type: "taxonomy"; taxonomy: string };

export interface MenuItemTarget {
	kind: MenuItemKind;
	/** Where the item goes, in words or as a path. Empty while it's loading. */
	destination: string;
	/** Whether `destination` is a URL or path, shown left to right. */
	destinationIsUrl: boolean;
	/** The title of the entry or term it links to. */
	title?: string;
	problem?: MenuItemProblem;
	opensInNewTab: boolean;
	/** For a term: whether its taxonomy nests, which picks the folder icon over the tag. */
	hierarchical?: boolean;
	source?: MenuItemSource;
}

/** Resolves what a raw menu item row links to, for display in the admin only. */
export function useMenuItemTarget(item: MenuItemLinkFields, locale?: string): MenuItemTarget {
	const { t } = useLingui();
	const manifest = useManifest();
	const kind = getMenuItemKind(item);
	const content = useContentMatch(item, locale);
	const term = useTermMatch(item, locale);
	const opensInNewTab = item.target === "_blank";

	switch (kind) {
		case "link":
			return {
				kind,
				destination: item.customUrl ?? "",
				destinationIsUrl: true,
				opensInNewTab,
			};
		case "heading":
			return { kind, destination: t`Heading`, destinationIsUrl: false, opensInNewTab };
		case "archive": {
			const slug = item.referenceCollection ?? "";
			const label = manifest?.collections[slug]?.label ?? slug;
			return { kind, destination: t`All ${label}`, destinationIsUrl: false, opensInNewTab };
		}
		case "term": {
			if (term.match) {
				const taxonomyLabel = term.match.taxonomy.label;
				const termLabel = term.match.term.label;
				return {
					kind,
					destination: t`${taxonomyLabel} · ${termLabel}`,
					destinationIsUrl: false,
					title: termLabel,
					opensInNewTab,
					hierarchical: term.match.taxonomy.hierarchical,
					source: { type: "taxonomy", taxonomy: term.match.taxonomy.name },
				};
			}
			return {
				kind,
				destination: "",
				destinationIsUrl: false,
				problem: term.resolved ? "missing" : undefined,
				opensInNewTab,
			};
		}
		case "page":
		case "entry": {
			const { reference, entry } = content;
			if (!reference) return { kind, destination: "", destinationIsUrl: false, opensInNewTab };
			if (entry) {
				const title = getEntryTitle(entry, manifest?.collections[reference.collection]?.titleField);
				const path = entryPath(
					reference.collection,
					{ ...entry, locale: locale ?? entry.locale },
					manifest,
				);
				return {
					kind,
					destination: path ?? title,
					destinationIsUrl: !!path,
					title,
					problem: content.problem,
					opensInNewTab,
					source: {
						type: "entry",
						collection: reference.collection,
						id: entry.id,
						locale: entry.locale,
					},
				};
			}
			return {
				kind,
				destination: "",
				destinationIsUrl: false,
				problem: content.problem,
				opensInNewTab,
			};
		}
	}
}

export function kindIcon(kind: MenuItemKind, hierarchical?: boolean): Icon {
	if (kind === "term" && hierarchical) return FolderSimple;
	return MENU_ITEM_KIND_ICONS[kind];
}
