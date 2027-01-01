import { PortableText } from "astro-portabletext";
/**
 * Renders WordPress-migrated image nodes through astro-portabletext using
 * the SAME dispatch production uses (type.image -> Image.astro), then pins
 * the local, provider, placeholder, and public Image component edge cases.
 */
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { describe, expect, test } from "vitest";

import EmDashImage from "../../src/components/EmDashImage.astro";
import EmDashMedia from "../../src/components/EmDashMedia.astro";
import Gallery from "../../src/components/Gallery.astro";
import Image from "../../src/components/Image.astro";
import { createMediaProvider as createLocalMediaProvider } from "../../src/media/local-runtime.js";
import OverrideImage from "./OverrideImage.astro";

const testMediaProviders = [
	{
		id: "local",
		name: "Library",
		capabilities: { browse: true, search: false, upload: true, delete: true },
		createProvider: (ctx: Record<string, unknown>) =>
			createLocalMediaProvider({ ...ctx, enabled: true }),
	},
	{
		id: "mock-images",
		name: "Mock Images",
		capabilities: { list: false, upload: false, delete: false, metadata: false },
		createProvider: () => ({
			id: "mock-images",
			name: "Mock Images",
			capabilities: { list: false, upload: false, delete: false, metadata: false },
			getEmbed: (_value: unknown, options: { width?: number; height?: number } = {}) => ({
				type: "image",
				src: `https://img.example.com/original?w=${options.width ?? "auto"}`,
				getSrc: ({ width, height }: { width?: number; height?: number } = {}) =>
					`https://img.example.com/render?w=${width ?? "auto"}&h=${height ?? "auto"}`,
			}),
		}),
	},
];

(
	globalThis as typeof globalThis & { __emdashTestMediaProviders?: typeof testMediaProviders }
).__emdashTestMediaProviders = testMediaProviders;

const node = {
	_type: "image",
	_key: "img66",
	asset: {
		_ref: "01KTRTJ5QSVC3TB57387DX445P",
		url: "/_emdash/api/media/file/01KTRTJ55S65SADEH9P9TSY89H.png",
	},
	alt: "",
	alignment: "right",
	displayWidth: 136,
	displayHeight: 201,
};
const value = [node];
const locals = {
	emdash: { getPublicMediaUrl: (k: string) => `/_emdash/api/media/file/${k}` },
};

const imgSrc = (html: string) => html.match(/<img[^>]*\bsrc="([^"]*)"/)?.[1] ?? "(no <img>)";
const imgTag = (html: string) => html.match(/<img\b[^>]*>/)?.[0] ?? "";
const anchorTag = (html: string) => html.match(/<a\b[^>]*>/)?.[0] ?? "";
const attr = (tag: string, name: string) =>
	tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1]?.replaceAll("&amp;", "&");
const compact = (html: string) => html.replace(/\s+/g, " ").trim();

async function renderImage(
	renderNode: Record<string, unknown>,
	renderLocals: typeof locals | undefined = locals,
	placeholder = true,
	request?: Request,
) {
	const c = await AstroContainer.create();
	return c.renderToString(Image, {
		props: { node: renderNode, placeholder },
		...(renderLocals ? { locals: renderLocals } : {}),
		...(request ? { request } : {}),
	});
}

async function renderEmDashImage(props: Record<string, unknown>, request?: Request) {
	const c = await AstroContainer.create();
	return c.renderToString(EmDashImage, {
		props,
		locals,
		...(request ? { request } : {}),
	});
}

async function renderEmDashMedia(props: Record<string, unknown>) {
	const c = await AstroContainer.create();
	return c.renderToString(EmDashMedia, { props, locals });
}

