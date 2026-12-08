import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	configuredOrigin,
	createGuardedFetch,
	hostFetch,
	pluginHosts,
	PUBLIC_HOSTS,
	type HostFetchPolicy,
} from "../../../src/egress/host-fetch.js";
import {
	setDefaultHostTransport,
	type HostTransport,
	type HostTransportRequest,
} from "../../../src/egress/transport.js";
import { setDefaultDnsResolver } from "../../../src/egress/validate.js";
import { ssrfSafeFetch } from "../../../src/security/ssrf.js";

const DNS: Record<string, string[]> = {
	"example.com": ["93.184.216.34"],
	"api.example.com": ["93.184.216.35"],
	"cdn.example.com": ["93.184.216.36"],
	"other.example.com": ["93.184.216.37"],
	"rebind.example": ["10.0.0.1"],
	"mixed.example": ["93.184.216.34", "127.0.0.1"],
};

const resolver = vi.fn(async (hostname: string) => DNS[hostname] ?? []);

interface Recorded extends HostTransportRequest {
	headerMap: Headers;
	bodyText: string | null;
}

/** A transport that records every hop and answers from `routes`. */
function routedTransport(routes: Record<string, () => Response>) {
	const calls: Recorded[] = [];
	const transport: HostTransport = {
		async fetch(input) {
			calls.push({
				...input,
				headerMap: new Headers(input.headers),
				bodyText: input.body == null ? null : await new Response(input.body).text(),
			});
			const route = routes[input.url.href];
			return {
				response: route ? route() : new Response("ok"),
				connectedAddress: input.allowedAddresses[0] ?? null,
			};
		},
	};
	return { transport, calls };
}

function redirect(location: string, status = 302): () => Response {
	return () => new Response(null, { status, headers: { Location: location } });
}

let previousResolver: ReturnType<typeof setDefaultDnsResolver>;
let previousTransport: HostTransport | null;
const configuredFetch = vi.fn(async () => new Response("configured"));

beforeEach(() => {
	resolver.mockClear();
	configuredFetch.mockClear();
	previousResolver = setDefaultDnsResolver(resolver);
	previousTransport = setDefaultHostTransport(null);
	vi.stubGlobal("fetch", configuredFetch);
});

afterEach(() => {
	setDefaultDnsResolver(previousResolver);
	setDefaultHostTransport(previousTransport);
	vi.unstubAllGlobals();
});

