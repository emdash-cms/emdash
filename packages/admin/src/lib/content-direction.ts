import { getLocaleDir } from "../locales/config.js";

type Direction = "ltr" | "rtl";

const RTL_SCRIPTS = new Set(["Adlm", "Arab", "Hebr", "Nkoo", "Rohg", "Syrc", "Thaa"]);
const LETTER = /\p{L}/u;
const RTL_LETTER =
	/[\p{Script=Adlam}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Nko}\p{Script=Hanifi_Rohingya}\p{Script=Syriac}\p{Script=Thaana}]/u;

/** A content locale's direction, for any locale a site can use and not only those the admin has. */
function localeDirection(locale: string): Direction {
	try {
		const { script } = new Intl.Locale(locale).maximize();
		return script && RTL_SCRIPTS.has(script) ? "rtl" : "ltr";
	} catch {
		return getLocaleDir(locale);
	}
}

/** Whether `text` has a letter. Without one, `dir="auto"` reads it left to right. */
export function hasLetter(text: string): boolean {
	return LETTER.test(text);
}

/** The direction of `text` by its first letter, as `dir="auto"` reads it. Null without a letter. */
function textDirection(text: string): Direction | null {
	const letter = LETTER.exec(text)?.[0];
	if (!letter) return null;
	return RTL_LETTER.test(letter) ? "rtl" : "ltr";
}

/**
 * The direction an entry reads in: its locale's. A site that configures no content language
 * stores every entry as English whatever language it is in, so there the title says, and the
 * admin's language until there is one.
 */
export function contentDirection({
	locale,
	implicit,
	title,
	adminLocale,
}: {
	locale: string | null | undefined;
	/** The locale is the default of a site that configures none. */
	implicit: boolean;
	title: string;
	adminLocale: string;
}): Direction {
	if (locale && !implicit) return localeDirection(locale);
	return textDirection(title) ?? getLocaleDir(adminLocale);
}
