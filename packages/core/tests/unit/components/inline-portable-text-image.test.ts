// @vitest-environment jsdom

/**
 * Inline editor image LQIP round-trip tests.
 *
 * Verifies blurhash/dominantColor survive the Portable Text ↔ ProseMirror
 * conversion the inline (visual-editing) editor exercises, so author-inserted
 * images keep their placeholders. LQIP is persisted as first-class block fields
 * (matching the image-field path); `asset.meta` is only a read fallback for
 * legacy snapshots. Image blocks seeded with `$media` by earlier versions store
 * a MediaValue asset instead of a reference and must keep their media reference.
 */

import { afterEach, describe, expect, it } from "vitest";

import {
	destroyInlineEditors,
	inlineDocument as portableTextToPM,
	topLevelNodes,
	saveDocument as pmToPortableText,
} from "../../utils/inline-portable-text.js";

afterEach(destroyInlineEditors);

describe("Image LQIP round-trip (inline editor seam)", () => {
	it("preserves blurhash and dominantColor through PT → PM → PT (legacy asset.meta input)", () => {
		const imageBlock = {
			_type: "image",
			_key: "img001",
			asset: {
				_ref: "01ABC",
				url: "/_emdash/api/media/file/01ABC.jpg",
				meta: {
					blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
					dominantColor: "#aabbcc",
				},
			},
			alt: "A photo",
			width: 1200,
			height: 800,
		};

		const pm = portableTextToPM([imageBlock]);
		const node = pm.content?.[0] as {
			type: string;
			attrs?: { blurhash?: string; dominantColor?: string };
		};

		expect(node.type).toBe("image");
		expect(node.attrs?.blurhash).toBe("LEHV6nWB2yk8pyo0adR*.7kCMdnj");
		expect(node.attrs?.dominantColor).toBe("#aabbcc");

		const pt = pmToPortableText(pm);
		const restored = pt[0] as {
			_type: string;
			asset?: { meta?: Record<string, unknown> };
			blurhash?: string;
			dominantColor?: string;
		};

		// Promoted to first-class fields on save; asset.meta no longer carries them.
		expect(restored._type).toBe("image");
		expect(restored.blurhash).toBe("LEHV6nWB2yk8pyo0adR*.7kCMdnj");
		expect(restored.dominantColor).toBe("#aabbcc");
		expect(restored.asset?.meta?.blurhash).toBeUndefined();
		expect(restored.asset?.meta?.dominantColor).toBeUndefined();
	});

	it("preserves first-class LQIP through PT → PM → PT", () => {
		const imageBlock = {
			_type: "image",
			_key: "img001b",
			asset: { _ref: "01ABC2", url: "/_emdash/api/media/file/01ABC2.jpg" },
			alt: "A photo",
			width: 1200,
			height: 800,
			blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4",
			dominantColor: "#112233",
		};

		const pm = portableTextToPM([imageBlock]);
		const node = pm.content?.[0] as {
			attrs?: { blurhash?: string; dominantColor?: string };
		};
		expect(node.attrs?.blurhash).toBe("L6PZfSi_.AyE_3t7t7R**0o#DgR4");
		expect(node.attrs?.dominantColor).toBe("#112233");

		const pt = pmToPortableText(pm);
		const restored = pt[0] as {
			blurhash?: string;
			dominantColor?: string;
			asset?: { meta?: Record<string, unknown> };
		};
		expect(restored.blurhash).toBe("L6PZfSi_.AyE_3t7t7R**0o#DgR4");
		expect(restored.dominantColor).toBe("#112233");
		expect(restored.asset?.meta?.blurhash).toBeUndefined();
	});

	it("omits LQIP entirely when none is present", () => {
		const imageBlock = {
			_type: "image",
			_key: "img002",
			asset: { _ref: "01XYZ", url: "/_emdash/api/media/file/01XYZ.jpg" },
			alt: "No placeholder",
			width: 640,
			height: 480,
		};

		const pm = portableTextToPM([imageBlock]);
		const node = pm.content?.[0] as {
			attrs?: { blurhash?: string | null; dominantColor?: string | null };
		};
		expect(node.attrs?.blurhash ?? null).toBeNull();
		expect(node.attrs?.dominantColor ?? null).toBeNull();

		const pt = pmToPortableText(pm);
		const restored = pt[0] as {
			asset?: { meta?: Record<string, unknown> };
			blurhash?: string;
			dominantColor?: string;
		};
		expect(restored.asset?.meta).toBeUndefined();
		expect(restored.blurhash).toBeUndefined();
		expect(restored.dominantColor).toBeUndefined();
	});
});

