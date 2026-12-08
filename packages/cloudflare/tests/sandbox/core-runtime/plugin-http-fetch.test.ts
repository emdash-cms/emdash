/**
 * The http/fetch operation through each transport: the Cloudflare
 * `PluginBridge` RPC entrypoint and the workerd HTTP bridge. Each transport
 * receives the request encoded the way its plugin wrapper encodes it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	WorkerEntrypoint: class {
		ctx: unknown;
		env: unknown;
		constructor(ctx: unknown, env: unknown) {
			this.ctx = ctx;
			this.env = env;
		}
	},
	// eslint-disable-next-line typescript/no-extraneous-class -- Cloudflare RPC base class stub
	RpcTarget: class {},
}));

import {
	bufferPluginHttpRequest,
	PLUGIN_HTTP_MAX_REQUEST_BYTES,
	PLUGIN_HTTP_MAX_RESPONSE_BYTES,
	type PluginHttpResponseWire,
} from "emdash/internal/plugins/http-wire";

import { dispatchPluginOperation } from "../../../../core/src/plugins/sandbox/handlers/index.js";
import {
	bytesOverLimit,
	chunkedBytes,
	INVALID_PLUGIN_HTTP_BYTES,
	PLUGIN_HTTP_FORM_BYTES,
	PLUGIN_HTTP_FORM_CONTENT_TYPE,
	pluginHttpFormBody,
} from "../../../../core/tests/fixtures/plugin-http.js";
import { createBridgeHandler } from "../../../../workerd/src/sandbox/bridge-handler.js";
import { PluginBridge, setHttpFetchCallback } from "../../../src/sandbox/bridge.js";

const PUBLIC_ADDRESS = "93.184.215.14";
const HTTP_KEY = "http-fetch-test";

interface FetchOptions {
	capabilities: string[];
	allowedHosts: string[];
	fetchImpl: typeof fetch;
}

type Transport = (
	url: string,
	init: RequestInit | undefined,
	options: FetchOptions,
) => Promise<PluginHttpResponseWire>;

/** Encodes the request as the Cloudflare plugin wrapper does and calls `PluginBridge.httpFetch`. */
const viaPluginBridge: Transport = async (url, init, options) => {
	const buffered = await bufferPluginHttpRequest(init);
	const bridgeInit = buffered
		? {
				...(buffered.method ? { method: buffered.method } : {}),
				...(buffered.redirect ? { redirect: buffered.redirect } : {}),
				headers: buffered.headers ? [...new Headers(buffered.headers).entries()] : undefined,
				body: buffered.body ? new Uint8Array(buffered.body as ArrayBuffer) : undefined,
			}
		: undefined;
	setHttpFetchCallback(HTTP_KEY, options.fetchImpl);
	try {
		const bridge = new PluginBridge(
			{
				props: {
					pluginId: "http-plugin",
					pluginVersion: "1.0.0",
					capabilities: options.capabilities,
					allowedHosts: options.allowedHosts,
					storageCollections: [],
					httpFetchKey: HTTP_KEY,
				},
			} as never,
			{ DB: {} } as never,
		);
		return (await bridge.httpFetch(
			url,
			bridgeInit as RequestInit | undefined,
		)) as PluginHttpResponseWire;
	} finally {
		setHttpFetchCallback(HTTP_KEY, null);
	}
};

/** Encodes the request as the workerd plugin wrapper does and posts it to the bridge handler. */
const viaWorkerd: Transport = async (url, init, options) => {
	let marshaled: Record<string, unknown> | undefined;
	if (init) {
		const buffered = await bufferPluginHttpRequest(init);
		marshaled = {};
		if (buffered?.method) marshaled.method = buffered.method;
		if (buffered?.redirect) marshaled.redirect = buffered.redirect;
		const headers = [...new Headers(buffered?.headers).entries()];
		if (headers.length > 0) marshaled.headers = headers;
		if (buffered?.body !== undefined && buffered.body !== null) {
			marshaled.bodyType = "base64";
			marshaled.body = Buffer.from(buffered.body as ArrayBuffer).toString("base64");
		}
	}
	const handler = createBridgeHandler({
		pluginId: "http-plugin",
		version: "1.0.0",
		capabilities: options.capabilities,
		allowedHosts: options.allowedHosts,
		storageCollections: [],
		db: {} as never,
		emailSend: () => null,
		httpFetch: options.fetchImpl,
	});
	const response = await handler(
		new Request("http://bridge/http/fetch", {
			method: "POST",
			body: JSON.stringify({ url, init: marshaled }),
		}),
	);
	const reply = (await response.json()) as {
		result?: Omit<PluginHttpResponseWire, "body"> & { body: { __emdashBytes: string } };
		error?: string;
	};
	if (reply.error !== undefined) throw new Error(reply.error);
	if (!reply.result) throw new Error("http/fetch returned no result");
	return {
		...reply.result,
		body: new Uint8Array(Buffer.from(reply.result.body.__emdashBytes, "base64")),
	};
};

