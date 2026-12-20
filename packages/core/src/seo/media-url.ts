import { samePathSegment, stripQueryAndFragment } from "../api/public-url.js";

/**
 * Resolve a stored SEO image reference to a URL.
 *
 * Stored `seo_image` values resolve as follows:
 * - an absolute URL (`https://...`) — returned as-is;
 * - a root-relative path that already includes the media API prefix
 *   (`/_emdash/api/media/file/01KS....webp`) — prefixed with the origin of `siteUrl`;
 * - a bare storage key (`01KS....webp`) — expanded to the media API path,
 *   then prefixed with the origin of `siteUrl` for legacy values.
 *
 * Bare media IDs need storage-key resolution on write; this helper does
 * not look up media records.
 *
 * Shared by the SEO meta builder (`og:image`) and the sitemap route
 * (`<image:image>`) so both resolve image references identically.
 */
const TRAILING_SLASH_RE = /\/$/;
const ABSOLUTE_URL_RE = /^https?:\/\//i;
const DATA_IMAGE_RE = /^data:image\//i;
const OTHER_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
// eslint-disable-next-line no-control-regex -- intentional: rejecting control chars is the whole point of this regex
const WHITESPACE_OR_CONTROL_RE = /[\s\u0000-\u001f\u007f-\u009f]/;

/**
 * Validate and resolve a stored SEO image reference to a usable URL, returning
 * `null` for malformed, whitespace/control-char, or unsafe-scheme inputs so
 * callers can fall back to the next valid image candidate.
 */
export function resolveValidSeoImageUrl(
	imageRef: string | null | undefined,
	siteUrl?: string,
): string | null {
	if (!imageRef || WHITESPACE_OR_CONTROL_RE.test(imageRef)) return null;
	if (DATA_IMAGE_RE.test(imageRef)) return imageRef;
	if (ABSOLUTE_URL_RE.test(imageRef)) {
		return URL.canParse(imageRef) ? imageRef : null;
	}
	if (imageRef.startsWith("//")) {
		return imageRef.length > 2 && imageRef[2] !== "/" && URL.canParse(`https:${imageRef}`)
			? imageRef
			: null;
	}
	if (OTHER_SCHEME_RE.test(imageRef)) return null;
	return buildSeoImageUrl(imageRef, siteUrl);
}

export function buildSeoImageUrl(imageRef: string, siteUrl?: string): string {
	// Already absolute — use as-is.
	if (ABSOLUTE_URL_RE.test(imageRef)) {
		return imageRef;
	}

	// `//host/path` is protocol-relative — already qualified, not a path
	// to prefix with the site URL.
	if (imageRef.startsWith("//")) {
		return imageRef;
	}

	const mediaPath = imageRef.startsWith("/") ? imageRef : `/_emdash/api/media/file/${imageRef}`;
	if (!siteUrl) return mediaPath;
	if (ABSOLUTE_URL_RE.test(siteUrl) && URL.canParse(siteUrl)) {
		return `${new URL(siteUrl).origin}${mediaPath}`;
	}
	return `${siteUrl.replace(TRAILING_SLASH_RE, "")}${mediaPath}`;
}

/**
 * Resolve a stored SEO canonical value to a URL.
 *
 * The SEO panel accepts absolute URLs, root-relative paths, and bare
 * relative paths. Relative paths are joined with `siteUrl` (adding a
 * leading slash when missing, so we never produce
 * `https://example.composts/x`). When `siteUrl` includes a base path (for
 * example `https://example.com/blog`) and `canonical` is already qualified
 * with that base path (`/blog/posts/a`), the base path is not duplicated.
 * Without a `siteUrl` the value is returned as-is.
 */
export function resolveSeoCanonicalUrl(canonical: string, siteUrl?: string): string {
	const trimmed = canonical.trim();
	if (trimmed.startsWith("#")) return "";
	if (OTHER_SCHEME_RE.test(trimmed) && (!ABSOLUTE_URL_RE.test(trimmed) || !URL.canParse(trimmed)))
		return "";
	if (trimmed.startsWith("//") && (trimmed[2] === "/" || !URL.canParse(`https:${trimmed}`)))
		return "";
	// `//host/path` is protocol-relative — already qualified, not a path.
	if (!trimmed || !siteUrl || ABSOLUTE_URL_RE.test(trimmed) || trimmed.startsWith("//")) {
		return trimmed;
	}
	const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
	const trimmedSite = stripTrailingSlashes(stripQueryAndFragment(siteUrl));
	if (ABSOLUTE_URL_RE.test(trimmedSite) && URL.canParse(trimmedSite)) {
		const parsedSite = new URL(trimmedSite);
		const siteBase = stripTrailingSlashes(parsedSite.pathname);
		const pathname = stripQueryAndFragment(path);
		const segments = pathname.split("/");
		if (
			siteBase &&
			siteBase.split("/").every((segment, i) => samePathSegment(segment, segments[i]))
		) {
			return `${parsedSite.origin}${path}`;
		}
	}
	return `${trimmedSite}${path}`;
}

function stripTrailingSlashes(value: string): string {
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 47) {
		end--;
	}
	return end === value.length ? value : value.slice(0, end);
}
