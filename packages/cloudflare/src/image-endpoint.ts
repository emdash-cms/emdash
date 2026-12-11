/**
 * Cloudflare image endpoint -- the `image.endpoint` EmDash installs under the
 * Cloudflare adapter.
 *
 * For an EmDash media URL it reads the source bytes straight from the storage
 * adapter (the R2 binding) and resizes them with the Cloudflare `IMAGES`
 * binding -- no HTTP fetch, so it works behind Cloudflare Access and with
 * `global_fetch_strictly_public`. Every other image is delegated to the
 * adapter's stock transform endpoint unchanged (bundled assets via the `ASSETS`
 * binding, allowed-remote via fetch).
 */

// @astrojs/cloudflare's binding-mode transform endpoint; resolved in the consumer.
import { GET as adapterGET } from "@astrojs/cloudflare/image-transform-endpoint";
import type { APIRoute } from "astro";
// @ts-ignore - astro:assets is resolved by the consumer's Astro build
import { imageConfig } from "astro:assets";
import { env } from "cloudflare:workers";
import type { Storage } from "emdash";
import {
	cacheMediaResponse,
	canonicalTransformRedirect,
	canonicalTransformSearch,
	getTransformFingerprint,
	canDelegateImageHref,
	isCacheableMediaSource,
	matchInternalMediaKey,
	MUTABLE_MEDIA_CACHE_CONTROL,
	originalMediaHeaders,
	parseTransformParams,
	resolveTransformQuality,
	validatorHeaders,
	isNotModified,
	type ImageTransformFit,
	type ImageTransformFormat,
} from "emdash/media/image-endpoint";
// @ts-ignore - virtual module resolved by the consumer's Astro build
import virtualConfig from "virtual:emdash/config";

export const prerender = false;

const ORIGINAL_FALLBACK = "original";

const CLOUDFLARE_STOCK_IMAGE_SERVICES = new Set([
	"@astrojs/cloudflare/image-service-workerd",
	"@astrojs/cloudflare/image-service-binding",
]);

const FORMAT_MIME: Record<ImageTransformFormat, ImageOutputOptions["format"]> = {
	webp: "image/webp",
	avif: "image/avif",
	jpeg: "image/jpeg",
	png: "image/png",
};

/**
 * Astro's cover, contain, and inside fits map to non-enlarging binding fits.
 * fill may enlarge small sources. Unmapped fits use the binding's default.
 */
const FIT_TO_BINDING: Record<ImageTransformFit, ImageTransform["fit"] | undefined> = {
	fill: "squeeze",
	contain: "scale-down",
	cover: "crop",
	"scale-down": "scale-down",
	inside: "scale-down",
	outside: undefined,
};

/**
 * Maps Astro `position` values to the Cloudflare Images binding's gravity
 * vocabulary. Compound or unknown positions are dropped.
 */
const GRAVITY_BY_POSITION = new Map<string, ImageTransform["gravity"]>([
	["face", "face"],
	["left", "left"],
	["right", "right"],
	["top", "top"],
	["bottom", "bottom"],
	["center", "center"],
	["centre", "center"],
	["auto", "auto"],
	["entropy", "entropy"],
	["attention", "auto"],
	["north", "top"],
	["south", "bottom"],
	["east", "right"],
	["west", "left"],
]);

function toBindingGravity(position: string): ImageTransform["gravity"] | undefined {
	return GRAVITY_BY_POSITION.get(position.trim().toLowerCase());
}

/** Resolve the Images binding by the name the Cloudflare adapter configured. */
function resolveImagesBinding(): ImagesBinding | undefined {
	const configured = (globalThis as { __ASTRO_IMAGES_BINDING_NAME?: unknown })
		.__ASTRO_IMAGES_BINDING_NAME;
	const name = typeof configured === "string" && configured ? configured : "IMAGES";
	// env from cloudflare:workers has no index signature, so a cast is needed.
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- Images binding accessed from untyped env object
	return (env as Record<string, unknown>)[name] as ImagesBinding | undefined;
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

function imageErrorSummary(key: string, error: unknown) {
	const details = typeof error === "object" && error !== null ? error : {};
	return {
		key,
		code: "code" in details ? details.code : undefined,
		message: ("message" in details ? details.message : undefined) ?? String(error),
	};
}

function isNotFound(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.message.includes("not found") || error.message.includes("NOT_FOUND"))
	);
}

