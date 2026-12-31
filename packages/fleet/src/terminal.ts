import type { FleetEnv } from "./env.js";

// C0 controls, DEL and C1 controls, the characters that set or override text
// direction, and the line and paragraph separators.
const CONTROL_CHARACTER = /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u;
const EVERY_CONTROL_CHARACTER = new RegExp(CONTROL_CHARACTER, "gu");

/** Whether the text holds a character that could move the cursor, clear the screen or reorder what is shown. */
export function hasControlCharacters(text: string): boolean {
	return CONTROL_CHARACTER.test(text);
}

/** Text that a site or a platform chose, safe to print: letters of every script stay as they are. */
export function withoutControlCharacters(text: string): string {
	return text.replace(EVERY_CONTROL_CHARACTER, "?");
}

/** A result as JSON that is safe to print. A character that could act on a terminal is escaped, so a parser reads the same text. */
export function printableJson(result: unknown): string {
	return JSON.stringify(result, null, 2).replace(EVERY_CONTROL_CHARACTER, (character) =>
		character === "\n" ? character : `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/**
 * Whether a command prints the sign-in link: what its option says, or without
 * the option, whether a person reads the output. A CI job can run on a
 * pseudo-terminal, and its log keeps every line.
 */
export function printsSignInLink(
	option: boolean | undefined,
	stdout: { isTTY?: boolean },
	env: FleetEnv,
): boolean {
	return option ?? (stdout.isTTY === true && !env.CI);
}
