import { expect, it } from "vitest";

import {
	BodyTooLargeError,
	boundedRequest,
	readRequestBytes,
	readRequestFormData,
	readRequestJson,
	readRequestText,
} from "../../src/api/request-body.js";

const encoder = new TextEncoder();
const CHUNK_SIZE = 1024;

interface StreamProbe {
	stream: ReadableStream<Uint8Array>;
	pulled: () => number;
	cancelled: () => boolean;
}

/** A body stream that serves `bytes` in `chunkSize` pieces and records what was pulled. */
export function probeStream(
	bytes: Uint8Array,
	{ chunkSize = CHUNK_SIZE, failAfter }: { chunkSize?: number; failAfter?: number } = {},
): StreamProbe {
	let sent = 0;
	let cancelled = false;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (failAfter !== undefined && sent >= failAfter) {
				controller.error(new Error("connection reset"));
				return;
			}
			if (sent >= bytes.byteLength) {
				controller.close();
				return;
			}
			controller.enqueue(bytes.slice(sent, sent + chunkSize));
			sent += chunkSize;
		},
		cancel() {
			cancelled = true;
		},
	});
	return { stream, pulled: () => Math.min(sent, bytes.byteLength), cancelled: () => cancelled };
}

function requestWith(body: BodyInit | null, headers: Record<string, string> = {}): Request {
	return new Request("http://localhost/", {
		method: "POST",
		headers,
		body,
		duplex: "half",
	} as RequestInit);
}

interface ByteCase {
	name: string;
	size: number;
	budget: number;
	/** Value for the Content-Length header; omitted when undefined. */
	declared?: number;
	/** Make the stream error after this many bytes. */
	failAfter?: number;
	expected: "bytes" | "too-large" | "stream-error";
	/** For "too-large": whether reading must stop before the whole body is pulled. */
	stopsEarly?: boolean;
	/** For "too-large": whether the body must be refused before it is read. */
	readsNothing?: boolean;
}

const BYTE_CASES: ByteCase[] = [
	{ name: "under budget", size: 3000, budget: 4000, expected: "bytes" },
	{ name: "exactly at budget", size: 4000, budget: 4000, expected: "bytes" },
	{
		name: "over budget without Content-Length",
		size: 64 * 1024,
		budget: 4000,
		expected: "too-large",
		stopsEarly: true,
	},
	{
		name: "declared length over budget",
		size: 64 * 1024,
		budget: 4000,
		declared: 64 * 1024,
		expected: "too-large",
		readsNothing: true,
	},
	{
		name: "declared length that understates the body",
		size: 64 * 1024,
		budget: 4000,
		declared: 100,
		expected: "too-large",
		stopsEarly: true,
	},
	{
		name: "declared length within budget",
		size: 3000,
		budget: 4000,
		declared: 3000,
		expected: "bytes",
	},
	{ name: "empty stream", size: 0, budget: 4000, expected: "bytes" },
	{ name: "empty stream with a zero budget", size: 0, budget: 0, expected: "bytes" },
	{
		name: "one byte over a zero budget",
		size: 1,
		budget: 0,
		expected: "too-large",
	},
	{
		name: "stream that errors",
		size: 8000,
		budget: 16_000,
		failAfter: 2048,
		expected: "stream-error",
	},
];

/**
 * Registers the reader's table of cases. Shared by the Node and workerd runs,
 * since the two runtimes expose request bodies differently.
 */
