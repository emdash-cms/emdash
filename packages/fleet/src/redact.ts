import { withoutControlCharacters } from "./terminal.js";

const REDACTED = "[redacted]";
// A tool's output of several lines stays readable in a step's detail.
const LAYOUT_CHARACTER = /([\t\n])/;
const LINE_BREAK = /[\r\n]/;
const MIN_SECRET_LENGTH = 6;
const SECRET_PART = /[ \t]+|\r\n|[\r\n]|./gsu;
const SPACE_OR_LINE_BREAK = /^[ \t\r\n]/;
const SPACES = /^[ \t]/;
// oxlint-disable-next-line no-control-regex -- terminal escape sequences start with the ESC control character
const TERMINAL_CODE = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;
const REGEX_SYNTAX = /[.*+?^${}()|[\]\\]/g;
// pnpm, for one, wraps its error text at 80 columns and indents the next line.
const WRAP = String.raw`(?:\r?\n[ \t]*)?`;
const WRAPPED_SPACES = String.raw`[ \t]*\r?\n[ \t]*`;

/** Removes secrets, terminal colours and control characters from text before it is printed or returned. */
export interface Redactor {
	(text: string): string;
	/** Adds a secret that became known during the run, such as a generated key. */
	add(secret: string | undefined): void;
}

/**
 * Matches the secret also where a tool wrapped its line: a line break and
 * indentation may come before any character that isn't whitespace, or stand
 * for the spaces between two such characters. Other spaces match only
 * themselves. As a wrap next to a line break, they would let the matcher try
 * exponentially many ways through text with many line breaks, and at an end
 * of the secret the wrap would take the line break beside it. For the same
 * reason, a character after spaces that stand for the wrap gets no wrap of its
 * own: the two would match the same text in two ways.
 */
function wrappable(secret: string): RegExp {
	const parts = secret.match(SECRET_PART) ?? [];
	const isText = (part: string | undefined) =>
		part !== undefined && !SPACE_OR_LINE_BREAK.test(part);
	const wrapsItself = (index: number) => {
		const part = parts[index];
		return (
			part !== undefined &&
			SPACES.test(part) &&
			isText(parts[index - 1]) &&
			isText(parts[index + 1])
		);
	};
	const pattern = parts.map((part, index) => {
		if (wrapsItself(index)) return `(?:${part}|${WRAPPED_SPACES})`;
		if (!isText(part)) return part;
		const wrap = index > 0 && !wrapsItself(index - 1) ? WRAP : "";
		return wrap + part.replace(REGEX_SYNTAX, "\\$&");
	});
	return new RegExp(pattern.join(""), "g");
}

export function createRedactor(secrets: Iterable<string | undefined> = []): Redactor {
	const known = new Set<string>();
	let patterns: RegExp[] | undefined;
	const add = (secret: string | undefined) => {
		if (!secret) return;
		// A program that trims the value, as `fetch` does in its error for a header it
		// refuses, prints it without the whitespace at its ends. One that starts each
		// line with its own text, as npm does, or changes the line ends, prints a
		// value of several lines in pieces.
		const lines = secret.split(LINE_BREAK).map((line) => line.trim());
		for (const form of [secret, secret.trim(), ...lines]) {
			// A short value would blank out ordinary words wherever they appear.
			if (form.length >= MIN_SECRET_LENGTH && !known.has(form)) {
				known.add(form);
				patterns = undefined;
			}
		}
	};
	for (const secret of secrets) add(secret);

	const redact = (text: string) => {
		// A secret that contains another one no longer matches once the other is replaced.
		patterns ??= [...known].toSorted((a, b) => b.length - a.length).map(wrappable);
		// A tool can print a colour code inside a secret, which then matches no pattern.
		let result = text.replace(TERMINAL_CODE, "");
		for (const pattern of patterns) result = result.replace(pattern, REDACTED);
		return result
			.split(LAYOUT_CHARACTER)
			.map((part, index) => (index % 2 === 1 ? part : withoutControlCharacters(part)))
			.join("");
	};
	return Object.assign(redact, { add });
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
