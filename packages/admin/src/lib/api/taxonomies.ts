/**
 * Taxonomies API (categories, tags, custom taxonomies).
 *
 * All endpoints are locale-aware. When no `locale` option is passed we omit
 * the query param and the server falls back to its usual resolution (no
 * filter, returning every locale — same as pre-i18n behaviour for clients
 * that haven't yet been updated).
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath, withQuery, type ApiPath } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse, throwResponseError } from "./client.js";

export interface TaxonomyTerm {
	id: string;
	name: string;
	slug: string;
	label: string;
	parentId?: string;
	description?: string;
	children: TaxonomyTerm[];
	count?: number;
	locale: string;
	translationGroup: string | null;
}

export interface TaxonomyDef {
	id: string;
	name: string;
	label: string;
	labelSingular?: string;
	hierarchical: boolean;
	collections: string[];
	locale: string;
	translationGroup: string | null;
}

export interface TermTranslation {
	id: string;
	slug: string;
	label: string;
	locale: string;
}

export interface TermTranslationsResponse {
	translationGroup: string | null;
	translations: TermTranslation[];
}

export interface TaxonomyDefTranslation {
	id: string;
	name: string;
	label: string;
	locale: string;
}

export interface TaxonomyDefTranslationsResponse {
	translationGroup: string | null;
	translations: TaxonomyDefTranslation[];
}

export interface CreateTaxonomyInput {
	name: string;
	label: string;
	labelSingular?: string;
	hierarchical?: boolean;
	collections?: string[];
	locale?: string;
	translationOf?: string;
}

export interface CreateTermInput {
	slug?: string;
	label: string;
	parentId?: string;
	description?: string;
	locale?: string;
	translationOf?: string;
}

export interface UpdateTermInput {
	slug?: string;
	label?: string;
	parentId?: string | null;
	description?: string;
}

export interface LocaleOptions {
	locale?: string;
}

export interface FetchTermsOptions extends LocaleOptions {
	includeCounts?: boolean;
	resolveFallback?: boolean;
}

export type BulkTagSource = { collection: string; id: string } | { url: string };

export interface BulkTagResult {
	input: BulkTagSource;
	status: "ready" | "added" | "skipped" | "unmatched" | "failed";
	reason?: "not_found" | "ambiguous" | "save_failed";
	entry?: { collection: string; id: string; title: string; locale: string };
}

export async function bulkTagPosts(
	termId: string,
	items: BulkTagSource[],
	apply = false,
	refreshOnly = false,
): Promise<{ results: BulkTagResult[]; cacheRefreshFailed: boolean }> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/taxonomies/bulk-tag`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ termId, items, apply, ...(refreshOnly ? { refreshOnly: true } : {}) }),
	});
	return parseApiResponse<{ results: BulkTagResult[]; cacheRefreshFailed: boolean }>(
		response,
		i18n._(msg`Failed to add term to entries`),
	);
}

export function withLocale(path: ApiPath, locale?: string): ApiPath {
	return locale ? withQuery(path, { locale }) : path;
}

/**
 * Fetch all taxonomy definitions
 */
export async function fetchTaxonomyDefs(options: LocaleOptions = {}): Promise<TaxonomyDef[]> {
	const response = await apiFetch(withLocale(apiPath`${API_BASE_PATH}/taxonomies`, options.locale));
	const data = await parseApiResponse<{ taxonomies: TaxonomyDef[] }>(
		response,
		i18n._(msg`Failed to fetch taxonomies`),
	);
	return data.taxonomies;
}

/**
 * Fetch taxonomy definition by name
 */
export async function fetchTaxonomyDef(
	name: string,
	options: LocaleOptions = {},
): Promise<TaxonomyDef | null> {
	const defs = await fetchTaxonomyDefs(options);
	return defs.find((t) => t.name === name) || null;
}

/**
 * Create a custom taxonomy definition
 */
export async function createTaxonomy(input: CreateTaxonomyInput): Promise<TaxonomyDef> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/taxonomies`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});
	const data = await parseApiResponse<{ taxonomy: TaxonomyDef }>(
		response,
		i18n._(msg`Failed to create taxonomy`),
	);
	return data.taxonomy;
}

/**
 * Delete a taxonomy definition, its terms, and their content assignments.
 *
 * Takes no locale — the route removes the taxonomy in every language.
 */
export async function deleteTaxonomy(name: string): Promise<void> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/taxonomies/${name}`, {
		method: "DELETE",
	});
	if (!response.ok) await throwResponseError(response, i18n._(msg`Failed to delete taxonomy`));
}

