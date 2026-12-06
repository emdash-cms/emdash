import { SHA256 } from "@oslojs/crypto/sha2";

export const MAX_CONTENT_HASH_BYTES = 8 * 1024 * 1024;

function formatContentHash(algorithm: "sha1" | "sha256", hash: Uint8Array): string {
	const hashHex = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${algorithm}:${hashHex}`;
}

/**
 * SHA-256 hash of a string, truncated to 16 hex chars (64 bits).
 * For cache invalidation / ETags — not for security.
 */
export async function hashString(content: string): Promise<string> {
	const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
	return Array.from(new Uint8Array(buf).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join(
		"",
	);
}

export async function computeContentHash(content: Uint8Array | ArrayBuffer): Promise<string> {
	return digestContent(content, "SHA-256", "sha256");
}

export async function computeLegacyContentHash(content: Uint8Array | ArrayBuffer): Promise<string> {
	return digestContent(content, "SHA-1", "sha1");
}

export async function computeStreamContentHash(
	body: ReadableStream<Uint8Array>,
	size: number,
): Promise<string | null> {
	const bytes = size <= MAX_CONTENT_HASH_BYTES ? new Uint8Array(size) : null;
	const hash = bytes ? null : new SHA256();
	let received = 0;
	for await (const chunk of body) {
		if (received + chunk.byteLength > size) return null;
		bytes?.set(chunk, received);
		hash?.update(chunk);
		received += chunk.byteLength;
	}
	if (received !== size) return null;
	return bytes ? computeContentHash(bytes) : hash && formatContentHash("sha256", hash.digest());
}

async function digestContent(
	content: Uint8Array | ArrayBuffer,
	algorithm: "SHA-1" | "SHA-256",
	prefix: "sha1" | "sha256",
): Promise<string> {
	// SubtleCrypto.digest() requires BufferSource (ArrayBuffer | ArrayBufferView<ArrayBuffer>).
	// Uint8Array.buffer is ArrayBufferLike which may include SharedArrayBuffer in the type system,
	// so we ensure we have a plain ArrayBuffer.
	let buf: ArrayBuffer;
	if (content instanceof ArrayBuffer) {
		buf = content;
	} else if (
		content.buffer instanceof ArrayBuffer &&
		content.byteOffset === 0 &&
		content.byteLength === content.buffer.byteLength
	) {
		buf = content.buffer;
	} else {
		buf = new ArrayBuffer(content.byteLength);
		new Uint8Array(buf).set(content);
	}
	const hashBuffer = await crypto.subtle.digest(algorithm, buf);
	return formatContentHash(prefix, new Uint8Array(hashBuffer));
}
