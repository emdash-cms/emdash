import type {
	ClientRequest,
	IncomingMessage,
	OutgoingHttpHeaders,
	RequestOptions,
} from "node:http";
import type { Socket } from "node:net";
import type { Readable, Transform } from "node:stream";

import type { HostTransport, HostTransportRequest } from "./transport.js";

export type NodeRequestFunction = (
	options: RequestOptions,
	callback: (response: IncomingMessage) => void,
) => ClientRequest;

export interface NodeHostTransportOptions {
	/** Replaces `node:http` / `node:https` `request`, for tests that need a custom TLS trust store. */
	request?: NodeRequestFunction;
	/** Prefix for error messages, such as "Registry artifact". */
	label?: string;
	/** Time allowed to open a connection to one address. */
	connectTimeoutMs?: number;
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);
/** undici's default, which `fetch` used before requests went through this transport. */
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/** A failure before the request was written, so another address may be tried. */
class ConnectError extends Error {}

/**
 * A Node.js transport that connects only to the addresses the caller
 * validated. Name resolution is replaced by a lookup that returns the
 * approved address, the TLS server name and Host header still come from the
 * URL, and sockets are never pooled, so a socket opened for the same hostname
 * before validation cannot be reused. Addresses are tried in order until one
 * accepts the connection; once a request has been written it is never sent
 * again. Request and response headers and content decoding follow `fetch`.
 */
export async function createNodeHostTransport(
	options: NodeHostTransportOptions = {},
): Promise<HostTransport> {
	const label = options.label ?? "Outbound";
	const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
	const [http, https, zlib, stream] = await Promise.all([
		import("node:http"),
		import("node:https"),
		import("node:zlib"),
		import("node:stream"),
	]);

	function decoderFor(coding: string): Transform | null {
		const flush = { finishFlush: zlib.constants.Z_SYNC_FLUSH };
		switch (coding) {
			case "gzip":
			case "x-gzip":
				return zlib.createGunzip(flush);
			case "deflate":
				return zlib.createInflate(flush);
			case "br":
				return zlib.createBrotliDecompress({
					finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH,
				});
			case "zstd":
				return "createZstdDecompress" in zlib && typeof zlib.createZstdDecompress === "function"
					? zlib.createZstdDecompress()
					: null;
			default:
				return null;
		}
	}

	/** As in undici: codings are undone in reverse; any unknown coding leaves the body as sent. */
	function decodeBody(upstream: IncomingMessage, identityOnly: boolean): Readable {
		const codings = (upstream.headers["content-encoding"] ?? "")
			.toLowerCase()
			.split(",")
			.map((coding) => coding.trim())
			.filter((coding) => coding !== "" && coding !== "identity");
		if (codings.length === 0) return upstream;
		if (identityOnly) throw new Error(`${label} response content encoding is unsupported`);
		const decoders: Transform[] = [];
		for (const coding of codings.toReversed()) {
			const decoder = decoderFor(coding);
			if (!decoder) return upstream;
			decoders.push(decoder);
		}
		let decoded: Readable = upstream;
		for (const decoder of decoders) decoded = stream.pipeline(decoded, decoder, () => undefined);
		return decoded;
	}

	function attempt(
		input: HostTransportRequest,
		prepared: PreparedRequest,
		address: string,
	): Promise<{ response: Response; connectedAddress: string | null }> {
		const isHttps = input.url.protocol === "https:";
		const request = options.request ?? (isHttps ? https.request : http.request);
		return new Promise((resolve, reject) => {
			let connected = false;
			let connectedAddress: string | null = null;
			const req = request(
				{
					protocol: input.url.protocol,
					hostname: stripIpv6Brackets(input.url.hostname),
					port: parsePort(input.url),
					path: `${input.url.pathname}${input.url.search}`,
					method: prepared.method,
					agent: false,
					headers: prepared.headers,
					lookup: (_hostname, lookupOptions, callback) => {
						const family = address.includes(":") ? 6 : 4;
						// Node's default autoSelectFamily asks with `all: true` and expects a list.
						if (lookupOptions.all) callback(null, [{ address, family }]);
						else callback(null, address, family);
					},
					signal: input.signal,
				},
				(upstream) => {
					// Node's parser accepts statuses and headers the Response constructor
					// refuses; a throw from this callback would be uncaught.
					try {
						const status = upstream.statusCode ?? 502;
						const headers = new Headers();
						for (let index = 0; index < upstream.rawHeaders.length; index += 2) {
							headers.append(upstream.rawHeaders[index], upstream.rawHeaders[index + 1]);
						}
						const hasBody = prepared.method !== "HEAD" && !NULL_BODY_STATUSES.has(status);
						let body: ReadableStream<Uint8Array> | null = null;
						if (hasBody) {
							body = toWebStream(
								decodeBody(upstream, prepared.identityOnly),
								input.maxResponseBytes,
								label,
							);
						} else {
							upstream.resume();
						}
						resolve({
							response: new Response(body, { status, headers, statusText: upstream.statusMessage }),
							connectedAddress,
						});
					} catch (error) {
						upstream.destroy();
						reject(error);
					}
				},
			);
			const connectTimer = setTimeout(() => {
				req.destroy(new ConnectError(`${label} connection timed out`));
			}, connectTimeoutMs);
			const onConnected = (socket: Socket) => {
				clearTimeout(connectTimer);
				connected = true;
				connectedAddress = socket.remoteAddress ?? null;
			};
			req.once("socket", (socket: Socket) => {
				socket.once(isHttps ? "secureConnect" : "connect", () => onConnected(socket));
			});
			req.once("error", (error) => {
				clearTimeout(connectTimer);
				reject(connected ? error : new ConnectError(error.message, { cause: error }));
			});
			req.once("close", () => clearTimeout(connectTimer));
			req.end(prepared.body ?? undefined);
		});
	}

	return {
		async fetch(input) {
			if (input.allowedAddresses.length === 0) {
				throw new TypeError(`${label} transport requires an approved address`);
			}
			const prepared = await prepare(input);
			const failure = (cause: unknown) =>
				new TypeError(`${label} transport could not connect to an approved address`, { cause });
			let lastError: unknown;
			for (const address of input.allowedAddresses) {
				try {
					return await attempt(input, prepared, address);
				} catch (error) {
					if (input.signal?.aborted) throw input.signal.reason ?? error;
					// The request may have reached the server; sending it again could repeat it.
					if (!(error instanceof ConnectError)) throw failure(error);
					lastError = error.cause ?? error;
				}
			}
			throw failure(lastError);
		},
	};
}

