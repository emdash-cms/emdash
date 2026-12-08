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
	/** The error the stream raised for going over budget, once it has. */
	exceeded(): BodyTooLargeError | undefined;
}

/**
 * Wraps the request body in a stream that errors with `BodyTooLargeError`
 * once more than `maxBytes` bytes pass through it. A declared
 * `Content-Length` over the budget is refused before any byte is read.
 */
function boundBody(request: Request, maxBytes: number): BoundedBody {
	const source = request.body;
	const declared = Number(request.headers.get("Content-Length") ?? Number.NaN);
	if (Number.isFinite(declared) && declared > maxBytes) {
		source?.cancel().catch(() => undefined);
		throw new BodyTooLargeError(maxBytes);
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
	return { stream, exceeded: () => exceeded };
}

/**
 * Reads the whole request body into memory, throwing `BodyTooLargeError` as
 * soon as it exceeds `maxBytes`. Errors from the underlying stream propagate.
 */
export async function readRequestBytes(
	request: Request,
	maxBytes: number = DEFAULT_REQUEST_BODY_BYTES,
): Promise<Uint8Array<ArrayBuffer>> {
	const { stream } = boundBody(request, maxBytes);
	if (!stream) return new Uint8Array();

	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value);
			total += value.byteLength;
		}
	} finally {
		reader.releaseLock();
	}

	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

/** Reads the request body as UTF-8 text, as `Request.text()` would. */
export async function readRequestText(
	request: Request,
	maxBytes: number = DEFAULT_REQUEST_BODY_BYTES,
): Promise<string> {
	return new TextDecoder().decode(await readRequestBytes(request, maxBytes));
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

/** Budget for a multipart body carrying a file of at most `maxFileBytes`. */
export function multipartBudget(maxFileBytes: number): number {
	return maxFileBytes + MULTIPART_OVERHEAD_BYTES;
}

/** The API's response to a body over its budget. */
export function bodyTooLargeResponse(): Response {
	return apiError("PAYLOAD_TOO_LARGE", "Request body too large", 413);
}

/**
 * Returns a copy of `request` whose body is `bytes`, for code that must hand a
 * `Request` to a library after the reader has consumed the original body.
 */
export function withRequestBody(request: Request, bytes: Uint8Array<ArrayBuffer>): Request {
	return new Request(request.url, {
		method: request.method,
		headers: request.headers,
		body: bytes,
		signal: request.signal,
	});
}
