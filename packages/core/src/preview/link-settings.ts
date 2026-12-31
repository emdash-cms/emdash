import type { Kysely } from "kysely";

import { OptionsRepository } from "../database/repositories/options.js";
import type { Database } from "../database/types.js";
import {
	DEFAULT_PREVIEW_LINK_LIFETIME,
	DEFAULT_PREVIEW_LINK_MAX_LIFETIME,
	PREVIEW_LINK_LIFETIMES,
} from "./links.js";

export const PREVIEW_LINK_SETTINGS_OPTION_KEY = "emdash:preview_links";

export interface PreviewLinkSettings {
	/** Seconds a new link lasts when the request doesn't say. */
	defaultLifetime: number;
	/** The longest lifetime a request may ask for, in seconds. */
	maxLifetime: number;
}

export const DEFAULT_PREVIEW_LINK_SETTINGS: PreviewLinkSettings = {
	defaultLifetime: DEFAULT_PREVIEW_LINK_LIFETIME,
	maxLifetime: DEFAULT_PREVIEW_LINK_MAX_LIFETIME,
};

export function isPreviewLinkLifetime(value: unknown): value is number {
	return typeof value === "number" && PREVIEW_LINK_LIFETIMES.some((choice) => choice === value);
}

/** Whether `settings` is a pair of offered lifetimes with the default within the maximum. */
export function isValidPreviewLinkSettings(settings: PreviewLinkSettings): boolean {
	return (
		isPreviewLinkLifetime(settings.defaultLifetime) &&
		isPreviewLinkLifetime(settings.maxLifetime) &&
		settings.defaultLifetime <= settings.maxLifetime
	);
}

export async function getPreviewLinkSettings(db: Kysely<Database>): Promise<PreviewLinkSettings> {
	const stored = await new OptionsRepository(db).get<Partial<PreviewLinkSettings>>(
		PREVIEW_LINK_SETTINGS_OPTION_KEY,
	);
	const settings = { ...DEFAULT_PREVIEW_LINK_SETTINGS, ...stored };
	return isValidPreviewLinkSettings(settings) ? settings : DEFAULT_PREVIEW_LINK_SETTINGS;
}

export async function setPreviewLinkSettings(
	db: Kysely<Database>,
	settings: PreviewLinkSettings,
): Promise<void> {
	await new OptionsRepository(db).set(PREVIEW_LINK_SETTINGS_OPTION_KEY, {
		defaultLifetime: settings.defaultLifetime,
		maxLifetime: settings.maxLifetime,
	});
}
