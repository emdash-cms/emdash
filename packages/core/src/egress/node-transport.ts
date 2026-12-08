import type {
	ClientRequest,
	IncomingMessage,
	OutgoingHttpHeaders,
	RequestOptions,
} from "node:http";
import type { Readable } from "node:stream";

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
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/**
 * A Node.js transport that connects only to the addresses the caller
 * validated. Name resolution is replaced by a lookup that returns the
 * approved address, the TLS server name and Host header still come from the
 * URL, and sockets are never pooled, so a socket opened for the same hostname
 * before validation cannot be reused. Addresses are tried in order until one
 * accepts the connection.
 */
export async function createNodeHostTransport(
	options: NodeHostTransportOptions = {},
): Promise<HostTransport> {
	const label = options.label ?? "Outbound";
	const [http, https, zlib, stream] = await Promise.all([
		import("node:http"),
		import("node:https"),
		import("node:zlib"),
		import("node:stream"),
	]);

	function decodeBody(upstream: IncomingMessage, identityOnly: boolean): Readable {
		const encoding = upstream.headers["content-encoding"]?.trim().toLowerCase();
		if (!encoding || encoding === "identity") return upstream;
		if (!identityOnly) {
			const flush = { finishFlush: zlib.constants.Z_SYNC_FLUSH };
			const decoder =
				encoding === "gzip" || encoding === "x-gzip"
					? zlib.createGunzip(flush)
					: encoding === "deflate"
						? zlib.createInflate(flush)
						: encoding === "br"
							? zlib.createBrotliDecompress()
							: null;
			if (decoder) return stream.pipeline(upstream, decoder, () => undefined);
		}
		throw new Error(`${label} response content encoding is unsupported`);
	}

	return {
		async fetch(input) {
			if (input.allowedAddresses.length === 0) {
				throw new Error(`${label} transport requires an approved address`);
			}
			const prepared = await prepare(input);
			const request =
				options.request ?? (input.url.protocol === "https:" ? https.request : http.request);
			let lastError: unknown;
			for (const address of input.allowedAddresses) {
				try {
					const response = await new Promise<Response>((resolve, reject) => {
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
										body = toWebStream(decodeBody(upstream, prepared.identityOnly));
									} else {
										upstream.resume();
									}
									resolve(new Response(body, { status, headers }));
								} catch (error) {
									upstream.destroy();
									reject(error);
								}
							},
						);
						req.once("error", reject);
						req.end(prepared.body ?? undefined);
					});
					return { response, connectedAddress: address };
				} catch (error) {
					if (input.signal?.aborted) throw error;
					lastError = error;
				}
			}
			throw new Error(`${label} transport could not connect to an approved address`, {
				cause: lastError,
			});
		},
	};
}

async function prepare(input: HostTransportRequest) {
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
	headers["user-agent"] ??= "node";
	headers["accept-encoding"] ??= "gzip, deflate, br";
	if (body) headers["content-length"] = String(body.byteLength);
	const identityOnly = headers["accept-encoding"] === "identity";
	return { method, headers, body, identityOnly };
}

function toWebStream(source: Readable): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			let settled = false;
			const settle = (finish: () => void) => {
				if (settled) return;
				settled = true;
				finish();
			};
			source.on("data", (chunk: Uint8Array) => {
				if (settled) return;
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
