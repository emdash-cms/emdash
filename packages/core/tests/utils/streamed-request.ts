/**
 * Re-sends `source`'s body as a stream without `Content-Length`, a few KiB at
 * a time. `progress()` reports how much of the body was pulled and whether the
 * reader cancelled it.
 */
export async function streamedRequest(
	source: Request,
	chunkSize = 4 * 1024,
): Promise<{
	request: Request;
	progress: () => { sent: number; total: number; cancelled: boolean };
}> {
	const bytes = new Uint8Array(await source.arrayBuffer());
	let sent = 0;
	let cancelled = false;
	const headers = new Headers(source.headers);
	headers.delete("Content-Length");
	const request = new Request(source.url, {
		method: source.method,
		headers,
		body: new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent >= bytes.byteLength) return controller.close();
				controller.enqueue(bytes.slice(sent, sent + chunkSize));
				sent += chunkSize;
			},
			cancel() {
				cancelled = true;
			},
		}),
		duplex: "half",
	} as RequestInit);
	return { request, progress: () => ({ sent, total: bytes.byteLength, cancelled }) };
}
