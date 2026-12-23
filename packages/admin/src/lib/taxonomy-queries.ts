import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";

import { apiPath } from "../api-path.js";
import { apiFetch, parseApiResponse } from "./api/client.js";
import { resolveTaxonomyDefinitions } from "./taxonomy-definitions.js";

export interface TaxonomyTerm {
	id: string;
	name: string;
	slug: string;
	label: string;
	parentId?: string | null;
	children: TaxonomyTerm[];
	locale: string;
	translationGroup: string | null;
}

export interface UnresolvedAssignment {
	translationGroup: string;
	availableLocales: string[];
	translations: Array<{ id: string; slug: string; locale: string }>;
}

export interface EntryTermsResponse {
	terms: TaxonomyTerm[];
	unresolved: UnresolvedAssignment[];
	entryLocale: string;
	defaultLocale: string;
	implicitDefaultLocale: boolean;
}

export interface TaxonomyDef {
	id: string;
	name: string;
	label: string;
	labelSingular?: string;
	hierarchical: boolean;
	collections: string[];
	locale?: string;
	translationGroup?: string | null;
}

const EMPTY_TERMS: TaxonomyTerm[] = [];

async function fetchTaxonomyDefs(): Promise<TaxonomyDef[]> {
	const res = await apiFetch(apiPath`/_emdash/api/taxonomies`);
	const data = await parseApiResponse<{ taxonomies: TaxonomyDef[] }>(
		res,
		"Failed to fetch taxonomies",
	);
	return data.taxonomies;
}

/** The taxonomies a collection's entries take, labelled for the entry's locale. */
export function useApplicableTaxonomies(
	collection: string,
	activeLocale?: string,
	defaultLocale?: string,
): TaxonomyDef[] {
	const { data: taxonomies = [] } = useQuery({
		queryKey: ["taxonomy-defs"],
		queryFn: fetchTaxonomyDefs,
	});
	return resolveTaxonomyDefinitions(taxonomies, activeLocale, defaultLocale).filter((taxonomy) =>
		taxonomy.collections.includes(collection),
	);
}

export async function fetchEntryTerms(
	collection: string,
	entryId: string,
	taxonomy: string,
): Promise<EntryTermsResponse> {
	const res = await apiFetch(
		apiPath`/_emdash/api/content/${collection}/${entryId}/terms/${taxonomy}`,
	);
	const data = await parseApiResponse<EntryTermsResponse>(
		res,
		i18n._(msg`Failed to fetch entry terms`),
	);
	return data;
}

/**
 * An entry's terms in one taxonomy. Shares its request with the Taxonomies section's picker for
 * that taxonomy, which keeps it current.
 */
export function useEntryTerms(
	collection: string,
	entryId: string | undefined,
	taxonomy: string,
	entryLocale: string | undefined,
): readonly TaxonomyTerm[] {
	const { data } = useQuery({
		queryKey: ["entry-terms", collection, entryId, taxonomy, entryLocale],
		queryFn: () => {
			if (!entryId) return null;
			return fetchEntryTerms(collection, entryId, taxonomy);
		},
		enabled: !!entryId,
	});
	return data?.terms ?? EMPTY_TERMS;
}
