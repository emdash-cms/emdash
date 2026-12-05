import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, it, expect } from "vitest";

import { createHeaderAwareFetch, customHeadersInterceptor } from "../../../src/client/cf-access.js";
import type { Interceptor } from "../../../src/client/transport.js";
import {
	createTransport,
	csrfInterceptor,
	refreshInterceptor,
	tokenInterceptor,
} from "../../../src/client/transport.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create an interceptor that adds a header to the request */
function createHeaderInterceptor(name: string, value: string): Interceptor {
	return async (req, next) => {
		const headers = new Headers(req.headers);
		headers.set(name, value);
		return next(new Request(req, { headers }));
	};
}

/** Create a mock fetch that returns a fixed response */
function mockFetch(body: unknown = {}, status: number = 200): Interceptor {
	return async () =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "Content-Type": "application/json" },
		});
}

// ---------------------------------------------------------------------------
// createTransport
// ---------------------------------------------------------------------------

describe("createTransport", () => {
	it("calls global fetch when no interceptors are provided", async () => {
		const transport = createTransport({
			interceptors: [mockFetch({ ok: true })],
		});

		const res = await transport.fetch(new Request("https://example.com"));
		expect(res.status).toBe(200);
		const json = await res.json();
		expect(json).toEqual({ ok: true });
	});

	it("runs interceptors in order", async () => {
		const order: string[] = [];

		const first: Interceptor = async (req, next) => {
			order.push("first-before");
			const res = await next(req);
			order.push("first-after");
			return res;
		};

		const second: Interceptor = async (req, next) => {
			order.push("second-before");
			const res = await next(req);
			order.push("second-after");
			return res;
		};

		const transport = createTransport({
			interceptors: [first, second, mockFetch()],
		});

		await transport.fetch(new Request("https://example.com"));
		expect(order).toEqual(["first-before", "second-before", "second-after", "first-after"]);
	});

	it("allows interceptors to modify requests", async () => {
		let capturedHeader: string | null = null;

		const addHeader = createHeaderInterceptor("X-Custom", "test-value");

		const capture: Interceptor = async (req) => {
			capturedHeader = req.headers.get("X-Custom");
			return new Response("ok");
		};

		const transport = createTransport({
			interceptors: [addHeader, capture],
		});

		await transport.fetch(new Request("https://example.com"));
		expect(capturedHeader).toBe("test-value");
	});

	it("allows interceptors to retry on failure", async () => {
		let attempts = 0;

		const retryOnce: Interceptor = async (req, next) => {
			const res = await next(req);
			if (res.status === 401 && attempts === 0) {
				attempts++;
				return next(req);
			}
			return res;
		};

		let callCount = 0;
		const backend: Interceptor = async () => {
			callCount++;
			if (callCount === 1) {
				return new Response("unauthorized", { status: 401 });
			}
			return new Response("ok", { status: 200 });
		};

		const transport = createTransport({
			interceptors: [retryOnce, backend],
		});

		const res = await transport.fetch(new Request("https://example.com"));
		expect(res.status).toBe(200);
		expect(callCount).toBe(2);
	});
});

// ---------------------------------------------------------------------------
// csrfInterceptor
// ---------------------------------------------------------------------------