function okResponse(body = "ok"): Response {
	return new Response(body, { status: 200 });
}

function redirectResponse(location: string, status = 302): Response {
	return new Response(null, { status, headers: { Location: location } });
}

function mockFetchSequence(responses: Response[]) {
	const queue = [...responses];
	return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
		const next = queue.shift();
		if (!next) throw new Error("fetch called more times than expected");
		return next;
	});
}

function initOfFetchCall(
	fetchImpl: ReturnType<typeof mockFetchSequence>,
	index: number,
): RequestInit | undefined {
	return fetchImpl.mock.calls[index]?.[1];
}

const PRIVATE_HOST = "internal.example.com";

/**
 * Answers DNS-over-HTTPS lookups with a public address for every name except
 * {@link PRIVATE_HOST}, which resolves to a private address.
 */
const publicDnsResolver = vi.fn(async (input: RequestInfo | URL) => {
	const query = new URL(input instanceof Request ? input.url : input).searchParams;
	const type = query.get("type");
	const address = query.get("name") === PRIVATE_HOST ? "10.0.0.5" : PUBLIC_ADDRESS;
	return Response.json({
		Status: 0,
		Answer: type === "A" ? [{ type: 1, data: address }] : [],
	});
});

beforeEach(() => {
	vi.stubGlobal("fetch", publicDnsResolver);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe.each([
	{ transport: "PluginBridge", pluginFetch: viaPluginBridge },
	{ transport: "workerd bridge", pluginFetch: viaWorkerd },
])("http/fetch through $transport", ({ pluginFetch }) => {
	describe("capability enforcement", () => {
		it("rejects when neither network:request nor network:request:unrestricted is held", async () => {
			await expect(
				pluginFetch("https://a.example.com/", undefined, {
					capabilities: [],
					allowedHosts: ["a.example.com"],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow(/network:request/);
		});

		it("allows when network:request is held and host is on the list", async () => {
			const res = await pluginFetch("https://a.example.com/", undefined, {
				capabilities: ["network:request"],
				allowedHosts: ["a.example.com"],
				fetchImpl: mockFetchSequence([okResponse()]),
			});
			expect(res.status).toBe(200);
		});

		it("allows when network:request:unrestricted is held and skips the allowlist for public hosts", async () => {
			const res = await pluginFetch("https://a.example.com/", undefined, {
				capabilities: ["network:request:unrestricted"],
				allowedHosts: [],
				fetchImpl: mockFetchSequence([okResponse()]),
			});
			expect(res.status).toBe(200);
		});
	});

	describe("redirect allowlist enforcement", () => {
		it("rejects a redirect to a host not on the allowlist", async () => {
			await expect(
				pluginFetch("https://a.example.com/", undefined, {
					capabilities: ["network:request"],
					allowedHosts: ["a.example.com"],
					fetchImpl: mockFetchSequence([
						redirectResponse("https://evil.example.com/"),
						okResponse(),
					]),
				}),
			).rejects.toThrow(/not allowed|host/i);
		});

		it("follows a redirect to a host that IS on the allowlist", async () => {
			const res = await pluginFetch("https://a.example.com/", undefined, {
				capabilities: ["network:request"],
				allowedHosts: ["a.example.com", "b.example.com"],
				fetchImpl: mockFetchSequence([
					redirectResponse("https://b.example.com/next"),
					okResponse("from-b"),
				]),
			});
			expect(res.status).toBe(200);
			expect(new TextDecoder().decode(res.body)).toBe("from-b");
		});

		it("rejects chains that exceed the redirect limit", async () => {
			const fetchImpl = mockFetchSequence([
				redirectResponse("https://a.example.com/1"),
				redirectResponse("https://a.example.com/2"),
				redirectResponse("https://a.example.com/3"),
				redirectResponse("https://a.example.com/4"),
				redirectResponse("https://a.example.com/5"),
				redirectResponse("https://a.example.com/6"),
				okResponse(),
			]);

			await expect(
				pluginFetch("https://a.example.com/", undefined, {
					capabilities: ["network:request"],
					allowedHosts: ["a.example.com"],
					fetchImpl,
				}),
			).rejects.toThrow(/too many redirects|redirect/i);
		});
	});

	describe("bounded binary transport", () => {
		it("preserves invalid UTF-8 bytes and response metadata", async () => {
			const response = new Response(
				chunkedBytes([
					INVALID_PLUGIN_HTTP_BYTES.subarray(0, 2),
					INVALID_PLUGIN_HTTP_BYTES.subarray(2),
				]),
				{
					status: 206,
					statusText: "Partial Content",
					headers: { "content-type": "application/octet-stream" },
				},
			);
			const result = await pluginFetch("https://a.example.com/file", undefined, {
				capabilities: ["network:request"],
				allowedHosts: ["a.example.com"],
				fetchImpl: mockFetchSequence([response]),
			});

			expect(result).toMatchObject({
				status: 206,
				statusText: "Partial Content",
				finalUrl: "https://a.example.com/file",
				redirected: false,
			});
			expect(result.headers).toContainEqual(["content-type", "application/octet-stream"]);
			expect(result.body).toEqual(INVALID_PLUGIN_HTTP_BYTES);
		});

		it("rejects streamed requests after the decoded limit before dispatch", async () => {
			const fetchImpl = mockFetchSequence([okResponse()]);
			await expect(
				pluginFetch(
					"https://a.example.com/upload",
					{
						method: "POST",
						body: bytesOverLimit(PLUGIN_HTTP_MAX_REQUEST_BYTES),
						// eslint-disable-next-line typescript/no-unsafe-type-assertion -- Node's fetch runtime requires duplex for streamed request bodies but lib.dom omits it
						duplex: "half",
					} as RequestInit,
					{
						capabilities: ["network:request"],
						allowedHosts: ["a.example.com"],
						fetchImpl,
					},
				),
			).rejects.toThrow(/request body exceeds the 8388608 byte limit/i);
			expect(fetchImpl).not.toHaveBeenCalled();
		});

		it("rejects streamed responses after the decoded limit", async () => {
			await expect(
				pluginFetch("https://a.example.com/file", undefined, {
					capabilities: ["network:request"],
					allowedHosts: ["a.example.com"],
					fetchImpl: mockFetchSequence([
						new Response(bytesOverLimit(PLUGIN_HTTP_MAX_RESPONSE_BYTES)),
					]),
				}),
			).rejects.toThrow(/response body exceeds the 8388608 byte limit/i);
		});

		it.each([
			{ status: 301, method: "POST", rewritten: true },
			{ status: 302, method: "POST", rewritten: true },
			{ status: 303, method: "PUT", rewritten: true },
			{ status: 307, method: "POST", rewritten: false },
			{ status: 308, method: "POST", rewritten: false },
		])(
			"applies Fetch method and body rules for a $status redirect",
			async ({ status, method, rewritten }) => {
				const fetchImpl = mockFetchSequence([
					redirectResponse("https://a.example.com/final", status),
					okResponse(),
				]);
				await pluginFetch(
					"https://a.example.com/start",
					{
						method,
						headers: {
							"content-type": "application/octet-stream",
							"content-language": "en",
							"content-length": String(INVALID_PLUGIN_HTTP_BYTES.byteLength),
							"transfer-encoding": "chunked",
							"x-request-id": "request-1",
						},
						body: INVALID_PLUGIN_HTTP_BYTES,
					},
					{
						capabilities: ["network:request"],
						allowedHosts: ["a.example.com"],
						fetchImpl,
					},
				);
				const redirectedInit = initOfFetchCall(fetchImpl, 1);
				expect(redirectedInit?.method).toBe(rewritten ? "GET" : method);
				if (rewritten) expect(redirectedInit?.body).toBeUndefined();
				else expect(redirectedInit?.body).toBeInstanceOf(ArrayBuffer);
				const headers = new Headers(redirectedInit?.headers);
				expect(headers.get("x-request-id")).toBe("request-1");
				expect(headers.get("content-type")).toBe(rewritten ? null : "application/octet-stream");
				expect(headers.get("content-language")).toBe(rewritten ? null : "en");
				expect(headers.get("content-length")).toBe(
					rewritten ? null : String(INVALID_PLUGIN_HTTP_BYTES.byteLength),
				);
				expect(headers.get("transfer-encoding")).toBe(rewritten ? null : "chunked");
			},
		);

		it("returns the redirect response when redirect mode is manual", async () => {
			const fetchImpl = mockFetchSequence([redirectResponse("https://a.example.com/final")]);
			const result = await pluginFetch(
				"https://a.example.com/start",
				{ redirect: "manual" },
				{
					capabilities: ["network:request"],
					allowedHosts: ["a.example.com"],
					fetchImpl,
				},
			);
			expect(result).toMatchObject({
				status: 302,
				finalUrl: "https://a.example.com/start",
				redirected: false,
			});
			expect(fetchImpl).toHaveBeenCalledOnce();
		});

		it("rejects the redirect when redirect mode is error", async () => {
			const fetchImpl = mockFetchSequence([redirectResponse("https://a.example.com/final")]);
			await expect(
				pluginFetch(
					"https://a.example.com/start",
					{ redirect: "error" },
					{
						capabilities: ["network:request"],
						allowedHosts: ["a.example.com"],
						fetchImpl,
					},
				),
			).rejects.toThrow(/redirect mode is "error"/i);
			expect(fetchImpl).toHaveBeenCalledOnce();
		});

		it("does not follow a non-redirect 3xx response with Location", async () => {
			const fetchImpl = mockFetchSequence([
				new Response(null, {
					status: 304,
					headers: { location: "https://a.example.com/final" },
				}),
			]);
			const result = await pluginFetch("https://a.example.com/start", undefined, {
				capabilities: ["network:request"],
				allowedHosts: ["a.example.com"],
				fetchImpl,
			});
			expect(result).toMatchObject({ status: 304, redirected: false });
			expect(fetchImpl).toHaveBeenCalledOnce();
		});

		it("encodes URLSearchParams with the portable request content type", async () => {
			const fetchImpl = mockFetchSequence([okResponse()]);
			await pluginFetch(
				"https://a.example.com/form",
				{ method: "POST", body: pluginHttpFormBody() },
				{
					capabilities: ["network:request"],
					allowedHosts: ["a.example.com"],
					fetchImpl,
				},
			);
			const init = initOfFetchCall(fetchImpl, 0);
			expect(new Headers(init?.headers).get("content-type")).toBe(PLUGIN_HTTP_FORM_CONTENT_TYPE);
			expect(new Uint8Array(init?.body as ArrayBuffer)).toEqual(PLUGIN_HTTP_FORM_BYTES);
		});
	});

	describe("credential header stripping", () => {
		it("preserves credentials on same-origin redirect", async () => {
			const fetchImpl = mockFetchSequence([
				redirectResponse("https://a.example.com/page2"),
				okResponse(),
			]);

			await pluginFetch(
				"https://a.example.com/",
				{ headers: { Authorization: "Bearer secret-token" } },
				{
					capabilities: ["network:request"],
					allowedHosts: ["a.example.com"],
					fetchImpl,
				},
			);

			const headers = new Headers(initOfFetchCall(fetchImpl, 1)?.headers);
			expect(headers.get("authorization")).toBe("Bearer secret-token");
		});

		it("strips Authorization on cross-origin redirect", async () => {
			const fetchImpl = mockFetchSequence([
				redirectResponse("https://b.example.com/after"),
				okResponse(),
			]);

			await pluginFetch(
				"https://a.example.com/",
				{ headers: { Authorization: "Bearer secret-token" } },
				{
					capabilities: ["network:request"],
					allowedHosts: ["a.example.com", "b.example.com"],
					fetchImpl,
				},
			);

			const headers = new Headers(initOfFetchCall(fetchImpl, 1)?.headers);
			expect(headers.get("authorization")).toBeNull();
		});

		it("strips Cookie and Proxy-Authorization on cross-origin redirect", async () => {
			const fetchImpl = mockFetchSequence([
				redirectResponse("https://b.example.com/after"),
				okResponse(),
			]);

			await pluginFetch(
				"https://a.example.com/",
				{
					headers: {
						Cookie: "session=abc",
						"Proxy-Authorization": "Basic creds",
					},
				},
				{
					capabilities: ["network:request"],
					allowedHosts: ["a.example.com", "b.example.com"],
					fetchImpl,
				},
			);

			const headers = new Headers(initOfFetchCall(fetchImpl, 1)?.headers);
			expect(headers.get("cookie")).toBeNull();
			expect(headers.get("proxy-authorization")).toBeNull();
		});
	});

	describe("address checks with network:request:unrestricted", () => {
		it("rejects literal loopback IPv4", async () => {
			await expect(
				pluginFetch("http://127.0.0.1/", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow();
		});

		it("rejects literal private IPv4 ranges", async () => {
			for (const url of [
				"http://10.0.0.1/",
				"http://192.168.1.1/",
				"http://172.16.0.1/",
				"http://169.254.169.254/latest/meta-data/",
			]) {
				await expect(
					pluginFetch(url, undefined, {
						capabilities: ["network:request:unrestricted"],
						allowedHosts: [],
						fetchImpl: mockFetchSequence([okResponse()]),
					}),
				).rejects.toThrow();
			}
		});

		it("rejects localhost and metadata hostnames", async () => {
			for (const url of ["http://localhost/", "http://metadata.google.internal/"]) {
				await expect(
					pluginFetch(url, undefined, {
						capabilities: ["network:request:unrestricted"],
						allowedHosts: [],
						fetchImpl: mockFetchSequence([okResponse()]),
					}),
				).rejects.toThrow();
			}
		});

		it("rejects IPv6 loopback", async () => {
			await expect(
				pluginFetch("http://[::1]/", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow();
		});

		it.each([
			{ capabilities: ["network:request:unrestricted"], allowedHosts: [] },
			{ capabilities: ["network:request"], allowedHosts: [PRIVATE_HOST] },
		])(
			"rejects a hostname that resolves to a private address ($capabilities)",
			async ({ capabilities, allowedHosts }) => {
				const fetchImpl = mockFetchSequence([okResponse()]);
				await expect(
					pluginFetch(`https://${PRIVATE_HOST}/`, undefined, {
						capabilities,
						allowedHosts,
						fetchImpl,
					}),
				).rejects.toThrow(/non-public IP address/);
				expect(fetchImpl).not.toHaveBeenCalled();
			},
		);

		it("re-applies the address check on redirects", async () => {
			await expect(
				pluginFetch("https://public.example.com/", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([
						redirectResponse("http://169.254.169.254/latest/meta-data/"),
						okResponse(),
					]),
				}),
			).rejects.toThrow();
		});

		// The WHATWG URL parser rewrites IPv4-mapped IPv6 addresses in hex form,
		// e.g. [::ffff:127.0.0.1] becomes [::ffff:7f00:1].
		it("rejects IPv4-mapped IPv6 loopback in hex form", async () => {
			await expect(
				pluginFetch("http://[::ffff:7f00:1]/", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow();
		});

		it("rejects IPv4-mapped IPv6 metadata address in hex form", async () => {
			await expect(
				pluginFetch("http://[::ffff:a9fe:a9fe]/latest/meta-data/", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow();
		});

		it("rejects IPv4-mapped IPv6 private ranges in hex form", async () => {
			for (const url of [
				"http://[::ffff:a00:1]/", // 10.0.0.1
				"http://[::ffff:c0a8:1]/", // 192.168.0.1
				"http://[::ffff:ac10:1]/", // 172.16.0.1
			]) {
				await expect(
					pluginFetch(url, undefined, {
						capabilities: ["network:request:unrestricted"],
						allowedHosts: [],
						fetchImpl: mockFetchSequence([okResponse()]),
					}),
				).rejects.toThrow();
			}
		});
	});

	describe('address checks with allowedHosts=["*"]', () => {
		it("rejects literal private IPv4 even with allowedHosts=['*']", async () => {
			await expect(
				pluginFetch("http://127.0.0.1/", undefined, {
					capabilities: ["network:request"],
					allowedHosts: ["*"],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow();
		});

		it("rejects cloud-metadata IP even with allowedHosts=['*']", async () => {
			await expect(
				pluginFetch("http://169.254.169.254/", undefined, {
					capabilities: ["network:request"],
					allowedHosts: ["*"],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow();
		});

		it("rejects localhost even with allowedHosts=['*']", async () => {
			await expect(
				pluginFetch("http://localhost/", undefined, {
					capabilities: ["network:request"],
					allowedHosts: ["*"],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow();
		});

		it("still allows public hosts with allowedHosts=['*']", async () => {
			const res = await pluginFetch("https://api.example.com/", undefined, {
				capabilities: ["network:request"],
				allowedHosts: ["*"],
				fetchImpl: mockFetchSequence([okResponse()]),
			});
			expect(res.status).toBe(200);
		});
	});

	describe("scheme enforcement", () => {
		it("rejects file: scheme", async () => {
			await expect(
				pluginFetch("file:///etc/passwd", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow(/scheme/i);
		});

		it("rejects data: scheme", async () => {
			await expect(
				pluginFetch("data:text/plain,secret", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow(/scheme/i);
		});

		it("rejects ftp: scheme", async () => {
			await expect(
				pluginFetch("ftp://example.com/file", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow(/scheme/i);
		});

		it("accepts http: and https:", async () => {
			for (const url of ["http://a.example.com/", "https://a.example.com/"]) {
				const res = await pluginFetch(url, undefined, {
					capabilities: ["network:request"],
					allowedHosts: ["a.example.com"],
					fetchImpl: mockFetchSequence([okResponse()]),
				});
				expect(res.status).toBe(200);
			}
		});
	});

	describe("allowlist normalisation", () => {
		it("matches when the manifest uses mixed case", async () => {
			const res = await pluginFetch("https://api.example.com/", undefined, {
				capabilities: ["network:request"],
				allowedHosts: ["API.Example.COM"],
				fetchImpl: mockFetchSequence([okResponse()]),
			});
			expect(res.status).toBe(200);
		});

		it("matches when the request uses a trailing dot FQDN", async () => {
			const res = await pluginFetch("https://api.example.com./", undefined, {
				capabilities: ["network:request"],
				allowedHosts: ["api.example.com"],
				fetchImpl: mockFetchSequence([okResponse()]),
			});
			expect(res.status).toBe(200);
		});

		it("matches wildcard patterns case-insensitively", async () => {
			const res = await pluginFetch("https://api.example.com/", undefined, {
				capabilities: ["network:request"],
				allowedHosts: ["*.Example.COM"],
				fetchImpl: mockFetchSequence([okResponse()]),
			});
			expect(res.status).toBe(200);
		});
	});

	// RFC 6761 reserves .localhost and its subdomains for loopback.
	describe("*.localhost", () => {
		it("rejects app.localhost", async () => {
			await expect(
				pluginFetch("http://app.localhost/", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow();
		});

		it("rejects nested *.localhost subdomains", async () => {
			await expect(
				pluginFetch("http://admin.app.localhost/", undefined, {
					capabilities: ["network:request:unrestricted"],
					allowedHosts: [],
					fetchImpl: mockFetchSequence([okResponse()]),
				}),
			).rejects.toThrow();
		});
	});
});

describe("http/fetch handler", () => {
	it("rejects a disallowed host before reading the request body", async () => {
		let bodyRead = false;
		const init = { method: "POST" };
		Object.defineProperty(init, "body", {
			enumerable: true,
			get() {
				bodyRead = true;
				return new TextEncoder().encode("secret");
			},
		});
		const fetchImpl = mockFetchSequence([okResponse()]);
		await expect(
			dispatchPluginOperation("http/fetch", { url: "https://blocked.example.com", init }, {
				plugin: {
					pluginId: "http-plugin",
					capabilities: ["network:request"],
					allowedHosts: ["api.example.com"],
					storageCollections: [],
				},
				host: { httpFetch: () => fetchImpl },
			} as never),
		).rejects.toThrow(/not allowed to fetch from host/i);
		expect(bodyRead).toBe(false);
	});
});