describe("faithful render of migrated image node", () => {
	test("default type.image=Image.astro", async () => {
		const c = await AstroContainer.create();
		const html = await c.renderToString(PortableText, {
			props: { value, components: { type: { image: Image } } },
			locals,
		});
		expect(imgSrc(html)).not.toBe("(no <img>)");
		// #1404 fix: alignment now rendered as a figure class
		expect(html).toContain("emdash-image--align-right");
	});

	test("delegating override -> emdash <Image>", async () => {
		const c = await AstroContainer.create();
		const html = await c.renderToString(PortableText, {
			props: { value, components: { type: { image: OverrideImage } } },
			locals,
		});
		expect(imgSrc(html)).not.toBe("(no <img>)");
	});

	test("default render with locals.emdash ABSENT", async () => {
		const c = await AstroContainer.create();
		const html = await c.renderToString(PortableText, {
			props: { value, components: { type: { image: Image } } },
		});
		expect(imgSrc(html)).not.toBe("(no <img>)");
	});

	test("local image keeps wrapper, dimensions, alt, caption and alignment", async () => {
		const html = await renderImage(
			{
				...node,
				alt: "Migrated image",
				caption: "A caption",
				title: "Image details",
				alignment: "center",
				width: 1200,
				height: 800,
				displayWidth: 600,
				displayHeight: undefined,
			},
			locals,
			true,
			new Request("https://quality.example.com/"),
		);
		const tag = imgTag(html);

		expect(compact(html)).toContain('<figure class="emdash-image emdash-image--align-center"');
		expect(decodeURIComponent(attr(tag, "src") ?? "")).toContain(
			"/_emdash/api/media/file/01KTRTJ55S65SADEH9P9TSY89H.png",
		);
		expect(attr(tag, "alt")).toBe("Migrated image");
		expect(attr(tag, "title")).toBe("Image details");
		expect(attr(tag, "width")).toBe("600");
		expect(attr(tag, "height")).toBe("400");
		expect(attr(tag, "loading")).toBe("lazy");
		expect(attr(tag, "decoding")).toBe("async");
		expect(attr(tag, "data-astro-image")).toBe("constrained");
		expect(attr(tag, "srcset")).toBeTruthy();
		expect(html).toContain("<figcaption");
		expect(html).toContain("A caption");
	});

	test("non-finite dimensions never reach rendered attributes or styles", async () => {
		const html = await renderImage({
			...node,
			width: Number.NaN,
			height: Number.POSITIVE_INFINITY,
			displayWidth: Number.NaN,
			displayHeight: Number.POSITIVE_INFINITY,
		});

		expect(html).not.toContain("NaN");
		expect(html).not.toContain("Infinity");
	});

	test("linked image wraps the figure body in a sanitized anchor", async () => {
		const html = await renderImage({
			...node,
			title: "Linked image details",
			link: { href: "https://example.com/promo", blank: true },
		});
		const a = anchorTag(html);
		const tag = imgTag(html);
		expect(attr(a, "href")).toBe("https://example.com/promo");
		expect(attr(a, "target")).toBe("_blank");
		expect(attr(a, "rel")).toBe("noopener noreferrer");
		expect(attr(tag, "title")).toBe("Linked image details");
		expect(compact(html)).toMatch(/<a\b[^>]*>\s*<img\b/);
	});

	test("same-page anchor links never open in a new tab", async () => {
		const html = await renderImage({ ...node, link: { href: "#gallery", blank: true } });
		const a = anchorTag(html);
		expect(attr(a, "href")).toBe("#gallery");
		expect(attr(a, "target")).toBeUndefined();
		expect(attr(a, "rel")).toBeUndefined();
	});

	test("legacy string links from WordPress imports still render", async () => {
		const html = await renderImage({ ...node, link: "https://example.com/legacy" });
		const a = anchorTag(html);
		expect(attr(a, "href")).toBe("https://example.com/legacy");
		expect(attr(a, "target")).toBeUndefined();
	});

	test("bare local media ref falls back to the media file route", async () => {
		const html = await renderImage({
			...node,
			asset: { _ref: "01LOCALONLY" },
			width: 320,
			height: 180,
			displayWidth: undefined,
			displayHeight: undefined,
		});

		expect(attr(imgTag(html), "src")).toContain("/_emdash/api/media/file/01LOCALONLY");
	});

	test("unknown dimensions still render without forcing Astro to infer remote size", async () => {
		const html = await renderImage({
			...node,
			width: undefined,
			height: undefined,
			displayWidth: undefined,
			displayHeight: undefined,
		});
		const tag = imgTag(html);

		expect(attr(tag, "src")).toContain("/_emdash/api/media/file/01KTRTJ55S65SADEH9P9TSY89H.png");
		expect(tag).not.toContain("srcset=");
		expect(tag).not.toContain("data-astro-image");
	});

	test("LQIP fields survive the image rendering branch", async () => {
		const html = await renderImage({
			...node,
			dominantColor: "rgb(10, 20, 30)",
		});

		expect(attr(imgTag(html), "style")).toContain("background-color: rgb(10, 20, 30)");
	});

	test("legacy LQIP metadata is still used", async () => {
		const html = await renderImage({
			...node,
			asset: {
				...node.asset,
				meta: { dominantColor: "#102030" },
			},
		});

		expect(attr(imgTag(html), "style")).toContain("background-color: #102030");
	});

	test("LQIP inline background can be disabled for strict CSP", async () => {
		const html = await renderImage(
			{
				...node,
				dominantColor: "rgb(10, 20, 30)",
			},
			locals,
			false,
		);

		expect(attr(imgTag(html), "style")).toBeUndefined();
	});

	test("external providers keep provider-generated responsive URLs", async () => {
		const html = await renderImage({
			...node,
			asset: {
				_ref: "provider-image",
				provider: "mock-images",
			},
			width: 1200,
			height: 800,
			displayWidth: 600,
			displayHeight: undefined,
		});
		const tag = imgTag(html);

		expect(attr(tag, "src")).toBe("https://img.example.com/original?w=600");
		expect(attr(tag, "srcset")).toContain("https://img.example.com/render?w=640&h=427 640w");
		expect(attr(tag, "srcset")).toContain("https://img.example.com/render?w=1080&h=720 1080w");
		expect(attr(tag, "sizes")).toBe("(min-width: 600px) 600px, 100vw");
	});

	test("provider srcsets stop at the original width", async () => {
		const html = await renderImage({
			...node,
			asset: { _ref: "provider-image", provider: "mock-images" },
			width: 1000,
			height: 1000,
			displayWidth: 600,
			displayHeight: 600,
		});
		const widths = attr(imgTag(html), "srcset")
			?.split(", ")
			.map((candidate) => candidate.split(" ")[1]);

		expect(widths).toEqual(["600w", "640w", "750w", "828w", "960w", "1000w"]);
	});

	test("missing external provider falls back without crashing", async () => {
		const html = await renderImage({
			...node,
			asset: {
				_ref: "missing-provider-image",
				provider: "missing-provider",
			},
		});

		expect(attr(imgTag(html), "src")).toContain("/_emdash/api/media/file/missing-provider-image");
	});

	test("public EmDashImage preserves string URL fallback", async () => {
		const html = await renderEmDashImage({
			image: "https://cdn.example.com/photo.jpg",
			alt: "CDN photo",
			width: 640,
			height: 360,
		});
		const tag = imgTag(html);

		expect(attr(tag, "src")).toBe("https://cdn.example.com/photo.jpg");
		expect(attr(tag, "alt")).toBe("CDN photo");
		expect(attr(tag, "width")).toBe("640");
		expect(attr(tag, "height")).toBe("360");
		expect(attr(tag, "class")).toContain("emdash-image-media");
	});

	test.each([
		{
			name: "canonical direct URL",
			value: {
				id: "",
				provider: "external",
				src: "https://media.example/canonical.jpg",
			},
			expectedSrc: "https://media.example/canonical.jpg",
		},
		{
			name: "legacy external URL",
			value: {
				id: "",
				provider: "external-url",
				previewUrl: "https://media.example/legacy.jpg",
			},
			expectedSrc: "https://media.example/legacy.jpg",
		},
	])("public media components render a $name value", async ({ value: mediaValue, expectedSrc }) => {
		const imageHtml = await renderEmDashImage({ image: mediaValue, alt: "Remote image" });
		const mediaHtml = await renderEmDashMedia({ value: mediaValue, alt: "Remote image" });

		expect(attr(imgTag(imageHtml), "src")).toBe(expectedSrc);
		expect(attr(imgTag(mediaHtml), "src")).toBe(expectedSrc);
	});

	test("public EmDashImage uses Astro Image for same-origin local media", async () => {
		const html = await renderEmDashImage(
			{
				image: {
					id: "01CUSTOM",
					src: "/media/custom.jpg",
					alt: "Custom local media",
					width: 640,
					height: 360,
				},
			},
			new Request("https://quality.example.com/"),
		);
		const tag = imgTag(html);

		expect(decodeURIComponent(attr(tag, "src") ?? "")).toContain("/media/custom.jpg");
		expect(attr(tag, "data-astro-image")).toBe("constrained");
		expect(attr(tag, "srcset")).toBeTruthy();
		expect(attr(tag, "loading")).toBe("lazy");
		expect(attr(tag, "decoding")).toBe("async");
	});

	test("public EmDashImage offers the original instead of an upscaled 2x", async () => {
		const html = await renderEmDashImage({
			image: { id: "01PROVIDER", provider: "mock-images", width: 60, height: 60 },
			alt: "Avatar",
			width: 40,
			height: 40,
		});

		expect(attr(imgTag(html), "srcset")).toBe(
			"https://img.example.com/render?w=40&h=40 40w, https://img.example.com/render?w=60&h=60 60w",
		);
	});

	test("public EmDashImage offers 1x and 2x for a small provider image", async () => {
		const html = await renderEmDashImage({
			image: { id: "01PROVIDER", provider: "mock-images", width: 1200, height: 1200 },
			alt: "Avatar",
			width: 40,
			height: 40,
		});

		expect(attr(imgTag(html), "srcset")).toBe(
			"https://img.example.com/render?w=40&h=40 40w, https://img.example.com/render?w=80&h=80 80w",
		);
	});

	test("public EmDashImage preserves priority and passthrough attrs", async () => {
		const html = await renderEmDashImage({
			image: {
				id: "01MEDIA",
				src: "/_emdash/api/media/file/01MEDIA.jpg",
				alt: "Stored media",
				width: 800,
				height: 600,
			},
			priority: true,
			class: "hero-image",
			"data-testid": "hero",
		});
		const tag = imgTag(html);

		expect(attr(tag, "src")).toContain("/_emdash/api/media/file/01MEDIA.jpg");
		expect(attr(tag, "loading")).toBe("eager");
		expect(attr(tag, "fetchpriority")).toBe("high");
		expect(attr(tag, "class")).toContain("hero-image");
		expect(attr(tag, "srcset")).toBeUndefined();
		expect(attr(tag, "sizes")).toBeUndefined();
		expect(attr(tag, "data-testid")).toBe("hero");
	});
});

