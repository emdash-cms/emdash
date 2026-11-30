import { Role } from "@emdash-cms/auth";
import type { APIRoute } from "astro";
import { describe, expect, it, vi } from "vitest";

import { GET, HEAD, POST } from "../../../src/astro/routes/api/plugins/[pluginId]/[...path].js";
import { pluginResponse } from "../../../src/plugin-types.js";
import type { RouteMeta } from "../../../src/plugins/routes.js";

function createLocals(
	routeMeta: RouteMeta,
	data: unknown,
	user: unknown = null,
	nativeResponse = false,
) {
	const handlePluginApiRoute = vi.fn(async () => ({ success: true, data, nativeResponse }));
	return {
		locals: {
			user,
			emdash: {
				getPluginRouteMeta: () => routeMeta,
				handlePluginApiRoute,
			},
		},
		handlePluginApiRoute,
	};
}

function invoke(handler: APIRoute, method: string, locals: unknown) {
	return handler({
		params: { pluginId: "reports", path: "download" },
		request: new Request("https://example.com/_emdash/api/plugins/reports/download", {
			method,
			headers: { "X-EmDash-Request": "1" },
		}),
		locals,
	} as never);
}

describe("declared plugin route methods", () => {
	it("returns 405 with Allow before invoking a disallowed method", async () => {
		const { locals, handlePluginApiRoute } = createLocals(
			{ public: true, methods: ["POST", "DELETE"] },
			{ ok: true },
		);
		const response = await invoke(GET, "GET", locals);
		expect(response.status).toBe(405);
		expect(response.headers.get("Allow")).toBe("POST, DELETE");
		expect(handlePluginApiRoute).not.toHaveBeenCalled();
	});

	it("invokes an allowed declared method", async () => {
		const { locals, handlePluginApiRoute } = createLocals(
			{ public: true, methods: ["POST"] },
			{ ok: true },
		);
		const response = await invoke(POST, "POST", locals);
		expect(response.status).toBe(200);
		expect(handlePluginApiRoute).toHaveBeenCalledOnce();
	});
});