describe("Image caption round-trip (inline editor seam)", () => {
	it("keeps captions and tooltip titles independent", () => {
		const pm = portableTextToPM([
			{
				_type: "image",
				_key: "img003",
				asset: { _ref: "01CAPTION", url: "/caption.jpg" },
				caption: "Visible caption",
				title: "Hover title",
			},
		]);

		const [restored] = pmToPortableText(pm) as Array<{
			caption?: string;
			title?: string;
		}>;

		expect(restored.caption).toBe("Visible caption");
		expect(restored.title).toBe("Hover title");
	});

	it("reads captions from title-only legacy Portable Text blocks", () => {
		const [restored] = pmToPortableText(
			portableTextToPM([
				{
					_type: "image",
					_key: "img-legacy",
					asset: { _ref: "01LEGACY", url: "/legacy.jpg" },
					title: "Legacy caption",
				},
			]),
		) as Array<{ caption?: string }>;

		expect(restored.caption).toBe("Legacy caption");
	});

	it("keeps a cleared caption separate from the tooltip title across reloads", () => {
		const portableText = pmToPortableText({
			type: "doc",
			content: [
				{
					type: "image",
					attrs: { src: "/current.jpg", caption: "", title: "Hover title" },
				},
			],
		});
		const [restored] = pmToPortableText(portableTextToPM(portableText)) as Array<{
			caption?: string;
			title?: string;
		}>;

		expect(restored.caption).toBe("");
		expect(restored.title).toBe("Hover title");
	});
});

describe("Image link and alignment round-trip (inline editor seam)", () => {
	it("keeps an alignment it doesn't know, as the admin editor does, and drops an empty link", () => {
		const [restored] = pmToPortableText(
			portableTextToPM([
				{
					_type: "image",
					_key: "img-invalid",
					asset: { _ref: "01INVALID", url: "/invalid.jpg" },
					alignment: "diagonal",
					link: { href: "  ", blank: true },
				},
			]),
		) as Array<{ alignment?: unknown; link?: unknown }>;

		expect(restored.alignment).toBe("diagonal");
		expect(restored.link).toBeUndefined();
	});

	it("keeps the key, size, alignment, link and blur placeholder of an image stored with only a URL", () => {
		const [restored] = pmToPortableText(
			portableTextToPM([
				{
					_type: "image",
					_key: "legacy",
					url: "/photo.jpg",
					width: 1200,
					height: 800,
					alignment: "right",
					displayWidth: 400,
					displayHeight: 300,
					link: { href: "/target" },
					blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
					dominantColor: "#336699",
				},
			]),
		);

		expect(restored).toMatchObject({
			_key: "legacy",
			asset: { url: "/photo.jpg" },
			width: 1200,
			height: 800,
			alignment: "right",
			displayWidth: 400,
			displayHeight: 300,
			link: { href: "/target" },
			blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
			dominantColor: "#336699",
		});
	});
});

describe("Image media reference (inline editor seam)", () => {
	it("keeps the media reference of a seeded $media asset through PT → PM → PT", () => {
		const seeded = [
			{
				_type: "image",
				_key: "img003",
				asset: {
					provider: "local",
					id: "01M2QZRZTZPBJ2WV8A3B61ZZX7",
					alt: "A photo",
					width: 1400,
					height: 963,
					mimeType: "image/jpeg",
					meta: { storageKey: "01M2QZRZR8HDNT3039QNQ95B9D.jpg" },
				},
				caption: "A caption",
			},
			{
				_type: "image",
				_key: "img004",
				asset: { provider: "external", id: "01EXT", src: "https://example.com/photo.jpg" },
			},
		];

		const pm = portableTextToPM(seeded);
		expect(topLevelNodes(pm).map((node) => node.attrs)).toMatchObject([
			{
				src: "/_emdash/api/media/file/01M2QZRZR8HDNT3039QNQ95B9D.jpg",
				mediaId: "01M2QZRZTZPBJ2WV8A3B61ZZX7",
				alt: "A photo",
				width: 1400,
				height: 963,
			},
			{ src: "https://example.com/photo.jpg", mediaId: "01EXT", provider: "external" },
		]);

		expect(pmToPortableText(pm)).toMatchObject([
			{
				_type: "image",
				asset: {
					_ref: "01M2QZRZTZPBJ2WV8A3B61ZZX7",
					url: "/_emdash/api/media/file/01M2QZRZR8HDNT3039QNQ95B9D.jpg",
				},
				alt: "A photo",
				caption: "A caption",
				width: 1400,
				height: 963,
			},
			{
				_type: "image",
				asset: { _ref: "01EXT", url: "https://example.com/photo.jpg", provider: "external" },
			},
		]);
	});
});

describe("Image dark variant (inline editor seam)", () => {
	it("keeps a stored dark variant through PT → PM → PT", () => {
		const darkVariant = {
			asset: { _ref: "01DARK", url: "/_emdash/api/media/file/01DARK.png" },
			width: 1200,
			height: 800,
			dominantColor: "#0d0d0d",
		};
		const pt = pmToPortableText(
			portableTextToPM([
				{
					_type: "image",
					_key: "img-dark",
					asset: { _ref: "01LIGHT", url: "/_emdash/api/media/file/01LIGHT.png" },
					alt: "Diagram",
					darkVariant,
				},
			]),
		);

		expect(pt[0]).toMatchObject({ _type: "image", alt: "Diagram", darkVariant });
	});

	it("adds no dark variant to an image without one", () => {
		const pt = pmToPortableText(
			portableTextToPM([
				{ _type: "image", _key: "img-light", asset: { _ref: "01LIGHT", url: "/light.png" } },
			]),
		);

		expect(pt[0]).not.toHaveProperty("darkVariant");
	});
});
