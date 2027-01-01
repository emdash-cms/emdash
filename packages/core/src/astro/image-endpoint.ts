/**
 * Node image endpoint -- the `image.endpoint` EmDash installs on non-Cloudflare
 * platforms whose image service is local (sharp).
 *
 * It wraps the stock endpoint it replaced: for an EmDash media URL it loads the
 * source bytes straight from the storage adapter (no HTTP, so it works behind
 * any auth gate) and runs the configured image service's `transform`. An image
 * the stock endpoint reads from disk is delegated to it; one that has to be
 * fetched is fetched here, with a deadline and none of the request's headers.
 */

import type { APIContext, APIRoute } from "astro";
import { isRemoteAllowed } from "astro/assets/utils";
// @ts-ignore - astro:assets is resolved by the consumer's Astro build
import { getConfiguredImageService, imageConfig } from "astro:assets";
// @ts-ignore - virtual module
import virtualConfig from "virtual:emdash/config";
import { GET as replacedGET, localImagesFromDisk } from "virtual:emdash/stock-image-endpoint";

import { getConfiguredOrigin } from "../api/public-url.js";
import { DEFAULT_MAX_UPLOAD_SIZE } from "../api/schemas/media.js";
import { configuredUrls, hostFetch } from "../egress/host-fetch.js";
import {
	cacheMediaResponse,
	canonicalTransformRedirect,
	canonicalTransformSearch,
	getTransformFingerprint,
	canDelegateImageHref,
	isCacheableMediaSource,
	matchInternalMediaKey,
	MAX_TRANSFORM_DIMENSION,
	MUTABLE_MEDIA_CACHE_CONTROL,
	originalMediaHeaders,
	storedMediaProtectionHeaders,
	validatorHeaders,
	isNotModified,
} from "../media/image-endpoint.js";
import { INTERNAL_MEDIA_PREFIX } from "../media/normalize.js";
import { acquireNetworkImageSlot, acquireTransformSlot } from "../media/transform-limiter.js";
import { BodyTooLargeError, readBodyWithLimit } from "../utils/read-limited.js";

export const prerender = false;

const FORMAT_MIME: Record<string, string> = {
	webp: "image/webp",
	avif: "image/avif",
	png: "image/png",
	jpeg: "image/jpeg",
	jpg: "image/jpeg",
	gif: "image/gif",
};

const RASTER_TYPES = new Set(Object.values(FORMAT_MIME));

/** The MIME type of generated raster output; sharp reports AVIF output as `heif`. */
function rasterMime(format: string, requested: string | undefined): string | undefined {
	if (format === "heif" && requested === "avif") return "image/avif";
	return Object.hasOwn(FORMAT_MIME, format) ? FORMAT_MIME[format] : undefined;
}

const NETWORK_IMAGE_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const LOCAL_PATH_RE = /^\/[\w.@-]/;

function notFoundResponse(): Response {
	return new Response("Not Found", { status: 404 });
}

function busyResponse(): Response {
	return new Response("Service Unavailable", {
		status: 503,
		headers: { "Retry-After": "1", "Cache-Control": "no-store" },
	});
}

/**
 * Delegates to the stock endpoint, which loads and transforms in one call, so
 * the whole call holds a transform slot. `url` replaces the request's URL. It
 * labels whatever the image
 * service returns by its format, and the service returns an SVG source
 * untouched, so anything that isn't generated raster gets the stored-media
 * headers.
 */
async function stockGET(ctx: APIContext, url?: URL): Promise<Response> {
	const release = await acquireTransformSlot();
	if (!release) return busyResponse();
	const target =
		url && url.href !== ctx.request.url
			? // eslint-disable-next-line typescript/no-unsafe-type-assertion -- the context with only its request replaced
				(Object.create(ctx, { request: { value: new Request(url, ctx.request) } }) as APIContext)
			: ctx;
	let response: Response;
	try {
		response = await replacedGET(target);
	} finally {
		release();
	}
	const contentType = response.headers.get("Content-Type") ?? "";
	if (!response.ok || RASTER_TYPES.has(contentType)) return response;
	if (
		contentType === "image/heif" &&
		new URL(target.request.url).searchParams.get("f") === "avif"
	) {
		const avif = new Response(response.body, response);
		avif.headers.set("Content-Type", "image/avif");
		avif.headers.set("X-Content-Type-Options", "nosniff");
		return avif;
	}

	const guarded = new Response(response.body, response);
	for (const [name, value] of Object.entries(storedMediaProtectionHeaders(contentType))) {
		guarded.headers.set(name, value);
	}
	return guarded;
}

