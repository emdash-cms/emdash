import { afterEach, describe, expect, it, vi } from "vitest";

import { send, trimHttpWhitespace } from "../src/site-http.js";
import { serve, stopServers } from "./helpers/sites.js";

afterEach(stopServers);

describe("trimHttpWhitespace", () => {
	it.each([
		{ name: "a line break at the end", value: "madeupTOKEN123\n", trimmed: "madeupTOKEN123" },
		{ name: "CRLF at the end", value: "madeupTOKEN123\r\n", trimmed: "madeupTOKEN123" },
		{
			name: "tabs and spaces at both ends",
			value: "\t madeupTOKEN123 \t",
			trimmed: "madeupTOKEN123",
		},
		{ name: "whitespace inside", value: "\r\nmadeup TOKEN\t123", trimmed: "madeup TOKEN\t123" },
		{
			name: "no-break spaces",
			value: "\u00a0madeupTOKEN123\u00a0",
			trimmed: "\u00a0madeupTOKEN123\u00a0",
		},
		{ name: "only whitespace", value: " \t\r\n", trimmed: "" },
	])("strips what a request strips: $name", ({ value, trimmed }) => {
		expect(trimHttpWhitespace(value)).toBe(trimmed);
		expect(new Headers({ authorization: value }).get("authorization")).toBe(trimmed);
	});
});

function answering() {
	return vi.fn<typeof globalThis.fetch>(async () => Response.json({ ok: true }));
}

describe("send", () => {
	it.each<{ name: string; init: RequestInit }>([
		{ name: "a token", init: { headers: { Authorization: "Bearer secret" } } },
		{ name: "a stored header", init: { headers: { "CF-Access-Client-Secret": "secret" } } },
		{ name: "a body", init: { method: "POST", body: "{}" } },
	])("doesn't send $name to another machine over plain HTTP", async ({ init }) => {
		const fetch = answering();

		const answer = await send(new URL("http://bakery.example.com/path"), init, 1000, fetch);

		expect(answer).toEqual({
			failure: expect.stringContaining("http://bakery.example.com isn't an https address"),
			unsent: true,
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		"https://bakery.example.com/path",
		"http://localhost:4321/path",
		"http://127.0.0.1:4321/path",
		"http://[::1]:4321/path",
	])("sends a token to %s", async (url) => {
		const fetch = answering();

		const answer = await send(
			new URL(url),
			{ headers: { Authorization: "Bearer secret" } },
			1000,
			fetch,
		);

		expect(answer).toEqual({ status: 200, body: { ok: true } });
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("sends a request without a header or a body over plain HTTP", async () => {
		const fetch = answering();

		const answer = await send(
			new URL("http://bakery.example.com/path"),
			{ headers: {} },
			1000,
			fetch,
		);

		expect(answer).toEqual({ status: 200, body: { ok: true } });
	});

	it("doesn't quote a header that can't be sent", async () => {
		const site = await serve((_request, response) => response.end("{}"));

		const answer = await send(
			new URL(site.url),
			{ headers: { Authorization: "Bearer secret\nCLOUDFLARE_API_TOKEN=other" } },
			1000,
		);

		expect(answer).toMatchObject({ unsent: true });
		expect(JSON.stringify(answer)).not.toMatch(/secret|CLOUDFLARE|other/);
		expect(site.requests).toEqual([]);
	});

	it("keeps the status of a response whose body breaks off", async () => {
		const site = await serve((_request, response) => {
			response.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
			response.write('{"data":', () => response.destroy());
		});

		const answer = await send(new URL(site.url), {}, 1000);

		expect(answer).toEqual({ status: 200, body: undefined, unread: expect.any(String) });
	});
});
