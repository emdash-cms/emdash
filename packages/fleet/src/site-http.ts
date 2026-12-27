import { z } from "zod";

import { hasControlCharacters, withoutControlCharacters } from "./terminal.js";

export const HEALTH_PATH = "/_emdash/api/health";

const MAX_RESPONSE_BYTES = 64 * 1024;

/** Hosts on this machine: plain HTTP to one of them never crosses a network. */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

const LOOPBACK_IPV4_PATTERN = /^127(?:\.\d{1,3}){3}$/;

/**
 * Whether nobody on the network can read a request to the origin: https, or http
 * on this machine. A name that ends in `.localhost` doesn't count as this
 * machine, because the system's resolver may ask DNS for it.
 */
export function isSecureOrigin(origin: URL): boolean {
	if (origin.protocol === "https:") return true;
	const host = origin.hostname;
	return host === "localhost" || host === "[::1]" || LOOPBACK_IPV4_PATTERN.test(host);
}

// A site chooses its own version and deployment ID. One that holds a control
// character is refused here, so it reaches neither the terminal nor the JSON.
function siteChosen(maxLength: number) {
	return z
		.string()
		.min(1)
		.max(maxLength)
		.refine((value) => !hasControlCharacters(value));
}

export const versionSchema = siteChosen(64);

export const healthSchema = z.object({
	data: z.object({
		product: z.literal("emdash"),
		version: versionSchema,
		deploymentId: siteChosen(128).optional().catch(undefined),
	}),
});

const reportedDeploymentIdSchema = z.object({
	data: z.object({ deploymentId: z.string().min(1) }),
});

/** Whether a health answer names a deployment ID, including one that `healthSchema` leaves out. */
export function reportsDeploymentId(body: unknown): boolean {
	return reportedDeploymentIdSchema.safeParse(body).success;
}

/** An answer that breaks off is a failure, whatever its status said. */
export type Answer = { status: number; body: unknown } | { failure: string };

/**
 * The value as a request sends it in a header: without the tabs, spaces and
 * line breaks at its ends. Other whitespace, such as a no-break space, stays.
 */
export function trimHttpWhitespace(value: string): string {
	let start = 0;
	let end = value.length;
	while (start < end && isHttpWhitespace(value.charCodeAt(start))) start++;
	while (end > start && isHttpWhitespace(value.charCodeAt(end - 1))) end--;
	return value.slice(start, end);
}

function isHttpWhitespace(code: number): boolean {
	return code === 9 || code === 10 || code === 13 || code === 32;
}

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** Whether the name has only the characters that a header name allows. */
export function isHeaderName(name: string): boolean {
	return HEADER_NAME.test(name);
}

/** Whether `fetch` sends the value in a header: no control character but the tab, nothing outside Latin-1. */
export function isHeaderValue(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if ((code < 32 && code !== 9) || code === 127 || code > 255) return false;
	}
	return true;
}

async function readJson(response: Response): Promise<unknown> {
	if (!response.body) return undefined;
	const decoder = new TextDecoder();
	let text = "";
	let bytes = 0;
	for await (const chunk of response.body) {
		bytes += chunk.byteLength;
		if (bytes > MAX_RESPONSE_BYTES) return undefined;
		text += decoder.decode(chunk, { stream: true });
	}
	try {
		return JSON.parse(text + decoder.decode());
	} catch {
		return undefined;
	}
}

// An error without a cause isn't repeated: the runtime then refused a header,
// and its message quotes the header.
function failureReason(error: unknown, timeoutMs: number): string | undefined {
	if (!(error instanceof Error)) return undefined;
	if (error.name === "TimeoutError") return `no answer within ${timeoutMs / 1000} seconds`;
	const cause = error.cause;
	if (!(cause instanceof Error)) return undefined;
	return "code" in cause && typeof cause.code === "string"
		? cause.code
		: withoutControlCharacters(cause.message);
}

/**
 * Sends one request to a site. A response is never followed to another URL: a
 * redirect is an answer like any other. `url` comes from a site's `url` in the
 * config, which has to be https or on this machine, so a token or a stored
 * header in `init` doesn't cross a network in clear text.
 */
export async function send(
	url: URL,
	init: RequestInit,
	timeoutMs: number,
	fetch: typeof globalThis.fetch = globalThis.fetch,
): Promise<Answer> {
	let response: Response;
	try {
		response = await fetch(url, {
			...init,
			redirect: "manual",
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (error) {
		return { failure: failureReason(error, timeoutMs) ?? "the request couldn't be sent" };
	}
	try {
		return { status: response.status, body: await readJson(response) };
	} catch (error) {
		const reason = failureReason(error, timeoutMs) ?? "the connection broke";
		return { failure: `the answer broke off: ${reason}` };
	}
}
