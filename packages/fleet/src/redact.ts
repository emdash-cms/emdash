import { withoutControlCharacters } from "./terminal.js";

const REDACTED = "[redacted]";
// A tool's output of several lines stays readable in a step's detail.
const LAYOUT_CHARACTER = /([\t\n])/;
const LINE_BREAK = /[\r\n]/;
const MIN_SECRET_LENGTH = 6;

/** Removes secrets and control characters from text before it is printed or returned. */
export interface Redactor {
	(text: string): string;
	/** Adds a secret that became known during the run, such as a generated key. */
	add(secret: string | undefined): void;
}

export function createRedactor(secrets: Iterable<string | undefined> = []): Redactor {
	const known = new Set<string>();
	const add = (secret: string | undefined) => {
		if (!secret) return;
		// A program that trims the value, as `fetch` does in its error for a header it
		// refuses, prints it without the whitespace at its ends. One that starts each
		// line with its own text, as npm does, or changes the line ends, prints a
		// value of several lines in pieces.
		const lines = secret.split(LINE_BREAK).map((line) => line.trim());
		for (const form of [secret, secret.trim(), ...lines]) {
			// A short value would blank out ordinary words wherever they appear.
			if (form.length >= MIN_SECRET_LENGTH) known.add(form);
		}
	};
	for (const secret of secrets) add(secret);

	const redact = (text: string) => {
		let result = text;
		// A secret that contains another one no longer matches once the other is replaced.
		const longestFirst = [...known].toSorted((a, b) => b.length - a.length);
		for (const secret of longestFirst) result = result.replaceAll(secret, REDACTED);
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
