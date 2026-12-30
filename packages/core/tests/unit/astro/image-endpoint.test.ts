import type { APIContext } from "astro";
import sharpService from "astro/assets/services/sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memoryMediaRequests } from "../../utils/media-route-cache.js";

const transform = vi.fn();
const parseURL = vi.fn((url: URL, _config: unknown) =>
	url.searchParams.has("w")
		? {
				src: url.searchParams.get("href"),
				width: 150,
				height: 150,
				format: "webp",
			}
		: undefined,
);
let configuredService: typeof sharpService | undefined;
const imageConfig = vi.hoisted(() => ({
	domains: [] as string[],
	remotePatterns: [{ protocol: "https", hostname: "cdn.example.com" }],
	dangerouslyProcessSVG: true,
	assetQueryParams: undefined as URLSearchParams | undefined,
	service: { entrypoint: "astro/assets/services/sharp", config: {} } as
		| { entrypoint: string; config?: Record<string, unknown> }
		| {
				build: { entrypoint: string; config?: Record<string, unknown> };
				runtime: { entrypoint: string; config?: Record<string, unknown> };
		  },
}));
const virtualConfig = vi.hoisted(
	() => ({}) as { routeCacheProvider?: string; siteUrl?: string; maxUploadSize?: number },
);

vi.mock("virtual:emdash/config", () => ({ default: virtualConfig }));

vi.mock("astro:assets", () => ({
	getConfiguredImageService: vi.fn(() =>
		Promise.resolve(
			configuredService ?? {
				transform,
				parseURL,
			},
		),
	),
	imageConfig,
}));

const stockGET = vi.hoisted(() => vi.fn());
const stockEndpoint = vi.hoisted(() => ({ localImagesFromDisk: true }));

vi.mock("virtual:emdash/stock-image-endpoint", () => ({
	GET: stockGET,
	get localImagesFromDisk() {
		return stockEndpoint.localImagesFromDisk;
	},
}));

import { GET } from "../../../src/astro/image-endpoint.js";
import { MUTABLE_MEDIA_CACHE_CONTROL } from "../../../src/media/image-endpoint.js";
import { acquireTransformSlot } from "../../../src/media/transform-limiter.js";

function routeCache() {
	return { enabled: true, set: vi.fn() };
}

function buildContext(
	request: Request,
	storage: { download: ReturnType<typeof vi.fn> },
	cache: Pick<APIContext["cache"], "enabled" | "set"> = routeCache(),
	logger = { warn: vi.fn() },
): Parameters<typeof GET>[0] {
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub for the endpoint
	return {
		request,
		url: new URL(request.url),
		locals: { emdash: { storage } },
		cache,
		logger,
	} as unknown as Parameters<typeof GET>[0];
}

function pngDownload() {
	return vi.fn().mockImplementation(async () => ({
		body: new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
				controller.close();
			},
		}),
		contentType: "image/png",
		size: 3,
		lastModified: new Date("2026-01-15T12:00:00.000Z"),
	}));
}

async function withFullTransformQueue<T>(callback: () => Promise<T>): Promise<T> {
	const held = [await acquireTransformSlot(), await acquireTransformSlot()];
	const waiting = Array.from({ length: 64 }, () => acquireTransformSlot());
	try {
		return await callback();
	} finally {
		for (const release of held) release?.();
		for (const pending of waiting) (await pending)?.();
	}
}

