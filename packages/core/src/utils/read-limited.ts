export class BodyTooLargeError extends Error {
	constructor(readonly limit: number) {
		super(`Body exceeds the ${limit}-byte limit`);
		this.name = "BodyTooLargeError";
	}
}

async function refuseDeclaredLength(message: Request | Response, limit: number): Promise<void> {
	const declared = Number(message.headers.get("Content-Length"));
	if (Number.isFinite(declared) && declared > limit) {
		await message.body?.cancel().catch(() => undefined);
		throw new BodyTooLargeError(limit);
	}
}

/**
 * Reads a request or response body into memory, throwing `BodyTooLargeError`
 * and cancelling the stream as soon as more than `limit` bytes arrive. A
 * declared `Content-Length` over the limit is refused before reading.
 */
export async function readBodyWithLimit(
	message: Request | Response,
	limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
	await refuseDeclaredLength(message, limit);
	if (!message.body) return new Uint8Array();

	const reader = message.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > limit) {
				await reader.cancel().catch(() => undefined);
				throw new BodyTooLargeError(limit);
			}
			chunks.push(value);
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

/** Room for multipart boundaries, part headers and small text fields. */
const FORM_DATA_OVERHEAD_BYTES = 64 * 1024;

/**
 * Parses a form request whose file content may total at most `maxFileBytes`,
 * throwing `BodyTooLargeError` once the body grows past that plus a fixed
 * allowance for multipart framing. The body is counted as it streams into the
 * parser rather than buffered first.
 */
export async function readFormDataWithLimit(
	request: Request,
	maxFileBytes: number,
): Promise<FormData> {
	const limit = maxFileBytes + FORM_DATA_OVERHEAD_BYTES;
	await refuseDeclaredLength(request, limit);
	const contentType = request.headers.get("Content-Type");
	const init = contentType ? { headers: { "Content-Type": contentType } } : {};
	if (!request.body) return new Response(null, init).formData();

	let total = 0;
	let exceeded: BodyTooLargeError | undefined;
	const counted = request.body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				total += chunk.byteLength;
				if (total > limit) {
					exceeded = new BodyTooLargeError(limit);
					controller.error(exceeded);
					return;
				}
				controller.enqueue(chunk);
			},
		}),
	);
	try {
		return await new Response(counted, init).formData();
	} catch (error) {
		// Runtimes differ in whether formData() rejects with the stream's error.
		throw exceeded ?? error;
	}
}