export const GET: APIRoute = async (ctx) => {
	const url = new URL(ctx.request.url);
	const href = url.searchParams.get("href");
	const key = matchInternalMediaKey(href);
	// App.Locals.emdash is augmented by `emdash/locals`, not loaded in this
	// package's compilation; narrow to the field we need.
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- App.Locals augmentation lives in the emdash package
	const storage = (ctx.locals as { emdash?: { storage?: Storage | null } }).emdash?.storage;

	if (!key || !storage) {
		// oxlint-disable-next-line emdash/no-request-origin -- request-local: an href on this request's own host is not delegated
		if (!canDelegateImageHref(href, url.origin)) {
			return new Response("Not Found", { status: 404 });
		}
		// Not EmDash media: bundled assets via ASSETS, allowed remote via fetch.
		return adapterGET(ctx);
	}

	// Astro adds the adapter's assetQueryParams; the public `astro:assets` type omits it.
	const config: typeof imageConfig & { assetQueryParams?: URLSearchParams } = imageConfig;
	const runtimeService =
		config.service && "runtime" in config.service ? config.service.runtime : config.service;
	const stockService =
		typeof runtimeService?.entrypoint === "string" &&
		CLOUDFLARE_STOCK_IMAGE_SERVICES.has(runtimeService.entrypoint);
	if (stockService) {
		const canonical = canonicalTransformSearch(url, config.assetQueryParams);
		if (canonical !== null) return canonicalTransformRedirect(url, canonical);
	}

	// An unread download keeps its storage read open even for a bodyless response.
	let unusedBody: ReadableStream<Uint8Array> | undefined;
	const serveOriginal = (
		source: {
			body: ReadableStream<Uint8Array>;
			contentType: string;
			size: number;
			lastModified?: Date;
		},
		suffix?: string,
	): Response => {
		if (isNotModified(ctx.request, source.size, source.lastModified, suffix)) {
			const notModified = notModifiedResponse(
				source.contentType,
				source.size,
				source.lastModified,
				suffix,
			);
			if (suffix) notModified.headers.delete("Last-Modified");
			return notModified;
		}
		const headers: Record<string, string> = {
			...originalMediaHeaders(source.contentType, source.size, source.lastModified),
			...(suffix ? validatorHeaders(source.size, source.lastModified, suffix) : {}),
		};
		// The rendition shares this Last-Modified; a date-only revalidation must
		// not keep the original once transforms work again.
		if (suffix) delete headers["Last-Modified"];
		if (ctx.request.method === "HEAD") return new Response(null, { status: 200, headers });
		unusedBody = undefined;
		return new Response(source.body, { status: 200, headers });
	};

	try {
		const source = await storage.download(key);
		unusedBody = source.body;

		// Only raster images are transformable; serve anything else unchanged.
		if (!source.contentType.startsWith("image/")) return serveOriginal(source);

		const images = resolveImagesBinding();
		const parsed = parseTransformParams(url.searchParams);

		// No binding or unparseable params: serve the original so the URL resolves.
		if (!images || !parsed.ok) return serveOriginal(source);

		const fingerprint = `cf-images-v2:${getTransformFingerprint(url.searchParams)}`;
		if (isNotModified(ctx.request, source.size, source.lastModified, fingerprint)) {
			return notModifiedResponse(source.contentType, source.size, source.lastModified, fingerprint);
		}

		const { width, height, format, quality, fit, position } = parsed.options;
		const outputMime = FORMAT_MIME[format] ?? "image/webp";
		const transform: ImageTransform = {};
		if (width) transform.width = width;
		if (height) transform.height = height;
		if (fit) {
			const bindingFit = FIT_TO_BINDING[fit];
			if (bindingFit) transform.fit = bindingFit;
		}
		if (position) {
			const gravity = toBindingGravity(position);
			if (gravity) transform.gravity = gravity;
		}
		// Lossy formats get an explicit quality: the Images binding has no
		// default of its own and encodes near-losslessly without one, producing
		// renditions several times the size of the original. PNG is exempt —
		// an explicit PNG quality switches the binding to lossy PNG8, which is
		// not a safe default for a lossless format. An explicit `q=` always wins.
		const output: ImageOutputOptions = { format: outputMime };
		const effectiveQuality = resolveTransformQuality(format, quality);
		if (effectiveQuality !== undefined) output.quality = effectiveQuality;

		let response: Response;
		try {
			const result = await images.input(source.body).transform(transform).output(output);
			unusedBody = undefined;
			response = result.response();
			if (!response.body) throw new Error("Images binding returned no body");
		} catch (error) {
			// The Images binding fails once a plan's monthly transformations run
			// out; the full-size original keeps the image visible.
			console.error(
				"[emdash] image transform failed, serving the original:",
				imageErrorSummary(key, error),
				error,
			);
			if (unusedBody && !unusedBody.locked) await unusedBody.cancel().catch(() => undefined);
			if (ctx.cache?.enabled) ctx.cache.set(false);
			const original = await storage.download(key);
			unusedBody = original.body;
			return serveOriginal(original, ORIGINAL_FALLBACK);
		}

		if (
			stockService &&
			virtualConfig?.routeCacheProvider !== "memory" &&
			isCacheableMediaSource(url.searchParams.get("href"), url)
		) {
			cacheMediaResponse(ctx.cache, key);
		}
		return new Response(response.body, {
			status: 200,
			headers: {
				"Content-Type": response.headers.get("Content-Type") ?? outputMime,
				"Cache-Control": MUTABLE_MEDIA_CACHE_CONTROL,
				"X-Content-Type-Options": "nosniff",
				...validatorHeaders(source.size, source.lastModified, fingerprint),
			},
		});
	} catch (error) {
		if (isNotFound(error)) return new Response("Not Found", { status: 404 });
		console.error("[emdash] image transform failed:", imageErrorSummary(key, error), error);
		return new Response("Internal Server Error", { status: 500 });
	} finally {
		if (unusedBody && !unusedBody.locked) await unusedBody.cancel().catch(() => undefined);
	}
};