describe("GET /_image over EmDash media", () => {
	beforeEach(() => {
		transform.mockReset();
		parseURL.mockClear();
		configuredService = undefined;
		imageConfig.assetQueryParams = undefined;
		imageConfig.service = { entrypoint: "astro/assets/services/sharp", config: {} };
		delete virtualConfig.routeCacheProvider;
		stockGET.mockReset();
		stockGET.mockImplementation(() => Promise.resolve(new Response("stock", { status: 200 })));
	});

	it("serves a transformed image with weak validators", async () => {
		const lastModified = new Date("2026-01-15T12:00:00.000Z");
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
				controller.close();
			},
		});
		const download = vi.fn().mockResolvedValue({
			body,
			contentType: "image/png",
			size: 3,
			lastModified,
		});
		transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
		);

		const response = await GET(buildContext(request, { download }));

		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe(MUTABLE_MEDIA_CACHE_CONTROL);
		expect(response.headers.get("Content-Type")).toBe("image/webp");
		expect(response.headers.get("ETag")).toContain(String(lastModified.getTime()));
		expect(response.headers.get("ETag")).toContain("w=150");
		expect(response.headers.get("Last-Modified")).toBe(lastModified.toUTCString());
	});

	it("returns 304 when If-None-Match matches the transform ETag", async () => {
		const lastModified = new Date("2026-01-15T12:00:00.000Z");
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
				controller.close();
			},
		});
		const download = vi.fn().mockResolvedValue({
			body,
			contentType: "image/png",
			size: 3,
			lastModified,
		});
		transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
		);
		const first = await GET(buildContext(request, { download }));
		const etag = first.headers.get("ETag")!;

		const conditional = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
			{ headers: { "If-None-Match": etag } },
		);
		const response = await GET(buildContext(conditional, { download }));

		expect(response.status).toBe(304);
		expect(response.headers.get("ETag")).toBe(etag);
		expect(transform).toHaveBeenCalledTimes(1);
	});

	it("returns 304 for the original fallback when If-None-Match matches", async () => {
		const lastModified = new Date("2026-01-15T12:00:00.000Z");
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
				controller.close();
			},
		});
		const download = vi.fn().mockResolvedValue({
			body,
			contentType: "image/png",
			size: 3,
			lastModified,
		});
		// No transform params, so the endpoint streams the original.
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png",
		);
		const first = await GET(buildContext(request, { download }));
		const etag = first.headers.get("ETag")!;

		const conditional = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png",
			{ headers: { "If-None-Match": etag } },
		);
		const response = await GET(buildContext(conditional, { download }));

		expect(response.status).toBe(304);
		expect(response.headers.get("ETag")).toBe(etag);
	});

	it("transforms and caches a nested storage key", async () => {
		transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });
		const download = pngDownload();
		const cache = routeCache();
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fsite%2F01ABC.png&w=150",
		);

		const response = await GET(buildContext(request, { download }, cache));

		expect(response.status).toBe(200);
		expect(download).toHaveBeenCalledWith("site/01ABC.png");
		expect(cache.set).toHaveBeenCalledWith({
			maxAge: 31_536_000,
			tags: ["emdash:media:site/01ABC.png"],
		});
	});

	it("stores a transformed variant in the route cache under its storage key", async () => {
		transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });
		const cache = routeCache();
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
		);

		const response = await GET(buildContext(request, { download: pngDownload() }, cache));

		expect(response.status).toBe(200);
		expect(cache.set).toHaveBeenCalledWith({
			maxAge: 31_536_000,
			tags: ["emdash:media:key.png"],
		});
	});

	it.each([1011, 1012, 1013])(
		"serves a transform for a %i-character key and caches only purgeable tags",
		async (length) => {
			const key = `${"a".repeat(length - 4)}.png`;
			transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });
			const cache = routeCache();
			const params = new URLSearchParams({
				href: `/_emdash/api/media/file/${key}`,
				w: "150",
			});
			const response = await GET(
				buildContext(
					new Request(`http://localhost/_image?${params}`),
					{ download: pngDownload() },
					cache,
				),
			);

			expect(response.status).toBe(200);
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([4, 5, 6]));
			if (length === 1011) {
				expect(cache.set).toHaveBeenCalledWith({
					maxAge: 31_536_000,
					tags: [`emdash:media:${key}`],
				});
			} else {
				expect(cache.set).not.toHaveBeenCalled();
			}
		},
	);

	it("serves the same response without touching a disabled route cache", async () => {
		transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });
		const cache = { enabled: false, set: vi.fn() };
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
		);

		const response = await GET(buildContext(request, { download: pngDownload() }, cache));

		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe(MUTABLE_MEDIA_CACHE_CONTROL);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([4, 5, 6]));
		expect(cache.set).not.toHaveBeenCalled();
	});

	it("does not cache a 304", async () => {
		transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });
		const url = "http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150";
		const first = await GET(buildContext(new Request(url), { download: pngDownload() }));
		const cache = routeCache();
		const conditional = new Request(url, {
			headers: { "If-None-Match": first.headers.get("ETag")! },
		});

		const response = await GET(buildContext(conditional, { download: pngDownload() }, cache));

		expect(response.status).toBe(304);
		expect(cache.set).not.toHaveBeenCalled();
	});

	it("redirects a non-canonical query without reading storage or caching", async () => {
		const download = pngDownload();
		const cache = routeCache();
		const request = new Request(
			"http://localhost/_image?w=150&href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&v=2",
		);

		const response = await GET(buildContext(request, { download }, cache));

		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe(
			"/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
		);
		expect(download).not.toHaveBeenCalled();
		expect(transform).not.toHaveBeenCalled();
		expect(cache.set).not.toHaveBeenCalled();
	});

	it("preserves adapter asset parameters without redirecting a canonical image URL", async () => {
		imageConfig.assetQueryParams = new URLSearchParams({ dpl: "abc" });
		transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150&dpl=abc",
		);

		const response = await GET(buildContext(request, { download: pngDownload() }));

		expect(response.status).toBe(200);
		expect(response.headers.has("Location")).toBe(false);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([4, 5, 6]));
	});

	it("leaves non-EmDash images to the endpoint it replaced without redirecting", async () => {
		const request = new Request("http://localhost/_image?w=150&href=%2F_astro%2Flogo.png&v=2");

		const response = await GET(buildContext(request, { download: pngDownload() }));

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("stock");
	});

	it("does not cache a failed transform", async () => {
		transform.mockRejectedValue(new Error("unsupported image"));
		const cache = routeCache();
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
		);

		const response = await GET(buildContext(request, { download: pngDownload() }, cache));

		expect(response.status).toBe(500);
		expect(cache.set).not.toHaveBeenCalled();
	});

	function rasterSource() {
		return vi.fn((key: string) => {
			const color = key === "red.svg" ? "red" : "blue";
			const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="${color}"/></svg>`;
			return Promise.resolve({
				body: new Response(svg).body!,
				contentType: "image/svg+xml",
				size: new TextEncoder().encode(svg).byteLength,
				lastModified: new Date("2026-01-15T12:00:00.000Z"),
			});
		});
	}

	it.each([
		{ key: "red.svg", width: 16 },
		{ key: "blue.svg", width: 8 },
	])(
		"serves distinct $key at width $width with a page-only memory cache key",
		async ({ key, width }) => {
			virtualConfig.routeCacheProvider = "memory";
			configuredService = sharpService;
			const serve = memoryMediaRequests();
			const storage = { download: rasterSource() };
			const firstRequest = new Request(
				"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fred.svg&w=8&f=png",
			);
			const first = await serve(firstRequest, (cache) =>
				GET(buildContext(firstRequest, storage, cache)),
			);
			expect(first.status).toBe(200);
			const firstBytes = new Uint8Array(await first.arrayBuffer());
			expect(new DataView(firstBytes.buffer).getUint32(16)).toBe(8);
			const request = new Request(
				`http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2F${key}&w=${width}&f=png`,
			);

			const response = await serve(request, (cache) => GET(buildContext(request, storage, cache)));

			expect(response.status).toBe(200);
			const bytes = new Uint8Array(await response.arrayBuffer());
			expect(bytes).not.toEqual(firstBytes);
			expect(new DataView(bytes.buffer).getUint32(16)).toBe(width);
			expect(response.headers.get("X-Astro-Cache")).not.toBe("HIT");
		},
	);

	describe("crop position", () => {
		const halves = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="20" height="20" fill="red"/><rect x="20" width="20" height="20" fill="blue"/></svg>`;

		async function crop(position: string): Promise<Response> {
			configuredService = sharpService;
			const download = vi.fn(() =>
				Promise.resolve({
					body: new Response(halves).body!,
					contentType: "image/svg+xml",
					size: new TextEncoder().encode(halves).byteLength,
					lastModified: new Date("2026-01-15T12:00:00.000Z"),
				}),
			);
			const request = new Request(
				`http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fhalves.svg&w=8&h=8&f=png&fit=cover&position=${position}`,
			);
			return GET(buildContext(request, { download }));
		}

		async function bytes(response: Response): Promise<Uint8Array> {
			expect(response.status).toBe(200);
			return new Uint8Array(await response.arrayBuffer());
		}

		it("crops to the position sharp knows", async () => {
			const left = await bytes(await crop("left"));
			const right = await bytes(await crop("right"));

			expect(left).not.toEqual(right);
		});

		it.each(["bogus", "top+left", "%0A"])(
			"crops from the centre when sharp does not know position=%s",
			async (position) => {
				const centre = await bytes(await crop("centre"));

				expect(await bytes(await crop(position))).toEqual(centre);
			},
		);
	});

	it("labels AVIF output from the image service as AVIF", async () => {
		configuredService = sharpService;
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fred.svg&w=8&f=avif",
		);

		const response = await GET(buildContext(request, { download: rasterSource() }));

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("image/avif");
		expect(response.headers.get("Content-Disposition")).toBeNull();
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(new TextDecoder().decode(bytes.subarray(4, 12))).toBe("ftypavif");
	});

	it("revalidates a transformed image after the first request with the memory provider", async () => {
		virtualConfig.routeCacheProvider = "memory";
		configuredService = sharpService;
		const serve = memoryMediaRequests();
		const storage = { download: rasterSource() };
		const url = "http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fred.svg&w=8&f=png";
		const request = new Request(url);
		const first = await serve(request, (cache) => GET(buildContext(request, storage, cache)));
		expect(first.status).toBe(200);
		const etag = first.headers.get("ETag")!;
		const conditional = new Request(url, { headers: { "If-None-Match": etag } });

		const response = await serve(conditional, (cache) =>
			GET(buildContext(conditional, storage, cache)),
		);

		expect(response.status).toBe(304);
		expect(response.headers.get("ETag")).toBe(etag);
		expect(response.body).toBeNull();
		expect(response.headers.get("X-Astro-Cache")).not.toBe("HIT");
	});

	it.each([
		"/_emdash/api/media/file/red.svg?buster=1",
		"/_emdash/api/media/file/red.svg?buster=2",
		"/_emdash/api/media/file/red.svg?_emdash_media=hash",
		"/_emdash/api/media/file/red.svg#preview",
		"/_emdash/api/media/file/red.svg?",
		"https://other.test/_emdash/api/media/file/red.svg",
	])("renders source alias %s without caching another variant", async (href) => {
		configuredService = sharpService;
		const search = new URLSearchParams({ href, w: "8", f: "png" });
		const request = new Request(`http://localhost/_image?${search}`);
		const cache = routeCache();

		const response = await GET(buildContext(request, { download: rasterSource() }, cache));

		expect(response.status).toBe(200);
		expect(response.headers.has("Location")).toBe(false);
		expect(new DataView(await response.arrayBuffer()).getUint32(16)).toBe(8);
		expect(cache.set).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		"preserves custom thumbnail parameters with route caching enabled=%s",
		async (enabled) => {
			imageConfig.service = { entrypoint: "./thumbnail-service.ts", config: {} };
			configuredService = {
				...sharpService,
				parseURL(url) {
					return {
						src: url.searchParams.get("href")!,
						width: url.searchParams.get("size") === "thumbnail" ? 8 : 40,
						format: "png",
					};
				},
			};
			const request = new Request(
				"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fred.svg&size=thumbnail",
			);
			const cache = { enabled, set: vi.fn() };

			const response = await GET(buildContext(request, { download: rasterSource() }, cache));

			expect(response.status).toBe(200);
			expect(response.headers.has("Location")).toBe(false);
			expect(response.headers.get("Content-Type")).toBe("image/png");
			const png = new DataView(await response.arrayBuffer());
			expect(png.getUint32(16)).toBe(8);
			expect(png.getUint32(20)).toBe(4);
			expect(cache.set).not.toHaveBeenCalled();
		},
	);

	it("recognizes split build/runtime sharp image service configs", async () => {
		imageConfig.service = {
			build: { entrypoint: "./custom-build-service.ts", config: {} },
			runtime: { entrypoint: "astro/assets/services/sharp", config: {} },
		};
		const download = vi.fn();
		const nonCanonical = new Request(
			"http://localhost/_image?w=150&href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&extra=1",
		);

		const response = await GET(buildContext(nonCanonical, { download }));

		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe(
			"/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
		);
		expect(download).not.toHaveBeenCalled();
	});

	it("skips canonical redirect and route cache for split configs with a custom runtime service", async () => {
		imageConfig.service = {
			build: { entrypoint: "astro/assets/services/sharp", config: {} },
			runtime: { entrypoint: "./custom-runtime-service.ts", config: { preset: "thumb" } },
		};
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150&size=thumbnail",
		);
		const cache = { enabled: true, set: vi.fn() };
		transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });

		const response = await GET(buildContext(request, { download: rasterSource() }, cache));

		expect(response.status).toBe(200);
		expect(response.headers.has("Location")).toBe(false);
		expect(cache.set).not.toHaveBeenCalled();
		expect(parseURL).toHaveBeenCalledWith(
			expect.any(URL),
			expect.objectContaining({
				service: { entrypoint: "./custom-runtime-service.ts", config: { preset: "thumb" } },
			}),
			expect.anything(),
		);
		expect(transform).toHaveBeenCalledWith(
			expect.any(Uint8Array),
			expect.anything(),
			expect.objectContaining({
				service: { entrypoint: "./custom-runtime-service.ts", config: { preset: "thumb" } },
			}),
			expect.anything(),
		);
	});

	it("preserves non-enumerable metadata and normalizes omitted service config on split configs", async () => {
		const extraParams = new URLSearchParams("token=abc");
		const staticMeta = { enabled: true };
		Object.defineProperty(imageConfig, "assetQueryParams", {
			value: extraParams,
			enumerable: false,
			configurable: true,
		});
		Object.defineProperty(imageConfig, "staticImageConfig", {
			value: staticMeta,
			enumerable: false,
			configurable: true,
		});
		try {
			imageConfig.service = {
				build: { entrypoint: "astro/assets/services/sharp" },
				runtime: { entrypoint: "./custom-runtime-service.ts" },
			};
			const request = new Request(
				"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
			);
			transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });

			const response = await GET(buildContext(request, { download: rasterSource() }));

			expect(response.status).toBe(200);
			const passedConfig = transform.mock.calls[0]?.[2] as {
				service: { entrypoint: string; config: Record<string, unknown> };
				assetQueryParams?: URLSearchParams;
				staticImageConfig?: { enabled: boolean };
			};
			expect(passedConfig.service).toEqual({
				entrypoint: "./custom-runtime-service.ts",
				config: {},
			});
			expect(passedConfig.assetQueryParams).toBe(extraParams);
			expect(passedConfig.staticImageConfig).toBe(staticMeta);
		} finally {
			delete (imageConfig as Record<string, unknown>).assetQueryParams;
			delete (imageConfig as Record<string, unknown>).staticImageConfig;
		}
	});

	it("serves the original when the image service cannot optimize it", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
				controller.close();
			},
		});
		const download = vi.fn().mockResolvedValue({
			body,
			contentType: "image/png",
			size: 3,
			lastModified: new Date("2026-01-15T12:00:00.000Z"),
		});
		// Astro's sharp service warns through the logger it is given and passes the
		// input through when it cannot process the format.
		transform.mockImplementationOnce(
			async (
				input: Uint8Array,
				_transform: unknown,
				_config: unknown,
				logger: { warn(message: string): void },
			) => {
				logger.warn("could not optimize");
				return { data: input, format: "png" };
			},
		);
		const logger = { warn: vi.fn() };
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
		);

		const response = await GET(buildContext(request, { download }, routeCache(), logger));

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("image/png");
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		expect(logger.warn).toHaveBeenCalledWith("could not optimize");
	});

	it("serves a source the service passes through with the stored-media headers", async () => {
		const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
		const download = vi.fn().mockResolvedValue({
			body: new Response(svg).body,
			contentType: "image/svg+xml",
			size: svg.length,
			lastModified: new Date("2026-01-15T12:00:00.000Z"),
		});
		transform.mockImplementationOnce((data: Uint8Array) =>
			Promise.resolve({ data, format: "svg" }),
		);
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.svg&w=150",
		);

		const response = await GET(buildContext(request, { download }));

		expect(response.status).toBe(200);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(svg);
		expect(response.headers.get("Content-Type")).toBe("image/svg+xml");
		expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
		expect(response.headers.get("Content-Disposition")).toBe("attachment");
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
	});
	it("does not confirm a cached SVG with the validator a raster transform has", async () => {
		const source = (contentType: string) =>
			vi.fn(async () => ({
				body: new Response(new Uint8Array([1, 2, 3])).body,
				contentType,
				size: 3,
				lastModified: new Date("2026-01-15T12:00:00.000Z"),
			}));
		transform.mockImplementation((data: Uint8Array) => Promise.resolve({ data, format: "svg" }));
		const url = "http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey&w=150";
		const raster = await GET(buildContext(new Request(url), { download: source("image/png") }));
		const etag = raster.headers.get("ETag")!;

		const revalidated = await GET(
			buildContext(new Request(url, { headers: { "If-None-Match": etag } }), {
				download: source("image/svg+xml"),
			}),
		);

		expect(revalidated.status).toBe(200);
		expect(revalidated.headers.get("Content-Disposition")).toBe("attachment");
		expect(revalidated.headers.get("ETag")).not.toBe(etag);
	});

	it("refreshes a cached original SVG revalidated by date with the current headers", async () => {
		const lastModified = new Date("2026-01-15T12:00:00.000Z");
		const download = vi.fn(async () => ({
			body: new Response("<svg/>").body,
			contentType: "image/svg+xml",
			size: 6,
			lastModified,
		}));
		const url = "http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.svg";
		const etag = (await GET(buildContext(new Request(url), { download }))).headers.get("ETag")!;

		const byDate = await GET(
			buildContext(
				new Request(url, { headers: { "If-Modified-Since": lastModified.toUTCString() } }),
				{ download },
			),
		);
		const byEtag = await GET(
			buildContext(new Request(url, { headers: { "If-None-Match": etag } }), { download }),
		);

		expect(transform).not.toHaveBeenCalled();
		expect(byDate.status).toBe(200);
		expect(await byDate.text()).toBe("<svg/>");
		expect(byDate.headers.get("Content-Disposition")).toBe("attachment");
		expect(byDate.headers.get("Content-Security-Policy")).toContain("sandbox");
		expect(byDate.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(byEtag.status).toBe(304);
	});

	it("confirms an SVG rendition by its ETag only, not by date", async () => {
		const lastModified = new Date("2026-01-15T12:00:00.000Z");
		const download = vi.fn(async () => ({
			body: new Response("<svg/>").body,
			contentType: "image/svg+xml",
			size: 6,
			lastModified,
		}));
		transform.mockImplementation((data: Uint8Array) => Promise.resolve({ data, format: "svg" }));
		const url = "http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.svg&w=150";
		const first = await GET(buildContext(new Request(url), { download }));
		const etag = first.headers.get("ETag")!;

		const byDate = await GET(
			buildContext(
				new Request(url, { headers: { "If-Modified-Since": lastModified.toUTCString() } }),
				{ download },
			),
		);
		const byEtag = await GET(
			buildContext(new Request(url, { headers: { "If-None-Match": etag } }), { download }),
		);

		expect(byDate.status).toBe(200);
		expect(byDate.headers.get("Content-Disposition")).toBe("attachment");
		expect(byEtag.status).toBe(304);
	});
});