describe("SVG media", () => {
	const svgUrl = "/_emdash/api/media/file/01SVGLOGO.svg";
	const request = new Request("https://quality.example.com/");

	test("Image renders an SVG as the original file without an srcset", async () => {
		const html = await renderImage(
			{ ...node, asset: { _ref: "01SVGLOGO", url: svgUrl }, width: 400, height: 100 },
			locals,
			true,
			request,
		);
		const tag = imgTag(html);

		expect(attr(tag, "src")).toBe(svgUrl);
		expect(attr(tag, "srcset")).toBeUndefined();
		expect(attr(tag, "width")).toBe("136");
		expect(attr(tag, "height")).toBe("201");
		expect(html).not.toContain("/_image?");
	});

	test("Image still optimizes the same media when it is a raster file", async () => {
		const html = await renderImage({ ...node, width: 400, height: 100 }, locals, true, request);

		expect(attr(imgTag(html), "src")).toContain("/_image?");
		expect(attr(imgTag(html), "srcset")).toBeTruthy();
	});

	test("EmDashImage renders an SVG as the original file without an srcset", async () => {
		const html = await renderEmDashImage(
			{ image: { id: "01SVGLOGO", src: svgUrl, width: 400, height: 100 }, alt: "Logo" },
			request,
		);
		const tag = imgTag(html);

		expect(attr(tag, "src")).toBe(svgUrl);
		expect(attr(tag, "srcset")).toBeUndefined();
		expect(attr(tag, "width")).toBe("400");
		expect(attr(tag, "height")).toBe("100");
		expect(html).not.toContain("/_image?");
	});

	test("EmDashImage renders a CDN SVG as the original URL without an srcset", async () => {
		const cdnSvgUrl = "https://quality-storage.example.com/01SVGLOGO.svg";
		const html = await renderEmDashImage(
			{ image: { id: "01SVGLOGO", src: cdnSvgUrl, width: 400, height: 100 }, alt: "Logo" },
			request,
		);
		const tag = imgTag(html);

		expect(attr(tag, "src")).toBe(cdnSvgUrl);
		expect(attr(tag, "srcset")).toBeUndefined();
		expect(attr(tag, "width")).toBe("400");
		expect(attr(tag, "height")).toBe("100");
		expect(html).not.toContain("/_image?");
	});

	test("EmDashImage still sends an SVG with explicit formats to the image service", async () => {
		const html = await renderEmDashImage(
			{
				image: { id: "01SVGLOGO", src: svgUrl, width: 400, height: 100 },
				alt: "Logo",
				formats: ["avif", "webp"],
			},
			request,
		);

		expect(html).toContain('type="image/avif"');
		expect(attr(imgTag(html), "src")).toContain("f=webp");
	});

	test("Gallery renders an SVG as the original file without an srcset", async () => {
		const c = await AstroContainer.create();
		const html = await c.renderToString(Gallery, {
			props: {
				node: {
					_type: "gallery",
					_key: "g",
					images: [
						{
							_type: "image",
							_key: "logo",
							asset: { _ref: "01SVGLOGO", url: svgUrl },
							alt: "Logo",
							width: 400,
							height: 100,
						},
					],
				},
			},
			locals,
			request,
		});
		const tag = imgTag(html);

		expect(attr(tag, "src")).toBe(svgUrl);
		expect(attr(tag, "srcset")).toBeUndefined();
		expect(html).not.toContain("/_image?");
	});
});

describe("EmDashMedia local media", () => {
	const cdnLocals = {
		emdash: { getPublicMediaUrl: (k: string) => `https://media.example.com/${k}` },
	};

	test("serves a local storage key from the storage public URL", async () => {
		const c = await AstroContainer.create();
		const html = await c.renderToString(EmDashMedia, {
			props: {
				value: {
					provider: "local",
					id: "01KTRTJ5QSVC3TB57387DX445P",
					mimeType: "image/png",
					meta: { storageKey: "01KTRTJ55S65SADEH9P9TSY89H.png" },
				},
				alt: "Local image",
			},
			locals: cdnLocals,
		});

		expect(imgSrc(html)).toBe("https://media.example.com/01KTRTJ55S65SADEH9P9TSY89H.png");
	});

	test("keeps a bare media id on the internal media route", async () => {
		const c = await AstroContainer.create();
		const html = await c.renderToString(EmDashMedia, {
			props: {
				value: { provider: "local", id: "01KTRTJ5QSVC3TB57387DX445P", mimeType: "image/png" },
				alt: "Local image",
			},
			locals: cdnLocals,
		});

		expect(imgSrc(html)).toBe("/_emdash/api/media/file/01KTRTJ5QSVC3TB57387DX445P");
	});
});
