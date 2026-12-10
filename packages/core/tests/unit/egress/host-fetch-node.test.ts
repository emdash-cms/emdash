import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
	createServer,
	request as httpRequest,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import {
	createServer as createNetServer,
	type AddressInfo,
	type Server as NetServer,
} from "node:net";
import type { TLSSocket } from "node:tls";
import { promisify } from "node:util";
import { deflateSync, gzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { hostFetch, PUBLIC_HOSTS } from "../../../src/egress/host-fetch.js";
import {
	createNodeHostTransport,
	type NodeRequestFunction,
} from "../../../src/egress/node-transport.js";
import type { HostTransport } from "../../../src/egress/transport.js";
import { setDefaultDnsResolver } from "../../../src/egress/validate.js";
import { TEST_TLS_CERT, TEST_TLS_HOSTNAME, TEST_TLS_KEY } from "../../utils/tls-fixture.js";

const execFileAsync = promisify(execFile);

const trustTestCertificate: NodeRequestFunction = (options, callback) =>
	httpsRequest({ ...options, ca: TEST_TLS_CERT }, callback);

interface Seen {
	host: string | undefined;
	method: string | undefined;
	body: string;
	headers: IncomingMessage["headers"];
}

const servers: Array<Server | NetServer> = [];

async function listen(server: Server | NetServer, host: string): Promise<number> {
	servers.push(server);
	server.listen(0, host);
	await once(server, "listening");
	return (server.address() as AddressInfo).port;
}

/** Listen on a fixed port; false where the host has no such address (no IPv6). */
async function tryListen(server: Server | NetServer, port: number, host: string): Promise<boolean> {
	servers.push(server);
	return new Promise((resolve) => {
		server.once("error", () => resolve(false));
		server.listen(port, host, () => resolve(true));
	});
}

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
		if ("closeAllConnections" in server) server.closeAllConnections();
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

	it("passes through a body with a coding it cannot decode, as fetch does", async () => {
		const { port } = await serve((_req, res) => {
			res.writeHead(200, { "Content-Encoding": "gzip, x-custom" });
			res.end("raw bytes");
		});
		const transport = await createNodeHostTransport();

		const result = await transport.fetch({
			url: new URL(`http://custom.invalid:${port}/`),
			allowedAddresses: ["127.0.0.1"],
			maxResponseBytes: 1024,
		});

		expect(await result.response.text()).toBe("raw bytes");
	});

	it("undoes several codings in reverse order", async () => {
		const { port } = await serve((_req, res) => {
			res.writeHead(200, { "Content-Encoding": "deflate, gzip" });
			res.end(gzipSync(deflateSync("layered")));
		});
		const transport = await createNodeHostTransport();

		const result = await transport.fetch({
			url: new URL(`http://layered.invalid:${port}/`),
			allowedAddresses: ["127.0.0.1"],
			maxResponseBytes: 1024,
		});

		expect(await result.response.text()).toBe("layered");
	});

	it("refuses a response that lists more than five content codings", async () => {
		const { port } = await serve((_req, res) => {
			res.writeHead(200, { "Content-Encoding": "gzip, gzip, gzip, gzip, gzip, gzip" });
			res.end("x");
		});
		const transport = await createNodeHostTransport({ label: "Test" });

		await expect(
			transport.fetch({
				url: new URL(`http://codings.invalid:${port}/`),
				allowedAddresses: ["127.0.0.1"],
				maxResponseBytes: 1024,
			}),
		).rejects.toMatchObject({
			cause: expect.objectContaining({
				message: "Test response lists too many content codings",
			}),
		});
	});

	it("decodes a response that lists five content codings", async () => {
		const { port } = await serve((_req, res) => {
			res.writeHead(200, { "Content-Encoding": "gzip, gzip, gzip, gzip, gzip" });
			res.end(gzipSync(gzipSync(gzipSync(gzipSync(gzipSync("five"))))));
		});
		const transport = await createNodeHostTransport();

		const result = await transport.fetch({
			url: new URL(`http://five.invalid:${port}/`),
			allowedAddresses: ["127.0.0.1"],
			maxResponseBytes: 1024,
		});

		expect(await result.response.text()).toBe("five");
	});

	it("verifies TLS for the URL's hostname while connecting to the pinned address", async () => {
		const names: (string | false)[] = [];
		const server = createHttpsServer({ cert: TEST_TLS_CERT, key: TEST_TLS_KEY }, (req, res) => {
			names.push((req.socket as TLSSocket).servername);
			res.end(`tls ${req.headers.host}`);
		});
		const port = await listen(server, "127.0.0.1");
		const transport = await createNodeHostTransport({ request: trustTestCertificate });

		const result = await transport.fetch({
			url: new URL(`https://${TEST_TLS_HOSTNAME}:${port}/`),
			allowedAddresses: ["127.0.0.1"],
			maxResponseBytes: 1024,
		});

		expect(await result.response.text()).toBe(`tls ${TEST_TLS_HOSTNAME}:${port}`);
		expect(names).toEqual([TEST_TLS_HOSTNAME]);
		expect(result.connectedAddress).toBe("127.0.0.1");
	});

	it("refuses a certificate that does not name the URL's hostname", async () => {
		const server = createHttpsServer({ cert: TEST_TLS_CERT, key: TEST_TLS_KEY }, (_req, res) =>
			res.end(),
		);
		const port = await listen(server, "127.0.0.1");
		const transport = await createNodeHostTransport({ request: trustTestCertificate });

		await expect(
			transport.fetch({
				url: new URL(`https://other.test:${port}/`),
				allowedAddresses: ["127.0.0.1"],
				maxResponseBytes: 1024,
			}),
		).rejects.toThrow("could not connect to an approved address");
	});

	it("moves on from an address that never completes the TLS handshake", async () => {
		const tls = createHttpsServer({ cert: TEST_TLS_CERT, key: TEST_TLS_KEY }, (_req, res) =>
			res.end("second"),
		);
		const port = await listen(tls, "127.0.0.1");
		const silent = createNetServer((socket) => socket.setTimeout(1000, () => socket.destroy()));
		if (!(await tryListen(silent, port, "::1"))) return;
		const transport = await createNodeHostTransport({
			request: trustTestCertificate,
			connectTimeoutMs: 200,
		});

		const started = Date.now();
		const result = await transport.fetch({
			url: new URL(`https://${TEST_TLS_HOSTNAME}:${port}/`),
			allowedAddresses: ["::1", "127.0.0.1"],
			maxResponseBytes: 1024,
		});

		expect(await result.response.text()).toBe("second");
		expect(Date.now() - started).toBeLessThan(5000);
	});

	it("does not send a request again after a connection fails mid-response", async () => {
		let received = 0;
		const healthy = createServer((_req, res) => {
			received++;
			res.end("duplicate");
		});
		const port = await listen(healthy, "127.0.0.1");
		const failing = createServer((req, res) => {
			received++;
			req.resume();
			res.writeHead(200, { "Content-Length": "100" });
			res.write("partial");
			res.socket?.destroy();
		});
		if (!(await tryListen(failing, port, "::1"))) return;
		const transport = await createNodeHostTransport();

		const result = await transport
			.fetch({
				url: new URL(`http://dual.invalid:${port}/orders`),
				method: "POST",
				body: '{"order":1}',
				allowedAddresses: ["::1", "127.0.0.1"],
				maxResponseBytes: 1024,
			})
			.then(
				(value) => value.response.text(),
				(error: unknown) => error,
			);

		expect(result).not.toBe("duplicate");
		expect(received).toBe(1);
	});

	it("does not send a request again when the server resets before answering", async () => {
		let received = 0;
		const healthy = createServer((_req, res) => {
			received++;
			res.end("duplicate");
		});
		const port = await listen(healthy, "127.0.0.1");
		const failing = createServer((req) => {
			received++;
			req.resume();
			req.socket.destroy();
		});
		if (!(await tryListen(failing, port, "::1"))) return;
		const transport = await createNodeHostTransport({ label: "Test" });

		await expect(
			transport.fetch({
				url: new URL(`http://dual.invalid:${port}/orders`),
				method: "POST",
				body: '{"order":1}',
				allowedAddresses: ["::1", "127.0.0.1"],
				maxResponseBytes: 1024,
			}),
		).rejects.toThrow("Test transport could not connect to an approved address");
		expect(received).toBe(1);
	});

	it("reports the socket's peer address", async () => {
		const { port } = await serve((_req, res) => res.end());
		const transport = await createNodeHostTransport({
			request: (options, callback) => httpRequest({ ...options, lookup: undefined }, callback),
		});

		const result = await transport.fetch({
			url: new URL(`http://127.0.0.1:${port}/`),
			allowedAddresses: ["93.184.216.34"],
			maxResponseBytes: 1024,
		});

		expect(result.connectedAddress).toBe("127.0.0.1");
	});
});

