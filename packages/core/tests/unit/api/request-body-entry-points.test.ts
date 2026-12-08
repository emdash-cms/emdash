import { describe, expect, it } from "vitest";
import { z } from "zod";

import { parseBody, parseOptionalBody } from "../../../src/api/parse.js";
import { DEFAULT_REQUEST_BODY_BYTES } from "../../../src/api/request-body.js";
import { PluginRouteRequestError } from "../../../src/plugins/route-wire.js";
import {
	parseRouteInput,
	UNDECLARED_PLUGIN_ROUTE_BODY_BYTES,
} from "../../../src/plugins/routes.js";
import { probeStream } from "../../utils/request-body-cases.js";

/**
 * A POST whose body streams `size` bytes with no `Content-Length`: `tail`,
 * preceded by `pad` repeated to fill the rest.
 */
function chunkedRequest(
	size: number,
	contentType: string,
	{
		tail = "",
		pad = "x",
		chunkSize = 64 * 1024,
	}: { tail?: string; pad?: string; chunkSize?: number } = {},
) {
	const bytes = new Uint8Array(size).fill(pad.charCodeAt(0));
	bytes.set(new TextEncoder().encode(tail), size - tail.length);
	const probe = probeStream(bytes, { chunkSize });
	const request = new Request("http://localhost/", {
		method: "POST",
		headers: { "Content-Type": contentType },
		body: probe.stream,
		duplex: "half",
	} as RequestInit);
	return { request, probe };
}

async function status(outcome: Promise<unknown>): Promise<number | "ok"> {
	try {
		const value = await outcome;
		if (value instanceof Response) return value.ok ? "ok" : value.status;
		return "ok";
	} catch (error) {
		if (error instanceof PluginRouteRequestError) return error.status;
		throw error;
	}
}

const JSON_TYPE = "application/json";

interface EntryPoint {
	name: string;
	budget: number;
	contentType: string;
	read: (request: Request) => Promise<unknown>;
}

const ENTRY_POINTS: EntryPoint[] = [
	{
		name: "parseBody",
		budget: DEFAULT_REQUEST_BODY_BYTES,
		contentType: JSON_TYPE,
		read: (request) => parseBody(request, z.unknown()),
	},
	{
		name: "parseBody with a route budget",
		budget: 4096,
		contentType: JSON_TYPE,
		read: (request) => parseBody(request, z.unknown(), { maxBytes: 4096 }),
	},
	{
		name: "parseOptionalBody",
		budget: DEFAULT_REQUEST_BODY_BYTES,
		contentType: JSON_TYPE,
		read: (request) => parseOptionalBody(request, z.unknown(), {}),
	},
	{
		name: "plugin route without a request declaration",
		budget: UNDECLARED_PLUGIN_ROUTE_BODY_BYTES,
		contentType: JSON_TYPE,
		read: (request) => parseRouteInput(request),
	},
	...(["json", "text", "bytes"] as const).map(
		(body): EntryPoint => ({
			name: `plugin route declaring a ${body} body`,
			budget: 4096,
			contentType: body === "json" ? JSON_TYPE : "application/octet-stream",
			read: (request) => parseRouteInput(request, { body, maxBytes: 4096 }),
		}),
	),
	{
		name: "plugin route declaring a form-data body",
		budget: 4096,
		contentType: "application/x-www-form-urlencoded",
		read: (request) => parseRouteInput(request, { body: "form-data", maxBytes: 4096 }),
	},
];

describe("request body entry points enforce their budget on actual bytes", () => {
	for (const entry of ENTRY_POINTS) {
		it(`${entry.name}: refuses a chunked body one byte over budget`, async () => {
			const { request } = chunkedRequest(entry.budget + 1, entry.contentType);

			expect(await status(entry.read(request))).toBe(413);
		});

		it(`${entry.name}: refuses a chunked body far over budget without reading all of it`, async () => {
			const chunkSize = Math.min(64 * 1024, entry.budget / 2);
			const size = entry.budget + 8 * chunkSize;
			const { request, probe } = chunkedRequest(size, entry.contentType, { chunkSize });

			expect(await status(entry.read(request))).toBe(413);
			expect(probe.pulled()).toBeLessThan(size);
			expect(probe.cancelled()).toBe(true);
		});

		it(`${entry.name}: accepts a chunked body at budget`, async () => {
			const body =
				entry.contentType === JSON_TYPE
					? { tail: "{}", pad: " " }
					: entry.contentType === "application/x-www-form-urlencoded"
						? { tail: "=", pad: "a" }
						: {};
			const { request } = chunkedRequest(entry.budget, entry.contentType, body);

			expect(await status(entry.read(request))).toBe("ok");
		});
	}

	it("parseBody returns the oversized-body error shape", async () => {
		const { request } = chunkedRequest(DEFAULT_REQUEST_BODY_BYTES + 1, JSON_TYPE);

		const response = await parseBody(request, z.unknown());

		expect(response).toBeInstanceOf(Response);
		expect(await (response as Response).json()).toEqual({
			success: false,
			error: { code: "PAYLOAD_TOO_LARGE", message: "Request body too large" },
		});
	});

	it("plugin route input keeps the plugin request error code", async () => {
		const { request } = chunkedRequest(UNDECLARED_PLUGIN_ROUTE_BODY_BYTES + 1, JSON_TYPE);

		await expect(parseRouteInput(request)).rejects.toMatchObject({
			name: "PluginRouteRequestError",
			status: 413,
		});
	});

	it("a plugin route without a declaration accepts several base64 files at the forms plugin's limit", async () => {
		const maxFileBase64 = Math.ceil((10 * 1024 * 1024) / 3) * 4;
		const files: Record<string, unknown> = {};
		for (let i = 0; i < 7; i++) {
			files[`file${i}`] = {
				filename: `upload-${i}.pdf`,
				contentType: "application/pdf",
				bytes: "A".repeat(maxFileBase64),
			};
		}
		const body = new TextEncoder().encode(
			JSON.stringify({ formId: "contact", data: { name: "Ada" }, files }),
		);
		const probe = probeStream(body, { chunkSize: 256 * 1024 });
		const request = new Request("http://localhost/", {
			method: "POST",
			headers: { "Content-Type": JSON_TYPE },
			body: probe.stream,
			duplex: "half",
		} as RequestInit);

		const input = (await parseRouteInput(request)) as { files: Record<string, unknown> };

		expect(body.byteLength).toBeGreaterThan(DEFAULT_REQUEST_BODY_BYTES * 9);
		expect(Object.keys(input.files)).toHaveLength(7);
	});
});