describe("raw plugin route responses", () => {
	it("serves declared bytes, status, and safe headers without a JSON envelope", async () => {
		const { locals } = createLocals(
			{ public: true, response: "raw", methods: ["GET"] },
			pluginResponse({
				status: 201,
				headers: { "content-type": "text/csv", "x-plugin": "reports" },
				body: { kind: "bytes", value: new Uint8Array([0, 255, 10]) },
			}),
		);
		const response = await invoke(GET, "GET", locals);
		expect(response.status).toBe(201);
		expect(response.headers.get("content-type")).toBe("text/csv");
		expect(response.headers.get("x-plugin")).toBeNull();
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0, 255, 10]));
	});

	it("applies route-owned caching and strips plugin-owned cache and cookie headers", async () => {
		const { locals } = createLocals(
			{
				public: true,
				response: "raw",
				cacheControl: "public, max-age=60",
			},
			pluginResponse({
				headers: {
					"cache-control": "public, max-age=9999",
					"set-cookie": "session=secret",
				},
			}),
		);
		const response = await invoke(GET, "GET", locals);
		expect(response.headers.get("cache-control")).toBe("public, max-age=60");
		expect(response.headers.get("set-cookie")).toBeNull();
	});

	it("does not cache a raw error status", async () => {
		const { locals } = createLocals(
			{
				public: true,
				response: "raw",
				cacheControl: "public, max-age=60",
			},
			pluginResponse({ status: 404, body: { kind: "text", value: "missing" } }),
		);
		const response = await invoke(GET, "GET", locals);
		expect(response.status).toBe(404);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
	});

	it("forces private raw routes to remain private and no-store", async () => {
		const { locals } = createLocals(
			{ public: false, response: "raw", cacheControl: "public, max-age=600" },
			pluginResponse({ headers: { "cache-control": "public, max-age=9999" } }),
			{ id: "admin", role: Role.ADMIN },
		);
		const response = await invoke(GET, "GET", locals);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
	});

	it("rejects external redirects from public raw routes", async () => {
		const { locals } = createLocals(
			{ public: true, response: "raw" },
			pluginResponse({
				status: 302,
				headers: { location: "https://attacker.example/phish" },
			}),
		);
		const response = await invoke(GET, "GET", locals);
		expect(response.status).toBe(500);
		expect(response.headers.get("location")).toBeNull();
	});

	describe("behind a TLS-terminating proxy", () => {
		function invokeBehindProxy(location: string) {
			const { locals } = createLocals(
				{ public: true, response: "raw" },
				pluginResponse({ status: 302, headers: { location } }),
			);
			Object.assign(locals.emdash, { config: { siteUrl: "https://example.com" } });
			return GET({
				params: { pluginId: "reports", path: "download" },
				request: new Request("http://example.com/_emdash/api/plugins/reports/download"),
				locals,
			} as never);
		}

		it.each([
			"http:other.example/landing",
			"http:/other.example/landing",
			"http:\\other.example/landing",
			"http://example.com/download/complete",
		])("rejects a public raw redirect to %s", async (location) => {
			const response = await invokeBehindProxy(location);
			expect(response.status).toBe(500);
			expect(response.headers.get("location")).toBeNull();
		});

		it.each(["/_emdash/admin", "https://example.com/download/complete"])(
			"allows a public raw redirect to %s",
			async (location) => {
				const response = await invokeBehindProxy(location);
				expect(response.status).toBe(302);
				expect(response.headers.get("location")).toBe(location);
			},
		);
	});

	it.each(["/_emdash/admin", "https://example.com/download/complete"])(
		"allows a safe public raw redirect to %s",
		async (location) => {
			const { locals } = createLocals(
				{ public: true, response: "raw" },
				pluginResponse({ status: 302, headers: { location } }),
			);
			const response = await invoke(GET, "GET", locals);
			expect(response.status).toBe(302);
			expect(response.headers.get("location")).toBe(location);
		},
	);

	it("allows external redirects from authenticated private raw routes", async () => {
		const location = "https://docs.example/download";
		const { locals } = createLocals(
			{ public: false, response: "raw" },
			pluginResponse({ status: 302, headers: { location } }),
			{ id: "admin", role: Role.ADMIN },
		);
		const response = await invoke(GET, "GET", locals);
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe(location);
	});

	it("rejects active content but keeps undeclared marker-shaped values as JSON", async () => {
		const active = createLocals(
			{ public: true, response: "raw" },
			pluginResponse({
				headers: { "content-type": "text/html" },
				body: { kind: "text", value: "<script>alert(1)</script>" },
			}),
		);
		expect((await invoke(GET, "GET", active.locals)).status).toBe(500);

		const undeclared = createLocals(
			{ public: true },
			pluginResponse({ body: { kind: "text", value: "plain" } }),
		);
		const response = await invoke(GET, "GET", undeclared.locals);
		expect(await response.json()).toEqual({
			success: true,
			data: {
				__emdashPluginResponse: true,
				status: 200,
				headers: [],
				body: { kind: "text", value: "plain" },
			},
		});
	});

	it("keeps ordinary JSON response objects enveloped", async () => {
		const data = { status: 201, headers: {}, body: "ordinary JSON" };
		const { locals } = createLocals({ public: true }, data);
		const response = await invoke(GET, "GET", locals);
		expect(await response.json()).toEqual({ success: true, data });
	});

	it("exports a real HEAD handler that suppresses the raw body", async () => {
		const { locals } = createLocals(
			{ public: true, response: "raw", methods: ["HEAD"] },
			pluginResponse({ body: { kind: "text", value: "hidden" } }),
		);
		const response = await invoke(HEAD, "HEAD", locals);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("");
	});
});

