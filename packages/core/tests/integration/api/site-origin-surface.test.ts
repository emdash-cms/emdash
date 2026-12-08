/**
 * Which origin each request-time value names, whatever host the request
 * arrived on: authentication and discovery use the configured origin, else
 * the request's; published output puts the **Site URL** first; emails use the
 * configured origin, then the **Site URL**, then the setup origin.
 */

import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getPublicOrigin } from "../../../src/api/route-utils.js";
import { getSiteBaseUrl } from "../../../src/api/site-url.js";
import { POST as postDeviceCode } from "../../../src/astro/routes/api/oauth/device/code.js";
import { GET as getAuthServer } from "../../../src/astro/routes/api/well-known/oauth-authorization-server.js";
import { GET as getProtectedResource } from "../../../src/astro/routes/api/well-known/oauth-protected-resource.js";
import { GET as getRobots } from "../../../src/astro/routes/robots.txt.js";
import { GET as getSitemapIndex } from "../../../src/astro/routes/sitemap.xml.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import { runWithContext } from "../../../src/request-context.js";
import { invalidateSiteSettingsCache, setSiteSettings } from "../../../src/settings/index.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

const CANONICAL = "https://site.example.com";
const OTHER_HOST = "https://other-host.example.net";

type SurfaceKind = "auth" | "published" | "email";

interface Surface {
	name: string;
	kind: SurfaceKind;
	/** Every URL the response names for the site. */
	urls: (db: Kysely<Database>, requestUrl: URL, config: { siteUrl?: string }) => Promise<string[]>;
}

function context(
	db: Kysely<Database>,
	requestUrl: URL,
	config: { siteUrl?: string },
	init?: RequestInit,
) {
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- routes only read these fields
	return {
		url: requestUrl,
		request: new Request(requestUrl, init),
		locals: { emdash: { db, config } },
	} as unknown as APIContext;
}

const surfaces: Surface[] = [
	{
		name: "OAuth protected-resource metadata",
		kind: "auth",
		async urls(db, requestUrl, config) {
			const body = (await (await getProtectedResource(context(db, requestUrl, config))).json()) as {
				resource: string;
				authorization_servers: string[];
			};
			return [body.resource, ...body.authorization_servers];
		},
	},
	{
		name: "OAuth authorization-server metadata",
		kind: "auth",
		async urls(db, requestUrl, config) {
			const body = (await (await getAuthServer(context(db, requestUrl, config))).json()) as Record<
				string,
				unknown
			>;
			return Object.values(body).filter(
				(value): value is string => typeof value === "string" && value.startsWith("http"),
			);
		},
	},
	{
		name: "device authorization verification URI",
		kind: "auth",
		async urls(db, requestUrl, config) {
			const response = await postDeviceCode(
				context(db, new URL("/_emdash/api/oauth/device/code", requestUrl), config, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ client_id: "cli" }),
				}),
			);
			const body = (await response.json()) as {
				data: { verification_uri: string; verification_uri_complete?: string };
			};
			return [body.data.verification_uri, body.data.verification_uri_complete].filter(
				(value): value is string => typeof value === "string",
			);
		},
	},
	{
		name: "robots.txt sitemap reference",
		kind: "published",
		async urls(db, requestUrl, config) {
			const text = await (
				await getRobots(context(db, new URL("/robots.txt", requestUrl), config))
			).text();
			return Array.from(text.matchAll(/^Sitemap:\s*(\S+)/gm), (match) => match[1]!);
		},
	},
	{
		name: "sitemap index",
		kind: "published",
		async urls(db, requestUrl, config) {
			const text = await (
				await getSitemapIndex(context(db, new URL("/sitemap.xml", requestUrl), config))
			).text();
			return Array.from(text.matchAll(/<loc>([^<]+)<\/loc>/g), (match) => match[1]!);
		},
	},
	{
		name: "admin base URL for emails",
		kind: "email",
		async urls(db, requestUrl, config) {
			return [await getSiteBaseUrl(db, new Request(requestUrl), config)];
		},
	},
	{
		name: "getPublicOrigin from emdash/api/route-utils",
		kind: "auth",
		async urls(_db, requestUrl, config) {
			return [getPublicOrigin(requestUrl, config)];
		},
	},
];

interface SiteState {
	name: string;
	config: { siteUrl?: string };
	siteUrlSetting?: string;
	/** The origin each kind of value names for a request to another host. */
	expected: Record<SurfaceKind, string>;
}

const sites: SiteState[] = [
	{
		name: "a configured siteUrl",
		config: { siteUrl: CANONICAL },
		expected: { auth: CANONICAL, published: CANONICAL, email: CANONICAL },
	},
	{
		name: "a stored Site URL and no configured siteUrl",
		config: {},
		siteUrlSetting: CANONICAL,
		expected: { auth: OTHER_HOST, published: CANONICAL, email: CANONICAL },
	},
	{
		name: "a configured siteUrl and a different stored Site URL",
		config: { siteUrl: CANONICAL },
		siteUrlSetting: "https://setting.example.com",
		expected: { auth: CANONICAL, published: "https://setting.example.com", email: CANONICAL },
	},
];

describe("site origin across request-time values", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		await db
			.updateTable("_emdash_collections")
			.set({ has_seo: 1 })
			.where("slug", "=", "post")
			.execute();
		await new ContentRepository(db).create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			status: "published",
		});
		invalidateSiteSettingsCache();
	});

	afterEach(async () => {
		invalidateSiteSettingsCache();
		await teardownTestDatabase(db);
	});

	describe.each(sites)("on a site with $name", (site) => {
		it.each(surfaces)("$name ($kind) for a request to another host", async (surface) => {
			await runWithContext({ editMode: false, db }, async () => {
				if (site.siteUrlSetting) await setSiteSettings({ url: site.siteUrlSetting }, db);
				const urls = await surface.urls(db, new URL(`${OTHER_HOST}/`), site.config);
				expect(urls.length).toBeGreaterThan(0);
				for (const url of urls) expect(new URL(url).origin).toBe(site.expected[surface.kind]);
			});
		});
	});

	describe("on a site with only a setup origin recorded", () => {
		beforeEach(async () => {
			await new OptionsRepository(db).set("emdash:site_url", CANONICAL);
		});

		it("emails use the setup origin", async () => {
			const baseUrl = await getSiteBaseUrl(db, new Request(`${OTHER_HOST}/`));
			expect(baseUrl).toBe(`${CANONICAL}/_emdash`);
		});

		it.each(surfaces.filter((surface) => surface.name !== "admin base URL for emails"))(
			"$name follows the request host",
			async (surface) => {
				await runWithContext({ editMode: false, db }, async () => {
					const urls = await surface.urls(db, new URL(`${OTHER_HOST}/`), {});
					for (const url of urls) expect(new URL(url).origin).toBe(OTHER_HOST);
				});
			},
		);
	});
});
