import type { APIContext } from "astro";
import { afterEach, describe, expect, it, vi } from "vitest";

const { fakeEnv, adapterGET, imageConfig, virtualConfig } = vi.hoisted(() => ({
	virtualConfig: {} as { routeCacheProvider?: string },
	fakeEnv: {} as Record<string, unknown>,
	adapterGET: vi.fn(async () => new Response("adapter", { status: 418 })),
	imageConfig: {
		service: { entrypoint: "@astrojs/cloudflare/image-service-workerd" },
	} as {
		service:
			| { entrypoint: string }
			| { build: { entrypoint: string }; runtime: { entrypoint: string } };
		assetQueryParams?: URLSearchParams;
	},
}));

vi.mock("virtual:emdash/config", () => ({ default: virtualConfig }));
vi.mock("cloudflare:workers", () => ({ env: fakeEnv }));
vi.mock("astro:assets", () => ({ imageConfig }));
vi.mock("@astrojs/cloudflare/image-transform-endpoint", () => ({ GET: adapterGET }));
vi.mock(
	"emdash/media/image-endpoint",
	async () => import("../../../core/src/media/image-endpoint.js"),
);

import { GET } from "../../src/image-endpoint.js";

const sourceBytes = new TextEncoder().encode("source");
const transformedBytes = new TextEncoder().encode("transformed");

function context(query: string, contentType = "image/jpeg") {
	const sourceStream = () =>
		new ReadableStream({
			start(controller) {
				controller.enqueue(sourceBytes);
				controller.close();
			},
		});
	const input = {
		body: sourceStream(),
		contentType,
		size: sourceBytes.length,
		downloads: 0,
	};
	const storage = {
		download: vi.fn(async () => {
			if (input.downloads++ > 0) input.body = sourceStream();
			return input;
		}),
	};
	return {
		input,
		storage,
		ctx: {
			request: new Request(
				`https://example.test/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fphoto.jpg${query ? `&${query}` : ""}`,
			),
			locals: { emdash: { storage } },
			cache: { enabled: true, set: vi.fn() },
		},
	};
}

function installImages() {
	const transform = vi.fn();
	const output = vi.fn(async (options: ImageOutputOptions) => ({
		response: () =>
			new Response(transformedBytes, {
				headers: { "Content-Type": options.format },
			}),
	}));
	const images = {
		input: vi.fn(() => ({
			transform: (params: ImageTransform) => {
				transform(params);
				return { output };
			},
		})),
	};
	fakeEnv.IMAGES = images;
	return { images, transform, output };
}

