/**
 * Responsive image helpers shared by the public Image components.
 *
 * These build a `srcset` for locally-stored / R2-stored media by delegating to
 * Astro's configured image service (`astro:assets`). On Cloudflare that is the
 * Images binding; on Node it is sharp; if neither is available it is a no-op
 * passthrough. The calling `.astro` component passes Astro's `getImage` in so
 * this module stays free of the `astro:assets` virtual import (which only
 * resolves inside an Astro project, not in this precompiled package).
 */

// @ts-ignore - virtual module
import virtualConfig from "virtual:emdash/config";

import { getConfiguredOrigin, type SiteUrlConfig } from "../api/public-url.js";
import { matchInternalMediaKey } from "./image-endpoint.js";
import { INTERNAL_MEDIA_PREFIX } from "./normalize.js";
import type { EmbedOptions } from "./types.js";

/** Standard responsive breakpoints. Matches CDN-provider srcset generation. */
export const RESPONSIVE_BREAKPOINTS = [640, 750, 828, 960, 1080, 1280, 1600, 1920];

/** Matches absolute http(s) URLs — the only shape Astro's image services optimize. */
const ABSOLUTE_HTTP_URL = /^https?:\/\//i;

/**
 * Pick the srcset widths to generate for an image rendered at `maxWidth`.
 * Includes breakpoints up to 2x (retina) plus the rendered width itself, so the
 * browser always has an exact-fit candidate. A known `originalWidth` below 2x
 * lowers that limit, so the source is never upscaled for a high-density
 * candidate. The limit itself is a candidate up to the largest breakpoint, so
 * images narrower than the first breakpoint still get one.
 */
export function responsiveWidths(maxWidth: number, originalWidth?: number): number[] {
	const width = Math.round(maxWidth);
	if (!(width >= 1)) return [];
	const original = Math.round(originalWidth ?? 0);
	const cap = original >= 1 && original < width * 2 ? original : width * 2;
	const widths = new Set(RESPONSIVE_BREAKPOINTS.filter((w) => w <= cap));
	widths.add(width);
	if (cap <= Math.max(...RESPONSIVE_BREAKPOINTS)) widths.add(cap);
	return [...widths].toSorted((a, b) => a - b);
}

/** Build the `sizes` attribute for an image with a known display width. */
export function responsiveSizes(width: number | undefined): string {
	return width ? `(min-width: ${width}px) ${width}px, 100vw` : "100vw";
}

/** Column count `Gallery.astro` uses when a gallery block does not set one. */
export const GALLERY_DEFAULT_COLUMNS = 3;

/** The gallery block's column count: its positive integer `columns`, or the default. */
export function galleryColumns(columns: unknown): number {
	return typeof columns === "number" && Number.isInteger(columns) && columns > 0
		? columns
		: GALLERY_DEFAULT_COLUMNS;
}

/**
 * Build the `sizes` attribute for one cell of a Portable Text gallery.
 *
 * Mirrors the gallery's CSS: `columns` equal cells with a `1rem` gap, and two
 * columns at `640px` and below. Each cell is estimated against the viewport, so
 * a gallery inside a narrower content column still gets a larger slot than it
 * renders at; pass `sizes` to `Gallery` when the container width is known.
 */
export function gallerySizes(columns: number | undefined): string {
	const count = galleryColumns(columns);
	return `(max-width: 640px) ${galleryCell(2)}, ${galleryCell(count)}`;
}

function galleryCell(columns: number): string {
	return columns === 1 ? "100vw" : `calc((100vw - ${columns - 1}rem) / ${columns})`;
}

/**
 * Make a same-origin media URL absolute so Astro's image service can optimize it.
 *
 * Astro only optimizes absolute http(s) URLs; a same-origin proxy path like
 * `/_emdash/api/media/file/x.jpg` is otherwise treated as an unoptimizable
 * public asset. Resolving it against the site's public origin (and authorizing
 * that origin via `image.remotePatterns`) lets the service transform it.
 *
 * Only **same-origin** root-relative paths are resolved. Protocol-relative
 * URLs (`//evil.com/x`) and backslash tricks (`/\evil.com`) also start with `/`
 * but resolve to a different origin -- a classic SSRF vector once a
 * remotePattern authorizes the media path -- so anything that escapes the
 * origin is returned unchanged (and then skipped by `buildResponsiveImage`,
 * which only accepts absolute http(s) URLs). Already-absolute URLs (CDN/public
 * bucket) and non-path values (`data:`, `blob:`) are returned unchanged too.
 */
export function toAbsoluteMediaUrl(src: string, origin: string | undefined): string {
	if (!src || !origin || !src.startsWith("/")) return src;
	try {
		const resolved = new URL(src, origin);
		if (resolved.origin !== new URL(origin).origin) return src;
		return resolved.href;
	} catch {
		return src;
	}
}

/**
 * The origin EmDash media URLs are optimized on: the configured public URL, or
 * the request's origin when the page is rendered on demand.
 *
 * Anonymous requests get `locals.emdash` without `config`, so the build-time
 * configuration is the fallback for `siteUrl`.
 */
