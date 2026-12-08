/**
 * `hostFetch` is the one way EmDash server code makes an outbound HTTP
 * request. Every request names a policy for which hosts it may reach, and
 * every request gets the same redirect, size, and time rules.
 *
 * On Node.js, a request to a public host connects only to the addresses that
 * passed validation, on every redirect hop, and the connected address is
 * checked against them. On Cloudflare Workers the platform resolves names
 * itself and does not report the peer address: the host validates the DNS
 * answer and every redirect target, but cannot bind the connection to the
 * validated address.
 */

import {
	getDefaultHostTransport,
	createFetchHostTransport,
	type HostTransport,
} from "./transport.js";
import {
	type DnsResolver,
	parseHttpUrl,
	resolveAndValidateExternalUrlTarget,
	type ResolvedExternalUrlTarget,
	SsrfError,
} from "./validate.js";

/** Any public internet host. Non-public addresses and names are refused. */
export interface PublicHostPolicy {
	readonly kind: "public";
}

/**
 * Hosts the site operator configured, such as a storage endpoint or a
 * registry. The operator chose them, so they may be private or loopback
 * addresses. Redirects must stay within the configured set.
 */
export interface ConfiguredOriginPolicy {
	readonly kind: "configured-origin";
	readonly allows: (url: URL) => boolean;
}

/** A request made for a sandboxed plugin: public hosts it declared. */
export interface PluginHostPolicy {
	readonly kind: "plugin";
	readonly allowedHosts: readonly string[];
}

export type HostFetchPolicy = PublicHostPolicy | ConfiguredOriginPolicy | PluginHostPolicy;

export const PUBLIC_HOSTS: PublicHostPolicy = Object.freeze({ kind: "public" });

/** Allow exactly the origins of the given URLs. */
export function configuredOrigin(...urls: Array<string | URL>): ConfiguredOriginPolicy {
	const origins = new Set(urls.map((url) => new URL(url).origin));
	return { kind: "configured-origin", allows: (url) => origins.has(url.origin) };
}

/** Allow URLs an operator-configured rule accepts, such as image remote patterns. */
export function configuredUrls(allows: (url: URL) => boolean): ConfiguredOriginPolicy {
	return { kind: "configured-origin", allows };
}

export function pluginHosts(allowedHosts: readonly string[]): PluginHostPolicy {
	return { kind: "plugin", allowedHosts };
}

function stripTrailingDots(value: string): string {
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 46) end--;
	return end === value.length ? value : value.slice(0, end);
}

/**
 * Check if a hostname matches any pattern in a plugin's allowed hosts.
 * Patterns: "*" matches all, "*.example.com" matches subdomains AND bare "example.com",
 * "api.example.com" matches exactly.
 */
export function isHostAllowed(host: string, allowedHosts: readonly string[]): boolean {
	const normalizedHost = stripTrailingDots(host.toLowerCase());
	return allowedHosts.some((pattern) => {
		const normalizedPattern = stripTrailingDots(pattern.toLowerCase());
		if (normalizedPattern === "*") return true;
		if (normalizedPattern.startsWith("*.")) {
			const suffix = normalizedPattern.slice(1);
			return normalizedHost.endsWith(suffix) || normalizedHost === normalizedPattern.slice(2);
		}
		return normalizedHost === normalizedPattern;
	});
}

/** Redirects followed when the caller sets no limit; the Fetch standard's limit. */
export const DEFAULT_MAX_REDIRECTS = 20;
/** Total time for a request, including every redirect and the response body. */
export const DEFAULT_TIMEOUT_MS = 900_000;
/** Response body bytes read before the body errors. */
export const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024 * 1024;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
const REQUEST_BODY_HEADERS = [
	"content-encoding",
	"content-language",
	"content-location",
	"content-type",
	"content-length",
];

export interface HostFetchOptions extends Omit<RequestInit, "redirect" | "signal" | "window"> {
	/** "follow" (default) validates and follows each hop; "manual" returns a 3xx; "error" throws on one. */
	redirect?: RequestRedirect;
	signal?: AbortSignal | null;
	maxRedirects?: number;
	maxResponseBytes?: number;
	/** Deadline for the whole request, body included. Null leaves only the caller's signal. */
	timeoutMs?: number | null;
	/** Refuse http: on every hop. */
	httpsOnly?: boolean;
	resolver?: DnsResolver;
	/** Prefix for error messages, such as "Registry artifact". */
	label?: string;
	/** Replaces the transport for address-restricted requests. */
	transport?: HostTransport;
}

const configuredOriginTransport = createFetchHostTransport();

interface ApprovedHop {
	url: URL;
	/** Null when the policy does not restrict addresses. */
	addresses: readonly string[] | null;
}