afterEach(() => {
	for (const key of Object.keys(fakeEnv)) delete fakeEnv[key];
	delete imageConfig.assetQueryParams;
	imageConfig.service = { entrypoint: "@astrojs/cloudflare/image-service-workerd" };
	delete virtualConfig.routeCacheProvider;
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe("Cloudflare image endpoint", () => {
	it.each(["jpg", "jpeg"])(
		"transforms JPEG requests with f=%s instead of serving the original",
		async (format) => {
			const { transform, output } = installImages();
			const { ctx } = context(`w=1200&h=630&q=80&f=${format}&fit=cover&position=center`);

			const response = await GET(ctx as never);

			expect(response.status).toBe(200);
			expect(response.headers.get("Content-Type")).toBe("image/jpeg");
			expect(await response.text()).toBe("transformed");
			expect(transform).toHaveBeenCalledWith({
				width: 1200,
				height: 630,
				fit: "crop",
				gravity: "center",
			});
			expect(output).toHaveBeenCalledWith({ format: "image/jpeg", quality: 80 });
		},
	);

	it.each([
		["low", 25],
		["mid", 50],
		["high", 80],
		["max", 100],
		["70.6", 71],
		["80.5", 81],
		["0", 1],
		["101", 100],
		["150", 100],
	])("passes parsed quality %s to Images", async (q, quality) => {
		const { images, transform, output } = installImages();
		const { ctx } = context(`w=120&q=${q}`);

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(images.input).toHaveBeenCalledOnce();
		expect(transform).toHaveBeenCalledWith({ width: 120 });
		expect(output).toHaveBeenCalledWith({ format: "image/webp", quality });
		expect(await response.text()).toBe("transformed");
	});

	it.each([
		"/_emdash/api/media/file/photo.jpg?buster=1",
		"/_emdash/api/media/file/photo.jpg?buster=2",
		"/_emdash/api/media/file/photo.jpg?_emdash_media=hash",
		"/_emdash/api/media/file/photo.jpg#preview",
		"/_emdash/api/media/file/photo.jpg?",
		"/_emdash/api/media/file/photo.jpg#",
		"https://other.test/_emdash/api/media/file/photo.jpg",
		"https://user@example.test/_emdash/api/media/file/photo.jpg",
		"//example.test/_emdash/api/media/file/photo.jpg",
	])("serves source URL %s without storing another cache entry", async (href) => {
		installImages();
		const { ctx } = context("w=120");
		const url = new URL(ctx.request.url);
		url.searchParams.set("href", href);
		ctx.request = new Request(url);

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("transformed");
		expect(ctx.cache.set).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		"preserves custom-service parameters with cache enabled=%s",
		async (enabled) => {
			installImages();
			imageConfig.service = { entrypoint: "./custom-image-service.ts" };
			const { ctx } = context("w=120&size=thumbnail");
			ctx.cache.enabled = enabled;

			const response = await GET(ctx as never);

			expect(response.status).toBe(200);
			expect(response.headers.has("Location")).toBe(false);
			expect(await response.text()).toBe("transformed");
			expect(ctx.cache.set).not.toHaveBeenCalled();
		},
	);

	it("serves a variant without caching when the provider is memory", async () => {
		installImages();
		virtualConfig.routeCacheProvider = "memory";
		const { ctx } = context("w=120");

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("transformed");
		expect(ctx.cache.set).not.toHaveBeenCalled();
	});

	it("caches a plain same-origin absolute source URL", async () => {
		installImages();
		const { ctx } = context("w=120");
		const url = new URL(ctx.request.url);
		url.searchParams.set("href", "https://example.test/_emdash/api/media/file/photo.jpg");
		ctx.request = new Request(url);

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("transformed");
		expect(ctx.cache.set).toHaveBeenCalledOnce();
	});

	it("transforms and caches a nested storage key", async () => {
		installImages();
		const { ctx, storage } = context("w=120");
		const url = new URL(ctx.request.url);
		url.searchParams.set("href", "/_emdash/api/media/file/site/01ABC.jpg");
		ctx.request = new Request(url);

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(storage.download).toHaveBeenCalledWith("site/01ABC.jpg");
		expect(ctx.cache.set).toHaveBeenCalledWith({
			maxAge: 31_536_000,
			tags: ["emdash:media:site/01ABC.jpg"],
		});
	});

	it("stores a transformed variant in the route cache under its storage key", async () => {
		installImages();
		const { ctx } = context("w=120");

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(ctx.cache.set).toHaveBeenCalledWith({
			maxAge: 31_536_000,
			tags: ["emdash:media:photo.jpg"],
		});
	});

	it("does not cache the original fallback for malformed params", async () => {
		installImages();
		const { ctx } = context("w=120&q=unknown");

		await GET(ctx as never);

		expect(ctx.cache.set).not.toHaveBeenCalled();
	});

	it("redirects a non-canonical query without reading storage or caching", async () => {
		const { images } = installImages();
		const { ctx, storage } = context("x=1&w=120");

		const response = await GET(ctx as never);

		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe(
			"/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fphoto.jpg&w=120",
		);
		expect(storage.download).not.toHaveBeenCalled();
		expect(images.input).not.toHaveBeenCalled();
		expect(ctx.cache.set).not.toHaveBeenCalled();
	});

	it("serves a URL that ends in the adapter's asset query params without redirecting", async () => {
		installImages();
		imageConfig.assetQueryParams = new URLSearchParams({ dpl: "abc" });
		const { ctx } = context("w=120&dpl=abc");

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(ctx.cache.set).toHaveBeenCalledWith(
			expect.objectContaining({ tags: ["emdash:media:photo.jpg"] }),
		);
	});

	it("hands a non-EmDash image to the adapter without redirecting", async () => {
		installImages();
		const { ctx, storage } = context("");
		ctx.request = new Request("https://example.test/_image?x=1&w=120&href=%2F_astro%2Flogo.png");

		const response = await GET(ctx as never);

		expect(response.status).toBe(418);
		expect(adapterGET).toHaveBeenCalledOnce();
		expect(storage.download).not.toHaveBeenCalled();
		expect(ctx.cache.set).not.toHaveBeenCalled();
	});

	it("serves the original uncached when the transform fails", async () => {
		const { output } = installImages();
		output.mockRejectedValueOnce(new Error("Images unavailable"));
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { ctx } = context("w=120");

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("source");
		expect(ctx.cache.set.mock.calls).toEqual([[false]]);
	});

	describe.each(["transform", "storage"])("%s error diagnostics", (stage) => {
		it.each([
			...([9422, 9432, 9413] as const).map((code) => ({
				label: `non-enumerable Images error ${code}`,
				error: Object.defineProperty(new Error(`Images error ${code}`), "code", { value: code }),
				code,
				message: `Images error ${code}`,
			})),
			{
				label: "plain Error",
				error: new Error("unavailable"),
				code: undefined,
				message: "unavailable",
			},
			{ label: "string", error: "unavailable", code: undefined, message: "unavailable" },
			{ label: "null", error: null, code: undefined, message: "null" },
			{ label: "undefined", error: undefined, code: undefined, message: "undefined" },
		])("logs serializable details for $label", async ({ error, code, message }) => {
			const { output } = installImages();
			const { ctx, storage } = context("w=120");
			const log = vi.spyOn(console, "error").mockImplementation(() => {});
			if (stage === "transform") output.mockRejectedValueOnce(error);
			else storage.download.mockRejectedValueOnce(error);

			const response = await GET(ctx as never);

			expect(response.status).toBe(stage === "transform" ? 200 : 500);
			expect(await response.text()).toBe(
				stage === "transform" ? "source" : "Internal Server Error",
			);
			expect(log).toHaveBeenCalledExactlyOnceWith(
				stage === "transform"
					? "[emdash] image transform failed, serving the original:"
					: "[emdash] image transform failed:",
				{ key: "photo.jpg", code, message },
				error,
			);
			expect(JSON.parse(JSON.stringify(log.mock.calls[0]![1]))).toEqual({
				key: "photo.jpg",
				...(code === undefined ? {} : { code }),
				message,
			});
		});
	});

	it("does not log missing storage objects as transform failures", async () => {
		const { ctx, storage } = context("w=120");
		storage.download.mockRejectedValueOnce(new Error("NOT_FOUND"));
		const log = vi.spyOn(console, "error").mockImplementation(() => {});

		const response = await GET(ctx as never);

		expect(response.status).toBe(404);
		expect(log).not.toHaveBeenCalled();
	});

	it("leaves a disabled route cache untouched when the transform fails", async () => {
		const { output } = installImages();
		output.mockRejectedValueOnce(new Error("Images unavailable"));
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { ctx } = context("w=120");
		ctx.cache.enabled = false;

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("source");
		expect(ctx.cache.set).not.toHaveBeenCalled();
	});

	it("does not cache a failed transform when the original can't be read again", async () => {
		const { output } = installImages();
		output.mockRejectedValueOnce(new Error("Images unavailable"));
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { ctx, storage } = context("w=120");
		const download = storage.download.getMockImplementation()!;
		storage.download
			.mockImplementationOnce(download)
			.mockRejectedValueOnce(new Error("R2 unavailable"));

		const response = await GET(ctx as never);

		expect(response.status).toBe(500);
		expect(ctx.cache.set.mock.calls).toEqual([[false]]);
	});

	it("uses the Images default quality for an omitted q", async () => {
		const { output } = installImages();
		const { ctx } = context("w=120");

		await GET(ctx as never);

		expect(output).toHaveBeenCalledWith({ format: "image/webp", quality: 85 });
	});

	it.each(["w=120&q=unknown", "", "w=120&f=gif"])(
		"preserves the original fallback for malformed query %s",
		async (query) => {
			const { images } = installImages();
			const { ctx } = context(query);

			const response = await GET(ctx as never);

			expect(response.status).toBe(200);
			expect(await response.text()).toBe("source");
			expect(images.input).not.toHaveBeenCalled();
		},
	);

	it("streams the original when Images is unavailable", async () => {
		const { ctx } = context("w=120&q=70");

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("source");
		expect(adapterGET).not.toHaveBeenCalled();
	});

	it.each(["w=120&q=70", "w=120&q=unknown"])(
		"passes non-image media through unchanged for %s",
		async (query) => {
			installImages();
			const { ctx } = context(query, "application/pdf");

			const response = await GET(ctx as never);

			expect(response.status).toBe(200);
			expect(await response.text()).toBe("source");
		},
	);
});

interface TrackedBody {
	stream: ReadableStream<Uint8Array>;
	cancelled: () => boolean;
}

function trackedBody(): TrackedBody {
	let cancelled = false;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			controller.enqueue(new Uint8Array([1, 2, 3]));
			controller.close();
		},
		cancel() {
			cancelled = true;
		},
	});
	return { stream, cancelled: () => cancelled };
}