export function mediaOrigin(astro: {
	url: URL;
	isPrerendered: boolean;
	locals: { emdash?: { config?: SiteUrlConfig } };
}): string | undefined {
	const configured = getConfiguredOrigin(astro.locals.emdash?.config ?? virtualConfig ?? undefined);
	if (configured) {
		try {
			return new URL(configured).origin;
		} catch {
			return undefined;
		}
	}
	// oxlint-disable-next-line emdash/no-request-origin -- request-local: this request's own image endpoint reads the URL back
	return astro.isPrerendered ? undefined : astro.url.origin;
}

/**
 * The absolute URL to hand to Astro's image service for `src`, or `null` when
 * the image must render unoptimized.
 *
 * EmDash media URLs are only optimized on `origin`: the image endpoint reads
 * them from this site's storage, so another site's media URL would resolve to
 * the wrong file. Without an `origin` (a prerendered page on a site without a
 * configured public URL), the build has no server to load them from.
 */
export function optimizableMediaUrl(src: string, origin: string | undefined): string | null {
	const absolute = toAbsoluteMediaUrl(src, origin);
	if (!ABSOLUTE_HTTP_URL.test(absolute)) return null;
	let url: URL;
	try {
		url = new URL(absolute);
	} catch {
		return null;
	}
	if (!url.pathname.startsWith(INTERNAL_MEDIA_PREFIX)) return absolute;
	if (!origin || url.origin !== new URL(origin).origin) return null;
	// Keys the image endpoint won't read (e.g. an extension with spaces from the
	// original filename) are still served by the file route as a plain `<img>`.
	return matchInternalMediaKey(absolute) ? absolute : null;
}

/**
 * Minimal structural subset of Astro's `getImage`. Astro's `ImageTransform`
 * carries a `[key: string]: any` index signature, so the real `getImage` is
 * assignable to this narrower type.
 */
export type GetImage = (options: {
	src: string;
	width?: number;
	height?: number;
	widths?: number[];
	sizes?: string;
	format?: string;
	quality?: EmbedOptions["quality"];
}) => Promise<{
	src: string;
	srcSet?: { attribute?: string } | undefined;
	options?: { format?: string };
}>;

/**
 * Whether `getImage` produced a URL the media endpoints actually transform.
 * Since Astro 6.4, SVG sources stay SVG unless a format is requested, and the
 * endpoints serve that unchanged, so every width would be a separate request
 * for the same file.
 */
function isTransformed(result: Awaited<ReturnType<GetImage>>, src: string): boolean {
	return Boolean(result.src && result.src !== src && result.options?.format !== "svg");
}

/** MIME type for a transform output format, for `<source type>`. */
export function formatContentType(format: string): string {
	return `image/${format === "jpg" ? "jpeg" : format}`;
}

/** Return whether the image service produces a transformed URL for this transform. */
export async function canOptimizeImage(
	getImage: GetImage,
	opts: {
		src: string;
		width: number;
		height: number;
		format?: string;
		quality?: EmbedOptions["quality"];
	},
): Promise<boolean> {
	if (!ABSOLUTE_HTTP_URL.test(opts.src)) return false;
	try {
		return isTransformed(await getImage(opts), opts.src);
	} catch {
		return false;
	}
}

export interface ResponsiveImage {
	src: string;
	srcset?: string;
	sizes?: string;
}

/**
 * Generate a responsive `src`/`srcset`/`sizes` for a media URL via Astro's
 * configured image service.
 *
 * Astro's image services (sharp, Cloudflare `/cdn-cgi/image`, and the default
 * Cloudflare `cloudflare-binding` service) only optimize **absolute** URLs whose
 * host is authorized via `image.domains` / `image.remotePatterns`. Anything else
 * is passed through unchanged, which would yield a useless srcset (the same URL
 * at every width descriptor). We therefore only attempt optimization for
 * absolute http(s) URLs and verify the service actually rewrote the URL.
 *
 * Returns `null` so callers fall back to a plain `<img>` when:
 *  - dimensions are unknown (avoids an inferSize fetch on every render),
 *  - the URL is relative (a same-origin proxy/public asset Astro won't optimize),
 *  - the host isn't authorized (the service passed the URL through unchanged),
 *  - the output stays SVG (served unchanged at every width),
 *  - no image service is configured / `getImage` throws.
 */
export async function buildResponsiveImage(
	getImage: GetImage,
	opts: {
		src: string;
		width?: number;
		height?: number;
		originalWidth?: number;
		format?: string;
		quality?: EmbedOptions["quality"];
	},
): Promise<ResponsiveImage | null> {
	const { src, width, height, originalWidth, format, quality } = opts;
	if (!src || !width || !height) return null;
	if (!ABSOLUTE_HTTP_URL.test(src)) return null;
	try {
		const sizes = responsiveSizes(width);
		const result = await getImage({
			src,
			width,
			height,
			widths: responsiveWidths(width, originalWidth),
			sizes,
			format,
			...(quality !== undefined ? { quality } : {}),
		});
		if (!isTransformed(result, src)) return null;
		return {
			src: result.src,
			srcset: result.srcSet?.attribute || undefined,
			sizes,
		};
	} catch {
		return null;
	}
}
