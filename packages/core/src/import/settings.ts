/**
 * Site settings import functions
 *
 * Import site settings from WordPress (title, tagline, logo, favicon)
 * into EmDash's site settings (the `site:*` options read by
 * `getSiteSettings()` and the templates).
 */

import type { Kysely } from "kysely";

import { OptionsRepository } from "../database/repositories/options.js";
import type { Database } from "../database/types.js";
import { invalidateSiteSettingsCache } from "../settings/index.js";
import type { SiteSettings } from "../settings/types.js";

/** Options key prefix used by the site settings module (`settings/index.ts`). */
const SETTINGS_PREFIX = "site:";

/**
 * Site settings analysis from import source
 */
export interface SiteSettingsAnalysis {
	/** Site title */
	title?: string;
	/** Site tagline/description */
	tagline?: string;
	/** Custom logo (source URL + WP attachment ID) */
	logo?: { url: string; id?: number };
	/** Favicon/site icon (source URL + WP attachment ID) */
	favicon?: { url: string; id?: number };
}

/**
 * Result of site settings import
 */
export interface SettingsImportResult {
	/** Settings that were applied */
	applied: string[];
	/** Settings that were skipped (already set) */
	skipped: string[];
	/** Errors encountered */
	errors: Array<{ setting: string; error: string }>;
}

/**
 * Resolved EmDash media IDs for the logo/favicon source URLs.
 * The caller side-loads the files (they need storage access) and
 * passes the resulting media IDs here.
 */
export interface SettingsMediaIds {
	logoMediaId?: string;
	faviconMediaId?: string;
}

/**
 * Import site settings from analysis into EmDash site settings.
 *
 * Writes the `site:*` options consumed by `getSiteSettings()` and
 * invalidates the settings cache. Logo/favicon are only applied when
 * the caller resolved them to EmDash media IDs.
 *
 * @param settings - Site settings analysis
 * @param db - Database connection
 * @param overwrite - Whether to overwrite existing settings (a fresh
 *   site's seed already sets title/tagline, so migrations pass true)
 * @param media - Resolved media IDs for logo/favicon
 */
export async function importSiteSettings(
	settings: SiteSettingsAnalysis,
	db: Kysely<Database>,
	overwrite = false,
	media: SettingsMediaIds = {},
): Promise<SettingsImportResult> {
	const result: SettingsImportResult = {
		applied: [],
		skipped: [],
		errors: [],
	};

	const updates: Array<{ setting: keyof SiteSettings; value: unknown }> = [];
	if (settings.title) {
		updates.push({ setting: "title", value: settings.title });
	}
	if (settings.tagline) {
		updates.push({ setting: "tagline", value: settings.tagline });
	}
	if (media.logoMediaId) {
		updates.push({ setting: "logo", value: { mediaId: media.logoMediaId } });
	}
	if (media.faviconMediaId) {
		updates.push({ setting: "favicon", value: { mediaId: media.faviconMediaId } });
	}

	if (updates.length === 0) {
		return result;
	}

	const options = new OptionsRepository(db);
	try {
		for (const { setting, value } of updates) {
			try {
				const key = `${SETTINGS_PREFIX}${setting}`;
				if (!overwrite) {
					const existing = await options.get(key);
					if (existing !== null) {
						result.skipped.push(setting);
						continue;
					}
				}
				await options.set(key, value);
				result.applied.push(setting);
			} catch (error) {
				result.errors.push({
					setting,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	} finally {
		if (result.applied.length > 0) {
			invalidateSiteSettingsCache();
		}
	}

	return result;
}

const WORDPRESS_NAMED_ENTITIES = new Map<string, string>([
	["amp", "&"],
	["AMP", "&"],
	["apos", "'"],
	["gt", ">"],
	["GT", ">"],
	["lt", "<"],
	["LT", "<"],
	["nbsp", "\u00a0"],
	["quot", '"'],
	["QUOT", '"'],
	["copy", "\u00a9"],
	["COPY", "\u00a9"],
	["reg", "\u00ae"],
	["REG", "\u00ae"],
	["trade", "\u2122"],
	["hellip", "\u2026"],
	["ndash", "\u2013"],
	["mdash", "\u2014"],
	["lsquo", "\u2018"],
	["rsquo", "\u2019"],
	["ldquo", "\u201c"],
	["rdquo", "\u201d"],
	["laquo", "\u00ab"],
	["raquo", "\u00bb"],
	["bull", "\u2022"],
	["middot", "\u00b7"],
]);

function decodeWordPressText(value: string): string {
	return value.replace(
		/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi,
		(
			match,
			decimal: string | undefined,
			hexadecimal: string | undefined,
			named: string | undefined,
		) => {
			if (named) return WORDPRESS_NAMED_ENTITIES.get(named) ?? match;
			const codePoint = Number.parseInt(decimal ?? hexadecimal ?? "", hexadecimal ? 16 : 10);
			return Number.isSafeInteger(codePoint) &&
				codePoint > 0 &&
				codePoint <= 0x10ffff &&
				!(codePoint >= 0xd800 && codePoint <= 0xdfff)
				? String.fromCodePoint(codePoint)
				: match;
		},
	);
}

/**
 * Parse site settings from WordPress plugin options response
 */
export function parseSiteSettingsFromPlugin(
	options: Record<string, unknown>,
): SiteSettingsAnalysis {
	const settings: SiteSettingsAnalysis = {};

	if (typeof options.blogname === "string" && options.blogname.trim() !== "") {
		settings.title = decodeWordPressText(options.blogname);
	}
	if (typeof options.blogdescription === "string" && options.blogdescription.trim() !== "") {
		settings.tagline = decodeWordPressText(options.blogdescription);
	}

	if (typeof options.custom_logo_url === "string" && options.custom_logo_url !== "") {
		settings.logo = {
			url: options.custom_logo_url,
			id: typeof options.custom_logo === "number" ? options.custom_logo : undefined,
		};
	}
	if (typeof options.site_icon_url === "string" && options.site_icon_url !== "") {
		settings.favicon = {
			url: options.site_icon_url,
			id: typeof options.site_icon === "number" ? options.site_icon : undefined,
		};
	}

	return settings;
}
