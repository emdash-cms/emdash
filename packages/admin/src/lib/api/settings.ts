/**
 * Site settings APIs
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse } from "./client.js";

export interface SiteSettings {
	// Identity
	title: string;
	tagline?: string;
	logo?: { mediaId: string; alt?: string; url?: string };
	favicon?: { mediaId: string; url?: string };

	// URLs
	url?: string;

	// Display
	postsPerPage: number;
	dateFormat: string;
	timezone: string;

	// Social
	social?: {
		twitter?: string;
		github?: string;
		facebook?: string;
		instagram?: string;
		linkedin?: string;
		youtube?: string;
	};

	// SEO
	seo?: {
		titleSeparator?: string;
		defaultOgImage?: { mediaId: string; alt?: string; url?: string };
		robotsTxt?: string;
		disallowAiTraining?: boolean;
		googleVerification?: string;
		bingVerification?: string;
		authorUrlPattern?: string;
	};
}
export interface SiteSettingsUpdate extends Omit<
	Partial<SiteSettings>,
	"logo" | "favicon" | "seo"
> {
	logo?: SiteSettings["logo"] | null;
	favicon?: SiteSettings["favicon"] | null;
	seo?: Omit<NonNullable<SiteSettings["seo"]>, "defaultOgImage" | "authorUrlPattern"> & {
		defaultOgImage?: NonNullable<SiteSettings["seo"]>["defaultOgImage"] | null;
		authorUrlPattern?: string | null;
	};
	/** Hidden from search engines until the site goes live. */
	staging?: boolean;
}

/**
 * Fetch site settings
 */
export async function fetchSettings(): Promise<Partial<SiteSettings>> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/settings`);
	// The settings forms save their whole state. Staging is read from the
	// manifest and changed on its own, so leaving it out here keeps a form
	// save from writing back a stale value.
	const { staging: _staging, ...settings } = await parseApiResponse<
		Partial<SiteSettings> & { staging?: boolean }
	>(response, i18n._(msg`Failed to fetch settings`));
	return settings;
}

/**
 * Update site settings
 */
export async function updateSettings(settings: SiteSettingsUpdate): Promise<Partial<SiteSettings>> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/settings`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(settings),
	});
	return parseApiResponse<Partial<SiteSettings>>(response, i18n._(msg`Failed to update settings`));
}

export interface SiteDomain {
	/** Site URL set by the deployment configuration, if any */
	configuredUrl: string | null;
	/** Origin that sign-in handover links to, once a Site URL or `siteUrl` is set */
	siteOrigin: string | null;
}

/**
 * Fetch the configured site URL and the origin sign-in handover links to
 */
export async function fetchSiteDomain(): Promise<SiteDomain> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/settings/domain`);
	return parseApiResponse<SiteDomain>(response, i18n._(msg`Failed to fetch the site domain`));
}

/**
 * Create a single-use link that signs the current user in at the site's address
 */
export async function createSignInHandover(): Promise<{ url: string }> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/auth/handover`, { method: "POST" });
	return parseApiResponse<{ url: string }>(response, i18n._(msg`Failed to create a sign-in link`));
}

/**
 * Email every other active user a link to the sign-in page at the site's address
 */
export async function notifyUsersOfDomain(): Promise<{ sent: number; failed: number }> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/settings/domain/notify`, {
		method: "POST",
	});
	return parseApiResponse<{ sent: number; failed: number }>(
		response,
		i18n._(msg`Failed to email users`),
	);
}

/**
 * Check that a domain serves this site, then store it as the Site URL
 */
export async function changeSiteDomain(domain: string): Promise<{ url: string }> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/settings/domain`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ domain }),
	});
	return parseApiResponse<{ url: string }>(response, i18n._(msg`Failed to change the domain`));
}

export type CacheRouteLayerStatus = "invalidated" | "not_configured";
export type CacheObjectLayerStatus = "invalidated" | "not_configured" | "not_requested";

export type CacheInvalidateEntry = {
	collection: string;
	id: string;
	locale?: string;
};

export type CacheInvalidateRequest =
	| {
			all: true;
			entries?: never;
			paths?: never;
			tags?: never;
	  }
	| {
			all?: false;
			entries: [CacheInvalidateEntry, ...CacheInvalidateEntry[]];
			paths?: string[];
			tags?: string[];
	  }
	| {
			all?: false;
			entries?: CacheInvalidateEntry[];
			paths: [string, ...string[]];
			tags?: string[];
	  }
	| {
			all?: false;
			entries?: CacheInvalidateEntry[];
			paths?: string[];
			tags: [string, ...string[]];
	  };

export interface CacheInvalidateResult {
	routeCache: CacheRouteLayerStatus;
	objectCache: CacheObjectLayerStatus;
	tags: string[];
	paths: string[];
}

/**
 * Manually invalidate cached pages and/or object cache namespaces
 */
export async function invalidateCache(
	input: CacheInvalidateRequest,
): Promise<CacheInvalidateResult> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/settings/cache/invalidate`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});
	return parseApiResponse<CacheInvalidateResult>(response, i18n._(msg`Failed to invalidate cache`));
}
