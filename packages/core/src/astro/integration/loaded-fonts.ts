/**
 * The fonts a site loads, for the visual builder's default font list.
 */

import { FONT_ID } from "@emdash-cms/visual-builder/document";

const CSS_VARIABLE = /^--font-(.+)$/;

/** The admin UI's own font (`--font-emdash`) is not for site content. */
const ADMIN_FONT_ID = "emdash";

/**
 * Font ids for the CSS variables of the fonts a site loads (Astro's `fonts`
 * config). A variable that is not `--font-<id>` with a valid id is left out.
 */
export function loadedFontIds(fonts: unknown): string[] {
	if (!Array.isArray(fonts)) return [];
	const ids: string[] = [];
	const list: unknown[] = fonts;
	for (const font of list) {
		const variable =
			typeof font === "object" && font !== null && "cssVariable" in font
				? font.cssVariable
				: undefined;
		const id = typeof variable === "string" ? CSS_VARIABLE.exec(variable)?.[1] : undefined;
		if (id && FONT_ID.test(id) && id !== ADMIN_FONT_ID && !ids.includes(id)) ids.push(id);
	}
	return ids;
}