describe("GET /_image under load", () => {
	beforeEach(() => {
		transform.mockReset();
		parseURL.mockClear();
		configuredService = undefined;
	});

	it("serves the original when a requested dimension is out of range", async () => {
		configuredService = {
			...sharpService,
			parseURL: () => ({ src: "key.png", width: 40_000, format: "webp" }),
			transform,
		};
		const request = new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=40000",
		);

		const response = await GET(buildContext(request, { download: pngDownload() }));

		expect(response.status).toBe(200);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		expect(transform).not.toHaveBeenCalled();
	});

	it("runs bounded transforms and serves originals when the queue is full", async () => {
		let running = 0;
		let peak = 0;
		const finish: Array<() => void> = [];
		transform.mockImplementation(async () => {
			running++;
			peak = Math.max(peak, running);
			await new Promise<void>((resolve) => finish.push(resolve));
			running--;
			return { data: new Uint8Array([4, 5, 6]), format: "webp" };
		});
		const send = async (width: number) =>
			GET(
				buildContext(
					new Request(
						`http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=${width}`,
					),
					{ download: pngDownload() },
				),
			);

		const responses = Array.from({ length: 120 }, (_, i) => send(i + 1));
		const drain = setInterval(() => finish.splice(0).forEach((done) => done()), 1);
		const results = await Promise.all(responses);
		clearInterval(drain);

		expect(peak).toBeGreaterThan(0);
		expect(peak).toBeLessThan(10);
		expect(results.every((response) => response.status === 200)).toBe(true);
		const originals = results.filter(
			(response) => response.headers.get("Content-Type") === "image/png",
		);
		expect(originals.length).toBeGreaterThan(0);
		expect(transform.mock.calls.length + originals.length).toBe(results.length);
		for (const response of originals) {
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		}
	});

	it("streams the original and disables route caching when the local queue is full", async () => {
		const cancelled = vi.fn();
		const download = vi.fn().mockResolvedValue({
			body: new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new Uint8Array([1, 2, 3]));
				},
				cancel: cancelled,
			}),
			contentType: "image/png",
			size: 3,
			lastModified: new Date("2026-01-15T12:00:00.000Z"),
		});
		const cache = routeCache();
		const response = await withFullTransformQueue(() =>
			GET(
				buildContext(
					new Request(
						"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
					),
					{ download },
					cache,
				),
			),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("image/png");
		expect(cache.set).toHaveBeenCalledWith(false);
		expect(transform).not.toHaveBeenCalled();
		await response.body?.cancel();
		expect(cancelled).toHaveBeenCalledOnce();
	});

	it.each(["GET", "HEAD"] as const)(
		"uses the original validator only while saturated (%s)",
		async (method) => {
			const download = pngDownload();
			transform.mockResolvedValue({ data: new Uint8Array([4, 5, 6]), format: "webp" });
			const request = () =>
				new Request(
					"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
					{ method },
				);
			let etag!: string;
			await withFullTransformQueue(async () => {
				const original = await GET(buildContext(request(), { download }));
				etag = original.headers.get("ETag")!;
				await original.body?.cancel();
				const conditional = await GET(
					buildContext(new Request(request(), { headers: { "If-None-Match": etag } }), {
						download,
					}),
				);
				expect(conditional.status).toBe(304);
				expect(conditional.headers.get("Last-Modified")).toBeNull();
			});

			const recovered = await GET(
				buildContext(new Request(request(), { headers: { "If-None-Match": etag } }), { download }),
			);
			expect(recovered.status).toBe(200);
			expect(recovered.headers.get("Content-Type")).toBe("image/webp");
			expect(transform).toHaveBeenCalledOnce();
			if (method === "GET") await recovered.body?.cancel();
		},
	);

	it("cancels an unread storage body for a saturated HEAD fallback", async () => {
		const cancelled = vi.fn();
		const download = vi.fn().mockResolvedValue({
			body: new ReadableStream<Uint8Array>({ cancel: cancelled }),
			contentType: "image/png",
			size: 0,
		});
		const response = await withFullTransformQueue(() =>
			GET(
				buildContext(
					new Request(
						"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150",
						{
							method: "HEAD",
						},
					),
					{ download },
				),
			),
		);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("");
		expect(cancelled).toHaveBeenCalledOnce();
	});

	it("preserves SVG fallback protection headers and maps missing storage to 404", async () => {
		const svgDownload = vi.fn().mockResolvedValue({
			body: new Response("<svg/>").body,
			contentType: "image/svg+xml",
			size: 6,
		});
		const svg = await withFullTransformQueue(() =>
			GET(
				buildContext(
					new Request(
						"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.svg&w=150",
					),
					{ download: svgDownload },
				),
			),
		);
		expect(svg.status).toBe(200);
		expect(svg.headers.get("Content-Security-Policy")).toContain("sandbox");
		expect(svg.headers.get("Content-Disposition")).toBe("attachment");
		expect(svg.headers.get("X-Content-Type-Options")).toBe("nosniff");

		const missing = await withFullTransformQueue(() =>
			GET(
				buildContext(
					new Request(
						"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fmissing.png&w=150",
					),
					{ download: vi.fn().mockRejectedValue(new Error("not found")) },
				),
			),
		);
		expect(missing.status).toBe(404);
	});

	it("opens a storage download only for a request that holds a transform slot", async () => {
		const finish: Array<() => void> = [];
		transform.mockImplementation(async () => {
			await new Promise<void>((resolve) => finish.push(resolve));
			return { data: new Uint8Array([4, 5, 6]), format: "webp" };
		});
		const download = vi.fn(async () => ({
			body: new Response(new Uint8Array([1, 2, 3])).body,
			contentType: "image/png",
			size: 3,
			lastModified: new Date("2026-01-15T12:00:00.000Z"),
		}));
		const responses = Array.from({ length: 20 }, async (_, i) =>
			GET(
				buildContext(
					new Request(
						`http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=${i + 1}`,
					),
					{ download },
				),
			),
		);
		await vi.waitFor(() => expect(finish.length).toBeGreaterThan(0));
		await new Promise((resolve) => setTimeout(resolve, 5));
		const openedWhileBlocked = download.mock.calls.length;

		const drain = setInterval(() => finish.splice(0).forEach((done) => done()), 1);
		await Promise.all(responses);
		clearInterval(drain);

		expect(openedWhileBlocked).toBeLessThan(10);
		expect(download).toHaveBeenCalledTimes(20);
	});

	it("answers a revalidation while every slot is taken and the queue is full", async () => {
		const finish: Array<() => void> = [];
		transform.mockImplementation(async () => {
			await new Promise<void>((resolve) => finish.push(resolve));
			return { data: new Uint8Array([4, 5, 6]), format: "webp" };
		});
		const cancelled = vi.fn();
		const download = vi.fn(async () => ({
			body: new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new Uint8Array([1, 2, 3]));
					controller.close();
				},
				cancel: cancelled,
			}),
			contentType: "image/png",
			size: 3,
			lastModified: new Date("2026-01-15T12:00:00.000Z"),
		}));
		const send = async (width: number, headers?: Record<string, string>) =>
			GET(
				buildContext(
					new Request(
						`http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=${width}`,
						{ headers },
					),
					{ download },
				),
			);
		const drain = setInterval(() => finish.splice(0).forEach((done) => done()), 1);
		const etag = (await send(1)).headers.get("ETag")!;
		clearInterval(drain);

		const busy = Array.from({ length: 120 }, async (_, i) => send(i + 2));
		try {
			await vi.waitFor(() => expect(finish.length).toBeGreaterThan(0));
			const fresh = await send(1, { "If-None-Match": etag });
			const downloadsBefore = download.mock.calls.length;
			cancelled.mockClear();
			const stale = await send(1, { "If-None-Match": 'W/"made-up"' });

			expect(fresh.status).toBe(304);
			expect(stale.status).toBe(200);
			expect(stale.headers.get("Content-Type")).toBe("image/png");
			expect(new Uint8Array(await stale.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
			expect(download.mock.calls.length).toBe(downloadsBefore + 2);
			expect(cancelled).toHaveBeenCalledOnce();
		} finally {
			const drainRest = setInterval(() => finish.splice(0).forEach((done) => done()), 1);
			try {
				await Promise.all(busy);
			} finally {
				clearInterval(drainRest);
			}
		}
	});

	it("bounds requests delegated to the replaced endpoint and turns away a full queue", async () => {
		let running = 0;
		let peak = 0;
		const finish: Array<() => void> = [];
		stockGET.mockImplementation(async () => {
			running++;
			peak = Math.max(peak, running);
			await new Promise<void>((resolve) => finish.push(resolve));
			running--;
			return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/webp" } });
		});
		const storage = { download: vi.fn() };
		const responses = Array.from({ length: 120 }, async (_, i) =>
			GET(
				buildContext(
					new Request(`http://localhost/_image?href=/_astro/logo.abc123.png&w=${i + 1}`),
					storage,
				),
			),
		);
		const drain = setInterval(() => finish.splice(0).forEach((done) => done()), 1);
		const statuses = (await Promise.all(responses)).map((response) => response.status);
		clearInterval(drain);
		stockGET.mockReset();

		expect(peak).toBeGreaterThan(0);
		expect(peak).toBeLessThan(10);
		expect(statuses.filter((status) => status === 503).length).toBeGreaterThan(0);
		expect(statuses.every((status) => status === 200 || status === 503)).toBe(true);
		expect(storage.download).not.toHaveBeenCalled();
	});
});