async function approveHop(
	url: URL,
	policy: HostFetchPolicy,
	options: { httpsOnly: boolean; resolver?: DnsResolver; redirected: boolean },
): Promise<ApprovedHop> {
	const parsed = parseHttpUrl(url);
	if (options.httpsOnly && parsed.protocol !== "https:") {
		throw new SsrfError("Only HTTPS URLs are allowed");
	}
	switch (policy.kind) {
		case "configured-origin":
			if (!policy.allows(parsed)) {
				throw new SsrfError(
					options.redirected
						? `Redirect to ${parsed.origin} leaves the configured origin`
						: `${parsed.origin} is not a configured origin`,
				);
			}
			return { url: parsed, addresses: null };
		case "plugin":
			if (!isHostAllowed(parsed.hostname, policy.allowedHosts)) {
				throw new SsrfError(`Host "${parsed.hostname}" is not an allowed host`);
			}
			break;
		case "public":
			break;
	}
	const target = await resolveAndValidateExternalUrlTarget(parsed, { resolver: options.resolver });
	return { url: target.url, addresses: target.addresses };
}

interface HopRequest {
	method: string | undefined;
	headers: HeadersInit | undefined;
	body: BodyInit | null | undefined;
	signal: AbortSignal | undefined;
	maxResponseBytes: number;
	label: string;
	transport?: HostTransport;
}

async function dispatchHop(hop: ApprovedHop, request: HopRequest): Promise<Response> {
	const transport =
		hop.addresses === null
			? configuredOriginTransport
			: (request.transport ?? (await getDefaultHostTransport()));
	const result = await transport.fetch({
		url: hop.url,
		method: request.method,
		headers: request.headers,
		body: request.body,
		allowedAddresses: hop.addresses ?? [],
		signal: request.signal,
		maxResponseBytes: request.maxResponseBytes,
	});
	if (
		hop.addresses !== null &&
		result.connectedAddress !== null &&
		!hop.addresses.includes(result.connectedAddress)
	) {
		await result.response.body?.cancel().catch(() => undefined);
		throw new SsrfError(`${request.label} transport connected outside the validated address set`);
	}
	return result.response;
}

function readOrAbort(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	signal: AbortSignal | undefined,
): Promise<ReadableStreamReadResult<Uint8Array>> {
	if (!signal) return reader.read();
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		reader
			.read()
			.then(resolve, reject)
			.finally(() => signal.removeEventListener("abort", onAbort));
	});
}

/**
 * Enforce the byte cap and the deadline on a response body. The chunk that
 * crosses the cap is still delivered, so a reader that counts bytes itself
 * can report the overflow; the next read errors.
 */
function limitBody(
	body: ReadableStream<Uint8Array>,
	maxBytes: number,
	label: string,
	signal: AbortSignal | undefined,
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let received = 0;
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				if (received > maxBytes) {
					await reader.cancel().catch(() => undefined);
					reader.releaseLock();
					controller.error(new RangeError(`${label} response exceeds its byte limit`));
					return;
				}
				let result: ReadableStreamReadResult<Uint8Array>;
				try {
					result = await readOrAbort(reader, signal);
				} catch (error) {
					await reader.cancel(error).catch(() => undefined);
					reader.releaseLock();
					controller.error(error);
					return;
				}
				if (result.done) {
					reader.releaseLock();
					controller.close();
					return;
				}
				received += result.value.byteLength;
				controller.enqueue(result.value);
			},
			cancel(reason) {
				return reader.cancel(reason);
			},
		},
		{ highWaterMark: 0 },
	);
}

function finalizeResponse(
	response: Response,
	url: URL,
	redirected: boolean,
	request: HopRequest,
): Response {
	// A transport stand-in that is not a Response has no stream to limit.
	if (!(response instanceof Response)) return response;
	const body =
		response.body && !NULL_BODY_STATUSES.has(response.status)
			? limitBody(response.body, request.maxResponseBytes, request.label, request.signal)
			: null;
	const limited = new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
	Object.defineProperty(limited, "url", { value: url.href });
	Object.defineProperty(limited, "redirected", { value: redirected });
	return limited;
}

function withoutHeaders(headers: HeadersInit | undefined, names: readonly string[]): Headers {
	const next = new Headers(headers);
	for (const name of names) next.delete(name);
	return next;
}

function assertLimit(name: string, value: number): void {
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new TypeError(`Outbound request ${name} is invalid`);
	}
}