interface PreparedRequest {
	method: string;
	headers: OutgoingHttpHeaders;
	body: Uint8Array | null;
	identityOnly: boolean;
}

/** Headers as undici's `fetch` sends them, plus `Host` from the URL and no connection reuse. */
async function prepare(input: HostTransportRequest): Promise<PreparedRequest> {
	const method = (input.method ?? "GET").toUpperCase();
	const request = new Request(input.url, {
		method,
		headers: input.headers,
		body: input.body ?? null,
	});
	const body = request.body ? new Uint8Array(await request.arrayBuffer()) : null;
	const headers: OutgoingHttpHeaders = {};
	for (const [name, value] of request.headers) headers[name] = value;
	headers.host = input.url.host;
	headers.connection = "close";
	headers.accept ??= "*/*";
	headers["accept-language"] ??= "*";
	headers["sec-fetch-mode"] ??= "cors";
	headers["user-agent"] ??= "node";
	headers["accept-encoding"] ??= "gzip, deflate, br";
	if (body) headers["content-length"] = String(body.byteLength);
	const identityOnly = headers["accept-encoding"] === "identity";
	return { method, headers, body, identityOnly };
}

function toWebStream(
	source: Readable,
	maxBytes: number,
	label: string,
): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			let settled = false;
			let received = 0;
			const settle = (finish: () => void) => {
				if (settled) return;
				settled = true;
				finish();
			};
			source.on("data", (chunk: Uint8Array) => {
				if (settled) return;
				const allowed = maxBytes + 1 - received;
				received += chunk.byteLength;
				if (received > maxBytes) {
					controller.enqueue(new Uint8Array(chunk.subarray(0, allowed)));
					settle(() =>
						controller.error(new RangeError(`${label} response exceeds its byte limit`)),
					);
					source.destroy();
					return;
				}
				controller.enqueue(new Uint8Array(chunk));
				if ((controller.desiredSize ?? 0) <= 0) source.pause();
			});
			source.once("end", () => settle(() => controller.close()));
			source.once("error", (error) => settle(() => controller.error(error)));
			source.once("close", () => {
				if (!source.readableEnded) {
					settle(() => controller.error(new Error("Connection closed before the response ended")));
				}
			});
		},
		pull() {
			source.resume();
		},
		cancel() {
			source.destroy();
		},
	});
}

function parsePort(url: URL): number {
	const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
	if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
		throw new TypeError("Outbound request port is invalid");
	}
	return port;
}

function stripIpv6Brackets(hostname: string): string {
	return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}