function exceedsMaxDimension(value: unknown): boolean {
	return typeof value === "number" && value > MAX_TRANSFORM_DIMENSION;
}

/** The `position` names sharp accepts; it throws on any other string. */
const SHARP_POSITIONS = new Set([
	"top",
	"right",
	"bottom",
	"left",
	"right top",
	"right bottom",
	"left bottom",
	"left top",
	"center",
	"centre",
	"north",
	"east",
	"south",
	"west",
	"northeast",
	"southeast",
	"southwest",
	"northwest",
	"entropy",
	"attention",
]);

type RawImageConfig = typeof imageConfig & { assetQueryParams?: URLSearchParams };
type FlatImageService = { entrypoint: string; config: Record<string, unknown> };
type FlatImageConfig = Omit<typeof imageConfig, "service"> & {
	service: FlatImageService;
	assetQueryParams?: URLSearchParams;
};
type SplitImageService = {
	build: { entrypoint: string; config: Record<string, unknown> };
	runtime: { entrypoint: string; config: Record<string, unknown> };
};

function isSplitImageService(service: RawImageConfig["service"]): service is SplitImageService {
	return Boolean(service && "runtime" in service);
}

function isFlatImageConfig(config: RawImageConfig): config is FlatImageConfig {
	return !isSplitImageService(config.service);
}

function withFlatService(raw: RawImageConfig, service: FlatImageService): FlatImageConfig {
	const { service: _service, ...rest } = raw;
	const { service: _descriptor, ...otherDescriptors } = Object.getOwnPropertyDescriptors(raw);
	return Object.defineProperties({ ...rest, service }, otherDescriptors);
}

/**
 * Astro's `astro:assets` virtual module flattens split `{ build, runtime }`
 * services before exporting `imageConfig`, though its public type still uses
 * the union from `AstroConfig["image"]`.
 */
function resolveRuntimeImageConfig(): FlatImageConfig {
	const raw: RawImageConfig = imageConfig;
	if (isFlatImageConfig(raw)) {
		if (raw.service && raw.service.config === undefined) {
			return withFlatService(raw, { entrypoint: raw.service.entrypoint, config: {} });
		}
		return raw;
	}
	const runtime = isSplitImageService(raw.service) ? raw.service.runtime : undefined;
	return withFlatService(raw, {
		entrypoint: runtime?.entrypoint ?? "",
		config: runtime?.config ?? {},
	});
}

/**
 * sharp rejects an unknown position outright, so drop it and let the crop use
 * sharp's default instead of failing the request. Other image services get the
 * value unchanged because their vocabulary may differ.
 */
function withoutUnknownSharpPosition<T extends Record<string, unknown>>(
	transform: T,
	config: FlatImageConfig,
): T {
	if (
		config.service?.entrypoint !== "astro/assets/services/sharp" ||
		typeof transform.position !== "string" ||
		SHARP_POSITIONS.has(transform.position)
	) {
		return transform;
	}
	return { ...transform, position: undefined };
}

/**
 * The URL with `w` and `h` replaced by the sizes the image service parsed from
 * it, scaled down together so neither exceeds the transform limit, or `null`
 * when a size given is not a finite positive number.
 */
function fitRequestedSize(url: URL, parsed: Record<string, unknown> | undefined): URL | null {
	const sizes: Array<[string, number]> = [];
	for (const [name, value] of [
		["w", parsed?.width],
		["h", parsed?.height],
	] as const) {
		const given = url.searchParams.has(name) || value !== undefined;
		if (!given) continue;
		if (!(typeof value === "number" && Number.isFinite(value) && value > 0)) return null;
		sizes.push([name, value]);
	}
	const largest = Math.max(0, ...sizes.map(([, value]) => value));
	const scale = largest > MAX_TRANSFORM_DIMENSION ? MAX_TRANSFORM_DIMENSION / largest : 1;
	const fitted = new URL(url);
	for (const [name, value] of sizes) {
		fitted.searchParams.set(name, String(Math.floor(value * scale)));
	}
	return fitted;
}

/** Astro's test for a local `href`, which it applies to the decoded value. */
function isLocalPath(href: string): boolean {
	let decoded = href;
	for (let i = 0; i < 10; i++) {
		let next: string;
		try {
			next = decodeURIComponent(decoded);
		} catch {
			break;
		}
		if (next === decoded) break;
		decoded = next;
	}
	return LOCAL_PATH_RE.test(href) && LOCAL_PATH_RE.test(decoded);
}

function parseHttpUrl(href: string): URL | null {
	try {
		const url = new URL(href);
		return url.protocol === "http:" || url.protocol === "https:" ? url : null;
	} catch {
		return null;
	}
}

