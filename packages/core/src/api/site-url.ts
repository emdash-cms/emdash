/**
 * Site origin lookups that read the stored settings from the database, for
 * callers off the request hot path (emails, background work). The precedence
 * lives in `site-origin.ts`.
 */

import type { Kysely } from "kysely";

import { OptionsRepository } from "../database/repositories/options.js";
import type { Database } from "../database/types.js";
import {
	getConfiguredOrigin,
	getSiteOrigin,
	resolveSiteOrigin,
	siteUrlSettingOrigin,
	type SiteUrlConfig,
} from "./site-origin.js";

/** The stored `site:url` and setup origin. Skips the read when an origin is configured. */
async function loadStoredSiteOrigins(
	db: Kysely<Database>,
	config: SiteUrlConfig | undefined,
): Promise<{ siteUrlSetting?: unknown; setupUrl?: unknown }> {
	if (getConfiguredOrigin(config)) return {};
	const stored = await new OptionsRepository(db).getMany(["site:url", "emdash:site_url"]);
	return { siteUrlSetting: stored.get("site:url"), setupUrl: stored.get("emdash:site_url") };
}

/** The known site origin including the origin recorded during setup, read from the database. */
export async function loadSiteOrigin(
	db: Kysely<Database>,
	config?: SiteUrlConfig,
): Promise<string | undefined> {
	return resolveSiteOrigin({ config, ...(await loadStoredSiteOrigins(db, config)) });
}

/**
 * The origin chosen for the site: the configured origin, then the **Site URL**.
 * Never the origin recorded during setup, which may be an address the site
 * has since moved away from.
 */
export async function getChosenSiteOrigin(
	db: Kysely<Database>,
	config?: SiteUrlConfig,
): Promise<string | undefined> {
	return (
		getConfiguredOrigin(config) ??
		siteUrlSettingOrigin(await new OptionsRepository(db).get("site:url"))
	);
}

/** The admin base URL (`<origin>/_emdash`) for outbound links such as emails. */
export async function getSiteBaseUrl(
	db: Kysely<Database>,
	request: Request,
	config?: SiteUrlConfig,
): Promise<string> {
	const stored = await loadStoredSiteOrigins(db, config);
	return `${getSiteOrigin(new URL(request.url), config, stored)}/_emdash`;
}