describe("GET /_image delegated to the replaced endpoint", () => {
	const storage = { download: vi.fn() };

	it("adds the stored-media headers to an SVG the endpoint passes through", async () => {
		stockGET.mockResolvedValueOnce(
			new Response("<svg/>", {
				status: 200,
				headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=31536000" },
			}),
		);
		const request = new Request("http://localhost/_image?href=%2F_astro%2Ficon.abc123.svg");

		const response = await GET(buildContext(request, storage));

		expect(await response.text()).toBe("<svg/>");
		expect(response.headers.get("Content-Type")).toBe("image/svg+xml");
		expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
		expect(response.headers.get("Content-Disposition")).toBe("attachment");
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000");
	});

	it("returns raster and error responses unchanged", async () => {
		const raster = new Response(new Uint8Array([1, 2, 3]), {
			status: 200,
			headers: { "Content-Type": "image/webp" },
		});
		const failure = new Response("Internal Server Error", { status: 500 });
		stockGET.mockResolvedValueOnce(raster).mockResolvedValueOnce(failure);
		const request = new Request("http://localhost/_image?href=/_astro/logo.abc123.png&w=150");

		expect(await GET(buildContext(request, storage))).toBe(raster);
		expect(await GET(buildContext(request, storage))).toBe(failure);
	});
});