const MEDIA_ROUTE_PATTERN = `${INTERNAL_MEDIA_PREFIX}**`;

/**
 * Whether `image.domains` or `image.remotePatterns` allow fetching `remote`. The
 * host-agnostic media-route pattern EmDash adds lets Astro build transform
 * URLs for media it reads from storage; it never authorizes a fetch, and no
 * media route is fetched on any host.
 */
function isAllowedRemote(remote: URL): boolean {
	if (!canDelegateImageHref(remote.href, remote.origin)) return false;
	const remotePatterns = (imageConfig.remotePatterns ?? []).filter(
		(pattern: { protocol?: string; hostname?: string; port?: string; pathname?: string }) =>
			!(
				pattern.pathname === MEDIA_ROUTE_PATTERN &&
				!pattern.hostname &&
				!pattern.protocol &&
				!pattern.port
			),
	);
	return isRemoteAllowed(remote.href, { domains: imageConfig.domains ?? [], remotePatterns });
}

/**
 * Fetches an image without the request's headers. Every URL fetched, the
 * first and each redirect target, must pass `isAllowed`. `signal` bounds every
 * hop and the body read; a body over `maxBytes` is abandoned.
 */
async function fetchImage(
	source: URL,
	isAllowed: (url: URL) => boolean,
	signal: AbortSignal,
	maxBytes: number,
): Promise<Uint8Array | undefined> {
	let current: URL | null = source;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		if (!current || !isAllowed(current)) return undefined;
		const response: Response = await hostFetch(current, configuredUrls(isAllowed), {
			redirect: "manual",
			signal,
		});
		if (REDIRECT_STATUSES.has(response.status)) {
			await response.body?.cancel().catch(() => undefined);
			const location: string | null = response.headers.get("Location");
			current = location ? parseHttpUrl(new URL(location, current).href) : null;
			continue;
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			return undefined;
		}
		try {
			return await readBodyWithLimit(response, maxBytes);
		} catch (error) {
			if (error instanceof BodyTooLargeError) return undefined;
			throw error;
		}
	}
	return undefined;
}

/** Fetches `source` and transforms it, holding a network image slot throughout. */
async function networkGET(
	ctx: APIContext,
	url: URL,
	source: URL,
	isAllowed: (url: URL) => boolean,
): Promise<Response> {
	const service = await getConfiguredImageService();
	if (!("transform" in service)) return new Response("Internal Server Error", { status: 500 });
	const resolvedImageConfig = resolveRuntimeImageConfig();
	const parsed = await service.parseURL(url, resolvedImageConfig, ctx.logger);
	if (!parsed?.src) return new Response("Invalid request", { status: 400 });
	const transform = withoutUnknownSharpPosition(parsed, resolvedImageConfig);

	const release = await acquireNetworkImageSlot();
	if (!release) return busyResponse();
	try {
		const input = await fetchImage(
			source,
			isAllowed,
			AbortSignal.timeout(NETWORK_IMAGE_TIMEOUT_MS),
			virtualConfig.maxUploadSize ?? DEFAULT_MAX_UPLOAD_SIZE,
		);
		if (!input) return notFoundResponse();
		const { data, format } = await service.transform(
			input,
			transform,
			resolvedImageConfig,
			ctx.logger,
		);
		const raster = rasterMime(format, transform.format);
		const contentType = raster ?? (format === "svg" ? "image/svg+xml" : "application/octet-stream");
		return new Response(new Uint8Array(data), {
			status: 200,
			headers: {
				"Content-Type": contentType,
				"Cache-Control": "public, max-age=31536000",
				...(raster
					? { "X-Content-Type-Options": "nosniff" }
					: storedMediaProtectionHeaders(contentType)),
			},
		});
	} catch (error) {
		if (error instanceof Error && error.name === "TimeoutError") {
			return new Response("Gateway Timeout", { status: 504 });
		}
		console.error("[emdash] image transform failed:", error);
		return new Response("Internal Server Error", { status: 500 });
	} finally {
		release();
	}
}

/**
 * Serves an image that isn't EmDash media. A local `href` goes to the stock
 * endpoint when it reads from disk; otherwise it is fetched from the
 * configured site origin, never from the request's, which comes from a
 * client-supplied `Host` header. A remote `href` must be an allowed remote.
 */
