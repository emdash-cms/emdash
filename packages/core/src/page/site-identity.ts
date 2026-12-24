/**
 * Site identity head injection.
 *
 * Emits first-party `<head>` tags sourced from the user-configured Site
 * Identity. These are rendered alongside, but separate from, the plugin
 * contribution pipeline (`page/metadata.ts`) because:
 *
 * - Site identity is first-party, not plugin-supplied. The contribution
 *   pipeline's `isSafeHref` allowlist rejects same-origin paths like
 *   `/_emdash/api/media/file/...` (which is correct for sandboxed plugin
 *   contributions, but blocks our own favicon URLs).
 * - `rel="me"` verification must stay core-only so a sandboxed plugin
 *   cannot claim ownership of a profile on the site's behalf.
 * - The data shape is fixed and small. Routing it through a generic
 *   deduper buys nothing.
 *
 * Emits `<link rel="icon">` and `<link rel="me">`. Other site-identity tags
 * (`apple-touch-icon`, `theme-color`, `application-name`) need their own
 * configurable fields in `SiteSettings` before they ship; emitting them
 * automatically from the favicon would produce broken icons on iOS for
 * SVG favicons or blurry home-screen icons when the favicon is a small
 * PNG. Tracked separately.
 */

import { filterValidProfileLinks } from "../identity/links.js";
import { resolveProfileUrl } from "../identity/registry.js";
import type { SiteIdentity } from "../identity/types.js";
import type { PublicBylineInput } from "../plugins/types.js";
import type { MediaReference } from "../settings/types.js";
import { escapeHtmlAttr } from "./metadata.js";

const HTTPS_URL_RE = /^https:\/\//i;

/**
 * Subset of site settings consumed by `renderSiteIdentity`. Kept narrow
 * so callers don't have to fetch fields they don't use.
 */
export interface SiteIdentityInput {
	favicon?: MediaReference;
	identity?: Pick<SiteIdentity, "links"> | null;
	author?: PublicBylineInput | PublicBylineInput[] | null;
	byline?: PublicBylineInput | PublicBylineInput[] | null;
}

function collectBylineLinkLists(
	value: PublicBylineInput | PublicBylineInput[] | null | undefined,
): unknown[][] {
	if (!value) return [];
	const entries = Array.isArray(value) ? value : [value];
	const linkLists: unknown[][] = [];
	for (const entry of entries) {
		if (!entry || typeof entry !== "object") continue;
		if ("byline" in entry && entry.byline && typeof entry.byline === "object") {
			if (Array.isArray(entry.byline.profileLinks)) linkLists.push(entry.byline.profileLinks);
		} else if ("profileLinks" in entry && Array.isArray(entry.profileLinks)) {
			linkLists.push(entry.profileLinks);
		}
	}
	return linkLists;
}

function collectRelMeUrls(input: SiteIdentityInput): string[] {
	const urls: string[] = [];
	const seen = new Set<string>();

	const addLinks = (links: unknown, source: string) => {
		for (const link of filterValidProfileLinks(links, source)) {
			if (link.relMe !== true) continue;
			const resolved = resolveProfileUrl(link.platform, link.value);
			if (!resolved || !HTTPS_URL_RE.test(resolved)) continue;
			if (seen.has(resolved)) continue;
			seen.add(resolved);
			urls.push(resolved);
		}
	};

	if (input.identity) {
		addLinks(input.identity.links, "site:identity");
	}
	if (input.author !== undefined || input.byline !== undefined) {
		for (const links of collectBylineLinkLists(input.author)) {
			addLinks(links, "author profile links");
		}
		for (const links of collectBylineLinkLists(input.byline)) {
			addLinks(links, "author profile links");
		}
	}

	return urls;
}

/**
 * Build the `<head>` HTML for site identity tags. Returns an empty string
 * when no identity fields are configured.
 */
export function renderSiteIdentity(input: SiteIdentityInput | undefined): string {
	if (!input) return "";

	const parts: string[] = [];

	const favicon = input.favicon;
	if (favicon?.url) {
		let tag = `<link rel="icon" href="${escapeHtmlAttr(favicon.url)}"`;
		if (favicon.contentType) {
			tag += ` type="${escapeHtmlAttr(favicon.contentType)}"`;
		}
		tag += ">";
		parts.push(tag);
	}

	for (const url of collectRelMeUrls(input)) {
		parts.push(`<link rel="me" href="${escapeHtmlAttr(url)}">`);
	}

	return parts.join("\n");
}
