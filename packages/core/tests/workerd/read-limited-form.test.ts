import { describe, expect, it } from "vitest";

import { BodyTooLargeError, readFormDataWithLimit } from "../../src/utils/read-limited.js";

async function streamedForm(
	padding: number,
): Promise<{ request: Request; cancelled: () => boolean }> {
	const form = new FormData();
	form.set("file", new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" }));
	form.set("padding", "x".repeat(padding));
	const encoded = new Request("http://localhost/", { method: "POST", body: form });
	const bytes = new Uint8Array(await encoded.arrayBuffer());
	let sent = 0;
	let wasCancelled = false;
	const request = new Request("http://localhost/", {
		method: "POST",
		headers: { "Content-Type": encoded.headers.get("Content-Type")! },
		body: new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent >= bytes.byteLength) return controller.close();
				controller.enqueue(bytes.slice(sent, sent + 4096));
				sent += 4096;
			},
			cancel() {
				wasCancelled = true;
			},
		}),
		duplex: "half",
	} as RequestInit);
	return { request, cancelled: () => wasCancelled };
}

describe("form bodies read with a size limit in workerd", () => {
	it("parses a streamed form within the limit", async () => {
		const { request } = await streamedForm(1024);

		const form = await readFormDataWithLimit(request, 1024);

		const file = form.get("file");
		expect(file).toBeInstanceOf(File);
		expect((file as File).size).toBe(3);
	});

	it("rejects a streamed form past the limit and stops reading it", async () => {
		const { request, cancelled } = await streamedForm(256 * 1024);

		await expect(readFormDataWithLimit(request, 1024)).rejects.toBeInstanceOf(BodyTooLargeError);
		expect(cancelled()).toBe(true);
	});
});
