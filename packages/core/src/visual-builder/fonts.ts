/**
 * The font list the visual builder offers in typography.
 *
 * A font is an identifier, never a CSS font name. The renderer writes it as
 * `var(--font-<id>)`, the variable Astro's font API defines for a loaded font,
 * so a font only works when the site loads it. `sans-serif` and `serif` are
 * generic families and always work.
 *
 * Until an Admin saves a list, the builder offers the fonts the site loads plus
 * the two generic families.
 */

import { FONT_ID } from "@emdash-cms/visual-builder/document";
import { GENERIC_FONT_IDS } from "@emdash-cms/visual-builder/style";
import type { Kysely } from "kysely";

import { OptionsRepository } from "../database/repositories/options.js";
import type { Database } from "../database/types.js";

const FONTS_OPTION = "visual-builder:fonts";

/** Most fonts a site can offer. */
export const MAX_FONTS = 30;

export interface FontList {
	/** The fonts the canvas offers. */
	fonts: string[];
	/** What the list is until an Admin saves one: the loaded fonts, then the generic families. */
	defaults: string[];
	/** Whether an Admin saved a list. */
	custom: boolean;
}

export function defaultFonts(loaded: readonly string[]): string[] {
	return [...loaded.filter((id) => !GENERIC_FONT_IDS.some((g) => g === id)), ...GENERIC_FONT_IDS];
}

/** Why a submitted list is not accepted, or `null` when it is. */
export function fontListProblem(fonts: readonly string[]): string | null {
	if (fonts.length > MAX_FONTS) return `A site can offer at most ${MAX_FONTS} fonts`;
	const bad = fonts.find((id) => !FONT_ID.test(id));
	if (bad !== undefined) {
		return "A font is a lowercase identifier such as \"inter\", not a font name";
	}
	return null;
}

export async function readFontList(
	db: Kysely<Database>,
	loaded: readonly string[],
): Promise<FontList> {
	const defaults = defaultFonts(loaded);
	const stored = await new OptionsRepository(db).get<unknown>(FONTS_OPTION);
	if (!Array.isArray(stored)) return { fonts: defaults, defaults, custom: false };
	const entries: unknown[] = stored;
	const fonts = entries.filter(
		(id): id is string => typeof id === "string" && FONT_ID.test(id),
	);
	return { fonts, defaults, custom: true };
}

/**
 * Save the list. An empty list is not a list: it puts the defaults back.
 * Duplicates are dropped and order is kept.
 */
export async function writeFontList(
	db: Kysely<Database>,
	fonts: readonly string[],
): Promise<void> {
	const options = new OptionsRepository(db);
	const unique = [...new Set(fonts)];
	if (unique.length === 0) {
		await options.delete(FONTS_OPTION);
		return;
	}
	await options.set(FONTS_OPTION, unique);
}
