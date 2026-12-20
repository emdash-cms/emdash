import { describe, expect, it, vi } from "vitest";

import { indexNowKeyResponse, submitIndexNow } from "../../../src/seo/indexnow.js";

const site = {
	enabled: true,
	staging: false,
	siteUrl: "https://example.com/blog",
	key: "a".repeat(32),
};
const post = {
	collection: "posts",
	id: "1",
	slug: "launch",
	locale: "en",
	urlPattern: null,
	status: "published",
	publishedAt: null,
	routable: true,
	trailingSlash: "always" as const,
};
const publish = { action: "publish" as const, current: post };
const url = "https://example.com/blog/posts/launch/";
function transport(status = 202) {
	return vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));
}

function payload(send: ReturnType<typeof transport>, index = 0): unknown {
	const body = send.mock.calls[index]?.[1]?.body;
	if (typeof body !== "string") throw new Error("Expected JSON request body");
	return JSON.parse(body);
}

describe("IndexNow", () => {
	it("serves only the active key at the host root", async () => {
		const path = `/${site.key}.txt`;
		expect(await indexNowKeyResponse(site, path)?.text()).toBe(site.key);
		expect(indexNowKeyResponse(site, "/blog" + path)).toBeNull();
		expect(indexNowKeyResponse({ ...site, key: "b".repeat(32) }, path)).toBeNull();
		expect(indexNowKeyResponse({ ...site, enabled: false }, path)).toBeNull();
		expect(indexNowKeyResponse(site, "/robots.txt")).toBeNull();
	});

	it.each([
		{ enabled: false },
		{ staging: true },
		{ siteUrl: null },
		{ siteUrl: "http://localhost:4321" },
		{ siteUrl: "https://internal.local" },
		{ siteUrl: "http://127.1" },
		{ siteUrl: "http://192.168.1.1" },
		{ siteUrl: "http://[::1]" },
		{ siteUrl: "https://example.com/?preview=yes" },
	])("skips inactive or private sites %j", async (override) => {
		const send = transport();
		expect(await submitIndexNow({ ...site, ...override }, [publish], null, send)).toBeNull();
		expect(send).not.toHaveBeenCalled();
	});

	it.each([
		{ noIndex: true },
		{ canonical: "/elsewhere" },
		{ canonical: "https://other.example/" },
		{ status: "draft" },
		{ routable: false },
	])("skips ineligible entries %j", async (override) => {
		const send = transport();
		await submitIndexNow(
			site,
			[{ action: "manual", current: { ...post, ...override } }],
			null,
			send,
		);
		expect(send).not.toHaveBeenCalled();
	});

	it("batches changed public URLs and preserves the old slug", async () => {
		const send = transport();
		const result = await submitIndexNow(
			site,
			[
				{ action: "rename", previous: post, current: { ...post, slug: "new" } },
				publish,
				{ action: "update", current: post },
				{ action: "restore", current: post },
			],
			null,
			send,
		);
		expect(result).toMatchObject({ status: 202, pending: [] });
		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith(
			"https://api.indexnow.org/indexnow",
			expect.objectContaining({ method: "POST", redirect: "error" }),
		);
		expect(payload(send)).toEqual({
			host: "example.com",
			key: site.key,
			keyLocation: `https://example.com/${site.key}.txt`,
			urlList: ["https://example.com/blog/posts/new/", url],
		});
	});

	it.each(["trash", "unpublish"] as const)("uses the last public URL on %s", async (action) => {
		const send = transport(200);
		const result = await submitIndexNow(site, [{ action, previous: post }], null, send);
		expect(result?.status).toBe(200);
		expect(payload(send)).toMatchObject({ urlList: [url] });
	});

	it.each([403, 422])("pauses after %i until state is reset", async (status) => {
		const send = transport(status);
		const state = await submitIndexNow(site, [publish], null, send);
		await submitIndexNow(site, [publish], state, send);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it.each(["60", "Thu, 01 Jan 1970 00:01:00 GMT"])(
		"honours Retry-After %s and merges changes",
		async (header) => {
			const send = transport().mockResolvedValueOnce(
				new Response(null, { status: 429, headers: { "Retry-After": header } }),
			);
			const state = await submitIndexNow(site, [publish], null, send, 0);
			const waiting = await submitIndexNow(
				site,
				[{ action: "publish", current: { ...post, slug: "second" } }],
				state,
				send,
				1000,
			);
			expect(send).toHaveBeenCalledTimes(1);
			const result = await submitIndexNow(site, [publish], waiting, send, 60000);
			expect(result?.pending).toEqual([]);
			expect(payload(send, 1)).toMatchObject({
				urlList: [url, "https://example.com/blog/posts/second/"],
			});
		},
	);

	it("discards a previous host's queue and retry deadline", async () => {
		const send = transport();
		await submitIndexNow(
			site,
			[publish],
			{
				origin: "https://old.example.com",
				pending: ["https://old.example.com/old"],
				status: 429,
				retryAt: 60000,
			},
			send,
			0,
		);
		expect(payload(send)).toMatchObject({ urlList: [url] });
	});

	it("filters foreign and credential-bearing URLs on retry", async () => {
		const send = transport();
		await submitIndexNow(
			site,
			[publish],
			{
				origin: "https://example.com",
				pending: [
					"https://other.example.com/old",
					"https://example.com/blog/posts/preview?preview=yes",
				],
				status: 429,
			},
			send,
		);
		expect(payload(send)).toMatchObject({ urlList: [url] });
	});

	it("retains only the unsuccessful batch on a network error", async () => {
		const send = transport()
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
			.mockRejectedValueOnce(new Error("offline"));
		const queued = Array.from({ length: 10_000 }, (_, i) => `https://example.com/blog/posts/${i}/`);
		const state = await submitIndexNow(
			site,
			[publish],
			{ origin: "https://example.com", pending: queued, status: 429 },
			send,
		);
		expect(send).toHaveBeenCalledTimes(2);
		expect(state).toMatchObject({ status: 0, pending: [url] });
	});

	it.each([undefined, "/blog/posts/new/"])(
		"submits both URLs for a single rename with canonical %s",
		async (canonical) => {
			const send = transport();
			await submitIndexNow(
				site,
				[{ action: "rename", previous: post, current: { ...post, slug: "new", canonical } }],
				null,
				send,
			);
			expect(payload(send)).toMatchObject({
				urlList: ["https://example.com/blog/posts/new/", url],
			});
		},
	);

	it("omits the previous URL if it was never public", async () => {
		const send = transport();
		await submitIndexNow(
			site,
			[
				{
					action: "rename",
					previous: { ...post, status: "draft", slug: "private" },
					current: post,
				},
			],
			null,
			send,
		);
		expect(payload(send)).toMatchObject({ urlList: [url] });
	});

	it("does not send a different canonical on the same host", async () => {
		const send = transport();
		await submitIndexNow(
			site,
			[{ action: "publish", current: { ...post, canonical: "https://example.com/other" } }],
			null,
			send,
		);
		expect(send).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		"preserves queued URLs when saving a draft with noIndex=%s",
		async (noIndex) => {
			const send = transport();
			const state = await submitIndexNow(
				site,
				[{ action: "update", current: { ...post, status: "draft", noIndex } }],
				{ origin: "https://example.com", pending: [url], status: 429, retryAt: 100 },
				send,
				200,
			);
			expect(state?.pending).toEqual([url]);
			expect(send).not.toHaveBeenCalled();
		},
	);

	it.each([{ noIndex: true }, { canonical: "https://example.com/other" }])(
		"drops an ineligible URL from the retry batch %j",
		async (override) => {
			const send = transport();
			await submitIndexNow(
				site,
				[
					{ action: "update", current: { ...post, ...override } },
					{ action: "publish", current: { ...post, slug: "other" } },
				],
				{ origin: "https://example.com", pending: [url], status: 429, retryAt: 100 },
				send,
				200,
			);
			expect(payload(send)).toMatchObject({ urlList: ["https://example.com/blog/posts/other/"] });
		},
	);

	it("keeps a matching canonical and omits the default HTTPS port", async () => {
		const send = transport();
		await submitIndexNow(
			{ ...site, siteUrl: "https://example.com:443/blog" },
			[{ action: "publish", current: { ...post, canonical: "/blog/posts/launch/" } }],
			null,
			send,
		);
		expect(payload(send)).toMatchObject({ host: "example.com", urlList: [url] });
	});

	it("removes a queued URL during the wait even without another eligible change", async () => {
		const send = transport();
		const state = await submitIndexNow(
			site,
			[{ action: "update", current: { ...post, noIndex: true } }],
			{ origin: "https://example.com", pending: [url], status: 429, retryAt: 100 },
			send,
			50,
		);
		expect(state).toMatchObject({ pending: [], retryAt: 100 });
		expect(send).not.toHaveBeenCalled();
	});
});

it("submits a newly indexable URL even when the previous revision had noindex", async () => {
	const send = transport();
	await submitIndexNow(
		site,
		[{ action: "rename", previous: { ...post, noIndex: true }, current: post }],
		null,
		send,
	);
	expect(payload(send)).toMatchObject({ urlList: [url] });
});

it("drops the queued old URL when a rename also excludes the entry", async () => {
	const send = transport();
	await submitIndexNow(
		site,
		[
			{ action: "rename", previous: post, current: { ...post, slug: "new", noIndex: true } },
			{ action: "publish", current: { ...post, id: "2", slug: "other" } },
		],
		{ origin: "https://example.com", pending: [url], status: 429 },
		send,
	);
	expect(payload(send)).toMatchObject({ urlList: ["https://example.com/blog/posts/other/"] });
});
