/**
 * Site settings APIs
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse } from "./client.js";

export interface ProfileLink {
	id?: string;
	platform: string;
	value: string;
	label?: string;
	sameAs?: boolean;
	relMe?: boolean;
}

export const PLATFORM_URL_DOMAINS: Record<string, string[]> = {
	github: ["github.com"],
	twitter: ["x.com", "twitter.com"],
	telegram: ["t.me", "telegram.me"],
	bluesky: ["bsky.app"],
	threads: ["threads.net"],
	instagram: ["instagram.com"],
	tiktok: ["tiktok.com"],
	youtube: ["youtube.com", "youtu.be"],
	linkedin: ["linkedin.com"],
	facebook: ["facebook.com", "fb.com"],
	reddit: ["reddit.com"],
};

const LEADING_WWW_RE = /^www\./;
const WHITESPACE_RE = /\s/;
const WECHAT_ID_RE = /^[a-zA-Z0-9_-]{3,32}$/;
const GITHUB_HANDLE_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/;
const TWITTER_HANDLE_RE = /^[a-zA-Z0-9_]{1,15}$/;
const TELEGRAM_HANDLE_RE = /^[a-zA-Z0-9_]{5,32}$/;
const BLUESKY_HOST_RE = /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const BLUESKY_HANDLE_RE = /^[a-zA-Z0-9_]{1,64}$/;
const MASTODON_HANDLE_RE = /^([^@\s]+)@([^@\s]+\.[a-zA-Z]{2,})$/;
const LEADING_AT_RE = /^@/;

export function validateProfileLinkValue(
	platform: string,
	value: string,
	t: (msg: string) => string = (m) => m,
): string | null {
	const trimmed = value.trim();
	if (!trimmed) return t("Value cannot be empty");
	if (trimmed.length > 2048) return t("Value exceeds maximum 2048 characters");

	let parsed: URL | null = null;
	try {
		parsed = new URL(trimmed);
	} catch {
		parsed = null;
	}

	if (parsed) {
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return t("URL must use http or https scheme");
		}
		if (platform === "wechat") {
			return t("WeChat ID must be a handle only, not a URL");
		}
		if (platform === "custom") return null;
		const host = parsed.hostname.toLowerCase().replace(LEADING_WWW_RE, "");
		const allowedHosts = PLATFORM_URL_DOMAINS[platform];
		if (allowedHosts && !allowedHosts.some((h) => host === h || host.endsWith(`.${h}`))) {
			return t(`URL must be a ${allowedHosts[0]} URL for ${platform}`);
		}
		return null;
	}

	if (trimmed.includes("://")) {
		return t("Invalid URL format");
	}

	if (platform === "custom") return null;

	if (platform === "wechat") {
		if (WHITESPACE_RE.test(trimmed)) {
			return t("WeChat ID cannot contain spaces");
		}
		if (!WECHAT_ID_RE.test(trimmed)) {
			return t("WeChat ID must be 3-32 letters, numbers, hyphens, or underscores");
		}
		return null;
	}

	if (WHITESPACE_RE.test(trimmed)) {
		return t("Handle cannot contain spaces");
	}

	const cleanHandle = trimmed.replace(LEADING_AT_RE, "");

	if (platform === "github") {
		if (!GITHUB_HANDLE_RE.test(cleanHandle)) {
			return t("GitHub handle must be 1-39 letters, numbers, or hyphens");
		}
	} else if (platform === "twitter") {
		if (!TWITTER_HANDLE_RE.test(cleanHandle)) {
			return t("X/Twitter handle must be 1-15 letters, numbers, or underscores");
		}
	} else if (platform === "telegram") {
		if (!TELEGRAM_HANDLE_RE.test(cleanHandle)) {
			return t("Telegram handle must be 5-32 letters, numbers, or underscores");
		}
	} else if (platform === "bluesky") {
		if (!BLUESKY_HOST_RE.test(cleanHandle) && !BLUESKY_HANDLE_RE.test(cleanHandle)) {
			return t("Bluesky handle must be e.g. user.bsky.social");
		}
	} else if (platform === "mastodon") {
		const match = cleanHandle.match(MASTODON_HANDLE_RE);
		if (!match) {
			return t(
				"Mastodon handle must be @user@instance (e.g. @user@mastodon.social) or a full profile URL",
			);
		}
	}

	return null;
}

export interface PostalAddress {
	streetAddress?: string;
	postalCode?: string;
	addressLocality?: string;
	addressRegion?: string;
	addressCountry?: string;
}

export interface OrganizationIdentifier {
	propertyID: string;
	value: string;
}

export interface OrganizationPolicies {
	publishingPrinciples?: string;
	correctionsPolicy?: string;
	ethicsPolicy?: string;
	diversityPolicy?: string;
	ownershipFundingInfo?: string;
	actionableFeedbackPolicy?: string;
}

export interface SiteIdentity {
	type: "Organization" | "Person";
	name?: string;
	alternateName?: string;
	url?: string;
	description?: string;
	email?: string;
	telephone?: string;
	logo?: {
		mediaId: string;
		url?: string;
		alt?: string;
		contentType?: string;
		width?: number;
		height?: number;
	};
	image?: { mediaId: string; url?: string; alt?: string };
	links?: ProfileLink[];
	address?: PostalAddress;
	areaServed?: string[];
	foundingDate?: string;
	identifiers?: OrganizationIdentifier[];
	policies?: OrganizationPolicies;
	parentOrganization?: {
		name: string;
		url?: string;
	};
	jobTitle?: string;
	bylineId?: string;
}

export interface SiteSettings {
	// Identity
	title: string;
	tagline?: string;
	logo?: { mediaId: string; alt?: string; url?: string };
	favicon?: { mediaId: string; url?: string };
	identity?: SiteIdentity;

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
		[platform: string]: string | undefined;
	};

	// SEO
	seo?: {
		titleSeparator?: string;
		defaultOgImage?: { mediaId: string; alt?: string; url?: string };
		robotsTxt?: string;
		disallowAiTraining?: boolean;
		googleVerification?: string;
		bingVerification?: string;
	};
}
export interface SiteSettingsUpdate extends Omit<
	Partial<SiteSettings>,
	"logo" | "favicon" | "seo" | "identity"
> {
	logo?: SiteSettings["logo"] | null;
	favicon?: SiteSettings["favicon"] | null;
	identity?: SiteIdentity | null;
	seo?: Omit<NonNullable<SiteSettings["seo"]>, "defaultOgImage"> & {
		defaultOgImage?: NonNullable<SiteSettings["seo"]>["defaultOgImage"] | null;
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

/**
 * Update the signed-in user's public profile links.
 */
export async function updateCurrentUserProfileLinks(
	profileLinks: ProfileLink[],
): Promise<ProfileLink[]> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/auth/me`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ action: "setProfileLinks", profileLinks }),
	});
	const result = await parseApiResponse<{ profileLinks?: ProfileLink[] | null }>(
		response,
		i18n._(msg`Failed to update profile links`),
	);
	return result.profileLinks ?? [];
}