export function registerRequestBodyCases(): void {
	for (const testCase of BYTE_CASES) {
		it(`readRequestBytes: ${testCase.name}`, async () => {
			const bytes = new Uint8Array(testCase.size).map((_, index) => index % 251);
			const probe = probeStream(bytes, { failAfter: testCase.failAfter });
			const headers: Record<string, string> =
				testCase.declared === undefined ? {} : { "Content-Length": String(testCase.declared) };
			const request = requestWith(probe.stream, headers);
			const read = readRequestBytes(request, testCase.budget);

			if (testCase.expected === "bytes") {
				expect(await read).toEqual(bytes);
				return;
			}
			if (testCase.expected === "stream-error") {
				const error = await read.then(
					() => null,
					(caught: unknown) => caught,
				);
				expect(error).toBeInstanceOf(Error);
				expect(error).not.toBeInstanceOf(BodyTooLargeError);
				return;
			}
			await expect(read).rejects.toBeInstanceOf(BodyTooLargeError);
			if (testCase.readsNothing) {
				// workerd queues one chunk when the stream is constructed; nothing more is pulled.
				expect(probe.pulled()).toBeLessThanOrEqual(CHUNK_SIZE);
				expect(probe.cancelled()).toBe(true);
			}
			if (testCase.stopsEarly) {
				expect(probe.pulled()).toBeLessThan(testCase.size);
				expect(probe.cancelled()).toBe(true);
			}
		});
	}

	it("readRequestBytes: request with no body", async () => {
		expect(await readRequestBytes(new Request("http://localhost/"), 10)).toEqual(new Uint8Array());
	});

	for (const budget of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
		it(`every reader refuses a budget of ${budget} instead of reading without limit`, async () => {
			const readers = [readRequestBytes, readRequestText, readRequestJson, readRequestFormData];
			for (const read of readers) {
				await expect(read(requestWith(encoder.encode("{}")), budget)).rejects.toBeInstanceOf(
					RangeError,
				);
			}
			expect(() => boundedRequest(requestWith(encoder.encode("{}")), budget)).toThrow(RangeError);
		});
	}

	it("readRequestText and readRequestJson decode within budget", async () => {
		const body = JSON.stringify({ title: "Grüße" });
		expect(await readRequestText(requestWith(probeStream(encoder.encode(body)).stream), 1000)).toBe(
			body,
		);
		expect(
			await readRequestJson(requestWith(probeStream(encoder.encode(body)).stream), 1000),
		).toEqual({ title: "Grüße" });
	});

	it("readRequestText and readRequestJson refuse a body over budget", async () => {
		const body = encoder.encode(JSON.stringify({ padding: "x".repeat(10_000) }));
		await expect(
			readRequestText(requestWith(probeStream(body).stream), 1000),
		).rejects.toBeInstanceOf(BodyTooLargeError);
		await expect(
			readRequestJson(requestWith(probeStream(body).stream), 1000),
		).rejects.toBeInstanceOf(BodyTooLargeError);
	});

	it("readRequestJson rejects malformed JSON with a SyntaxError", async () => {
		await expect(
			readRequestJson(requestWith(probeStream(encoder.encode("{nope")).stream), 1000),
		).rejects.toBeInstanceOf(SyntaxError);
	});

	for (const encoding of ["multipart", "urlencoded"] as const) {
		const encode = async (padding: number) => {
			const fields = { name: "photo", padding: "x".repeat(padding) };
			const source =
				encoding === "multipart"
					? (() => {
							const form = new FormData();
							for (const [key, value] of Object.entries(fields)) form.set(key, value);
							form.set(
								"file",
								new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }),
							);
							return requestWith(form);
						})()
					: requestWith(new URLSearchParams(fields), {
							"Content-Type": "application/x-www-form-urlencoded",
						});
			const bytes = new Uint8Array(await source.arrayBuffer());
			return { bytes, contentType: source.headers.get("Content-Type")! };
		};

		it(`readRequestFormData (${encoding}): parses a streamed form within budget`, async () => {
			const { bytes, contentType } = await encode(1024);
			const probe = probeStream(bytes);
			const form = await readRequestFormData(
				requestWith(probe.stream, { "Content-Type": contentType }),
				bytes.byteLength,
			);
			expect(form.get("name")).toBe("photo");
			expect(form.get("padding")).toBe("x".repeat(1024));
			if (encoding === "multipart") {
				const file = form.get("file");
				expect(file).toBeInstanceOf(File);
				expect((file as File).size).toBe(3);
			}
		});

		it(`readRequestFormData (${encoding}): refuses a streamed form over budget`, async () => {
			const { bytes, contentType } = await encode(256 * 1024);
			const probe = probeStream(bytes, { chunkSize: 4096 });
			await expect(
				readRequestFormData(requestWith(probe.stream, { "Content-Type": contentType }), 4096),
			).rejects.toBeInstanceOf(BodyTooLargeError);
			expect(probe.pulled()).toBeLessThan(bytes.byteLength);
			expect(probe.cancelled()).toBe(true);
		});
	}
}