describe("hostFetch policies", () => {
	const cases: Array<{
		policy: HostFetchPolicy;
		url: string;
		refused?: string;
		addresses?: readonly string[] | null;
	}> = [
		{ policy: PUBLIC_HOSTS, url: "https://example.com/", addresses: ["93.184.216.34"] },
		{ policy: PUBLIC_HOSTS, url: "http://example.com/", addresses: ["93.184.216.34"] },
		{ policy: PUBLIC_HOSTS, url: "http://93.184.216.34/", addresses: ["93.184.216.34"] },
		{ policy: PUBLIC_HOSTS, url: "http://127.0.0.1/", refused: "non-public IP addresses" },
		{ policy: PUBLIC_HOSTS, url: "http://[::1]:8080/", refused: "non-public IP addresses" },
		{ policy: PUBLIC_HOSTS, url: "http://169.254.169.254/", refused: "non-public IP addresses" },
		{ policy: PUBLIC_HOSTS, url: "http://localhost:3000/", refused: "internal hosts" },
		{ policy: PUBLIC_HOSTS, url: "https://app.localhost/", refused: "internal hosts" },
		{ policy: PUBLIC_HOSTS, url: "https://printer.local/", refused: "internal hosts" },
		{ policy: PUBLIC_HOSTS, url: "https://10.0.0.1.nip.io/", refused: "wildcard DNS" },
		{ policy: PUBLIC_HOSTS, url: "https://rebind.example/", refused: "non-public IP address" },
		{ policy: PUBLIC_HOSTS, url: "https://mixed.example/", refused: "non-public IP address" },
		{ policy: PUBLIC_HOSTS, url: "https://nowhere.example/", refused: "resolved to no addresses" },
		{ policy: PUBLIC_HOSTS, url: "ftp://example.com/", refused: "Scheme 'ftp:' is not allowed" },
		{ policy: PUBLIC_HOSTS, url: "not a url", refused: "Invalid URL" },
		{
			policy: configuredOrigin("http://localhost:9000"),
			url: "http://localhost:9000/bucket/key",
			addresses: null,
		},
		{
			policy: configuredOrigin("http://10.0.0.5:9000/"),
			url: "http://10.0.0.5:9000/bucket",
			addresses: null,
		},
		{
			policy: configuredOrigin("https://s3.example.com"),
			url: "https://other.example.com/",
			refused: "is not a configured origin",
		},
		{
			policy: configuredOrigin("https://s3.example.com"),
			url: "http://s3.example.com/",
			refused: "is not a configured origin",
		},
		{
			policy: pluginHosts(["api.example.com"]),
			url: "https://api.example.com/v1",
			addresses: ["93.184.216.35"],
		},
		{
			policy: pluginHosts(["*.example.com"]),
			url: "https://example.com/",
			addresses: ["93.184.216.34"],
		},
		{
			policy: pluginHosts(["api.example.com"]),
			url: "https://other.example.com/",
			refused: 'Host "other.example.com" is not an allowed host',
		},
		{ policy: pluginHosts([]), url: "https://example.com/", refused: "is not an allowed host" },
		{ policy: pluginHosts(["localhost"]), url: "http://localhost/", refused: "internal hosts" },
		{
			policy: pluginHosts(["*.localhost"]),
			url: "http://App.LocalHost./",
			refused: "internal hosts",
		},
		{
			policy: pluginHosts(["rebind.example"]),
			url: "https://rebind.example/",
			refused: "non-public IP address",
		},
	];

	it.each(cases)("$policy.kind $url", async ({ policy, url, refused, addresses }) => {
		const { transport, calls } = routedTransport({});
		const request = hostFetch(url, policy, { transport });
		if (refused) {
			await expect(request).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
			await expect(request).rejects.toThrow(refused);
			expect(calls).toHaveLength(0);
			expect(configuredFetch).not.toHaveBeenCalled();
			return;
		}
		const response = await request;
		expect(response.ok).toBe(true);
		if (addresses === null) {
			expect(calls).toHaveLength(0);
			expect(configuredFetch).toHaveBeenCalledOnce();
			expect(resolver).not.toHaveBeenCalled();
		} else {
			expect(calls).toHaveLength(1);
			expect(calls[0]!.allowedAddresses).toEqual(addresses);
		}
	});

	it("checks plugin hosts before resolving them", async () => {
		const { transport } = routedTransport({});
		await expect(
			hostFetch("https://other.example.com/", pluginHosts(["api.example.com"]), { transport }),
		).rejects.toThrow("not an allowed host");
		expect(resolver).not.toHaveBeenCalled();
	});
});