describe("csrfInterceptor", () => {
	it("adds X-EmDash-Request header to POST requests", async () => {
		let capturedHeader: string | null = null;
		const capture: Interceptor = async (req) => {
			capturedHeader = req.headers.get("X-EmDash-Request");
			return new Response("ok");
		};

		const transport = createTransport({
			interceptors: [csrfInterceptor(), capture],
		});

		await transport.fetch(new Request("https://example.com", { method: "POST" }));
		expect(capturedHeader).toBe("1");
	});

	it("adds X-EmDash-Request header to PUT requests", async () => {
		let capturedHeader: string | null = null;
		const capture: Interceptor = async (req) => {
			capturedHeader = req.headers.get("X-EmDash-Request");
			return new Response("ok");
		};

		const transport = createTransport({
			interceptors: [csrfInterceptor(), capture],
		});

		await transport.fetch(new Request("https://example.com", { method: "PUT" }));
		expect(capturedHeader).toBe("1");
	});

	it("adds X-EmDash-Request header to DELETE requests", async () => {
		let capturedHeader: string | null = null;
		const capture: Interceptor = async (req) => {
			capturedHeader = req.headers.get("X-EmDash-Request");
			return new Response("ok");
		};

		const transport = createTransport({
			interceptors: [csrfInterceptor(), capture],
		});

		await transport.fetch(new Request("https://example.com", { method: "DELETE" }));
		expect(capturedHeader).toBe("1");
	});

	it("does NOT add header to GET requests", async () => {
		let capturedHeader: string | null = null;
		const capture: Interceptor = async (req) => {
			capturedHeader = req.headers.get("X-EmDash-Request");
			return new Response("ok");
		};

		const transport = createTransport({
			interceptors: [csrfInterceptor(), capture],
		});

		await transport.fetch(new Request("https://example.com", { method: "GET" }));
		expect(capturedHeader).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// tokenInterceptor
// ---------------------------------------------------------------------------

describe("tokenInterceptor", () => {
	it("adds Authorization Bearer header to all requests", async () => {
		let capturedAuth: string | null = null;
		const capture: Interceptor = async (req) => {
			capturedAuth = req.headers.get("Authorization");
			return new Response("ok");
		};

		const transport = createTransport({
			interceptors: [tokenInterceptor("ec_pat_abc123"), capture],
		});

		await transport.fetch(new Request("https://example.com"));
		expect(capturedAuth).toBe("Bearer ec_pat_abc123");
	});

	it("adds Authorization to both GET and POST", async () => {
		const captured: string[] = [];
		const capture: Interceptor = async (req) => {
			captured.push(req.headers.get("Authorization") ?? "");
			return new Response("ok");
		};

		const transport = createTransport({
			interceptors: [tokenInterceptor("tok"), capture],
		});

		await transport.fetch(new Request("https://example.com", { method: "GET" }));
		await transport.fetch(new Request("https://example.com", { method: "POST" }));
		expect(captured).toEqual(["Bearer tok", "Bearer tok"]);
	});
});

// ---------------------------------------------------------------------------
// Interceptor composition
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// refreshInterceptor
// ---------------------------------------------------------------------------

describe("refreshInterceptor", () => {
	it("unwraps { success, data: { access_token } } envelope from token endpoint", async () => {
		let retryAuth: string | null = null;
		let refreshedToken: string | null = null;
		let refreshedRefresh: string | null = null;

		const interceptor = refreshInterceptor({
			refreshToken: "rt_old",
			tokenEndpoint: "https://example.com/_emdash/api/oauth/token/refresh",
			onTokenRefreshed: (accessToken, refreshToken) => {
				refreshedToken = accessToken;
				refreshedRefresh = refreshToken;
			},
		});

		// Mock: first call returns 401, refresh endpoint returns wrapped envelope,
		// retry should use the new token
		let callCount = 0;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.includes("/oauth/token/refresh")) {
				// Server wraps in { success, data: ... } via apiSuccess/unwrapResult
				return new Response(
					JSON.stringify({
						success: true,
						data: {
							access_token: "new_access",
							refresh_token: "new_refresh",
							expires_in: 3600,
						},
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return originalFetch(input);
		};

		try {
			const backend: Interceptor = async (req) => {
				callCount++;
				if (callCount === 1) {
					return new Response("unauthorized", { status: 401 });
				}
				retryAuth = req.headers.get("Authorization");
				return new Response("ok", { status: 200 });
			};

			const transport = createTransport({
				interceptors: [interceptor, backend],
			});

			const res = await transport.fetch(new Request("https://example.com/api/test"));
			expect(res.status).toBe(200);
			expect(callCount).toBe(2);
			expect(retryAuth).toBe("Bearer new_access");
			expect(refreshedToken).toBe("new_access");
			expect(refreshedRefresh).toBe("new_refresh");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("shares a refresh when concurrent 401s race with the first retry", async () => {
		function deferred<T>() {
			let resolve!: (value: T) => void;
			const promise = new Promise<T>((res) => {
				resolve = res;
			});
			return { promise, resolve };
		}

		const firstRetryStarted = deferred<void>();
		const secondRetryStarted = deferred<void>();
		let refreshCount = 0;
		let currentToken = "old";
		const retryTokens: string[] = [];

		const send = async (request: Request) => {
			if (!request.url.endsWith("/oauth/token/refresh")) {
				throw new Error(`Unexpected refresh request: ${request.url}`);
			}

			refreshCount++;
			currentToken = `new-${refreshCount}`;
			return new Response(JSON.stringify({ access_token: currentToken, expires_in: 3600 }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		};

		const interceptor = refreshInterceptor({
			refreshToken: "rt_old",
			tokenEndpoint: "https://example.com/_emdash/api/oauth/token/refresh",
			fetch: send,
		});

		let initialRequests = 0;
		const backend: Interceptor = async (request) => {
			const token = request.headers.get("Authorization")?.replace("Bearer ", "");
			if (token === "old") {
				initialRequests++;
				if (initialRequests === 2) {
					// Do not let the second 401 race ahead of the first refresh and retry.
					await firstRetryStarted.promise;
				}
				return new Response("unauthorized", { status: 401 });
			}

			retryTokens.push(token ?? "");
			if (retryTokens.length === 1) {
				firstRetryStarted.resolve();
				// The second retry releases this response even if it uses a stale token.
				await secondRetryStarted.promise;
			} else {
				secondRetryStarted.resolve();
			}

			return new Response(token === currentToken ? "ok" : "stale", {
				status: token === currentToken ? 200 : 401,
			});
		};

		const transport = createTransport({ interceptors: [interceptor, backend] });
		const request = () =>
			transport.fetch(
				new Request("https://example.com/api/test", {
					headers: { Authorization: "Bearer old" },
				}),
			);

		const responses = await Promise.all([request(), request()]);

		expect(responses.map((response) => response.status)).toEqual([200, 200]);
		expect(retryTokens).toEqual(["new-1", "new-1"]);
		expect(refreshCount).toBe(1);
	});

	it("retries a request that has a body, resending the same payload", async () => {
		const payload = JSON.stringify({ title: "hello" });
		const seenBodies: string[] = [];
		let retryAuth: string | null = null;

		const interceptor = refreshInterceptor({
			refreshToken: "rt_old",
			tokenEndpoint: "https://example.com/_emdash/api/oauth/token/refresh",
		});

		const originalFetch = globalThis.fetch;
		globalThis.fetch = async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.includes("/oauth/token/refresh")) {
				return new Response(
					JSON.stringify({
						success: true,
						data: { access_token: "new_access", expires_in: 3600 },
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return originalFetch(input);
		};

		try {
			const backend: Interceptor = async (req) => {
				// Read the body, as a real fetch does — this is what leaves the
				// request used and makes it unusable as a template for the retry
				seenBodies.push(await req.text());
				if (seenBodies.length === 1) {
					return new Response("unauthorized", { status: 401 });
				}
				retryAuth = req.headers.get("Authorization");
				return new Response("ok", { status: 200 });
			};

			const transport = createTransport({
				interceptors: [interceptor, backend],
			});

			const res = await transport.fetch(
				new Request("https://example.com/_emdash/api/content/posts", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: payload,
				}),
			);

			expect(res.status).toBe(200);
			expect(retryAuth).toBe("Bearer new_access");
			expect(seenBodies).toEqual([payload, payload]);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});

// ---------------------------------------------------------------------------
// Interceptor composition
// ---------------------------------------------------------------------------

describe("interceptor composition", () => {
	it("csrf + token interceptors compose correctly", async () => {
		let capturedAuth: string | null = null;
		let capturedCsrf: string | null = null;

		const capture: Interceptor = async (req) => {
			capturedAuth = req.headers.get("Authorization");
			capturedCsrf = req.headers.get("X-EmDash-Request");
			return new Response("ok");
		};

		const transport = createTransport({
			interceptors: [csrfInterceptor(), tokenInterceptor("tok"), capture],
		});

		await transport.fetch(new Request("https://example.com", { method: "POST" }));
		expect(capturedAuth).toBe("Bearer tok");
		expect(capturedCsrf).toBe("1");
	});
});

// ---------------------------------------------------------------------------
// Redirects
// ---------------------------------------------------------------------------

describe("redirects", () => {
	interface Seen {
		method: string;
		url: string;
		accessId: string | undefined;
		body: string;
	}

	async function startServer(
		handler: (req: IncomingMessage, res: ServerResponse) => void,
	): Promise<{ origin: string; seen: Seen[]; close: () => Promise<void> }> {
		const seen: Seen[] = [];
		const server = createServer(async (req, res) => {
			let body = "";
			for await (const chunk of req) body += String(chunk);
			const accessId = req.headers["cf-access-client-id"];
			seen.push({
				method: req.method ?? "",
				url: req.url ?? "",
				accessId: typeof accessId === "string" ? accessId : undefined,
				body,
			});
			handler(req, res);
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const { port } = server.address() as AddressInfo;
		return {
			origin: `http://127.0.0.1:${port}`,
			seen,
			close: () => new Promise((resolve) => server.close(() => resolve())),
		};
	}

	function redirect(res: ServerResponse, status: number, location: string) {
		res.writeHead(status, { Location: location });
		res.end();
	}

	it("does not send custom headers to another origin", async () => {
		const other = await startServer((_req, res) => res.end("ok"));
		const site = await startServer((_req, res) => redirect(res, 302, `${other.origin}/elsewhere`));
		try {
			const transport = createTransport({
				interceptors: [customHeadersInterceptor({ "CF-Access-Client-Id": "access-id" })],
			});
			const res = await transport.fetch(new Request(`${site.origin}/_emdash/api/schema`));
			expect(res.status).toBe(302);
			expect(other.seen).toEqual([]);
		} finally {
			await site.close();
			await other.close();
		}
	});

	it("does not resend the refresh token to another origin", async () => {
		const other = await startServer((_req, res) => res.end("{}"));
		const site = await startServer((req, res) => {
			if (req.url === "/_emdash/api/oauth/token/refresh") {
				redirect(res, 307, `${other.origin}/token`);
			} else {
				res.writeHead(401);
				res.end();
			}
		});
		try {
			const transport = createTransport({
				interceptors: [
					refreshInterceptor({
						refreshToken: "ec_ort_secret",
						tokenEndpoint: `${site.origin}/_emdash/api/oauth/token/refresh`,
					}),
				],
			});
			const res = await transport.fetch(new Request(`${site.origin}/_emdash/api/schema`));
			expect(res.status).toBe(401);
			expect(other.seen).toEqual([]);
		} finally {
			await site.close();
			await other.close();
		}
	});

	it("does not send custom headers to another origin from the login fetch", async () => {
		const other = await startServer((_req, res) => res.end("ok"));
		const site = await startServer((_req, res) => redirect(res, 308, `${other.origin}/revoke`));
		try {
			const headerFetch = createHeaderAwareFetch({ "CF-Access-Client-Id": "access-id" });
			const res = await headerFetch(`${site.origin}/_emdash/api/oauth/token/revoke`, {
				method: "POST",
				body: JSON.stringify({ token: "ec_ort_secret" }),
			});
			expect(res.status).toBe(308);
			expect(other.seen).toEqual([]);
		} finally {
			await site.close();
			await other.close();
		}
	});

	it("keeps the headers of a Request passed to the login fetch", async () => {
		const site = await startServer((_req, res) => res.end("ok"));
		try {
			const res = await createHeaderAwareFetch({})(
				new Request(`${site.origin}/_emdash/api/auth/me`, {
					headers: { "CF-Access-Client-Id": "access-id" },
				}),
			);
			expect(res.status).toBe(200);
			expect(site.seen.map((request) => request.accessId)).toEqual(["access-id"]);
		} finally {
			await site.close();
		}
	});

	it("follows redirects on the same origin", async () => {
		const site = await startServer((req, res) => {
			if (req.url === "/old") redirect(res, 301, "/new");
			else if (req.url === "/form") redirect(res, 303, "/new");
			else res.end("ok");
		});
		try {
			const transport = createTransport({
				interceptors: [customHeadersInterceptor({ "CF-Access-Client-Id": "access-id" })],
			});
			const res = await transport.fetch(new Request(`${site.origin}/old`));
			expect(res.status).toBe(200);
			expect(await res.text()).toBe("ok");

			const posted = await transport.fetch(
				new Request(`${site.origin}/form`, { method: "POST", body: "payload" }),
			);
			expect(posted.status).toBe(200);
			expect(
				site.seen.map(({ method, url, accessId, body }) => [method, url, accessId, body]),
			).toEqual([
				["GET", "/old", "access-id", ""],
				["GET", "/new", "access-id", ""],
				["POST", "/form", "access-id", "payload"],
				["GET", "/new", "access-id", ""],
			]);
		} finally {
			await site.close();
		}
	});
});
