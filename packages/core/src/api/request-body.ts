/**
 * The bounded reader for incoming request bodies.
 *
 * Server code reads a request body only through this module (or, for a body
 * streamed straight to storage, through a path allow-listed by the
 * `emdash/no-direct-request-body` lint rule). Every read counts actual bytes
 * against a budget, so a body sent without `Content-Length` is capped too.
 */

import { BodyTooLargeError } from "../utils/read-limited.js";
import { apiError } from "./error.js";

export { BodyTooLargeError };

/** Budget for a request body when the route sets none (10 MiB). */
export const DEFAULT_REQUEST_BODY_BYTES = 10 * 1024 * 1024;

/** Room for multipart boundaries, part headers and small text fields. */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

interface BoundedBody {
	stream: ReadableStream<Uint8Array> | null;
	/** The body length from `Content-Length`, when it is within budget. */
	declared: number | undefined;
	/** The error the stream raised for going over budget, once it has. */
	exceeded(): BodyTooLargeError | undefined;
}

/**
 * Wraps the request body in a stream that errors with `BodyTooLargeError`
 * once more than `maxBytes` bytes pass through it. A declared
 * `Content-Length` over the budget errors the stream before any byte is read.
 */
function boundBody(request: Pick<Request, "body" | "headers">, maxBytes: number): BoundedBody {
	if (!Number.isFinite(maxBytes) || maxBytes < 0) {
		throw new RangeError(`Request body budget must be a finite byte count, got ${maxBytes}`);
	}

	const source = request.body;
	const header = request.headers.get("Content-Length");
	const declared = header === null ? Number.NaN : Number(header);
	if (Number.isFinite(declared) && declared > maxBytes) {
		source?.cancel().catch(() => undefined);
		const refused = new BodyTooLargeError(maxBytes);
		return {
			stream: new ReadableStream({ start: (controller) => controller.error(refused) }),
			declared: undefined,
			exceeded: () => refused,
		};
	}

	let exceeded: BodyTooLargeError | undefined;
	let total = 0;
	const stream =
		source?.pipeThrough(
			new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, controller) {
					total += chunk.byteLength;
					if (total > maxBytes) {
						exceeded = new BodyTooLargeError(maxBytes);
						controller.error(exceeded);
						return;
					}
					controller.enqueue(chunk);
				},
			}),
		) ?? null;
	return {
		stream,
		declared: Number.isFinite(declared) ? declared : undefined,
		exceeded: () => exceeded,
	};
}

async function readChunks(
	stream: ReadableStream<Uint8Array>,
	onChunk: (chunk: Uint8Array) => void,
): Promise<void> {
	const reader = stream.getReader();
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) return;
			onChunk(value);
		}
	} finally {
		reader.releaseLock();
	}
}

/**
 * Reads the whole request body into memory, throwing `BodyTooLargeError` as
 * soon as it exceeds `maxBytes`. Errors from the underlying stream propagate.
 */
export async function readRequestBytes(
	request: Request,
	maxBytes: number = DEFAULT_REQUEST_BODY_BYTES,
): Promise<Uint8Array<ArrayBuffer>> {
	const { stream, declared } = boundBody(request, maxBytes);
	if (!stream) return new Uint8Array();

	// With a declared length, chunks are copied straight into one buffer.
	let buffer = declared ? new Uint8Array(declared) : undefined;
	const chunks: Uint8Array[] = [];
	let total = 0;
	await readChunks(stream, (chunk) => {
		if (buffer && total + chunk.byteLength <= buffer.byteLength) {
			buffer.set(chunk, total);
		} else {
			if (buffer) {
				chunks.push(buffer.subarray(0, total));
				buffer = undefined;
			}
			chunks.push(chunk);
		}
		total += chunk.byteLength;
	});
	if (buffer) return total === buffer.byteLength ? buffer : buffer.slice(0, total);

	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

/**
 * Reads the request body as UTF-8 text, as `Request.text()` would. Each chunk
 * is decoded as it arrives, so the raw bytes are never held all at once.
 */
export async function readRequestText(
	request: Pick<Request, "body" | "headers">,
	maxBytes: number = DEFAULT_REQUEST_BODY_BYTES,
): Promise<string> {
	const { stream } = boundBody(request, maxBytes);
	if (!stream) return "";

	const decoder = new TextDecoder();
	const parts: string[] = [];
	await readChunks(stream, (chunk) => parts.push(decoder.decode(chunk, { stream: true })));
	parts.push(decoder.decode());
	return parts.join("");
}

/**
 * Reads and parses the request body as JSON, as `Request.json()` would. Throws
 * `BodyTooLargeError` over budget and `SyntaxError` for malformed JSON.
 */
export async function readRequestJson(
	request: Request,
	maxBytes: number = DEFAULT_REQUEST_BODY_BYTES,
): Promise<unknown> {
	return JSON.parse(await readRequestText(request, maxBytes));
}

/**
 * Parses a `multipart/form-data` or `application/x-www-form-urlencoded`
 * request body, as `Request.formData()` would. The body is counted as it
 * streams into the parser rather than buffered first.
 */
export async function readRequestFormData(
	request: Request,
	maxBytes: number = DEFAULT_REQUEST_BODY_BYTES,
): Promise<FormData> {
	const contentType = request.headers.get("Content-Type");
	const init = contentType ? { headers: { "Content-Type": contentType } } : {};
	const { stream, exceeded } = boundBody(request, maxBytes);
	try {
		return await new Response(stream, init).formData();
	} catch (error) {
		// Runtimes differ in whether formData() rejects with the stream's error.
		throw exceeded() ?? error;
	}
}

/**
 * Returns a copy of `request` whose body streams through the budget, for code
 * that hands the request to a library which reads the body itself. `exceeded`
 * reports whether the library's read failed for going over budget.
 */
export function boundedRequest(
	request: Request,
	maxBytes: number,
): { request: Request; exceeded(): BodyTooLargeError | undefined } {
	const { stream, exceeded } = boundBody(request, maxBytes);
	const init: RequestInit & { duplex: "half" } = {
		method: request.method,
		headers: request.headers,
		body: stream,
		signal: request.signal,
		duplex: "half",
	};
	return { request: new Request(request.url, init), exceeded };
}

/** Budget for a multipart body carrying a file of at most `maxFileBytes`. */
export function multipartBudget(maxFileBytes: number): number {
	return maxFileBytes + MULTIPART_OVERHEAD_BYTES;
}

/** The API's response to a body over its budget. */
export function bodyTooLargeResponse(): Response {
	return apiError("PAYLOAD_TOO_LARGE", "Request body too large", 413);
}
