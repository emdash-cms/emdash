const REDACTED = "[redacted]";
// A site or the platform chooses most of what a command prints: control
// characters and bidirectional overrides stay out of a terminal.
const UNPRINTABLE_PATTERN =
	// oxlint-disable-next-line no-control-regex -- control characters are what it removes
	/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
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
		// A short value would blank out ordinary words wherever they appear.
		if (secret && secret.length >= MIN_SECRET_LENGTH) known.add(secret);
	};
	for (const secret of secrets) add(secret);

	const redact = (text: string) => {
		let result = text;
		for (const secret of known) result = result.replaceAll(secret, REDACTED);
		return withoutControlCharacters(result);
	};
	return Object.assign(redact, { add });
}

/** Text that came from a site or the platform, safe to print on a terminal. */
export function withoutControlCharacters(text: string): string {
	return text.replace(UNPRINTABLE_PATTERN, "?");
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