function deadlineSignal(
	timeoutMs: number | null,
	signal: AbortSignal | null | undefined,
): AbortSignal | undefined {
	if (timeoutMs === null) return signal ?? undefined;
	const deadline = AbortSignal.timeout(timeoutMs);
	return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

/**
 * Make an outbound HTTP request under `policy`.
 *
 * Every hop is checked against the policy before dispatch. Cross-origin
 * redirects drop credential headers, and 303s (and 301/302 after a POST)
 * become GETs without a body, as in the Fetch standard. The deadline covers
 * every hop and the response body; the byte cap errors the body stream.
 *
 * @throws SsrfError when the policy refuses a hop
 */
export async function hostFetch(
	input: string | URL,
	policy: HostFetchPolicy,
	options: HostFetchOptions = {},
): Promise<Response> {
	const {
		redirect = "follow",
		maxRedirects = DEFAULT_MAX_REDIRECTS,
		maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
		timeoutMs = DEFAULT_TIMEOUT_MS,
		httpsOnly = false,
		resolver,
		label = "Outbound",
		transport,
		signal: callerSignal,
		method: initialMethod,
		headers: initialHeaders,
		body: initialBody,
	} = options;
	assertLimit("redirect limit", maxRedirects);
	assertLimit("response limit", maxResponseBytes);
	if (timeoutMs !== null) assertLimit("timeout", timeoutMs);

	const signal = deadlineSignal(timeoutMs, callerSignal);
	let url = parseHttpUrl(input);
	let method = initialMethod?.toUpperCase();
	let headers = initialHeaders;
	let body = initialBody;
	if (redirect === "follow" && body instanceof ReadableStream) {
		body = new Uint8Array(await new Response(body).arrayBuffer());
	}
	const request: HopRequest = {
		method,
		headers,
		body,
		signal,
		maxResponseBytes,
		label,
		transport,
	};

	for (let hop = 0; ; hop++) {
		signal?.throwIfAborted();
		const approved = await approveHop(url, policy, { httpsOnly, resolver, redirected: hop > 0 });
		const response = await dispatchHop(approved, { ...request, method, headers, body });

		const location = REDIRECT_STATUSES.has(response.status)
			? response.headers.get("location")
			: null;
		if (location === null || redirect === "manual") {
			return finalizeResponse(response, approved.url, hop > 0, request);
		}
		await response.body?.cancel().catch(() => undefined);
		if (redirect === "error") {
			throw new SsrfError(`${label} request was redirected`);
		}
		if (hop >= maxRedirects) {
			throw new SsrfError(`Too many redirects (max ${maxRedirects})`);
		}

		let next: URL;
		try {
			next = new URL(location, approved.url);
		} catch {
			throw new SsrfError("Invalid redirect URL");
		}
		if (
			(response.status === 303 && method !== "HEAD") ||
			((response.status === 301 || response.status === 302) && method === "POST")
		) {
			method = "GET";
			body = undefined;
			headers = withoutHeaders(headers, REQUEST_BODY_HEADERS);
		}
		if (next.origin !== approved.url.origin) {
			headers = withoutHeaders(headers, CREDENTIAL_HEADERS);
		}
		url = next;
	}
}

/**
 * Dispatch one request to a target whose addresses were already validated,
 * without resolving the name again. The response is returned as received,
 * including a 3xx; the caller handles redirects.
 */
export async function fetchResolvedTarget(
	target: ResolvedExternalUrlTarget,
	init: Omit<RequestInit, "redirect" | "window"> = {},
): Promise<Response> {
	const signal = deadlineSignal(DEFAULT_TIMEOUT_MS, init.signal);
	const request: HopRequest = {
		method: init.method?.toUpperCase(),
		headers: init.headers,
		body: init.body,
		signal,
		maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
		label: "Outbound",
	};
	const response = await dispatchHop({ url: target.url, addresses: target.addresses }, request);
	return finalizeResponse(response, target.url, false, request);
}

/**
 * A `fetch` implementation bound to a policy, for libraries that accept one.
 * The library's `redirect` mode is honoured; every hop still goes through
 * the policy.
 */
export function createGuardedFetch(
	policy: HostFetchPolicy,
	defaults: Omit<HostFetchOptions, keyof RequestInit> = {},
): typeof globalThis.fetch {
	return async (input, init) => {
		let url: string | URL;
		let options: HostFetchOptions;
		if (input instanceof Request) {
			url = input.url;
			options = {
				method: input.method,
				headers: input.headers,
				body: input.body ? await input.arrayBuffer() : undefined,
				redirect: input.redirect,
				signal: input.signal,
			};
		} else {
			url = input;
			options = {};
		}
		const { redirect, signal, method, headers, body } = { ...options, ...init };
		return hostFetch(url, policy, {
			...defaults,
			redirect,
			signal,
			method,
			headers,
			body,
		});
	};
}
