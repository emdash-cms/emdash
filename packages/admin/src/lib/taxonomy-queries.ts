import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { queryOptions, useQuery } from "@tanstack/react-query";
import * as React from "react";

import { apiPath, withQuery } from "../api-path.js";
import { apiFetch, parseApiResponse, throwResponseError } from "./api/client.js";
import { withLocale } from "./api/taxonomies.js";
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
const EMPTY_TAXONOMIES: TaxonomyDef[] = [];

export interface FlatTaxonomyTerm {
	readonly term: TaxonomyTerm;
	readonly depth: number;
	readonly parent?: TaxonomyTerm;
}

/** Every term in a tree, each right after its parent. */
export function flattenTerms(
	terms: readonly TaxonomyTerm[],
	depth = 0,
	parent?: TaxonomyTerm,
): FlatTaxonomyTerm[] {
	return terms.flatMap((term) => [
		{ term, depth, parent },
		...flattenTerms(term.children, depth + 1, term),
	]);
}

export const taxonomyDefsQuery = queryOptions({
	queryKey: ["taxonomy-defs"],
	queryFn: async (): Promise<TaxonomyDef[]> => {
		const res = await apiFetch(apiPath`/_emdash/api/taxonomies`);
		const data = await parseApiResponse<{ taxonomies: TaxonomyDef[] }>(
			res,
			"Failed to fetch taxonomies",
		);
		return data.taxonomies;
	},
});

/** The taxonomies a collection's entries take, labelled for the entry's locale. */
export function useApplicableTaxonomies(
	collection: string,
	activeLocale?: string,
	defaultLocale?: string,
): TaxonomyDef[] {
	const { data: taxonomies = EMPTY_TAXONOMIES } = useQuery(taxonomyDefsQuery);
	return React.useMemo(
		() =>
			resolveTaxonomyDefinitions(taxonomies, activeLocale, defaultLocale).filter((taxonomy) =>
				taxonomy.collections.includes(collection),
			),
		[taxonomies, activeLocale, defaultLocale, collection],
	);
}

/**
 * Every term an entry in `locale` can take, falling back to the default locale's term where one
 * isn't translated. The count mode is part of the key: the taxonomy pages read the same endpoint
 * with counts and must not be served this list.
 */
export function termListQuery(taxonomy: string, locale: string | undefined) {
	return queryOptions({
		queryKey: ["taxonomy-terms", taxonomy, locale, { includeCounts: false }],
		queryFn: async (): Promise<TaxonomyTerm[]> => {
			const path = withQuery(apiPath`/_emdash/api/taxonomies/${taxonomy}/terms`, {
				includeCounts: "false",
				resolveFallback: locale ? "true" : undefined,
			});
			const res = await apiFetch(withLocale(path, locale));
			const data = await parseApiResponse<{ terms: TaxonomyTerm[] }>(
				res,
				i18n._(msg`Failed to fetch terms`),
			);
			return data.terms;
		},
	});
}

export function entryTermsKey(
	collection: string,
	entryId: string,
	taxonomy: string,
	entryLocale: string | undefined,
) {
	return ["entry-terms", collection, entryId, taxonomy, entryLocale] as const;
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
 * Set entry terms. With `expected`, the terms the change was based on, the server refuses it
 * when the entry's terms differ.
 */
export async function setEntryTerms(
	collection: string,
	entryId: string,
	taxonomy: string,
	termIds: readonly string[],
	expected?: readonly string[],
): Promise<void> {
	const res = await apiFetch(
		apiPath`/_emdash/api/content/${collection}/${entryId}/terms/${taxonomy}`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(expected ? { termIds, expected } : { termIds }),
		},
	);
	if (!res.ok) await throwResponseError(res, i18n._(msg`Failed to set entry terms`));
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
