import { Role } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GET as getIcon } from "../../../src/astro/routes/api/admin/plugins/marketplace/[id]/icon.js";
import { GET as getThumbnail } from "../../../src/astro/routes/api/admin/themes/marketplace/[id]/thumbnail.js";
import { createMarketplaceClient } from "../../../src/plugins/marketplace.js";

const MARKETPLACE = "https://marketplace.example.com";
const IDS = ["seo-plugin", "@scope/name", "a?b#c", "100%", "über", "c++:x"];
const REJECTED = ["", ".", "..", "a\\b"];

function recordFetch(): string[] {
	const urls: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: unknown) => {
			urls.push(String(input));
			return new Response("{}", { status: 404 });
		}),
	);
	return urls;
}

/** The decoded path segments of `url` after the marketplace origin. */
function segments(url: string): string[] {
	const parsed = new URL(url);
	expect(parsed.origin).toBe(MARKETPLACE);
	return parsed.pathname.split("/").slice(1).map(decodeURIComponent);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("marketplace client URLs", () => {
	const client = createMarketplaceClient(MARKETPLACE);

	const calls: [string, (id: string) => Promise<unknown>, (id: string) => string[]][] = [
		["getPlugin", (id) => client.getPlugin(id), (id) => ["api", "v1", "plugins", id]],
		[
			"getVersions",
			(id) => client.getVersions(id),
			(id) => ["api", "v1", "plugins", id, "versions"],
		],
		[
			"downloadBundle",
			(id) => client.downloadBundle(id, id),
			(id) => ["api", "v1", "plugins", id, "versions", id, "bundle"],
		],
		[
			"reportInstall",
			(id) => client.reportInstall(id, "1.0.0"),
			(id) => ["api", "v1", "plugins", id, "installs"],
		],
		["getTheme", (id) => client.getTheme(id), (id) => ["api", "v1", "themes", id]],
	];

	describe.each(calls)("%s", (_, call, expected) => {
		it.each(IDS)("sends %j as one path segment", async (id) => {
			const urls = recordFetch();
			await call(id).catch(() => {});
			expect(urls.length).toBeGreaterThan(0);
			expect(segments(urls[0]!)).toEqual(expected(id));
		});

		it.each(REJECTED)("sends no request for %j", async (id) => {
			const urls = recordFetch();
			await call(id).catch(() => {});
			expect(urls).toEqual([]);
		});
	});
});

function routeContext(id: string): APIContext {
	return {
		params: { id },
		url: new URL("http://site.test/?w=64"),
		locals: {
			emdash: { db: {}, config: { marketplace: MARKETPLACE } },
			user: { id: "editor-1", role: Role.EDITOR },
		},
	} as unknown as APIContext;
}

describe.each([
	["plugin icon", getIcon, (id: string) => ["api", "v1", "plugins", id, "icon"]],
	["theme thumbnail", getThumbnail, (id: string) => ["api", "v1", "themes", id, "thumbnail"]],
])("marketplace %s proxy URL", (_, handler, expected) => {
	it.each(IDS)("sends %j as one path segment", async (id) => {
		const urls = recordFetch();
		await handler(routeContext(id));
		expect(urls).toHaveLength(1);
		expect(segments(urls[0]!)).toEqual(expected(id));
		expect(new URL(urls[0]!).search).toBe("?w=64");
	});
});

describe.each([
	["getPlugin", (id: string) => createMarketplaceClient(MARKETPLACE).getPlugin(id)],
	["getVersions", (id: string) => createMarketplaceClient(MARKETPLACE).getVersions(id)],
	[
		"downloadBundle",
		(id: string) => createMarketplaceClient(MARKETPLACE).downloadBundle(id, "1.0.0"),
	],
	["getTheme", (id: string) => createMarketplaceClient(MARKETPLACE).getTheme(id)],
])("marketplace client %s with an ID that cannot be a path segment", (_, call) => {
	it.each(REJECTED)("reports %j as not found", async (id) => {
		recordFetch();
		await expect(call(id)).rejects.toMatchObject({
			name: "MarketplaceError",
			status: 404,
			code: "NOT_FOUND",
		});
	});
});

it.each(REJECTED)("reportInstall quietly skips %j", async (id) => {
	const urls = recordFetch();
	await expect(createMarketplaceClient(MARKETPLACE).reportInstall(id, "1.0.0")).resolves.toBe(
		undefined,
	);
	expect(urls).toEqual([]);
});

describe.each([
	["plugin icon", getIcon],
	["theme thumbnail", getThumbnail],
])("marketplace %s proxy with an ID that cannot be a path segment", (_, handler) => {
	it.each(REJECTED.filter(Boolean))("answers %j with 404 and no upstream request", async (id) => {
		const urls = recordFetch();
		const response = await handler(routeContext(id));
		expect(response.status).toBe(404);
		expect(urls).toEqual([]);
	});
});
