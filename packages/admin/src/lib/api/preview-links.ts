/**
 * Share link client functions
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath, withQuery } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse } from "./client.js";

/** One active share link for an entry. */
export interface PreviewLink {
	id: string;
	/** `null` for a link the Preview button made. */
	label: string | null;
	createdBy: { id: string; name: string | null };
	createdAt: string;
	expiresAt: string;
	lastViewedAt: string | null;
	viewCount: number;
	/** `null` unless the current user may manage the link. */
	url: string | null;
	/** Whether the current user may copy, extend or turn off the link. */
	canManage: boolean;
}

/** A share link in the site-wide list, with the entry it opens. */
export interface SitePreviewLink extends Omit<PreviewLink, "url"> {
	entry: {
		collection: string;
		collectionLabel: string;
		id: string;
		title: string | null;
	};
}

/** Share link lifetimes, in seconds. */
export interface PreviewLinkSettings {
	defaultLifetime: number;
	maxLifetime: number;
}

/** The lifetimes, in seconds, a site can offer for share links. */
export const PREVIEW_LINK_LIFETIMES = [3600, 86_400, 604_800, 1_209_600, 2_592_000] as const;

export async function fetchPreviewLinks(
	collection: string,
	id: string,
): Promise<{ items: PreviewLink[]; settings: PreviewLinkSettings }> {
	const response = await apiFetch(
		apiPath`${API_BASE_PATH}/content/${collection}/${id}/preview-links`,
	);
	return parseApiResponse(response, i18n._(msg`Failed to load preview links`));
}

export async function createPreviewLink(
	collection: string,
	id: string,
	input: { label?: string; expiresIn?: number },
): Promise<PreviewLink> {
	const response = await apiFetch(
		apiPath`${API_BASE_PATH}/content/${collection}/${id}/preview-links`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(input),
		},
	);
	const data = await parseApiResponse<{ link: PreviewLink }>(
		response,
		i18n._(msg`Failed to create the preview link`),
	);
	return data.link;
}

/** Restarts the link's lifetime from now. */
export async function extendPreviewLink(
	linkId: string,
	expiresIn?: number,
): Promise<{ id: string; expiresAt: string }> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/preview-links/${linkId}`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(expiresIn === undefined ? {} : { expiresIn }),
	});
	return parseApiResponse(response, i18n._(msg`Failed to extend the preview link`));
}

export async function revokePreviewLink(linkId: string): Promise<void> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/preview-links/${linkId}`, {
		method: "DELETE",
	});
	await parseApiResponse(response, i18n._(msg`Failed to turn off the preview link`));
}

export async function revokeEntryPreviewLinks(
	collection: string,
	id: string,
): Promise<{ count: number }> {
	const response = await apiFetch(
		apiPath`${API_BASE_PATH}/content/${collection}/${id}/preview-links/revoke`,
		{ method: "POST" },
	);
	return parseApiResponse(response, i18n._(msg`Failed to turn off the preview links`));
}

export async function fetchSitePreviewLinks(
	cursor?: string,
): Promise<{ items: SitePreviewLink[]; nextCursor?: string; total: number }> {
	const response = await apiFetch(
		withQuery(apiPath`${API_BASE_PATH}/preview-links`, cursor ? { cursor } : {}),
	);
	return parseApiResponse(response, i18n._(msg`Failed to load preview links`));
}

export async function revokeAllPreviewLinks(): Promise<{ count: number }> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/preview-links/revoke`, {
		method: "POST",
	});
	return parseApiResponse(response, i18n._(msg`Failed to turn off the preview links`));
}

export async function fetchPreviewLinkSettings(): Promise<
	PreviewLinkSettings & { activeCount: number }
> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/settings/preview-links`);
	return parseApiResponse(response, i18n._(msg`Failed to load preview link settings`));
}

export async function updatePreviewLinkSettings(
	settings: PreviewLinkSettings,
): Promise<PreviewLinkSettings> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/settings/preview-links`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(settings),
	});
	return parseApiResponse(response, i18n._(msg`Failed to save preview link settings`));
}
