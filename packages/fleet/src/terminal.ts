// C0 controls, DEL and C1 controls, the characters that set or override text
// direction, and the line and paragraph separators.
const EVERY_CONTROL_CHARACTER = /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;

/** Text that is safe to print: letters of every script stay as they are. */
export function withoutControlCharacters(text: string): string {
	return text.replace(EVERY_CONTROL_CHARACTER, "?");
}

/** A result as JSON that is safe to print. A character that could act on a terminal is escaped, so a parser reads the same text. */
export function printableJson(result: unknown): string {
	return JSON.stringify(result, null, 2).replace(EVERY_CONTROL_CHARACTER, (character) =>
		character === "\n" ? character : `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}
