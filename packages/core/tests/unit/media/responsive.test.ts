import { describe, it, expect, vi } from "vitest";

const virtualConfig = vi.hoisted((): { siteUrl?: string } => ({}));
vi.mock("virtual:emdash/config", () => ({ default: virtualConfig }));

import {
	RESPONSIVE_BREAKPOINTS,
	buildResponsiveImage,
	formatContentType,
	gallerySizes,
	mediaOrigin,
	optimizableMediaUrl,
	responsiveSizes,
	responsiveWidths,
	toAbsoluteMediaUrl,
	type GetImage,
} from "../../../src/media/responsive.js";

describe("responsiveWidths", () => {
	it("includes breakpoints up to 2x the rendered width", () => {
		expect(responsiveWidths(400)).toEqual([400, 640, 750, 800]);
	});

	it("offers 1x and 2x for images narrower than the first breakpoint", () => {
		expect(responsiveWidths(40)).toEqual([40, 80]);
	});

	it("adds 2x only up to the largest breakpoint", () => {
		expect(responsiveWidths(900)).toContain(1800);
		expect(responsiveWidths(1000)).not.toContain(2000);
	});

	it("offers the original instead of an upscaled high-density width", () => {
		expect(responsiveWidths(40, 40)).toEqual([40]);
		expect(responsiveWidths(40, 60)).toEqual([40, 60]);
		expect(responsiveWidths(400, 700)).toEqual([400, 640, 700]);
		expect(responsiveWidths(1000, 500)).toEqual([500, 1000]);
	});

	it("rounds fractional widths and ignores unusable original widths", () => {
		expect(responsiveWidths(40.4, 60.6)).toEqual([40, 61]);
		expect(responsiveWidths(40, -5)).toEqual([40, 80]);
	});

	it("returns no widths for unusable rendered widths", () => {
		expect(responsiveWidths(0.3)).toEqual([]);
		expect(responsiveWidths(0)).toEqual([]);
		expect(responsiveWidths(-5)).toEqual([]);
		expect(responsiveWidths(Number.NaN)).toEqual([]);
	});

	it("always includes the rendered width and sorts ascending", () => {
		const widths = responsiveWidths(800);
		expect(widths).toContain(800);
		expect(widths.toSorted((a, b) => a - b)).toEqual(widths);
	});

	it("does not duplicate a width already present in the breakpoints", () => {
		const widths = responsiveWidths(640);
		expect(widths.filter((w) => w === 640)).toHaveLength(1);
	});

	it("caps at the largest breakpoint for very large widths", () => {
		const widths = responsiveWidths(4000);
		expect(widths).toEqual([...RESPONSIVE_BREAKPOINTS, 4000]);
	});
});

describe("responsiveSizes", () => {
	it("returns a width-aware sizes attribute when width is known", () => {
		expect(responsiveSizes(800)).toBe("(min-width: 800px) 800px, 100vw");
	});

	it("falls back to 100vw when width is unknown", () => {
		expect(responsiveSizes(undefined)).toBe("100vw");
	});
});

describe("gallerySizes", () => {
	it("estimates one cell of the grid, with two columns on narrow viewports", () => {
		expect(gallerySizes(3)).toBe(
			"(max-width: 640px) calc((100vw - 1rem) / 2), calc((100vw - 2rem) / 3)",
		);
		expect(gallerySizes(5)).toBe(
			"(max-width: 640px) calc((100vw - 1rem) / 2), calc((100vw - 4rem) / 5)",
		);
	});

	it("uses the full viewport for a single column above the breakpoint", () => {
		expect(gallerySizes(1)).toBe("(max-width: 640px) calc((100vw - 1rem) / 2), 100vw");
	});

	it("falls back to three columns for a missing or unusable count", () => {
		const three = gallerySizes(3);
		expect(gallerySizes(undefined)).toBe(three);
		expect(gallerySizes(0)).toBe(three);
		expect(gallerySizes(2.5)).toBe(three);
		expect(gallerySizes(Number.NaN)).toBe(three);
	});
});