describe("hostFetch redirects", () => {
	it("validates every hop and passes each hop's own addresses to the transport", async () => {
		const { transport, calls } = routedTransport({
			"https://example.com/start": redirect("https://cdn.example.com/file"),
		});
		const response = await hostFetch("https://example.com/start", PUBLIC_HOSTS, { transport });
		expect(await response.text()).toBe("ok");
		expect(response.redirected).toBe(true);
		expect(response.url).toBe("https://cdn.example.com/file");
		expect(calls.map((call) => call.allowedAddresses)).toEqual([
			["93.184.216.34"],
			["93.184.216.36"],
		]);
	});

	it.each([
		["http://127.0.0.1/admin", "non-public IP addresses"],
		["http://localhost/", "internal hosts"],
		["https://rebind.example/", "non-public IP address"],
		["file:///etc/hosts", "Scheme 'file:' is not allowed"],
	])("refuses a redirect to %s before dispatch", async (location, message) => {
		const { transport, calls } = routedTransport({
			"https://example.com/start": redirect(location),
		});
		await expect(
			hostFetch("https://example.com/start", PUBLIC_HOSTS, { transport }),
		).rejects.toThrow(message);
		expect(calls).toHaveLength(1);
	});

	it("refuses a redirect that leaves a configured origin", async () => {
		configuredFetch.mockResolvedValueOnce(
			new Response(null, { status: 302, headers: { Location: "https://example.com/" } }),
		);
		await expect(
			hostFetch("http://localhost:9000/a", configuredOrigin("http://localhost:9000")),
		).rejects.toThrow("leaves the configured origin");
		expect(configuredFetch).toHaveBeenCalledOnce();
	});

	it("refuses a plugin redirect to an undeclared host", async () => {
		const { transport, calls } = routedTransport({
			"https://api.example.com/": redirect("https://other.example.com/"),
		});
		await expect(
			hostFetch("https://api.example.com/", pluginHosts(["api.example.com"]), { transport }),
		).rejects.toThrow("not an allowed host");
		expect(calls).toHaveLength(1);
	});

	it("refuses an http: hop when httpsOnly is set", async () => {
		const { transport, calls } = routedTransport({
			"https://example.com/": redirect("http://cdn.example.com/"),
		});
		await expect(
			hostFetch("https://example.com/", PUBLIC_HOSTS, { transport, httpsOnly: true }),
		).rejects.toThrow("Only HTTPS URLs are allowed");
		expect(calls).toHaveLength(1);
	});

	it.each([
		[0, 1],
		[2, 3],
		[5, 6],
	])("stops after maxRedirects=%i", async (maxRedirects, dispatched) => {
		const routes: Record<string, () => Response> = {};
		for (let i = 0; i < 10; i++) {
			routes[`https://example.com/${i}`] = redirect(`https://example.com/${i + 1}`);
		}
		const { transport, calls } = routedTransport(routes);
		await expect(
			hostFetch("https://example.com/0", PUBLIC_HOSTS, { transport, maxRedirects }),
		).rejects.toThrow(`Too many redirects (max ${maxRedirects})`);
		expect(calls).toHaveLength(dispatched);
	});

	it("follows up to 20 redirects by default", async () => {
		const routes: Record<string, () => Response> = {};
		for (let i = 0; i < 20; i++) {
			routes[`https://example.com/${i}`] = redirect(`https://example.com/${i + 1}`);
		}
		const { transport, calls } = routedTransport(routes);
		const response = await hostFetch("https://example.com/0", PUBLIC_HOSTS, { transport });
		expect(response.url).toBe("https://example.com/20");
		expect(calls).toHaveLength(21);
	});

	it.each([
		["cross-origin", "https://cdn.example.com/next", false],
		["same-origin", "https://example.com/next", true],
	])("%s redirect credential headers", async (_name, location, kept) => {
		const { transport, calls } = routedTransport({ "https://example.com/": redirect(location) });
		await hostFetch("https://example.com/", PUBLIC_HOSTS, {
			transport,
			headers: {
				Authorization: "Bearer secret",
				Cookie: "session=1",
				"Proxy-Authorization": "Basic x",
				Accept: "application/json",
			},
		});
		const second = calls[1]!.headerMap;
		expect(second.get("accept")).toBe("application/json");
		for (const name of ["authorization", "cookie", "proxy-authorization"]) {
			expect(second.has(name)).toBe(kept);
		}
	});

	it.each([
		[301, "POST", "GET", null],
		[302, "POST", "GET", null],
		[303, "POST", "GET", null],
		[303, "PUT", "GET", null],
		[307, "POST", "POST", "payload"],
		[308, "PUT", "PUT", "payload"],
		[301, "PUT", "PUT", "payload"],
	])("%i after %s continues as %s", async (status, method, nextMethod, nextBody) => {
		const { transport, calls } = routedTransport({
			"https://example.com/": redirect("https://example.com/next", status),
		});
		await hostFetch("https://example.com/", PUBLIC_HOSTS, {
			transport,
			method,
			body: "payload",
			headers: { "Content-Type": "text/plain" },
		});
		expect(calls[1]!.method).toBe(nextMethod);
		expect(calls[1]!.bodyText).toBe(nextBody);
		expect(calls[1]!.headerMap.has("content-type")).toBe(nextBody !== null);
	});

	it("replays a streamed request body on a 307", async () => {
		const { transport, calls } = routedTransport({
			"https://example.com/": redirect("https://example.com/next", 307),
		});
		await hostFetch("https://example.com/", PUBLIC_HOSTS, {
			transport,
			method: "POST",
			body: new Response("streamed").body,
		});
		expect(calls.map((call) => call.bodyText)).toEqual(["streamed", "streamed"]);
	});

	it("returns a 3xx in manual mode", async () => {
		const { transport, calls } = routedTransport({
			"https://example.com/": redirect("http://127.0.0.1/"),
		});
		const response = await hostFetch("https://example.com/", PUBLIC_HOSTS, {
			transport,
			redirect: "manual",
		});
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe("http://127.0.0.1/");
		expect(calls).toHaveLength(1);
	});

	it("throws on a 3xx in error mode", async () => {
		const { transport } = routedTransport({ "https://example.com/": redirect("/next") });
		await expect(
			hostFetch("https://example.com/", PUBLIC_HOSTS, { transport, redirect: "error" }),
		).rejects.toThrow("request was redirected");
	});
});

