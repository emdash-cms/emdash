export class BodyTooLargeError extends Error {
	constructor(readonly limit: number) {
		super(`Body exceeds the ${limit}-byte limit`);
		this.name = "BodyTooLargeError";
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
	const declared = Number(message.headers.get("Content-Length"));
	if (Number.isFinite(declared) && declared > limit) {
		await message.body?.cancel().catch(() => undefined);
		throw new BodyTooLargeError(limit);
	}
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
 * allowance for multipart framing.
 */
export async function readFormDataWithLimit(
	request: Request,
	maxFileBytes: number,
): Promise<FormData> {
	const bytes = await readBodyWithLimit(request, maxFileBytes + FORM_DATA_OVERHEAD_BYTES);
	const contentType = request.headers.get("Content-Type");
	return new Response(
		bytes,
		contentType ? { headers: { "Content-Type": contentType } } : {},
	).formData();
}