async function delegatedGET(ctx: APIContext, url: URL, href: string | null): Promise<Response> {
	const service = await getConfiguredImageService();
	if (!("transform" in service)) return stockGET(ctx);
	const resolvedImageConfig = resolveRuntimeImageConfig();
	const target = fitRequestedSize(
		url,
		await service.parseURL(url, resolvedImageConfig, ctx.logger),
	);
	if (!target) return new Response("Invalid request", { status: 400 });

	if (href && isLocalPath(href)) {
		if (localImagesFromDisk) return stockGET(ctx, target);
		const configured = getConfiguredOrigin(virtualConfig);
		if (!configured) return notFoundResponse();
		const source = new URL(href, configured);
		const isAllowed = (next: URL) =>
			(next.origin === source.origin && canDelegateImageHref(next.href, next.origin)) ||
			isAllowedRemote(next);
		return networkGET(ctx, target, source, isAllowed);
	}
	const source = href ? parseHttpUrl(href) : null;
	if (!source) return notFoundResponse();
	if (!isAllowedRemote(source)) return new Response("Forbidden", { status: 403 });
	return networkGET(ctx, target, source, isAllowedRemote);
}

const MISSING_SHARP_KEY = Symbol.for("emdash:image-endpoint:missing-sharp");
/** Validator suffix for originals served in place of a rendition. */
const ORIGINAL_FALLBACK_SUFFIX = "original";

function sharpMissing(): boolean {
	return (globalThis as Record<symbol, unknown>)[MISSING_SHARP_KEY] === true;
}

function isNotFound(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.message.includes("not found") || error.message.includes("NOT_FOUND"))
	);
}

function streamOriginal(
	body: ReadableStream<Uint8Array>,
	contentType: string,
	size: number,
	lastModified?: Date,
): Response {
	return new Response(body, {
		status: 200,
		headers: originalMediaHeaders(contentType, size, lastModified),
	});
}

function notModifiedResponse(
	contentType: string,
	size: number,
	lastModified?: Date,
	suffix?: string,
): Response {
	return new Response(null, {
		status: 304,
		headers: {
			"Content-Type": contentType,
			"Cache-Control": MUTABLE_MEDIA_CACHE_CONTROL,
			"X-Content-Type-Options": "nosniff",
			...validatorHeaders(size, lastModified, suffix),
		},
	});
}

