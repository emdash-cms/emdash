/**
 * Request-time values that name the site use its canonical origin, whatever
 * host the request arrived on.
 */

import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getPublicOrigin } from "../../../src/api/route-utils.js";
import { _forgetSiteUrlSetting } from "../../../src/api/site-origin.js";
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

interface Surface {
	name: string;
	/** Published to visitors and crawlers, so the Site URL comes before `siteUrl`. */
	published?: boolean;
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
		published: true,
		async urls(db, requestUrl, config) {
			const text = await (
				await getRobots(context(db, new URL("/robots.txt", requestUrl), config))
			).text();
			return Array.from(text.matchAll(/^Sitemap:\s*(\S+)/gm), (match) => match[1]!);
		},
	},
	{
		name: "sitemap index",
		published: true,
		async urls(db, requestUrl, config) {
			const text = await (
				await getSitemapIndex(context(db, new URL("/sitemap.xml", requestUrl), config))
			).text();
			return Array.from(text.matchAll(/<loc>([^<]+)<\/loc>/g), (match) => match[1]!);
		},
	},
	{
		name: "admin base URL for emails",
		async urls(db, requestUrl, config) {
			return [await getSiteBaseUrl(db, new Request(requestUrl), config)];
		},
	},
	{
		name: "getPublicOrigin from emdash/api/route-utils",
		async urls(_db, requestUrl, config) {
			return [getPublicOrigin(requestUrl, config)];
		},
	},
];

interface SiteState {
	name: string;
	config: { siteUrl?: string };
	siteUrlSetting?: string;
	/** The origin published output names, when it differs from the canonical one. */
	published?: string;
}

const sites: SiteState[] = [
	{ name: "a configured siteUrl", config: { siteUrl: CANONICAL } },
	{ name: "a stored Site URL", config: {}, siteUrlSetting: CANONICAL },
	{
		name: "a configured siteUrl and a different stored Site URL",
		config: { siteUrl: CANONICAL },
		siteUrlSetting: "https://setting.example.com",
		published: "https://setting.example.com",
	},
];

describe("canonical origin across request-time values", () => {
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
		_forgetSiteUrlSetting();
		invalidateSiteSettingsCache();
	});

	afterEach(async () => {
		_forgetSiteUrlSetting();
		invalidateSiteSettingsCache();
		await teardownTestDatabase(db);
	});

	describe.each(sites)("on a site with $name", (site) => {
		it.each(surfaces)(
			"$name names the canonical origin for a request to another host",
			async (surface) => {
				await runWithContext({ editMode: false, db }, async () => {
					if (site.siteUrlSetting) await setSiteSettings({ url: site.siteUrlSetting }, db);
					const urls = await surface.urls(db, new URL(`${OTHER_HOST}/`), site.config);
					const expected = (surface.published && site.published) || CANONICAL;
					expect(urls.length).toBeGreaterThan(0);
					for (const url of urls) expect(new URL(url).origin).toBe(expected);
				});
			},
		);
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
