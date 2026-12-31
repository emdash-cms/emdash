import transliterate from "@sindresorhus/transliterate";

import { slugify } from "./slugify.js";

// The Combining Diacritical Marks block is where the accents of a decomposed Latin letter live.
// A mark from another script that happens to follow a Latin letter is left alone.
const LATIN_DIACRITICS_PATTERN = /(\p{Script=Latin})[\u0300-\u036f]+/gu;
const NON_ASCII_LATIN_LETTER_PATTERN = /[^\p{ASCII}\P{Script=Latin}]/gu;

/**
 * Spell lowercase Latin text without diacritics: accents are removed and letters with no
 * base form are written out (`đ` → `d`, `ß` → `ss`, `æ` → `ae`). Other scripts are unchanged.
 */
function foldLatin(value: string): string {
	return (
		value
			.normalize("NFD")
			// Accents go before the letter mapping, which would otherwise spell `ä` as `ae`.
			.replace(LATIN_DIACRITICS_PATTERN, "$1")
			.replace(NON_ASCII_LATIN_LETTER_PATTERN, (letter) => transliterate(letter).toLowerCase())
			.normalize("NFC")
	);
}

/**
 * The slug EmDash proposes for a title or label when nobody typed one.
 *
 * Follows `slugify`, except that Latin-script letters lose their diacritics, so
 * `Začínáme s EmDash` becomes `zaciname-s-emdash`. Only for generated slugs: a slug someone
 * typed keeps its accents and never goes through here.
 */
export function generateSlug(text: string, maxLength = 80): string {
	return slugify(foldLatin(text.normalize("NFKC").toLowerCase()), maxLength);
}
