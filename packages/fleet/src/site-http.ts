import { z } from "zod";

import { hasControlCharacters, withoutControlCharacters } from "./terminal.js";

export const HEALTH_PATH = "/_emdash/api/health";

const MAX_RESPONSE_BYTES = 64 * 1024;

/** Hosts on this machine: plain HTTP to one of them never crosses a network. */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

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

export type Answer =
	| {
			status: number;
			body: unknown;
			/** Why the body couldn't be read, although the status arrived. */
			unread?: string;
	  }
	| {
			failure: string;
			/** Nothing left this machine. `failure` is then a whole sentence that names the address. */
			unsent?: true;
	  };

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

/** Whether a header can carry the value: no line break, no NUL, nothing outside Latin-1. */
export function isHeaderValue(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code === 0 || code === 10 || code === 13 || code > 255) return false;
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

// Undefined when the request was never sent: the runtime then refused the
// address or a header, and its message quotes what it refused.
function failureReason(error: unknown, timeoutMs: number): string | undefined {
	if (!(error instanceof Error)) return undefined;
	if (error.name === "TimeoutError") return `no answer within ${timeoutMs / 1000} seconds`;
	const cause = error.cause;
	if (!(cause instanceof Error)) return undefined;
	return "code" in cause && typeof cause.code === "string"
		? cause.code
		: withoutControlCharacters(cause.message);
}

// Every header a command adds is a credential or travels with one: the token,
// the headers `emdash login` stored, the content type of a body.
function carriesCredentials(init: RequestInit): boolean {
	if (init.body !== undefined && init.body !== null) return true;
	const headers = init.headers;
	if (!headers) return false;
	if (headers instanceof Headers) return !headers.keys().next().done;
	return (Array.isArray(headers) ? headers : Object.keys(headers)).length > 0;
}

/**
 * Sends one request to a site. A response is never followed to another URL: a
 * redirect is an answer like any other. A request that carries a header or a
 * body goes out over HTTPS only, or to this machine.
 */
export async function send(
	url: URL,
	init: RequestInit,
	timeoutMs: number,
	fetch: typeof globalThis.fetch = globalThis.fetch,
): Promise<Answer> {
	if (url.protocol !== "https:" && !LOOPBACK_HOSTS.has(url.hostname) && carriesCredentials(init)) {
		return {
			failure: `${url.origin} isn't an https address, so no token or stored header is sent to it; set the site's url to its https address`,
			unsent: true,
		};
	}
	let response: Response;
	try {
		response = await fetch(url, {
			...init,
			redirect: "manual",
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (error) {
		const reason = failureReason(error, timeoutMs);
		return reason === undefined
			? {
					failure: `the request to ${url.origin} couldn't be built: its address or one of its headers holds something that can't be sent`,
					unsent: true,
				}
			: { failure: reason };
	}
	try {
		return { status: response.status, body: await readJson(response) };
	} catch (error) {
		return {
			status: response.status,
			body: undefined,
			unread: failureReason(error, timeoutMs) ?? "the connection broke",
		};
	}
}
