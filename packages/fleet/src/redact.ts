import type { FleetEnv } from "./env.js";
import { withoutControlCharacters } from "./terminal.js";

const REDACTED = "[redacted]";
// A tool's output of several lines stays readable in a step's detail.
const LAYOUT_CHARACTER = /([\t\n])/;
const LINE_BREAK = /[\r\n]/;
const MIN_SECRET_LENGTH = 6;
// A long user name with a digit is rather a token than the name of a person.
const TOKEN_NAME = /^(?=.*\d).{16}/s;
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

const PROXY_NAMES = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]);
const HOST_END = /[\s/?#]/;
const ESCAPES = /(?:%[0-9A-Fa-f]{2})+/g;
// A server that isn't one of these, such as SSH or a database, takes no token as the user name.
const TOKEN_SCHEME = /(?:https?|socks\w{0,2})$/i;
const LONGEST_TOKEN_SCHEME = "socks5h".length;

function parserForm(password: string): string {
	const url = new URL("http://proxy.invalid");
	url.password = password;
	return url.password;
}

/**
 * Part of an address's user part as written, as it reads once decoded, and as
 * the parsers print it. `URL` keeps the escapes that are there and adds its own
 * to the rest. The older `url.parse` decodes first and escapes more characters.
 */
function writtenForms(part: string) {
	// Unlike `decodeURIComponent`, this leaves a malformed escape as it is and decodes the others.
	const decoded = part.replace(ESCAPES, (escapes) =>
		Buffer.from(escapes.replaceAll("%", ""), "hex").toString(),
	);
	return {
		decoded,
		all: [part, decoded, parserForm(decoded), parserForm(part), encodeURIComponent(decoded)],
	};
}

/**
 * The secrets in the user part of an address, which is what stands before its
 * `@`, in each form a program can print. A server can take a token as the user
 * name, with no password, an empty one or a placeholder. So a user name counts
 * as a secret when it stands alone or looks like a token. A value too short to
 * be redacted counts only in its place in the address.
 */
function userSecrets(user: string, host: string, takesToken: boolean): string[] {
	const colon = user.indexOf(":");
	const name = writtenForms(colon === -1 ? user : user.slice(0, colon));
	const password = writtenForms(colon === -1 ? "" : user.slice(colon + 1));
	const isToken = (takesToken && password.decoded === "") || TOKEN_NAME.test(name.decoded);
	// What a client sends, and prints in its verbose output, as `Authorization: Basic`.
	const secrets = [Buffer.from(`${name.decoded}:${password.decoded}`).toString("base64")];
	for (const [index, form] of password.all.entries()) {
		const written = name.all[index]!;
		if (isToken) secrets.push(written);
		if (form !== "") secrets.push(form);
		if (form.length < MIN_SECRET_LENGTH && (form !== "" || isToken)) {
			const place = form === "" ? written : `${written}:${form}`;
			if (form !== "") secrets.push(place);
			secrets.push(`${place}@${host.slice(0, MIN_SECRET_LENGTH)}`);
		}
	}
	return secrets;
}

/**
 * The secrets in the addresses inside a value. An address that isn't valid, with
 * a raw `/` or `#` in its password, can't be told from a valid one with an `@`
 * in its path, so both readings of the user part count.
 */
function addressSecrets(value: string, isProxy: boolean): string[] {
	const [first = "", ...afterScheme] = value.trim().split("://");
	const addresses =
		afterScheme.length === 0
			? [{ scheme: "http", rest: isProxy ? first : "" }]
			: afterScheme.map((rest, index) => ({
					scheme: (index === 0 ? first : afterScheme[index - 1]!).slice(-LONGEST_TOKEN_SCHEME),
					rest,
				}));
	return addresses.flatMap(({ scheme, rest }) => {
		const hostEnd = rest.search(HOST_END);
		const authority = hostEnd === -1 ? rest : rest.slice(0, hostEnd);
		const ends = new Set([authority.lastIndexOf("@")]);
		if (isProxy || authority.includes(":")) {
			// What follows a slash is a package's scope, which a proxy's address doesn't have.
			const isScope = (at: number) => !isProxy && rest[at - 1] === "/";
			let end = rest.lastIndexOf("@");
			while (end > 0 && isScope(end)) end = rest.lastIndexOf("@", end - 1);
			ends.add(end);
		}
		return [...ends]
			.filter((end) => end > 0)
			.flatMap((end) =>
				userSecrets(rest.slice(0, end), rest.slice(end + 1), TOKEN_SCHEME.test(scheme)),
			);
	});
}

const isProxyVariable = (name: string) => PROXY_NAMES.has(name.toUpperCase());

/** The secrets in the proxy addresses that the processes of a run get. */
export function proxySecrets(source: FleetEnv = process.env): string[] {
	return Object.entries(source).flatMap(([name, value]) =>
		value !== undefined && isProxyVariable(name) ? addressSecrets(value, true) : [],
	);
}

/**
 * The values of the variables that `--pass-env` passes on, and the secrets in
 * the addresses inside them, such as the proxy variables that package managers
 * have of their own.
 */
export function passedSecrets(passed: Record<string, string>): string[] {
	return Object.entries(passed).flatMap(([name, value]) => [
		value,
		...addressSecrets(value, isProxyVariable(name)),
	]);
}

/** Takes the given secrets out of a text, and those in the addresses of the environment's proxies. */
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
	for (const secret of [...secrets, ...proxySecrets()]) add(secret);

	const redact = (text: string) => {
		patterns ??= Array.from(known, (secret) => wrappable(secret));
		// A tool can print a colour code inside a secret, which then matches no pattern.
		const plain = text.replace(TERMINAL_CODE, "");
		// Each secret is looked up in the whole text: one can contain or overlap another.
		const found = patterns
			.flatMap((pattern) =>
				Array.from(plain.matchAll(pattern), ({ index, 0: { length } }) => [index, index + length]),
			)
			.toSorted(([a = 0], [b = 0]) => a - b);
		let result = "";
		let end = 0;
		for (const [from = 0, to = 0] of found) {
			if (from >= end) result += plain.slice(end, from) + REDACTED;
			end = Math.max(end, to);
		}
		result += plain.slice(end);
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