const fakeImages = {
	input: (stream: ReadableStream<Uint8Array>) => ({
		transform: () => ({
			output: async () => ({ response: () => new Response(stream) }),
		}),
	}),
};

const failingImages = {
	input: () => ({
		transform: () => ({
			output: async () => {
				throw new Error("unsupported image");
			},
		}),
	}),
};

async function request(options: {
	contentType: string;
	query: string;
	method?: string;
	headers?: Record<string, string>;
}): Promise<{
	response: Response;
	body: TrackedBody;
	downloads: TrackedBody[];
	cacheSet: ReturnType<typeof vi.fn>;
}> {
	const downloads: TrackedBody[] = [];
	const storage = {
		download: async () => {
			const tracked = trackedBody();
			downloads.push(tracked);
			return {
				body: tracked.stream,
				contentType: options.contentType,
				size: 3,
				lastModified: new Date("2026-01-01T00:00:00Z"),
			};
		},
	};
	const url = `https://site.test/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fa.bin&${options.query}`;
	const cacheSet = vi.fn();
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the endpoint reads only request, locals and cache
	const ctx = {
		request: new Request(url, { method: options.method ?? "GET", headers: options.headers }),
		locals: { emdash: { storage } },
		cache: { enabled: true, set: cacheSet },
	} as unknown as APIContext;
	const response = await GET(ctx);
	return { response, body: downloads[0]!, downloads, cacheSet };
}

