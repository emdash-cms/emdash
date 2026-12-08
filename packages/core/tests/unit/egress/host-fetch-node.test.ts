import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { hostFetch, PUBLIC_HOSTS } from "../../../src/egress/host-fetch.js";
import { createNodeHostTransport } from "../../../src/egress/node-transport.js";
import type { HostTransport } from "../../../src/egress/transport.js";
import { setDefaultDnsResolver } from "../../../src/egress/validate.js";

interface Seen {
	host: string | undefined;
	method: string | undefined;
	body: string;
	headers: IncomingMessage["headers"];
}

const servers: Server[] = [];

async function serve(
	handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ port: number; seen: Seen[] }> {
	const seen: Seen[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			seen.push({
				host: req.headers.host,
				method: req.method,
				body: Buffer.concat(chunks).toString(),
				headers: req.headers,
			});
			handler(req, res);
		});
	});
	servers.push(server);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return { port: (server.address() as AddressInfo).port, seen };
}

afterEach(() => {
	setDefaultDnsResolver(null);
	for (const server of servers.splice(0)) {
		server.closeAllConnections();
		server.close();
	}
});

describe("Node host transport", () => {
	it("connects to the approved address without resolving the hostname", async () => {
		const { port, seen } = await serve((_req, res) => res.end("pinned"));
		const transport = await createNodeHostTransport();

		const result = await transport.fetch({
			url: new URL(`http://unresolvable.invalid:${port}/path?q=1`),
			allowedAddresses: ["127.0.0.1"],
			signal: new AbortController().signal,
			maxResponseBytes: 1024,
		});

		expect(result.connectedAddress).toBe("127.0.0.1");
		expect(await result.response.text()).toBe("pinned");
		expect(seen).toMatchObject([{ host: `unresolvable.invalid:${port}`, method: "GET" }]);
	});

	it("moves to the next approved address when one refuses the connection", async () => {
		const { port } = await serve((_req, res) => res.end("second"));
		const transport = await createNodeHostTransport();

		const result = await transport.fetch({
			url: new URL(`http://dual.invalid:${port}/`),
			allowedAddresses: ["::1", "127.0.0.1"],
			signal: new AbortController().signal,
			maxResponseBytes: 1024,
		});

		expect(result.connectedAddress).toBe("127.0.0.1");
		expect(await result.response.text()).toBe("second");
	});

	it("reports failure when no approved address accepts", async () => {
		const { port } = await serve((_req, res) => res.end());
		const transport = await createNodeHostTransport({ label: "Test" });

		await expect(
			transport.fetch({
				url: new URL(`http://nowhere.invalid:${port}/`),
				allowedAddresses: ["::1"],
				signal: new AbortController().signal,
				maxResponseBytes: 1024,
			}),
		).rejects.toThrow("Test transport could not connect to an approved address");
	});

	it("sends the method, headers, and body", async () => {
		const { port, seen } = await serve((_req, res) => res.writeHead(201).end());
		const transport = await createNodeHostTransport();

		const result = await transport.fetch({
			url: new URL(`http://api.invalid:${port}/items`),
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: "Bearer t" },
			body: '{"a":1}',
			allowedAddresses: ["127.0.0.1"],
			signal: new AbortController().signal,
			maxResponseBytes: 1024,
		});

		expect(result.response.status).toBe(201);
		expect(seen[0]).toMatchObject({ method: "POST", body: '{"a":1}' });
		expect(seen[0]!.headers).toMatchObject({
			"content-type": "application/json",
			authorization: "Bearer t",
			"content-length": "7",
		});
	});

	it("decodes a gzip response", async () => {
		const { port } = await serve((_req, res) => {
			res.writeHead(200, { "Content-Encoding": "gzip" });
			res.end(gzipSync("decoded body"));
		});
		const transport = await createNodeHostTransport();

		const result = await transport.fetch({
			url: new URL(`http://gzip.invalid:${port}/`),
			allowedAddresses: ["127.0.0.1"],
			signal: new AbortController().signal,
			maxResponseBytes: 1024,
		});

		expect(await result.response.text()).toBe("decoded body");
	});

	it("refuses an encoded response to a request for identity", async () => {
		const { port } = await serve((_req, res) => {
			res.writeHead(200, { "Content-Encoding": "gzip" });
			res.end(gzipSync("x"));
		});
		const transport = await createNodeHostTransport({ label: "Test" });

		await expect(
			transport.fetch({
				url: new URL(`http://identity.invalid:${port}/`),
				headers: { "Accept-Encoding": "identity" },
				allowedAddresses: ["127.0.0.1"],
				signal: new AbortController().signal,
				maxResponseBytes: 1024,
			}),
		).rejects.toMatchObject({
			cause: expect.objectContaining({ message: "Test response content encoding is unsupported" }),
		});
	});
});

describe("hostFetch over the Node transport", () => {
	/** Maps the validated public address to the loopback test server, and reports the truth. */
	async function loopbackTransport(): Promise<{
		transport: HostTransport;
		approved: (readonly string[])[];
	}> {
		const node = await createNodeHostTransport();
		const approved: (readonly string[])[] = [];
		return {
			approved,
			transport: {
				async fetch(input) {
					approved.push(input.allowedAddresses);
					const result = await node.fetch({ ...input, allowedAddresses: ["127.0.0.1"] });
					return { ...result, connectedAddress: input.allowedAddresses[0]! };
				},
			},
		};
	}

	it("follows a redirect and validates the new host", async () => {
		const { port } = await serve((req, res) => {
			if (req.headers.host?.startsWith("a.example.com")) {
				res.writeHead(302, { Location: `http://b.example.com:${port}/done` }).end();
			} else {
				res.end(`at ${req.headers.host}`);
			}
		});
		setDefaultDnsResolver(async (hostname) =>
			hostname === "a.example.com" ? ["93.184.216.34"] : ["93.184.216.35"],
		);
		const { transport, approved } = await loopbackTransport();

		const response = await hostFetch(`http://a.example.com:${port}/start`, PUBLIC_HOSTS, {
			transport,
		});

		expect(await response.text()).toBe(`at b.example.com:${port}`);
		expect(approved).toEqual([["93.184.216.34"], ["93.184.216.35"]]);
	});

	it("applies the deadline to a body that stalls", async () => {
		const { port } = await serve((_req, res) => {
			res.writeHead(200, { "Content-Type": "text/plain" });
			res.write("first chunk");
		});
		setDefaultDnsResolver(async () => ["93.184.216.34"]);
		const { transport } = await loopbackTransport();

		const response = await hostFetch(`http://slow.example.com:${port}/`, PUBLIC_HOSTS, {
			transport,
			timeoutMs: 100,
		});

		await expect(response.text()).rejects.toMatchObject({ name: "TimeoutError" });
	});

	it("stops reading a streamed body past the byte cap", async () => {
		const { port } = await serve((_req, res) => {
			res.writeHead(200);
			const chunk = Buffer.alloc(64 * 1024, 120);
			const interval = setInterval(() => {
				if (!res.write(chunk)) return;
			}, 1);
			res.on("close", () => clearInterval(interval));
		});
		setDefaultDnsResolver(async () => ["93.184.216.34"]);
		const { transport } = await loopbackTransport();

		const response = await hostFetch(`http://big.example.com:${port}/`, PUBLIC_HOSTS, {
			transport,
			maxResponseBytes: 256 * 1024,
		});

		await expect(response.arrayBuffer()).rejects.toThrow(
			"Outbound response exceeds its byte limit",
		);
	});
});
