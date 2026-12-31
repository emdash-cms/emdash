import { afterEach, describe, expect, it } from "vitest";

import { isHeaderValue, send, trimHttpWhitespace } from "../src/site-http.js";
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

describe("isHeaderValue", () => {
	it("takes the characters that fetch sends in a header, and no other", async () => {
		const site = await serve((_request, response) => response.end("{}"));
		const sent = async (value: string) => {
			try {
				const response = await fetch(site.url, { headers: { "X-Value": value } });
				await response.text();
				return true;
			} catch {
				return false;
			}
		};
		const values = Array.from({ length: 257 }, (_, code) => `a${String.fromCharCode(code)}b`);

		const taken: boolean[] = [];
		// oxlint-disable-next-line no-await-in-loop -- the server refuses connections when all come at once
		for (const value of values) taken.push(await sent(value));

		expect(values.map(isHeaderValue)).toEqual(taken);
	});
});

describe("send", () => {
	it("doesn't quote a header that can't be sent", async () => {
		const site = await serve((_request, response) => response.end("{}"));

		const answer = await send(
			new URL(site.url),
			{ headers: { Authorization: "Bearer secret\nCLOUDFLARE_API_TOKEN=other" } },
			1000,
		);

		expect(answer).toEqual({ failure: "the request couldn't be sent" });
		expect(site.requests).toEqual([]);
	});

	it("reports a response whose body breaks off as no answer", async () => {
		const site = await serve((_request, response) => {
			response.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
			response.write('{"data":', () => response.destroy());
		});

		const answer = await send(new URL(site.url), {}, 1000);

		expect(answer).toEqual({ failure: expect.stringMatching(/^the answer broke off: ./) });
	});
});
