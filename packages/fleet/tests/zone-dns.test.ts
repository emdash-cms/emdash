import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it } from "vitest";

import { send } from "../src/site-http.js";
import { fetchThrough, resolveAtZone, withZoneFallback, type ZoneDns } from "../src/zone-dns.js";

function dnsError(code: string): Error {
	return Object.assign(new Error(code), { code });
}

describe("resolveAtZone", () => {
	const addresses: Record<string, string[]> = {
		"ns1.example.net": ["192.0.2.1"],
		"ns2.example.net": ["192.0.2.2"],
		"ns3.example.net": ["192.0.2.3"],
	};

	it.each<{ zone: string; nameservers: Record<string, string[]>; servers: string[] }>([
		{
			zone: "a name above the hostname",
			nameservers: { "example.com": ["ns1.example.net", "ns2.example.net"] },
			servers: ["192.0.2.1", "192.0.2.2"],
		},
		{
			zone: "the hostname itself",
			nameservers: {
				"site.example.com": ["ns3.example.net"],
				"example.com": ["ns1.example.net", "ns2.example.net"],
			},
			servers: ["192.0.2.3"],
		},
	])(
		"asks only the nameservers of the closest zone when it is $zone",
		async ({ nameservers, servers: expected }) => {
			const asked: string[][] = [];
			const zoneDns: ZoneDns = {
				async resolveNs(name) {
					if (nameservers[name]) return nameservers[name];
					throw dnsError(name === "site.example.com" ? "ENOTFOUND" : "ENODATA");
				},
				lookup: async (name) => addresses[name] ?? [],
				async resolveAt(servers, hostname) {
					asked.push([...servers, hostname]);
					return ["198.51.100.7"];
				},
			};

			expect(await resolveAtZone("site.example.com", zoneDns)).toBe("198.51.100.7");
			expect(asked).toEqual([[...expected, "site.example.com"]]);
		},
	);

	it("finds nothing when neither the hostname nor a name above it has NS records", async () => {
		let asked = false;
		const zoneDns: ZoneDns = {
			resolveNs: async () => {
				throw dnsError("ENOTFOUND");
			},
			lookup: async () => [],
			async resolveAt() {
				asked = true;
				return [];
			},
		};

		expect(await resolveAtZone("site.example.com", zoneDns)).toBeUndefined();
		expect(asked).toBe(false);
	});
});

describe("fetchThrough", () => {
	it("connects to the address it was given, with the URL's hostname in the request", async () => {
		const server = createServer((request, response) => {
			response.setHeader("content-type", "application/json");
			response.end(JSON.stringify({ host: request.headers.host, path: request.url }));
		});
		await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
		const { port } = server.address() as AddressInfo;
		try {
			const response = await fetchThrough("127.0.0.1")(
				new URL(`http://site.invalid:${port}/_emdash/api/health`),
			);

			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				host: `site.invalid:${port}`,
				path: "/_emdash/api/health",
			});
		} finally {
			server.close();
		}
	});

	it("fails at once when the server switches protocols instead of answering", async () => {
		const server = createServer();
		server.on("connection", (socket) => {
			socket.on("error", () => {});
			socket.once("data", () =>
				socket.write(
					"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n",
				),
			);
		});
		await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
		const { port } = server.address() as AddressInfo;
		try {
			await expect(
				fetchThrough("127.0.0.1")(new URL(`http://site.invalid:${port}/_emdash/api/health`)),
			).rejects.toThrow("fetch failed");
		} finally {
			server.closeAllConnections();
			server.close();
		}
	});

	it.each([600, 999])(
		"reports a status outside 200-599 as the site's answer, not as a request it couldn't send: %i",
		async (status) => {
			const server = createServer((_request, response) => {
				response.writeHead(status);
				response.end("odd");
			});
			await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
			const { port } = server.address() as AddressInfo;
			try {
				const answer = await send(
					new URL(`http://site.invalid:${port}/_emdash/api/health`),
					{},
					5_000,
					fetchThrough("127.0.0.1"),
				);

				expect(answer).toEqual({ failure: `the server answered with status ${status}` });
			} finally {
				server.close();
			}
		},
	);
});

describe("withZoneFallback", () => {
	it("asks the zone only when this machine's resolver doesn't know the hostname", async () => {
		const refused = new TypeError("fetch failed", { cause: dnsError("ECONNREFUSED") });
		let asked = 0;
		const fallback = withZoneFallback(
			async () => {
				throw refused;
			},
			async () => {
				asked++;
				return undefined;
			},
		);

		await expect(fallback.fetch("https://site.example.com/")).rejects.toBe(refused);
		expect(asked).toBe(0);
		expect(fallback.used).toBe(false);
	});

	it("doesn't ask a zone for a site on this machine", async () => {
		const unknown = new TypeError("fetch failed", { cause: dnsError("ENOTFOUND") });
		let asked = 0;
		const fallback = withZoneFallback(
			async () => {
				throw unknown;
			},
			async () => {
				asked++;
				return undefined;
			},
		);

		await expect(fallback.fetch("http://localhost:4321/")).rejects.toBe(unknown);
		expect(asked).toBe(0);
	});
});