describe("hostFetch limits", () => {
	it("errors the body stream past maxResponseBytes", async () => {
		const { transport } = routedTransport({
			"https://example.com/": () => new Response("0123456789"),
		});
		const response = await hostFetch("https://example.com/", PUBLIC_HOSTS, {
			transport,
			maxResponseBytes: 4,
			label: "Test",
		});
		await expect(response.arrayBuffer()).rejects.toThrow("Test response exceeds its byte limit");
	});

	it("reads a body exactly at maxResponseBytes", async () => {
		const { transport } = routedTransport({ "https://example.com/": () => new Response("0123") });
		const response = await hostFetch("https://example.com/", PUBLIC_HOSTS, {
			transport,
			maxResponseBytes: 4,
		});
		expect(await response.text()).toBe("0123");
	});

	it("limits configured-origin responses too", async () => {
		configuredFetch.mockResolvedValueOnce(new Response("0123456789"));
		const response = await hostFetch(
			"http://localhost:9000/",
			configuredOrigin("http://localhost:9000"),
			{ maxResponseBytes: 4 },
		);
		await expect(response.text()).rejects.toThrow("exceeds its byte limit");
	});

	it("aborts a request whose connection outlasts the deadline", async () => {
		const transport: HostTransport = {
			fetch: (input) =>
				new Promise((_resolve, reject) => {
					input.signal.addEventListener("abort", () => reject(input.signal.reason));
				}),
		};
		await expect(
			hostFetch("https://example.com/", PUBLIC_HOSTS, { transport, timeoutMs: 20 }),
		).rejects.toMatchObject({ name: "TimeoutError" });
	});

	it("aborts a body that outlasts the deadline", async () => {
		const stalled = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("partial"));
			},
		});
		const { transport } = routedTransport({ "https://example.com/": () => new Response(stalled) });
		const response = await hostFetch("https://example.com/", PUBLIC_HOSTS, {
			transport,
			timeoutMs: 30,
		});
		await expect(response.text()).rejects.toMatchObject({ name: "TimeoutError" });
	});

	it("passes the caller's abort through", async () => {
		const controller = new AbortController();
		controller.abort(new Error("caller stopped"));
		const { transport, calls } = routedTransport({});
		await expect(
			hostFetch("https://example.com/", PUBLIC_HOSTS, { transport, signal: controller.signal }),
		).rejects.toThrow("caller stopped");
		expect(calls).toHaveLength(0);
	});

	it.each([
		["maxRedirects", -1],
		["maxResponseBytes", 1.5],
		["timeoutMs", Number.NaN],
	])("rejects an invalid %s", async (name, value) => {
		await expect(
			hostFetch("https://example.com/", PUBLIC_HOSTS, { [name]: value }),
		).rejects.toBeInstanceOf(TypeError);
	});

	it("refuses a connection outside the validated addresses", async () => {
		const cancel = vi.fn(async () => undefined);
		const transport: HostTransport = {
			async fetch() {
				return {
					response: { status: 200, body: { cancel } } as unknown as Response,
					connectedAddress: "127.0.0.1",
				};
			},
		};
		await expect(hostFetch("https://example.com/", PUBLIC_HOSTS, { transport })).rejects.toThrow(
			"connected outside the validated address set",
		);
		expect(cancel).toHaveBeenCalledOnce();
	});
});

describe("ssrfSafeFetch", () => {
	it("dispatches through the address-pinned transport", async () => {
		const { transport, calls } = routedTransport({});
		setDefaultHostTransport(transport);
		await ssrfSafeFetch("https://example.com/feed");
		expect(calls).toHaveLength(1);
		expect(calls[0]!.allowedAddresses).toEqual(["93.184.216.34"]);
		expect(configuredFetch).not.toHaveBeenCalled();
	});

	it("turns a 303 after a POST into a GET", async () => {
		const { transport, calls } = routedTransport({
			"https://example.com/form": redirect("https://example.com/done", 303),
		});
		setDefaultHostTransport(transport);
		await ssrfSafeFetch("https://example.com/form", { method: "POST", body: "a=1" });
		expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
	});
});

describe("createGuardedFetch", () => {
	it("routes a library's fetch through the policy", async () => {
		const { transport, calls } = routedTransport({});
		const guarded = createGuardedFetch(PUBLIC_HOSTS, { transport });

		const response = await guarded(
			new Request("https://example.com/xrpc", { method: "POST", body: "{}" }),
			{
				headers: { "Content-Type": "application/json" },
			},
		);
		expect(response.ok).toBe(true);
		expect(calls[0]).toMatchObject({ method: "POST", bodyText: "{}" });
		expect(calls[0]!.headerMap.get("content-type")).toBe("application/json");

		await expect(guarded("http://169.254.169.254/latest")).rejects.toThrow("non-public");
		await expect(guarded(new URL("http://localhost/"))).rejects.toThrow("internal hosts");
		expect(calls).toHaveLength(1);
	});

	it("honours the library's manual redirect mode", async () => {
		const { transport } = routedTransport({ "https://example.com/": redirect("/next") });
		const guarded = createGuardedFetch(PUBLIC_HOSTS, { transport });
		const response = await guarded("https://example.com/", { redirect: "manual" });
		expect(response.status).toBe(302);
	});
});
