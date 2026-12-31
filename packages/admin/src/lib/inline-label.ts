/** A capital after a word's first letter: an acronym or a name, such as SDG, IDs or GitHub. */
const INNER_CAPITAL = /\p{L}\P{Lu}*\p{Lu}/u;
const WORD = /\S+/gu;

/**
 * A collection or taxonomy label as it reads inside a sentence of the admin locale.
 * German capitalizes every noun, so it keeps the label as written; other locales lowercase it,
 * except for acronyms and names with a capital inside.
 */
export function inlineLabel(label: string, locale: string): string {
	if (locale.split("-")[0] === "de") return label;
	return label.replace(WORD, (word) => (INNER_CAPITAL.test(word) ? word : word.toLowerCase()));
}