describe("cloudflare image endpoint storage body", () => {
	afterEach(() => {
		delete fakeEnv.IMAGES;
		vi.restoreAllMocks();
	});

	it.each([
		["a non-image", "application/pdf", "w=100", false],
		["an image without an Images binding", "image/png", "w=100", false],
		["an image with invalid transform params", "image/png", "w=abc", true],
		["a transformed image", "image/png", "w=100&f=webp", true],
	])(
		"cancels the download for a conditional GET of %s",
		async (_label, contentType, query, binding) => {
			if (binding) fakeEnv.IMAGES = fakeImages;
			const { response, body } = await request({
				contentType,
				query,
				headers: { "If-None-Match": "*" },
			});
			expect(response.status).toBe(304);
			expect(body.cancelled()).toBe(true);
		},
	);

	it.each([
		["a non-image", "application/pdf", "w=100"],
		["an image without an Images binding", "image/png", "w=100"],
	])(
		"cancels the download and sends no body for a HEAD of %s",
		async (_label, contentType, query) => {
			const { response, body } = await request({ contentType, query, method: "HEAD" });
			expect(response.status).toBe(200);
			expect(response.body).toBeNull();
			expect(response.headers.get("Content-Type")).toBe(contentType);
			expect(body.cancelled()).toBe(true);
		},
	);

	it("streams the original body for a GET of a non-image", async () => {
		const { response, body } = await request({ contentType: "application/pdf", query: "w=100" });
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		expect(body.cancelled()).toBe(false);
	});

	it("hands the download to the Images binding for a transform", async () => {
		fakeEnv.IMAGES = fakeImages;
		const { response, body } = await request({ contentType: "image/png", query: "w=100&f=webp" });
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		expect(body.cancelled()).toBe(false);
	});

	it("serves the original when the Images binding fails", async () => {
		fakeEnv.IMAGES = failingImages;
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { response, downloads, cacheSet } = await request({
			contentType: "image/png",
			query: "w=100&f=webp",
		});
		expect(response.status).toBe(200);
		expect(cacheSet.mock.calls).toEqual([[false]]);
		expect(response.headers.get("Last-Modified")).toBeNull();
		expect(response.headers.get("Content-Type")).toBe("image/png");
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		expect(downloads[0]!.cancelled()).toBe(true);
		expect(downloads[1]!.cancelled()).toBe(false);
	});

	it("revalidates the original served after the Images binding fails", async () => {
		fakeEnv.IMAGES = failingImages;
		vi.spyOn(console, "error").mockImplementation(() => {});
		const first = await request({ contentType: "image/png", query: "w=100&f=webp" });
		const etag = first.response.headers.get("ETag")!;
		const { response, downloads } = await request({
			contentType: "image/png",
			query: "w=100&f=webp",
			headers: { "If-None-Match": etag },
		});
		expect(response.status).toBe(304);
		expect(response.headers.get("Last-Modified")).toBeNull();
		expect(downloads.every((download) => download.cancelled())).toBe(true);
	});

	it("transforms again once the Images binding recovers", async () => {
		fakeEnv.IMAGES = failingImages;
		vi.spyOn(console, "error").mockImplementation(() => {});
		const first = await request({ contentType: "image/png", query: "w=100&f=webp" });
		fakeEnv.IMAGES = fakeImages;
		const { response } = await request({
			contentType: "image/png",
			query: "w=100&f=webp",
			headers: { "If-None-Match": first.response.headers.get("ETag")! },
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("ETag")).not.toBe(first.response.headers.get("ETag"));
	});

	it("recognizes split build/runtime Cloudflare image service configs", async () => {
		imageConfig.service = {
			build: { entrypoint: "astro/assets/services/sharp" },
			runtime: { entrypoint: "@astrojs/cloudflare/image-service-workerd" },
		};
		const { ctx, storage } = context("w=150&extra=1");

		const response = await GET(ctx as never);

		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe(
			"/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fphoto.jpg&w=150",
		);
		expect(storage.download).not.toHaveBeenCalled();
	});

	it("recognizes Astro 7.5 dev binding image service for canonical redirect and route caching", async () => {
		installImages();
		imageConfig.service = { entrypoint: "@astrojs/cloudflare/image-service-binding" };
		const { ctx: nonCanonicalCtx, storage: nonCanonicalStorage } = context("w=150&extra=1");

		const redirect = await GET(nonCanonicalCtx as never);

		expect(redirect.status).toBe(301);
		expect(redirect.headers.get("Location")).toBe(
			"/_image?href=%2F_emdash%2Fapi%2Fmedia%2Ffile%2Fphoto.jpg&w=150",
		);
		expect(nonCanonicalStorage.download).not.toHaveBeenCalled();

		const { ctx: canonicalCtx } = context("w=150");
		const response = await GET(canonicalCtx as never);

		expect(response.status).toBe(200);
		expect(canonicalCtx.cache.set).toHaveBeenCalledWith(
			expect.objectContaining({ tags: ["emdash:media:photo.jpg"] }),
		);
	});

	it("skips canonical redirect and route caching for split configs with a custom runtime service", async () => {
		installImages();
		imageConfig.service = {
			build: { entrypoint: "@astrojs/cloudflare/image-service-workerd" },
			runtime: { entrypoint: "./custom-image-service.ts" },
		};
		const { ctx } = context("w=120&size=thumbnail");

		const response = await GET(ctx as never);

		expect(response.status).toBe(200);
		expect(response.headers.has("Location")).toBe(false);
		expect(ctx.cache.set).not.toHaveBeenCalled();
		expect(await response.text()).toBe("transformed");
	});
});

describe("Cloudflare image endpoint outside EmDash storage", () => {
	function imageContext(
		href: string,
		locals: object = { emdash: { storage: { download: vi.fn() } } },
	) {
		return {
			request: new Request(
				`https://example.test/_image?href=${encodeURIComponent(href)}&w=120&f=webp`,
			),
			locals,
		};
	}

	it.each([
		"https://attacker.example/_emdash/api/media/file/photo%20space.jpg",
		"//attacker.example/_emdash/api/media/file/photo%20space.jpg",
		"http:attacker.example/_emdash/api/media/file/photo%20space.jpg",
		"http:/attacker.example/_emdash/api/media/file/photo%20space.jpg",
	])("does not load internal media from another host (%s)", async (href) => {
		const response = await GET(imageContext(href) as never);

		expect(response.status).toBe(404);
		expect(adapterGET).not.toHaveBeenCalled();
	});

	it("does not load cross-host internal media when storage is unavailable", async () => {
		const response = await GET(
			imageContext("https://attacker.example/_emdash/api/media/file/photo.jpg", {}) as never,
		);

		expect(response.status).toBe(404);
		expect(adapterGET).not.toHaveBeenCalled();
	});

	it.each([
		"/_emdash/api/media/file/photo%20space.jpg",
		"https://example.test/_emdash/api/media/file/photo%20space.jpg",
		"/_emdash/api/media/file/backups/archive.jpg",
		"/_emdash/api/media/file/transfers/imports/x/photo.jpg",
	])("does not fetch internal media it cannot read from storage (%s)", async (href) => {
		const download = vi.fn();
		const response = await GET(imageContext(href, { emdash: { storage: { download } } }) as never);

		expect(response.status).toBe(404);
		expect(adapterGET).not.toHaveBeenCalled();
		expect(download).not.toHaveBeenCalled();
	});

	it.each(["https://cdn.example.com/photo.jpg", "/_astro/logo.png"])(
		"delegates other sources to the adapter endpoint (%s)",
		async (href) => {
			const response = await GET(imageContext(href) as never);

			expect(response.status).toBe(418);
			expect(adapterGET).toHaveBeenCalledOnce();
		},
	);
});