describe("forward proxy detection", () => {
	const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
	const supportsEnvProxy =
		major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21);

	it.skipIf(!supportsEnvProxy)(
		"sees the dispatcher Node.js installs for NODE_USE_ENV_PROXY",
		async () => {
			const script =
				'const d = globalThis[Symbol.for("undici.globalDispatcher.1")]; process.stdout.write(String(d?.constructor?.name));';
			const { stdout } = await execFileAsync(process.execPath, ["-e", script], {
				env: { ...process.env, NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://127.0.0.1:9" },
			});
			expect(stdout).toBe("EnvHttpProxyAgent");
		},
	);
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
			if (req.headers.host === `a.example.com:${port}`) {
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

	it("refuses a redirect to a second host that resolves to a private address", async () => {
		const { port, seen } = await serve((_req, res) => {
			res.writeHead(302, { Location: `http://internal.example.com:${port}/admin` }).end();
		});
		setDefaultDnsResolver(async (hostname) =>
			hostname === "a.example.com" ? ["93.184.216.34"] : ["10.0.0.1"],
		);
		const { transport } = await loopbackTransport();

		await expect(
			hostFetch(`http://a.example.com:${port}/start`, PUBLIC_HOSTS, { transport }),
		).rejects.toThrow("Hostname resolves to a non-public IP address");
		expect(seen).toHaveLength(1);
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

	it("rejects a response that does not match its integrity metadata", async () => {
		const { port } = await serve((_req, res) => res.end("tampered"));
		setDefaultDnsResolver(async () => ["93.184.216.34"]);
		const { transport } = await loopbackTransport();
		const digest = createHash("sha256").update("original").digest("base64");

		await expect(
			hostFetch(`http://cdn.example.com:${port}/lib.js`, PUBLIC_HOSTS, {
				transport,
				integrity: `sha256-${digest}`,
			}),
		).rejects.toThrow("Outbound response does not match its integrity metadata");
	});

	it("returns a response that matches its integrity metadata, after a redirect", async () => {
		const { port } = await serve((req, res) => {
			if (req.url === "/start") res.writeHead(302, { Location: "/lib.js" }).end();
			else res.end("original");
		});
		setDefaultDnsResolver(async () => ["93.184.216.34"]);
		const { transport } = await loopbackTransport();
		const digest = createHash("sha384").update("original").digest("base64");

		const response = await hostFetch(`http://cdn.example.com:${port}/start`, PUBLIC_HOSTS, {
			transport,
			integrity: `sha256-bm90IHRoZSBkaWdlc3Q= sha384-${digest}`,
		});

		expect(await response.text()).toBe("original");
	});

	it.each(["manual", "error"] as const)(
		"sends a streamed request body with redirect %s",
		async (redirect) => {
			const { port, seen } = await serve((_req, res) => res.end("ok"));
			setDefaultDnsResolver(async () => ["93.184.216.34"]);
			const { transport } = await loopbackTransport();

			const response = await hostFetch(`http://api.example.com:${port}/upload`, PUBLIC_HOSTS, {
				transport,
				method: "POST",
				body: new Response("streamed").body,
				redirect,
			});

			expect(await response.text()).toBe("ok");
			expect(seen.map((request) => request.body)).toEqual(["streamed"]);
		},
	);
});