/**
 * Fetch terms for a taxonomy
 */
export async function fetchTerms(
	taxonomyName: string,
	options: FetchTermsOptions = {},
): Promise<TaxonomyTerm[]> {
	const params = new URLSearchParams();
	if (options.locale) params.set("locale", options.locale);
	if (options.includeCounts !== undefined)
		params.set("includeCounts", String(options.includeCounts));
	if (options.resolveFallback !== undefined)
		params.set("resolveFallback", String(options.resolveFallback));
	const response = await apiFetch(
		withQuery(apiPath`${API_BASE_PATH}/taxonomies/${taxonomyName}/terms`, params),
	);
	const data = await parseApiResponse<{ terms: TaxonomyTerm[] }>(
		response,
		i18n._(msg`Failed to fetch terms`),
	);
	return data.terms;
}

/**
 * Create a term
 */
export async function createTerm(
	taxonomyName: string,
	input: CreateTermInput,
): Promise<TaxonomyTerm> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/taxonomies/${taxonomyName}/terms`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});
	const data = await parseApiResponse<{ term: TaxonomyTerm }>(
		response,
		i18n._(msg`Failed to create term`),
	);
	return data.term;
}

/**
 * Update a term
 */
export async function updateTerm(
	taxonomyName: string,
	slug: string,
	input: UpdateTermInput,
	options: LocaleOptions = {},
): Promise<TaxonomyTerm> {
	const response = await apiFetch(
		withLocale(apiPath`${API_BASE_PATH}/taxonomies/${taxonomyName}/terms/${slug}`, options.locale),
		{
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(input),
		},
	);
	const data = await parseApiResponse<{ term: TaxonomyTerm }>(
		response,
		i18n._(msg`Failed to update term`),
	);
	return data.term;
}

/**
 * Set the manual order of one sibling group.
 *
 * `ids` and `parentId` are translation groups: a term holds one position across
 * every locale, so there is no locale to pass. `ids` may name only the terms
 * this locale renders — the server permutes them within the positions they
 * already occupy and leaves untranslated members where they are.
 */
export async function reorderTerms(
	taxonomyName: string,
	input: { parentId: string | null; ids: string[] },
): Promise<void> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/taxonomies/${taxonomyName}/reorder`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});
	await parseApiResponse<{ reordered: true }>(response, i18n._(msg`Failed to reorder terms`));
}

/**
 * Delete a term
 */
export async function deleteTerm(
	taxonomyName: string,
	slug: string,
	options: LocaleOptions = {},
): Promise<void> {
	const response = await apiFetch(
		withLocale(apiPath`${API_BASE_PATH}/taxonomies/${taxonomyName}/terms/${slug}`, options.locale),
		{ method: "DELETE" },
	);
	if (!response.ok) await throwResponseError(response, i18n._(msg`Failed to delete term`));
}

/** List every translation (locale variant) of a term. */
export async function fetchTermTranslations(
	taxonomyName: string,
	slug: string,
	options: LocaleOptions = {},
): Promise<TermTranslationsResponse> {
	const response = await apiFetch(
		withLocale(
			apiPath`${API_BASE_PATH}/taxonomies/${taxonomyName}/terms/${slug}/translations`,
			options.locale,
		),
	);
	return parseApiResponse<TermTranslationsResponse>(
		response,
		i18n._(msg`Failed to fetch term translations`),
	);
}

/**
 * Create a new locale translation of a term. The new term inherits slug,
 * label, parent, and description from the source unless overridden in `input`.
 */
export async function createTermTranslation(
	taxonomyName: string,
	slug: string,
	input: { locale: string; label?: string; slug?: string },
	options: LocaleOptions = {},
): Promise<TaxonomyTerm> {
	const response = await apiFetch(
		withLocale(
			apiPath`${API_BASE_PATH}/taxonomies/${taxonomyName}/terms/${slug}/translations`,
			options.locale,
		),
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(input),
		},
	);
	const data = await parseApiResponse<{ term: TaxonomyTerm }>(
		response,
		i18n._(msg`Failed to create term translation`),
	);
	return data.term;
}
