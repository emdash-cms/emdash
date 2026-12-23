import { afterEach, describe, expect, it } from "vitest";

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

describe("send", () => {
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