describe("GET /_image outside EmDash storage", () => {
	const download = vi.fn();

	beforeEach(() => {
		stockGET.mockReset();
		stockGET.mockImplementation(() => Promise.resolve(new Response("stock", { status: 200 })));
	});

	it.each([
		"https://attacker.example/_emdash/api/media/file/key%20space.png",
		"//attacker.example/_emdash/api/media/file/key%20space.png",
		"http:attacker.example/_emdash/api/media/file/key%20space.png",
		"http:/attacker.example/_emdash/api/media/file/key%20space.png",
	])("does not load internal media from another host (%s)", async (href) => {
		const request = new Request(
			`https://site.example/_image?href=${encodeURIComponent(href)}&w=150`,
		);

		const response = await GET(buildContext(request, { download }));

		expect(response.status).toBe(404);
		expect(stockGET).not.toHaveBeenCalled();
	});

	it.each([
		"/_emdash/api/media/file/key%20space.png",
		"http://127.0.0.1:9000/_emdash/api/media/file/key%20space.png",
		"/_emdash/api/media/file/backups/archive.png",
		"/_emdash/api/media/file/transfers/imports/x/img.png",
	])("does not fetch internal media it cannot read from storage (%s)", async (href) => {
		const request = new Request(
			`http://127.0.0.1:9000/_image?href=${encodeURIComponent(href)}&w=150`,
		);

		const response = await GET(buildContext(request, { download }));

		expect(response.status).toBe(404);
		expect(stockGET).not.toHaveBeenCalled();
		expect(download).not.toHaveBeenCalled();
	});

	it.each(["/_astro/logo.png"])(
		"delegates other sources to the stock endpoint (%s)",
		async (href) => {
			const request = new Request(`http://localhost/_image?href=${encodeURIComponent(href)}&w=150`);

			const response = await GET(buildContext(request, { download }));

			expect(await response.text()).toBe("stock");
		},
	);

	it("does not load cross-host internal media when storage is unavailable", async () => {
		const request = new Request(
			`http://localhost/_image?href=${encodeURIComponent("https://attacker.example/_emdash/api/media/file/key.png")}&w=150`,
		);
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub for the endpoint
		const ctx = { request, url: new URL(request.url), locals: {} } as unknown as Parameters<
			typeof GET
		>[0];

		expect((await GET(ctx)).status).toBe(404);
	});
});

