import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {} }));

import { createMediaProvider as createImagesProvider } from "../../src/media/images-runtime.js";
import { createMediaProvider as createStreamProvider } from "../../src/media/stream-runtime.js";

const ACCOUNT_ID = "abc12345def67890";
const IMAGES_API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/images/v1`;
const STREAM_API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/stream`;
const STREAM_DELIVERY = "https://customer-abc12345.cloudflarestream.com";

const SEGMENT_REJECTED = ["", ".", "..", "a\\b", "a\nb"];
const IMAGE_ID_REJECTED = [...SEGMENT_REJECTED, "a/../b"];

const images = createImagesProvider({
	accountId: ACCOUNT_ID,
	accountHash: "hash",
	apiToken: "token",
});
const stream = createStreamProvider({ accountId: ACCOUNT_ID, apiToken: "token" });

function recordFetch(): string[] {
	const urls: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: unknown) => {
			urls.push(String(input));
			return Response.json({ success: false, errors: [] }, { status: 404 });
		}),
	);
	return urls;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

/** Image IDs and the path they occupy in API and delivery URLs. Custom IDs may contain `/`. */
const IMAGE_IDS: [string, string][] = [
	["plain-id", "plain-id"],
	["01JABCDEF0123456789ABCDEFG", "01JABCDEF0123456789ABCDEFG"],
	["folder/pic.jpg", "folder/pic.jpg"],
	["a/b/c.png", "a/b/c.png"],
	["c++:x@y,z=1", "c++:x@y,z=1"],
	["100%", "100%25"],
	["a?b#c", "a%3Fb%23c"],
	["a b", "a%20b"],
	["über", "%C3%BCber"],
];

describe("cloudflare images API URLs", () => {
	it.each(IMAGE_IDS)("get() requests %j at %s", async (id, path) => {
		const urls = recordFetch();
		await images.get?.(id);
		expect(urls).toEqual([`${IMAGES_API}/${path}`]);
	});

	it.each(IMAGE_IDS)("delete() requests %j at %s", async (id, path) => {
		const urls = recordFetch();
		await images.delete?.(id).catch(() => {});
		expect(urls).toEqual([`${IMAGES_API}/${path}`]);
	});

	it.each(IMAGE_ID_REJECTED)("refuses %j before sending a request", async (id) => {
		const urls = recordFetch();
		await expect(Promise.resolve().then(() => images.get?.(id))).rejects.toThrow(TypeError);
		expect(urls).toEqual([]);
	});
});

describe("cloudflare images delivery URLs", () => {
	it.each(IMAGE_IDS)("thumbnail of %j is delivered at %s", (id, path) => {
		expect(images.getThumbnailUrl!(id)).toBe(
			`https://imagedelivery.net/hash/${path}/w=400,fit=scale-down`,
		);
	});

	it.each(IMAGE_IDS)("embed of %j is delivered at %s", async (id, path) => {
		const embed = await images.getEmbed({ id, provider: "cloudflare-images" }, { width: 300 });
		if (embed.type !== "image") throw new Error("expected an image embed");
		expect(embed.src).toBe(`https://imagedelivery.net/hash/${path}/w=300,fit=scale-down`);
	});

	it.each(IMAGE_ID_REJECTED)("gives no thumbnail URL for %j instead of throwing", (id) => {
		expect(images.getThumbnailUrl!(id)).toBe("");
	});

	it.each([
		["a custom domain", "img.example.com", "https://img.example.com/hash/pic/w=400,fit=scale-down"],
		[
			"a custom domain with the delivery path",
			"example.com/cdn-cgi/imagedelivery",
			"https://example.com/cdn-cgi/imagedelivery/hash/pic/w=400,fit=scale-down",
		],
		[
			"a host with a port",
			"img.example.com:8443",
			"https://img.example.com:8443/hash/pic/w=400,fit=scale-down",
		],
	])("keeps %s as configured", (_, deliveryDomain, expected) => {
		const provider = createImagesProvider({
			accountId: ACCOUNT_ID,
			accountHash: "hash",
			apiToken: "token",
			deliveryDomain,
		});
		expect(provider.getThumbnailUrl!("pic")).toBe(expected);
	});
});

const STREAM_IDS: [string, string][] = [
	["ea95132c15732412d22c1476fa83f27a", "ea95132c15732412d22c1476fa83f27a"],
	["a/b", "a%2Fb"],
	["a?b#c", "a%3Fb%23c"],
	["100%", "100%25"],
	["c++:x", "c%2B%2B%3Ax"],
];

describe("cloudflare stream URLs", () => {
	it.each(STREAM_IDS)("get() requests %j at %s", async (id, path) => {
		const urls = recordFetch();
		await stream.get?.(id);
		expect(urls).toEqual([`${STREAM_API}/${path}`]);
	});

	it.each(STREAM_IDS)("delete() requests %j at %s", async (id, path) => {
		const urls = recordFetch();
		await stream.delete?.(id).catch(() => {});
		expect(urls).toEqual([`${STREAM_API}/${path}`]);
	});

	it.each(SEGMENT_REJECTED)("refuses %j before sending a request", async (id) => {
		const urls = recordFetch();
		await expect(Promise.resolve().then(() => stream.get?.(id))).rejects.toThrow(TypeError);
		expect(urls).toEqual([]);
	});

	it.each(STREAM_IDS)("thumbnail of %j is delivered at %s", (id, path) => {
		expect(stream.getThumbnailUrl!(id, undefined, { width: 320, height: 180 })).toBe(
			`${STREAM_DELIVERY}/${path}/thumbnails/thumbnail.jpg?width=320&height=180`,
		);
	});

	it.each(STREAM_IDS)("fallback player of %j is delivered at %s", async (id, path) => {
		const embed = await stream.getEmbed({ id, provider: "cloudflare-stream" });
		if (embed.type !== "video") throw new Error("expected a video embed");
		expect(embed.src).toBe(`${STREAM_DELIVERY}/${path}/manifest/video.m3u8`);
		expect(embed.poster).toBe(`${STREAM_DELIVERY}/${path}/thumbnails/thumbnail.jpg`);
	});

	it.each(SEGMENT_REJECTED)("gives no thumbnail URL for %j instead of throwing", (id) => {
		expect(stream.getThumbnailUrl!(id)).toBe("");
	});

	it.each([
		["a customer subdomain", "customer-xyz.cloudflarestream.com"],
		["a host with a port", "video.example.com:8443"],
	])("keeps %s as configured", (_, customerSubdomain) => {
		const provider = createStreamProvider({
			accountId: ACCOUNT_ID,
			apiToken: "token",
			customerSubdomain,
		});
		expect(provider.getThumbnailUrl!("vid")).toBe(
			`https://${customerSubdomain}/vid/thumbnails/thumbnail.jpg?width=400`,
		);
	});
});
