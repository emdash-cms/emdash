import { describe, it, expect, vi } from "vitest";

import { normalizeMediaValue } from "../../../src/media/normalize.js";
import type { MediaProvider, MediaProviderItem } from "../../../src/media/types.js";

function mockProvider(getResult: MediaProviderItem | null = null): MediaProvider {
	return {
		list: vi.fn().mockResolvedValue({ items: [], nextCursor: undefined }),
		get: vi.fn().mockResolvedValue(getResult),
		getEmbed: vi.fn().mockReturnValue({ type: "image", src: "/test" }),
	};
}

function getProvider(
	providers: Record<string, MediaProvider>,
): (id: string) => MediaProvider | undefined {
	return (id: string) => providers[id];
}

describe("normalizeMediaValue", () => {
	it.each(["A saved caption", ""])("preserves caller caption %j", async (caption) => {
		const local = mockProvider({
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			caption: "Library caption",
		});
		const result = await normalizeMediaValue({ id: "01ABC", caption }, getProvider({ local }));
		expect(result?.caption).toBe(caption);
	});

	it("fills a missing caption during provider enrichment", async () => {
		const local = mockProvider({
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			caption: "Library caption",
			meta: { storageKey: "01ABC.jpg" },
		});
		const result = await normalizeMediaValue({ id: "01ABC" }, getProvider({ local }));
		expect(result?.caption).toBe("Library caption");
	});

	it.each([
		{
			name: "no entry descriptions",
			value: { meta: { preserveDescriptions: true } },
			expectedAlt: undefined,
			expectedCaption: undefined,
		},
		{
			name: "explicit entry descriptions",
			value: {
				alt: "Entry alt text",
				caption: "Entry caption",
				meta: { preserveDescriptions: true },
			},
			expectedAlt: "Entry alt text",
			expectedCaption: "Entry caption",
		},
		{
			name: "empty entry descriptions",
			value: { alt: "", caption: "", meta: { preserveDescriptions: true } },
			expectedAlt: "",
			expectedCaption: "",
		},
		{
			name: "legacy entry caption",
			value: {
				meta: { preserveDescriptions: true, caption: "Legacy entry caption" },
			},
			expectedAlt: undefined,
			expectedCaption: "Legacy entry caption",
		},
	])(
		"preserves descriptions and marker when provider data is merged for $name",
		async ({ value, expectedAlt, expectedCaption }) => {
			const local = mockProvider({
				id: "01ABC",
				filename: "photo.jpg",
				mimeType: "image/jpeg",
				width: 1200,
				height: 800,
				blurhash: "hash",
				dominantColor: "#112233",
				alt: "Provider alt text",
				caption: "Provider caption",
				meta: {
					storageKey: "01ABC.jpg",
					caption: "Provider meta caption",
					providerOnly: "retained",
				},
			});
			const input = { provider: "local", id: "01ABC", ...value };

			const result = await normalizeMediaValue(input, getProvider({ local }));
			expect(result).toMatchObject({
				width: 1200,
				height: 800,
				blurhash: "hash",
				dominantColor: "#112233",
				mimeType: "image/jpeg",
				meta: {
					preserveDescriptions: true,
					storageKey: "01ABC.jpg",
					providerOnly: "retained",
				},
			});
			if (expectedAlt === undefined) expect(result).not.toHaveProperty("alt");
			else expect(result?.alt).toBe(expectedAlt);
			expect(result).not.toHaveProperty("filename");
			if (expectedCaption === undefined) expect(result).not.toHaveProperty("caption");
			else expect(result?.caption).toBe(expectedCaption);
			expect(result?.meta).not.toHaveProperty("caption", "Provider meta caption");

			const repeated = await normalizeMediaValue(result, getProvider({ local }));
			expect(local.get).toHaveBeenCalledTimes(1);
			expect(repeated).toMatchObject({ meta: { preserveDescriptions: true } });
			if (expectedAlt === undefined) expect(repeated).not.toHaveProperty("alt");
			else expect(repeated?.alt).toBe(expectedAlt);
			expect(repeated).not.toHaveProperty("filename");
			if (expectedCaption === undefined) expect(repeated).not.toHaveProperty("caption");
			else expect(repeated?.caption).toBe(expectedCaption);
		},
	);

	it("preserves an explicit entry filename and does not backfill it on refresh", async () => {
		const local = mockProvider({
			id: "01ABC",
			filename: "library-name.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			meta: { storageKey: "01ABC.jpg" },
		});
		const input = {
			provider: "local",
			id: "01ABC",
			filename: "entry-name.jpg",
			meta: { preserveDescriptions: true },
		};

		const result = await normalizeMediaValue(input, getProvider({ local }));
		expect(result).toMatchObject({ filename: "entry-name.jpg", mimeType: "image/jpeg" });
		const repeated = await normalizeMediaValue(result, getProvider({ local }));
		expect(repeated).toMatchObject({ filename: "entry-name.jpg" });
	});

	it.each(["Usage credit", ""])(
		"keeps legacy metadata consistent with caller caption %j",
		async (caption) => {
			const local = mockProvider({
				id: "01ABC",
				filename: "photo.jpg",
				mimeType: "image/jpeg",
				caption: "Library credit",
				meta: { storageKey: "01ABC.jpg", caption: "Library credit" },
			});
			const result = await normalizeMediaValue(
				{ id: "01ABC", caption, meta: { caption: "Old credit" } },
				getProvider({ local }),
			);
			expect(result).toMatchObject({ caption, meta: { caption, storageKey: "01ABC.jpg" } });
		},
	);

	it("promotes legacy metadata captions without a provider lookup", async () => {
		const value = {
			id: "01ABC",
			provider: "local",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			blurhash: "hash",
			dominantColor: "#112233",
			meta: { storageKey: "01ABC.jpg", caption: "Legacy credit" },
		};
		const lookup = vi.fn();
		expect(await normalizeMediaValue(value, lookup)).toMatchObject({
			caption: "Legacy credit",
			meta: value.meta,
		});
		expect(lookup).not.toHaveBeenCalled();
		expect(value).not.toHaveProperty("caption");
	});

	it("synchronizes caption metadata in complete snapshots", async () => {
		const lookup = vi.fn();
		const result = await normalizeMediaValue(
			{
				id: "01ABC",
				provider: "local",
				filename: "photo.jpg",
				mimeType: "image/jpeg",
				width: 1200,
				height: 800,
				blurhash: "hash",
				dominantColor: "#112233",
				caption: "",
				meta: { storageKey: "01ABC.jpg", caption: "Old credit" },
			},
			lookup,
		);
		expect(result).toMatchObject({ caption: "", meta: { caption: "" } });
		expect(lookup).not.toHaveBeenCalled();
	});

	it("keeps external captions without a provider lookup", async () => {
		const value = {
			provider: "external",
			id: "",
			src: "https://example.com/photo.jpg",
			caption: "Credit",
		};
		expect(await normalizeMediaValue(value, getProvider({}))).toEqual(value);
	});

	it("returns null for null input", async () => {
		const result = await normalizeMediaValue(null, getProvider({}));
		expect(result).toBeNull();
	});

	it("returns null for undefined input", async () => {
		const result = await normalizeMediaValue(undefined, getProvider({}));
		expect(result).toBeNull();
	});

	it.each(["", "   "])(
		"returns null for an empty string (%j) without asking a provider",
		async (value) => {
			const local = mockProvider();
			const result = await normalizeMediaValue(value, getProvider({ local }));
			expect(result).toBeNull();
			expect(local.get).not.toHaveBeenCalled();
		},
	);

	it("converts bare HTTP URL to external MediaValue", async () => {
		const result = await normalizeMediaValue("https://example.com/photo.jpg", getProvider({}));
		expect(result).toEqual({
			provider: "external",
			id: "",
			src: "https://example.com/photo.jpg",
		});
	});

	it("converts bare HTTPS URL to external MediaValue", async () => {
		const result = await normalizeMediaValue("http://example.com/photo.jpg", getProvider({}));
		expect(result).toEqual({
			provider: "external",
			id: "",
			src: "http://example.com/photo.jpg",
		});
	});

	it.each([
		{
			name: "prefers src when both URLs exist",
			value: {
				src: "https://media.example/source.jpg",
				previewUrl: "https://media.example/preview.jpg",
			},
			expectedSrc: "https://media.example/source.jpg",
		},
		{
			name: "promotes previewUrl when src is missing",
			value: { previewUrl: "https://media.example/preview.jpg" },
			expectedSrc: "https://media.example/preview.jpg",
		},
		{
			name: "does not invent a missing URL",
			value: {},
			expectedSrc: undefined,
		},
	])("canonicalizes legacy external URL media and $name", async ({ value, expectedSrc }) => {
		const providerLookup = vi.fn();
		const result = await normalizeMediaValue(
			{
				id: "",
				provider: "external-url",
				filename: "legacy.jpg",
				mimeType: "image/jpeg",
				...value,
			},
			providerLookup,
		);

		expect(result).toMatchObject({
			id: "",
			provider: "external",
			filename: "legacy.jpg",
			mimeType: "image/jpeg",
		});
		expect(result?.src).toBe(expectedSrc);
		expect(providerLookup).not.toHaveBeenCalled();
	});

	it("converts bare local media ID to full local MediaValue when provider resolves it", async () => {
		const providerItem: MediaProviderItem = {
			id: "01KRZKN0BK219P9HBMPYYGYRHY",
			filename: "photo.png",
			mimeType: "image/png",
			width: 1024,
			height: 768,
			alt: "A photo",
			caption: "Photo credit",
			meta: { storageKey: "uploads/photo.png" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue("01KRZKN0BK219P9HBMPYYGYRHY", getProvider({ local }));

		expect(local.get).toHaveBeenCalledWith("01KRZKN0BK219P9HBMPYYGYRHY");
		expect(result).toEqual({
			provider: "local",
			id: "01KRZKN0BK219P9HBMPYYGYRHY",
			filename: "photo.png",
			mimeType: "image/png",
			width: 1024,
			height: 768,
			alt: "A photo",
			caption: "Photo credit",
			meta: { storageKey: "uploads/photo.png" },
		});
	});

	it("converts bare internal media URL to full local MediaValue via provider", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			alt: "A photo",
			caption: "Photo credit",
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue(
			"/_emdash/api/media/file/01ABC.jpg",
			getProvider({ local }),
		);

		expect(local.get).toHaveBeenCalledWith("01ABC.jpg");
		expect(result).toEqual({
			provider: "local",
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			alt: "A photo",
			caption: "Photo credit",
			meta: { storageKey: "01ABC.jpg" },
		});
	});

	it("falls back to external for internal URL when local provider unavailable", async () => {
		const result = await normalizeMediaValue("/_emdash/api/media/file/01ABC.jpg", getProvider({}));
		expect(result).toEqual({
			provider: "external",
			id: "",
			src: "/_emdash/api/media/file/01ABC.jpg",
		});
	});

	it("falls back to external for internal URL when provider.get returns null", async () => {
		const local = mockProvider(null);
		const result = await normalizeMediaValue(
			"/_emdash/api/media/file/01ABC.jpg",
			getProvider({ local }),
		);
		expect(result).toEqual({
			provider: "external",
			id: "",
			src: "/_emdash/api/media/file/01ABC.jpg",
		});
	});

	it("fills missing dimensions from local provider", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue(
			{
				provider: "local",
				id: "01ABC",
				alt: "My photo",
				meta: { storageKey: "01ABC.jpg" },
			},
			getProvider({ local }),
		);

		expect(local.get).toHaveBeenCalledWith("01ABC");
		expect(result).toMatchObject({
			provider: "local",
			id: "01ABC",
			width: 1200,
			height: 800,
			alt: "My photo",
			meta: { storageKey: "01ABC.jpg" },
		});
	});

	it("fills missing storageKey from local provider", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue(
			{
				provider: "local",
				id: "01ABC",
				width: 1200,
				height: 800,
			},
			getProvider({ local }),
		);

		expect(local.get).toHaveBeenCalledWith("01ABC");
		expect(result).toMatchObject({
			provider: "local",
			id: "01ABC",
			meta: { storageKey: "01ABC.jpg" },
		});
	});

	it("fills missing mimeType and filename from local provider", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue(
			{
				provider: "local",
				id: "01ABC",
				width: 1200,
				height: 800,
				meta: { storageKey: "01ABC.jpg" },
			},
			getProvider({ local }),
		);

		expect(result).toMatchObject({
			filename: "photo.jpg",
			mimeType: "image/jpeg",
		});
	});

	it("fills dimensions from external provider", async () => {
		const providerItem: MediaProviderItem = {
			id: "cf-abc123",
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			width: 1920,
			height: 1080,
			meta: { variants: ["public"] },
		};
		const cfImages = mockProvider(providerItem);

		const result = await normalizeMediaValue(
			{
				provider: "cloudflare-images",
				id: "cf-abc123",
				alt: "Hero banner",
				previewUrl: "https://imagedelivery.net/hash/cf-abc123/w=400",
			},
			getProvider({ "cloudflare-images": cfImages }),
		);

		expect(cfImages.get).toHaveBeenCalledWith("cf-abc123");
		expect(result).toMatchObject({
			provider: "cloudflare-images",
			id: "cf-abc123",
			width: 1920,
			height: 1080,
			alt: "Hero banner",
			previewUrl: "https://imagedelivery.net/hash/cf-abc123/w=400",
		});
	});

	it("still calls the provider to backfill LQIP for images even when dimensions are present", async () => {
		const cfImages = mockProvider(null);

		const value = {
			provider: "cloudflare-images",
			id: "cf-abc123",
			width: 1920,
			height: 1080,
			filename: "hero.jpg",
			mimeType: "image/jpeg",
			alt: "Hero banner",
			previewUrl: "https://imagedelivery.net/hash/cf-abc123/w=400",
			meta: { variants: ["public"] },
		};

		const result = await normalizeMediaValue(value, getProvider({ "cloudflare-images": cfImages }));

		// blurhash/dominantColor are missing → provider is consulted to backfill
		// them (e.g. records saved before LQIP, or rows that gained a blurhash
		// later). Provider.get returns null here, so the value is unchanged.
		expect(cfImages.get).toHaveBeenCalledWith("cf-abc123");
		expect(result).toEqual(value);
	});

	it("backfills blurhash and dominantColor from the provider when only LQIP is missing", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4",
			dominantColor: "#112233",
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		// Fully populated article row except for LQIP — gain from finding #3:
		// the provider is now consulted so the blurhash backfill runs.
		const result = await normalizeMediaValue(
			{
				provider: "local",
				id: "01ABC",
				width: 1200,
				height: 800,
				filename: "photo.jpg",
				mimeType: "image/jpeg",
				meta: { storageKey: "01ABC.jpg" },
			},
			getProvider({ local }),
		);

		expect(local.get).toHaveBeenCalledWith("01ABC");
		expect(result).toMatchObject({
			blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4",
			dominantColor: "#112233",
		});
	});

	it("preserves caller alt over provider alt", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			alt: "Provider alt text",
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue(
			{
				provider: "local",
				id: "01ABC",
				alt: "User alt text",
			},
			getProvider({ local }),
		);

		expect(result!.alt).toBe("User alt text");
	});

	it("uses provider alt when caller alt is not set", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			alt: "Provider alt text",
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue(
			{
				provider: "local",
				id: "01ABC",
			},
			getProvider({ local }),
		);

		expect(result!.alt).toBe("Provider alt text");
	});

	it("returns value as-is for unknown provider", async () => {
		const value = {
			provider: "some-unknown-provider",
			id: "item-123",
			width: 800,
			height: 600,
			alt: "Some image",
		};

		const result = await normalizeMediaValue(value, getProvider({}));
		expect(result).toEqual(value);
	});

	it("does not fail when provider.get returns null", async () => {
		const local = mockProvider(null);

		const value = {
			provider: "local",
			id: "01ABC",
			alt: "My photo",
		};

		const result = await normalizeMediaValue(value, getProvider({ local }));
		expect(result).toEqual(value);
	});

	it("does not fail when provider has no get method", async () => {
		const local: MediaProvider = {
			list: vi.fn().mockResolvedValue({ items: [] }),
			getEmbed: vi.fn().mockReturnValue({ type: "image", src: "/test" }),
			// no get method
		};

		const value = {
			provider: "local",
			id: "01ABC",
			alt: "My photo",
		};

		const result = await normalizeMediaValue(value, getProvider({ local }));
		expect(result).toEqual(value);
	});

	it("returns external value with src as-is (no dimension detection)", async () => {
		const value = {
			provider: "external",
			id: "",
			src: "https://example.com/photo.jpg",
			alt: "A photo",
			width: 800,
			height: 600,
		};

		const result = await normalizeMediaValue(value, getProvider({}));
		expect(result).toEqual(value);
	});

	it("does not call provider for external values without dimensions", async () => {
		const value = {
			provider: "external",
			id: "",
			src: "https://example.com/photo.jpg",
			alt: "A photo",
		};

		const result = await normalizeMediaValue(value, getProvider({}));
		expect(result).toEqual(value);
	});

	it("strips src from local media values", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue(
			{
				provider: "local",
				id: "01ABC",
				src: "/_emdash/api/media/file/01ABC.jpg",
				alt: "My photo",
				width: 1200,
				height: 800,
				meta: { storageKey: "01ABC.jpg" },
			},
			getProvider({ local }),
		);

		// src should be removed for local media - it's derived at display time
		expect(result!.src).toBeUndefined();
	});

	it("defaults provider to local when not specified", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue({ id: "01ABC" }, getProvider({ local }));

		expect(result!.provider).toBe("local");
		expect(local.get).toHaveBeenCalledWith("01ABC");
	});

	it("copies blurhash and dominantColor from local provider to top-level", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
			dominantColor: "#aabbcc",
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		// Missing filename/mimeType triggers the provider lookup.
		const result = await normalizeMediaValue(
			{
				provider: "local",
				id: "01ABC",
				width: 1200,
				height: 800,
				meta: { storageKey: "01ABC.jpg" },
			},
			getProvider({ local }),
		);

		expect(result).toMatchObject({
			provider: "local",
			id: "01ABC",
			blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
			dominantColor: "#aabbcc",
		});
	});

	it("copies blurhash and dominantColor when resolving a bare local media ID", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.png",
			mimeType: "image/png",
			width: 1024,
			height: 768,
			blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4",
			dominantColor: "#112233",
			meta: { storageKey: "01ABC.png" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue("01ABC", getProvider({ local }));

		expect(result).toMatchObject({
			provider: "local",
			id: "01ABC",
			blurhash: "L6PZfSi_.AyE_3t7t7R**0o#DgR4",
			dominantColor: "#112233",
		});
	});

	it("preserves caller-supplied blurhash over provider value", async () => {
		const providerItem: MediaProviderItem = {
			id: "01ABC",
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			width: 1200,
			height: 800,
			blurhash: "PROVIDER_HASH",
			dominantColor: "#000000",
			meta: { storageKey: "01ABC.jpg" },
		};
		const local = mockProvider(providerItem);

		const result = await normalizeMediaValue(
			{
				provider: "local",
				id: "01ABC",
				blurhash: "CALLER_HASH",
				dominantColor: "#ffffff",
			},
			getProvider({ local }),
		);

		expect(result!.blurhash).toBe("CALLER_HASH");
		expect(result!.dominantColor).toBe("#ffffff");
	});

	it("handles provider.get throwing gracefully", async () => {
		const local: MediaProvider = {
			list: vi.fn().mockResolvedValue({ items: [] }),
			get: vi.fn().mockRejectedValue(new Error("DB error")),
			getEmbed: vi.fn().mockReturnValue({ type: "image", src: "/test" }),
		};

		const value = {
			provider: "local",
			id: "01ABC",
			alt: "My photo",
		};

		const result = await normalizeMediaValue(value, getProvider({ local }));
		expect(result).toEqual(value);
	});
});