describe("GET /_image for an image fetched over the network", () => {
	const fetchMock = vi.fn();
	const imageBytes = () => new Response(new Uint8Array([9, 8, 7]), { status: 200 });
	const send = async (href: string, headers?: HeadersInit, query = "&w=150") =>
		GET(
			buildContext(
				new Request(`http://localhost/_image?href=${encodeURIComponent(href)}${query}`, {
					headers,
				}),
				{ download: vi.fn() },
			),
		);

	beforeEach(() => {
		transform.mockReset();
		transform.mockImplementation(() =>
			Promise.resolve({ data: new Uint8Array([1]), format: "webp" }),
		);
		configuredService = undefined;
		stockGET.mockReset();
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		stockEndpoint.localImagesFromDisk = true;
		delete virtualConfig.siteUrl;
		delete virtualConfig.maxUploadSize;
		configuredService = undefined;
	});

	it("fetches an allowed remote image itself, without the request's headers", async () => {
		fetchMock.mockResolvedValue(imageBytes());

		const response = await send("https://cdn.example.com/photo.png", { Cookie: "session=1" });

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("image/webp");
		expect(stockGET).not.toHaveBeenCalled();
		const [target, init] = fetchMock.mock.calls[0]!;
		expect(String(target)).toBe("https://cdn.example.com/photo.png");
		expect(init.headers).toBeUndefined();
		expect(init.redirect).toBe("manual");
		expect(init.signal).toBeInstanceOf(AbortSignal);
	});

	it("labels AVIF output for a fetched image as AVIF", async () => {
		configuredService = sharpService;
		fetchMock.mockResolvedValue(
			new Response(
				'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>',
			),
		);

		const response = await send("https://cdn.example.com/icon.svg", undefined, "&w=8&f=avif");

		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("image/avif");
		expect(response.headers.get("Content-Disposition")).toBeNull();
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(new TextDecoder().decode(bytes.subarray(4, 12))).toBe("ftypavif");
	});

	it.each(["bogus", "top+left"])(
		"crops a fetched image from the centre when sharp does not know position=%s",
		async (position) => {
			configuredService = sharpService;
			const halves = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="20" height="20" fill="red"/><rect x="20" width="20" height="20" fill="blue"/></svg>`;
			fetchMock.mockImplementation(() => Promise.resolve(new Response(halves)));
			const crop = async (value: string) => {
				const response = await send(
					"https://cdn.example.com/halves.svg",
					undefined,
					`&w=8&h=8&f=png&fit=cover&position=${value}`,
				);
				expect(response.status).toBe(200);
				return new Uint8Array(await response.arrayBuffer());
			};

			expect(await crop(position)).toEqual(await crop("centre"));
		},
	);

	it.each([
		{ maxUploadSize: 8 * 1024, status: 404 },
		{ maxUploadSize: 32 * 1024, status: 200 },
	])(
		"applies a configured upload size limit of $maxUploadSize bytes to a remote image",
		async ({ maxUploadSize, status }) => {
			virtualConfig.maxUploadSize = maxUploadSize;
			fetchMock.mockResolvedValue(new Response(new Uint8Array(16 * 1024)));

			const response = await send("https://cdn.example.com/photo.png");

			expect(response.status).toBe(status);
		},
	);

	it("stops reading a remote image larger than the upload size limit", async () => {
		const chunk = new Uint8Array(1024 * 1024);
		let sent = 0;
		let cancelled = false;
		fetchMock.mockResolvedValue(
			new Response(
				new ReadableStream<Uint8Array>({
					pull(controller) {
						if (sent === 60) return controller.close();
						sent++;
						controller.enqueue(chunk);
					},
					cancel() {
						cancelled = true;
					},
				}),
			),
		);

		const response = await send("https://cdn.example.com/huge.png");

		expect(response.status).toBe(404);
		expect(transform).not.toHaveBeenCalled();
		expect(cancelled).toBe(true);
		expect(sent).toBeLessThan(60);
	});

	it("does not follow a redirect to the media route on another host", async () => {
		imageConfig.remotePatterns.push({ pathname: "/_emdash/api/media/file/**" } as never);
		fetchMock.mockResolvedValueOnce(
			new Response(null, {
				status: 302,
				headers: { Location: "https://elsewhere.example/_emdash/api/media/file/private.png" },
			}),
		);
		try {
			const response = await send("https://cdn.example.com/photo.png");

			expect(response.status).toBe(404);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		} finally {
			imageConfig.remotePatterns.pop();
		}
	});

	it("does not follow a redirect to the media route on the site's own origin", async () => {
		stockEndpoint.localImagesFromDisk = false;
		virtualConfig.siteUrl = "https://www.example.com";
		fetchMock.mockResolvedValueOnce(
			new Response(null, {
				status: 302,
				headers: { Location: "https://www.example.com/_emdash/api/media/file/private.png" },
			}),
		);

		const response = await send("/_astro/logo.abc123.png");

		expect(response.status).toBe(404);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("refuses a remote image that is not allowed", async () => {
		const response = await send("https://elsewhere.example/photo.png");

		expect(response.status).toBe(403);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("does not follow a redirect to a host that is not allowed", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/x.png" } }),
		);

		const response = await send("https://cdn.example.com/photo.png");

		expect(response.status).toBe(404);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("does not fetch a local image from the request's origin", async () => {
		stockEndpoint.localImagesFromDisk = false;

		const response = await send("/_astro/logo.abc123.png", { Host: "169.254.169.254" });

		expect(response.status).toBe(404);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(stockGET).not.toHaveBeenCalled();
	});

	it("fetches a local image from the configured site origin", async () => {
		stockEndpoint.localImagesFromDisk = false;
		virtualConfig.siteUrl = "https://www.example.com";
		fetchMock.mockResolvedValue(imageBytes());

		const response = await send("/_astro/logo.abc123.png", { Cookie: "session=1" });

		expect(response.status).toBe(200);
		expect(String(fetchMock.mock.calls[0]![0])).toBe(
			"https://www.example.com/_astro/logo.abc123.png",
		);
		expect(fetchMock.mock.calls[0]![1].headers).toBeUndefined();
		expect(stockGET).not.toHaveBeenCalled();
	});

	it("gives up on an image origin that does not answer in time", async () => {
		const deadline = new AbortController();
		vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
		fetchMock.mockImplementation(
			(_url: URL, init: RequestInit) =>
				new Promise((_resolve, reject) => {
					init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
				}),
		);

		const pending = send("https://cdn.example.com/slow.png");
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		deadline.abort(new DOMException("The operation timed out.", "TimeoutError"));

		expect((await pending).status).toBe(504);
	});

	it("keeps a stalled image origin from holding up stored media", async () => {
		const stalled: Array<() => void> = [];
		fetchMock.mockImplementation(
			() => new Promise((resolve) => stalled.push(() => resolve(imageBytes()))),
		);
		const remote = Array.from({ length: 70 }, (_, i) =>
			send(`https://cdn.example.com/slow-${i}.png`),
		);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

		const media = await GET(
			buildContext(
				new Request("http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.png&w=150"),
				{ download: pngDownload() },
			),
		);

		expect(media.status).toBe(200);
		const drain = setInterval(() => stalled.splice(0).forEach((done) => done()), 1);
		const statuses = (await Promise.all(remote)).map((response) => response.status);
		clearInterval(drain);
		expect(statuses.filter((status) => status === 503).length).toBeGreaterThan(0);
	});

	it("relabels AVIF the stock endpoint reports as HEIF", async () => {
		stockGET.mockResolvedValue(
			new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/heif" } }),
		);

		const response = await send("/_astro/logo.abc123.png", undefined, "&w=150&f=avif");

		expect(response.headers.get("Content-Type")).toBe("image/avif");
		expect(response.headers.get("Content-Disposition")).toBeNull();
	});

	it.each(["9000px", "9000.5", " 9000"])(
		"scales a size the service reads as oversized (%s) before delegating it",
		async (width) => {
			configuredService = sharpService;
			stockGET.mockResolvedValue(
				new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/webp" } }),
			);

			await send("/_astro/logo.abc123.png", undefined, `&w=${encodeURIComponent(width)}`);

			const delegated = new URL((stockGET.mock.calls[0]![0] as APIContext).request.url);
			expect(delegated.searchParams.get("w")).toBe("4000");
		},
	);

	it.each([Number.POSITIVE_INFINITY, Number.NaN, 0])(
		"refuses a size the service parses as %s",
		async (width) => {
			configuredService = {
				...sharpService,
				parseURL: (url: URL) => ({ src: url.searchParams.get("href")!, width, height: 9000 }),
			} as typeof sharpService;

			const response = await send("/_astro/logo.abc123.png", undefined, "&w=1&h=9000");

			expect(response.status).toBe(400);
			expect(stockGET).not.toHaveBeenCalled();
		},
	);

	it("refuses a size the service cannot read instead of ignoring it", async () => {
		configuredService = sharpService;
		const response = await send("/_astro/logo.abc123.png", undefined, "&w=abc&h=9000");

		expect(response.status).toBe(400);
		expect(stockGET).not.toHaveBeenCalled();
	});

	it("scales an oversized request down before delegating it", async () => {
		configuredService = sharpService;
		stockGET.mockResolvedValue(
			new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/webp" } }),
		);

		await send("/_astro/logo.abc123.png", undefined, "&w=8000&h=6000");

		const delegated = new URL((stockGET.mock.calls[0]![0] as APIContext).request.url);
		expect(delegated.searchParams.get("w")).toBe("4000");
		expect(delegated.searchParams.get("h")).toBe("3000");
	});
});