describe("native Web Response results", () => {
	function createNativeLocals(routeMeta: RouteMeta, data: Response, user: unknown = null) {
		return createLocals(routeMeta, data, user, true);
	}

	it("serves text and cookies without requiring a raw response declaration", async () => {
		const result = new Response("ok", {
			status: 201,
			statusText: "Created",
			headers: [
				["set-cookie", "cart=123; Path=/; HttpOnly"],
				["set-cookie", "currency=USD; Path=/"],
			],
		});
		const { locals } = createNativeLocals({ public: true }, result);
		const response = await invoke(POST, "POST", locals);
		expect(response.status).toBe(201);
		expect(response.statusText).toBe("Created");
		expect(response.headers.getSetCookie()).toEqual(result.headers.getSetCookie());
		expect(await response.text()).toBe("ok");
		expect(response.headers.get("cache-control")).toBe("private, no-store");
	});

	it.each([
		["GET", GET],
		["HEAD", HEAD],
	] as const)("does not publicly cache a cookie-bearing %s response", async (method, handler) => {
		const cookie = "cart=123; Path=/; HttpOnly";
		const { locals } = createNativeLocals(
			{ public: true, cacheControl: "public, max-age=60" },
			new Response("ok", { headers: { "Set-Cookie": cookie } }),
		);
		const response = await invoke(handler, method, locals);
		expect(response.headers.get("set-cookie")).toBe(cookie);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(await response.text()).toBe(method === "HEAD" ? "" : "ok");
	});

	it("keeps declared raw native routes on the pluginResponse contract", async () => {
		const { locals } = createNativeLocals(
			{ public: true, response: "raw" },
			new Response("<script>alert(1)</script>", {
				headers: { "content-type": "text/html", "set-cookie": "session=abc" },
			}),
		);
		const response = await invoke(GET, "GET", locals);
		expect(response.status).toBe(500);
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(await response.json()).toMatchObject({
			success: false,
			error: { code: "INVALID_PLUGIN_RESPONSE" },
		});
	});

	it("passes through immutable redirect responses", async () => {
		const location = "https://payments.example/checkout";
		const { locals } = createNativeLocals({ public: true }, Response.redirect(location, 303));
		const response = await invoke(POST, "POST", locals);
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe(location);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
	});

	it("recognizes responses from a different constructor", async () => {
		const result = new Response("ok");
		const OriginalResponse = globalThis.Response;
		vi.stubGlobal("Response", class extends OriginalResponse {});
		try {
			expect(result).not.toBeInstanceOf(Response);
			const { locals } = createNativeLocals({ public: true }, result);
			expect(await (await invoke(POST, "POST", locals)).text()).toBe("ok");
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("suppresses a native response body for HEAD", async () => {
		const { locals } = createNativeLocals({ public: true }, new Response("hidden"));
		const response = await invoke(HEAD, "HEAD", locals);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("");
	});

	it("cancels streamed native response bodies for HEAD", async () => {
		const cancel = vi.fn();
		const stream = new ReadableStream({ cancel });
		const { locals } = createNativeLocals({ public: true }, new Response(stream));
		const response = await invoke(HEAD, "HEAD", locals);
		expect(await response.text()).toBe("");
		expect(cancel).toHaveBeenCalledOnce();
	});

	it("returns a controlled error for an already-consumed native response", async () => {
		const result = new Response("already read");
		await result.text();
		const { locals } = createNativeLocals({ public: true }, result);
		const response = await invoke(GET, "GET", locals);
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			success: false,
			error: { code: "INVALID_PLUGIN_RESPONSE" },
		});
	});

	it.each([
		{ public: true, status: 200, expected: "public, max-age=60" },
		{ public: true, status: 400, expected: "private, no-store" },
		{ public: false, status: 200, expected: "private, no-store" },
	])(
		"keeps route-owned caching for $public/$status",
		async ({ public: isPublic, status, expected }) => {
			const { locals } = createNativeLocals(
				{ public: isPublic, cacheControl: "public, max-age=60" },
				new Response("body", { status, headers: { "cache-control": "public, max-age=9999" } }),
				{ id: "admin", role: Role.ADMIN },
			);
			const response = await invoke(GET, "GET", locals);
			expect(response.status).toBe(status);
			expect(response.headers.get("cache-control")).toBe(expected);
			expect(await response.text()).toBe("body");
		},
	);
});