describe("buildResponsiveImage", () => {
	const ABS = "https://cdn.example.com/a.jpg";

	it("returns null without both dimensions (avoids inferSize fetch)", async () => {
		const getImage = vi.fn();
		expect(await buildResponsiveImage(getImage, { src: ABS, width: 800 })).toBeNull();
		expect(await buildResponsiveImage(getImage, { src: ABS, height: 600 })).toBeNull();
		expect(await buildResponsiveImage(getImage, { src: "", width: 800, height: 600 })).toBeNull();
		expect(getImage).not.toHaveBeenCalled();
	});

	it("returns null for relative URLs without calling getImage", async () => {
		const getImage = vi.fn();
		// Relative same-origin proxy/public URLs are never optimized by Astro's
		// image services; skip them rather than emit a no-op srcset.
		expect(
			await buildResponsiveImage(getImage, {
				src: "/_emdash/api/media/file/01ABC.jpg",
				width: 800,
				height: 600,
			}),
		).toBeNull();
		expect(getImage).not.toHaveBeenCalled();
	});

	it("delegates to getImage and maps the result for absolute authorized URLs", async () => {
		const getImage: GetImage = vi.fn(async (opts) => ({
			src: `/_image?href=${encodeURIComponent(opts.src)}&w=1200`,
			srcSet: { attribute: "/_image?href=a&w=640 640w, /_image?href=a&w=1200 1200w" },
		}));
		const result = await buildResponsiveImage(getImage, {
			src: ABS,
			width: 800,
			height: 600,
		});
		expect(result).toEqual({
			src: `/_image?href=${encodeURIComponent(ABS)}&w=1200`,
			srcset: "/_image?href=a&w=640 640w, /_image?href=a&w=1200 1200w",
			sizes: "(min-width: 800px) 800px, 100vw",
		});
		expect(getImage).toHaveBeenCalledWith({
			src: ABS,
			width: 800,
			height: 600,
			widths: responsiveWidths(800),
			sizes: "(min-width: 800px) 800px, 100vw",
		});
	});

	it("does not request widths above a known original width", async () => {
		const getImage: GetImage = vi.fn(async (opts) => ({ src: `/_image?href=${opts.src}` }));
		await buildResponsiveImage(getImage, { src: ABS, width: 400, height: 300, originalWidth: 400 });
		expect(getImage).toHaveBeenCalledWith(expect.objectContaining({ widths: [400] }));
	});

	it("passes a requested output format through to getImage", async () => {
		const getImage: GetImage = vi.fn(async (opts) => ({
			src: `/_image?href=${encodeURIComponent(opts.src)}&w=1200&f=${opts.format}`,
			srcSet: { attribute: "/_image?href=a&w=640&f=avif 640w" },
		}));
		await buildResponsiveImage(getImage, {
			src: ABS,
			width: 800,
			height: 600,
			format: "avif",
		});
		expect(getImage).toHaveBeenCalledWith(expect.objectContaining({ format: "avif" }));
	});

	it("returns null when the service passes the URL through unchanged (unauthorized host)", async () => {
		// baseService.getURL returns options.src verbatim for unauthorized hosts.
		const getImage: GetImage = async (opts) => ({ src: opts.src });
		expect(await buildResponsiveImage(getImage, { src: ABS, width: 800, height: 600 })).toBeNull();
	});

	it("returns null when the service keeps an SVG in svg format", async () => {
		const svgUrl = "https://cdn.example.com/logo.svg";
		const getImage: GetImage = async (opts) => ({
			src: `/_image?href=${encodeURIComponent(opts.src)}&w=800&f=svg`,
			srcSet: { attribute: `/_image?href=${encodeURIComponent(opts.src)}&w=640&f=svg 640w` },
			options: { format: "svg" },
		});
		expect(
			await buildResponsiveImage(getImage, { src: svgUrl, width: 800, height: 600 }),
		).toBeNull();
	});

	it("returns transformed URLs when an SVG is rasterized to another format", async () => {
		const svgUrl = "https://cdn.example.com/logo.svg";
		const getImage: GetImage = async (opts) => ({
			src: `/_image?href=${encodeURIComponent(opts.src)}&w=800&f=${opts.format}`,
			srcSet: { attribute: `/_image?href=logo&w=640&f=${opts.format} 640w` },
			options: { format: opts.format },
		});
		const result = await buildResponsiveImage(getImage, {
			src: svgUrl,
			width: 800,
			height: 600,
			format: "webp",
		});
		expect(result).toEqual({
			src: `/_image?href=${encodeURIComponent(svgUrl)}&w=800&f=webp`,
			srcset: "/_image?href=logo&w=640&f=webp 640w",
			sizes: "(min-width: 800px) 800px, 100vw",
		});
	});

	it("returns null when getImage throws (no service available)", async () => {
		const getImage: GetImage = async () => {
			throw new Error("no image service");
		};
		expect(await buildResponsiveImage(getImage, { src: ABS, width: 800, height: 600 })).toBeNull();
	});
});

describe("formatContentType", () => {
	it("maps transform formats to their MIME types", () => {
		expect(formatContentType("avif")).toBe("image/avif");
		expect(formatContentType("webp")).toBe("image/webp");
		expect(formatContentType("jpeg")).toBe("image/jpeg");
		expect(formatContentType("jpg")).toBe("image/jpeg");
		expect(formatContentType("png")).toBe("image/png");
	});
});