describe("GET /_image when the image service cannot transform", () => {
	const download = vi.fn().mockImplementation(async () => ({
		body: new Response(new Uint8Array([1, 2, 3])).body,
		contentType: "image/jpeg",
		size: 3,
		lastModified: new Date("2026-01-15T12:00:00.000Z"),
	}));
	const request = (headers?: HeadersInit) =>
		new Request(
			"http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.jpg&w=150&f=webp",
			{
				headers,
			},
		);
	const missingSharp = () =>
		Object.assign(new Error("Could not find Sharp"), { name: "MissingSharp" });

	afterEach(() => {
		delete (globalThis as Record<symbol, unknown>)[
			Symbol.for("emdash:image-endpoint:missing-sharp")
		];
		transform.mockReset();
		vi.restoreAllMocks();
	});

	it("serves the stored original when sharp is not installed", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		transform.mockRejectedValueOnce(missingSharp());
		const cache = routeCache();

		const response = await GET(buildContext(request(), { download }, cache));

		expect(response.status).toBe(200);
		expect(cache.set.mock.calls).toEqual([[false]]);
		expect(response.headers.get("Last-Modified")).toBeNull();
		expect(response.headers.get("Content-Type")).toBe("image/jpeg");
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
	});

	it("revalidates the served original without retrying the transform", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		transform.mockRejectedValue(missingSharp());

		const first = await GET(buildContext(request(), { download }));
		const etag = first.headers.get("ETag");
		expect(etag).toBeTruthy();

		const cache = routeCache();
		const second = await GET(
			buildContext(request({ "If-None-Match": etag! }), { download }, cache),
		);
		const third = await GET(buildContext(request(), { download }));

		expect(second.status).toBe(304);
		expect(second.headers.get("Last-Modified")).toBeNull();
		expect(cache.set.mock.calls).toEqual([[false]]);
		expect(third.status).toBe(200);
		expect(new Uint8Array(await third.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		expect(transform).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledTimes(1);
	});

	it("leaves a disabled route cache untouched when serving the original", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		transform.mockRejectedValueOnce(missingSharp());
		const cache = { enabled: false, set: vi.fn() };

		const response = await GET(buildContext(request(), { download }, cache));
		const repeat = await GET(buildContext(request(), { download }, cache));

		expect(response.status).toBe(200);
		expect(repeat.status).toBe(200);
		expect(transform).toHaveBeenCalledTimes(1);
		expect(cache.set).not.toHaveBeenCalled();
	});

	it("serves the original without waiting for a transform slot once sharp is missing", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		transform.mockRejectedValueOnce(missingSharp());
		await GET(buildContext(request(), { download }));

		const held = [await acquireTransformSlot(), await acquireTransformSlot()];
		const waiting = Array.from({ length: 64 }, () => acquireTransformSlot());
		try {
			const response = await GET(buildContext(request(), { download }));

			expect(response.status).toBe(200);
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
			expect(transform).toHaveBeenCalledTimes(1);
		} finally {
			for (const release of held) release?.();
			for (const pending of waiting) (await pending)?.();
		}
	});

	it("confirms an SVG served in place of a rendition by its ETag only", async () => {
		(globalThis as Record<symbol, unknown>)[Symbol.for("emdash:image-endpoint:missing-sharp")] =
			true;
		const lastModified = new Date("2026-01-15T12:00:00.000Z");
		const svgDownload = vi.fn(async () => ({
			body: new Response("<svg/>").body,
			contentType: "image/svg+xml",
			size: 6,
			lastModified,
		}));
		const svgRequest = (headers?: HeadersInit) =>
			new Request("http://localhost/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fkey.svg&w=150", {
				headers,
			});
		const etag = (await GET(buildContext(svgRequest(), { download: svgDownload }))).headers.get(
			"ETag",
		)!;

		const byDate = await GET(
			buildContext(svgRequest({ "If-Modified-Since": lastModified.toUTCString() }), {
				download: svgDownload,
			}),
		);
		const byEtag = await GET(
			buildContext(svgRequest({ "If-None-Match": etag }), { download: svgDownload }),
		);

		expect(byDate.status).toBe(200);
		expect(byDate.headers.get("Content-Disposition")).toBe("attachment");
		expect(byEtag.status).toBe(304);
	});

	it("fails when the image itself cannot be transformed", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		transform.mockRejectedValueOnce(new Error("Input buffer contains unsupported image format"));

		const response = await GET(buildContext(request(), { download }));

		expect(response.status).toBe(500);
	});
});