export const GET: APIRoute = async (ctx) => {
	const url = new URL(ctx.request.url);
	const href = url.searchParams.get("href");
	const key = matchInternalMediaKey(href);
	const storage = ctx.locals.emdash?.storage;

	if (!key || !storage) {
		// oxlint-disable-next-line emdash/no-request-origin -- request-local: an href on this request's own host is not delegated
		if (!canDelegateImageHref(href, url.origin)) return notFoundResponse();
		// Not EmDash media: bundled assets, allowed remote, `publicUrl` media.
		return delegatedGET(ctx, url, href);
	}

	const service = await getConfiguredImageService();
	if (!("transform" in service)) return stockGET(ctx);

	const config = resolveRuntimeImageConfig();
	const isStockService = config.service?.entrypoint === "astro/assets/services/sharp";
	if (isStockService) {
		const canonical = canonicalTransformSearch(url, config.assetQueryParams);
		if (canonical !== null) return canonicalTransformRedirect(url, canonical);
	}

	// An unread download retains its storage connection even for a bodyless response.
	let unusedBody: ReadableStream<Uint8Array> | undefined;
	let release: (() => void) | null = null;
	try {
		const parsed = await service.parseURL(url, config, ctx.logger);
		const inRange =
			parsed && !exceedsMaxDimension(parsed.width) && !exceedsMaxDimension(parsed.height)
				? parsed
				: undefined;
		const transform = inRange && withoutUnknownSharpPosition(inRange, config);

		// An SVG gets its own validator: a cache holding one from before it was
		// served as an attachment must not have that copy confirmed by a 304.
		const validatorSuffix = (contentType: string): string | undefined => {
			if (!transform || !contentType.startsWith("image/")) return undefined;
			const fingerprint = getTransformFingerprint(url.searchParams);
			return contentType === "image/svg+xml" ? `${fingerprint}-svg` : fingerprint;
		};

		// A date can't tell an SVG copy cached before SVGs were served as
		// attachments from a current one, so only the ETag confirms an SVG.
		const isUnchanged = (
			contentType: string,
			size: number,
			lastModified: Date | undefined,
			suffix: string | undefined,
		): boolean =>
			(contentType !== "image/svg+xml" || ctx.request.headers.has("If-None-Match")) &&
			isNotModified(ctx.request, size, lastModified, suffix);

		// Without sharp nothing is transformed, so the original is served without a slot.
		let fallBackToOriginal = transform !== undefined && sharpMissing();

		// Revalidation needs no transform, so it is answered without a slot. A
		// request whose validator is stale gives up its download before it waits:
		// a waiting request must not hold a storage connection.
		if (
			transform &&
			!fallBackToOriginal &&
			(ctx.request.headers.has("If-None-Match") || ctx.request.headers.has("If-Modified-Since"))
		) {
			const current = await storage.download(key);
			unusedBody = current.body;
			const suffix = validatorSuffix(current.contentType);
			if (isUnchanged(current.contentType, current.size, current.lastModified, suffix)) {
				return notModifiedResponse(current.contentType, current.size, current.lastModified, suffix);
			}
			await current.body.cancel().catch(() => undefined);
			unusedBody = undefined;
		}

		if (transform && !fallBackToOriginal) {
			release = await acquireTransformSlot();
			fallBackToOriginal = !release;
		}

		const source = await storage.download(key);
		unusedBody = source.body;

		// Only raster images are transformable; serve anything else unchanged.
		if (!transform || !source.contentType.startsWith("image/")) {
			if (isUnchanged(source.contentType, source.size, source.lastModified, undefined)) {
				return notModifiedResponse(source.contentType, source.size, source.lastModified);
			}
			const response = streamOriginal(
				source.body,
				source.contentType,
				source.size,
				source.lastModified,
			);
			if (ctx.request.method === "HEAD") return new Response(null, response);
			unusedBody = undefined;
			return response;
		}

		const serveFallbackOriginal = (
			body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>,
		): Response => {
			const headers: Record<string, string> = {
				...originalMediaHeaders(source.contentType, source.size, source.lastModified),
				...validatorHeaders(source.size, source.lastModified, ORIGINAL_FALLBACK_SUFFIX),
			};
			// The rendition shares this Last-Modified; a date-only revalidation must
			// not keep the original once transforms work again.
			delete headers["Last-Modified"];
			return new Response(ctx.request.method === "HEAD" ? null : body, { status: 200, headers });
		};

		if (fallBackToOriginal) {
			if (ctx.cache?.enabled) ctx.cache.set(false);
			if (
				isUnchanged(source.contentType, source.size, source.lastModified, ORIGINAL_FALLBACK_SUFFIX)
			) {
				const notModified = notModifiedResponse(
					source.contentType,
					source.size,
					source.lastModified,
					ORIGINAL_FALLBACK_SUFFIX,
				);
				notModified.headers.delete("Last-Modified");
				return notModified;
			}
			if (ctx.request.method === "HEAD") return serveFallbackOriginal(new Uint8Array());
			unusedBody = undefined;
			return serveFallbackOriginal(source.body);
		}

		const fingerprint = validatorSuffix(source.contentType);
		if (isUnchanged(source.contentType, source.size, source.lastModified, fingerprint)) {
			return notModifiedResponse(source.contentType, source.size, source.lastModified, fingerprint);
		}

		const inputBuffer = new Uint8Array(await new Response(source.body).arrayBuffer());
		let output: { data: Uint8Array; format: string };
		try {
			output = await service.transform(inputBuffer, transform, config, ctx.logger);
		} catch (error) {
			if (!(error instanceof Error && error.name === "MissingSharp")) throw error;
			(globalThis as Record<symbol, unknown>)[MISSING_SHARP_KEY] = true;
			console.error("[emdash] sharp is not installed, serving original images:", error);
			if (ctx.cache?.enabled) ctx.cache.set(false);
			return serveFallbackOriginal(inputBuffer);
		}
		const { data, format } = output;
		const outputType = rasterMime(format, transform.format);

		// The sharp service hands an SVG source back untouched as format "svg".
		if (!outputType) {
			return new Response(new Uint8Array(data), {
				status: 200,
				headers: {
					...originalMediaHeaders(source.contentType),
					...validatorHeaders(source.size, source.lastModified, fingerprint),
				},
			});
		}

		if (
			isStockService &&
			virtualConfig?.routeCacheProvider !== "memory" &&
			isCacheableMediaSource(url.searchParams.get("href"), url)
		) {
			cacheMediaResponse(ctx.cache, key);
		}
		return new Response(new Uint8Array(data), {
			status: 200,
			headers: {
				"Content-Type": outputType,
				"Cache-Control": MUTABLE_MEDIA_CACHE_CONTROL,
				"X-Content-Type-Options": "nosniff",
				...validatorHeaders(source.size, source.lastModified, fingerprint),
			},
		});
	} catch (error) {
		if (isNotFound(error)) return new Response("Not Found", { status: 404 });
		console.error("[emdash] image transform failed:", error);
		return new Response("Internal Server Error", { status: 500 });
	} finally {
		release?.();
		if (unusedBody && !unusedBody.locked) await unusedBody.cancel().catch(() => undefined);
	}
};