describe("toAbsoluteMediaUrl", () => {
	const ORIGIN = "https://example.com";

	it("resolves a relative media path against the origin", () => {
		expect(toAbsoluteMediaUrl("/_emdash/api/media/file/01ABC.jpg", ORIGIN)).toBe(
			"https://example.com/_emdash/api/media/file/01ABC.jpg",
		);
	});

	it("returns already-absolute URLs unchanged", () => {
		expect(toAbsoluteMediaUrl("https://cdn.example.com/a.jpg", ORIGIN)).toBe(
			"https://cdn.example.com/a.jpg",
		);
	});

	it("returns the source unchanged when origin is missing", () => {
		expect(toAbsoluteMediaUrl("/path.jpg", undefined)).toBe("/path.jpg");
	});

	it("returns the source unchanged for an empty string", () => {
		expect(toAbsoluteMediaUrl("", ORIGIN)).toBe("");
	});

	it("returns non-path values unchanged (data:, blob:)", () => {
		expect(toAbsoluteMediaUrl("data:image/png;base64,abc", ORIGIN)).toBe(
			"data:image/png;base64,abc",
		);
		expect(toAbsoluteMediaUrl("blob:https://example.com/uuid", ORIGIN)).toBe(
			"blob:https://example.com/uuid",
		);
	});

	it("does not absolutize protocol-relative URLs (SSRF guard)", () => {
		expect(toAbsoluteMediaUrl("//evil.com/_emdash/api/media/file/x.jpg", ORIGIN)).toBe(
			"//evil.com/_emdash/api/media/file/x.jpg",
		);
	});

	it("does not let backslash tricks escape the origin (SSRF guard)", () => {
		// WHATWG URL normalizes backslashes to slashes for http(s), so
		// "/\\evil.com" would otherwise resolve to https://evil.com.
		expect(toAbsoluteMediaUrl("/\\evil.com/x.jpg", ORIGIN)).toBe("/\\evil.com/x.jpg");
		expect(toAbsoluteMediaUrl("/\\/evil.com/x.jpg", ORIGIN)).toBe("/\\/evil.com/x.jpg");
	});
});

describe("optimizableMediaUrl", () => {
	const ORIGIN = "https://example.com";

	it("resolves this site's media against the origin", () => {
		expect(optimizableMediaUrl("/_emdash/api/media/file/01ABC.jpg", ORIGIN)).toBe(
			"https://example.com/_emdash/api/media/file/01ABC.jpg",
		);
		expect(optimizableMediaUrl("/_emdash/api/media/file/site/01ABC.jpg", ORIGIN)).toBe(
			"https://example.com/_emdash/api/media/file/site/01ABC.jpg",
		);
	});

	it("leaves another site's media URL unoptimized", () => {
		expect(
			optimizableMediaUrl("https://other.example/_emdash/api/media/file/01ABC.jpg", ORIGIN),
		).toBeNull();
		expect(
			optimizableMediaUrl("https://other.example/_emdash/api/media/file/site/01ABC.jpg", ORIGIN),
		).toBeNull();
	});

	it("leaves this site's media unoptimized when the image endpoint can't read its key", () => {
		expect(optimizableMediaUrl("/_emdash/api/media/file/01ABC.jpg%20(1)", ORIGIN)).toBeNull();
		expect(optimizableMediaUrl("/_emdash/api/media/file/01ABC.j%C3%A9pg", ORIGIN)).toBeNull();
		expect(optimizableMediaUrl("/_emdash/api/media/file/backups/01ABC.jpg", ORIGIN)).toBeNull();
		expect(optimizableMediaUrl("/_emdash/api/media/file/transfers/x/01ABC.jpg", ORIGIN)).toBeNull();
	});

	it("leaves media unoptimized without an origin", () => {
		expect(optimizableMediaUrl("/_emdash/api/media/file/01ABC.jpg", undefined)).toBeNull();
		expect(
			optimizableMediaUrl("https://example.com/_emdash/api/media/file/01ABC.jpg", undefined),
		).toBeNull();
	});

	it("passes other absolute URLs to the image service", () => {
		expect(optimizableMediaUrl("https://cdn.example.com/a.jpg", undefined)).toBe(
			"https://cdn.example.com/a.jpg",
		);
	});

	it("leaves relative non-media and protocol-relative URLs unoptimized", () => {
		expect(optimizableMediaUrl("/images/a.jpg", undefined)).toBeNull();
		expect(optimizableMediaUrl("//evil.com/_emdash/api/media/file/x.jpg", ORIGIN)).toBeNull();
	});
});

describe("mediaOrigin", () => {
	const page = (isPrerendered: boolean, siteUrl?: string) => ({
		url: new URL("http://localhost:4321/post"),
		isPrerendered,
		locals: { emdash: { config: siteUrl ? { siteUrl } : {} } },
	});

	it("uses the request origin for on-demand pages", () => {
		expect(mediaOrigin(page(false))).toBe("http://localhost:4321");
	});

	it("has no origin for a prerendered page without a configured site URL", () => {
		expect(mediaOrigin(page(true))).toBeUndefined();
	});

	it("prefers the configured site URL", () => {
		expect(mediaOrigin(page(true, "https://example.com/blog/"))).toBe("https://example.com");
		expect(mediaOrigin(page(false, "https://example.com"))).toBe("https://example.com");
	});

	it("uses the build-time site URL when the request's locals carry no config", () => {
		virtualConfig.siteUrl = "https://example.com";
		try {
			const anonymous = { url: new URL("http://localhost:4321/post"), locals: { emdash: {} } };
			expect(mediaOrigin({ ...anonymous, isPrerendered: true })).toBe("https://example.com");
			expect(mediaOrigin({ ...anonymous, isPrerendered: false })).toBe("https://example.com");
		} finally {
			delete virtualConfig.siteUrl;
		}
	});
});
