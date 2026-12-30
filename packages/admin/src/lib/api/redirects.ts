/**
 * Redirects API client
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath, withQuery } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse, throwResponseError } from "./client.js";

export interface Redirect {
	id: string;
	source: string;
	destination: string;
	type: number;
	isPattern: boolean;
	enabled: boolean;
	hits: number;
	lastHitAt: string | null;
	groupName: string | null;
	auto: boolean;
	createdAt: string;
	updatedAt: string;
}

export interface NotFoundSummary {
	path: string;
	count: number;
	lastSeen: string;
	topReferrer: string | null;
}

export interface CreateRedirectInput {
	source: string;
	destination: string;
	type?: number;
	enabled?: boolean;
	groupName?: string | null;
}

export interface UpdateRedirectInput {
	source?: string;
	destination?: string;
	type?: number;
	enabled?: boolean;
	groupName?: string | null;
}

export interface RedirectListOptions {
	cursor?: string;
	limit?: number;
	search?: string;
	group?: string;
	enabled?: boolean;
	auto?: boolean;
}

export interface RedirectListResult {
	items: Redirect[];
	nextCursor?: string;
	loopRedirectIds?: string[];
}

/**
 * List redirects with optional filters
 */
export async function fetchRedirects(options?: RedirectListOptions): Promise<RedirectListResult> {
	const params = new URLSearchParams();
	if (options?.cursor) params.set("cursor", options.cursor);
	if (options?.limit != null) params.set("limit", String(options.limit));
	if (options?.search) params.set("search", options.search);
	if (options?.group) params.set("group", options.group);
	if (options?.enabled !== undefined) params.set("enabled", String(options.enabled));
	if (options?.auto !== undefined) params.set("auto", String(options.auto));

	const response = await apiFetch(withQuery(apiPath`${API_BASE_PATH}/redirects`, params));
	return parseApiResponse<RedirectListResult>(response, i18n._(msg`Failed to fetch redirects`));
}

/**
 * Create a redirect
 */
export async function createRedirect(input: CreateRedirectInput): Promise<Redirect> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/redirects`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});
	return parseApiResponse<Redirect>(response, i18n._(msg`Failed to create redirect`));
}

/**
 * Update a redirect
 */
export async function updateRedirect(id: string, input: UpdateRedirectInput): Promise<Redirect> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/redirects/${id}`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});
	return parseApiResponse<Redirect>(response, i18n._(msg`Failed to update redirect`));
}

/**
 * Delete a redirect
 */
export async function deleteRedirect(id: string): Promise<void> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/redirects/${id}`, {
		method: "DELETE",
	});
	if (!response.ok) await throwResponseError(response, i18n._(msg`Failed to delete redirect`));
}

/**
 * Fetch 404 summary (grouped by path, sorted by count)
 */
export async function fetch404Summary(limit?: number): Promise<NotFoundSummary[]> {
	const params = new URLSearchParams();
	if (limit != null) params.set("limit", String(limit));

	const response = await apiFetch(
		withQuery(apiPath`${API_BASE_PATH}/redirects/404s/summary`, params),
	);
	const data = await parseApiResponse<{ items: NotFoundSummary[] }>(
		response,
		i18n._(msg`Failed to fetch 404 summary`),
	);
	return data.items;
}
