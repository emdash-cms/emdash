import { randomUUID } from "node:crypto";

import { SqliteDialect } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { pluginResponse } from "../../../src/plugin-types.js";
import { definePlugin, definePluginRoute } from "../../../src/plugins/define-plugin.js";
import { dispatchPluginApiRequest } from "../../../src/plugins/http-route-dispatch.js";
import type { RouteCallerInput } from "../../../src/plugins/routes.js";
import type { PluginRoute } from "../../../src/plugins/types.js";

const runtimes: EmDashRuntime[] = [];

afterEach(async () => {
	await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
});

async function invoke(route: PluginRoute, request: Request, user?: RouteCallerInput) {
	const runtime = await EmDashRuntime.create({
		config: { database: { entrypoint: randomUUID(), config: {}, type: "sqlite" } },
		plugins: [definePlugin({ id: "raw-demo", version: "1.0.0", routes: { test: route } })],
		createDialect: () => new SqliteDialect({ database: new Database(":memory:") }),
		createStorage: null,
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
	});
	runtimes.push(runtime);
	return dispatchPluginApiRequest({
		runtime,
		pluginId: "raw-demo",
		path: "/test",
		request,
		user,
	});
}

const editor: RouteCallerInput = {
	id: "editor-1",
	email: "editor@example.com",
	name: null,
	role: 40,
	createdAt: new Date(0),
};

function redirectRoute(status: number, location: string, isPublic = false) {
	return definePluginRoute({
		public: isPublic,
		...(isPublic ? {} : { permission: "content:read" }),
		methods: ["GET", "POST", "PUT"],
		response: "raw",
		handler: async () => pluginResponse({ status, headers: { location } }),
	});
}

function adminRequest(method: string) {
	return new Request("https://example.com/_emdash/api/plugins/raw-demo/test", {
		method,
		headers: { "X-EmDash-Request": "1" },
		...(method === "GET" ? {} : { body: "{}" }),
	});
}

describe("raw plugin route redirects", () => {
	const publishUrl = "/_emdash/api/content/posts/01ABC/publish";

	it.each([
		[307, "POST", false],
		[308, "POST", false],
		[302, "PUT", false],
		[307, "POST", true],
	])(
		"refuses a %i redirect that would repeat a %s request (public: %s)",
		async (status, method, isPublic) => {
			const response = await invoke(
				redirectRoute(status, publishUrl, isPublic),
				adminRequest(method),
				isPublic ? undefined : editor,
			);
			expect(response.status).toBe(500);
			expect(response.headers.get("location")).toBeNull();
		},
	);

	it.each([
		[303, "POST"],
		[302, "POST"],
		[307, "GET"],
	])("passes a %i redirect for a %s request", async (status, method) => {
		const response = await invoke(redirectRoute(status, "/done"), adminRequest(method), editor);
		expect(response.status).toBe(status);
		expect(response.headers.get("location")).toBe("/done");
	});
});

describe("trusted raw plugin route runtime", () => {
	it("preserves request and response bytes across the full runtime boundary", async () => {
		const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0xff, 0, 13, 10, 128]);
		const response = await invoke(
			definePluginRoute({
				public: true,
				methods: ["POST"],
				request: { body: "bytes", maxBytes: 1024 },
				response: "raw",
				handler: async ({ input }) =>
					pluginResponse({
						status: 202,
						headers: { "content-type": "application/octet-stream" },
						body: { kind: "bytes", value: input },
					}),
			}),
			new Request("https://example.com/_emdash/api/plugins/raw-demo/test", {
				method: "POST",
				body: bytes,
			}),
		);
		expect(response.status).toBe(202);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
	});

	it("preserves webhook text and keeps legacy JSON parsing unchanged", async () => {
		const text = '{  "b": 1,\r\n  "a": "x"  }';
		let delivered = "";
		const textResponse = await invoke(
			definePluginRoute({
				public: true,
				request: { body: "text" },
				handler: async ({ input }) => {
					delivered = input;
					return { ok: true };
				},
			}),
			new Request("https://example.com/_emdash/api/plugins/raw-demo/test", {
				method: "POST",
				body: text,
			}),
		);
		expect(textResponse.status).toBe(200);
		expect(delivered).toBe(text);

		let legacyInput: unknown;
		const legacyResponse = await invoke(
			{
				public: true,
				handler: async ({ input }) => {
					legacyInput = input;
					return { ok: true };
				},
			},
			new Request("https://example.com/_emdash/api/plugins/raw-demo/test", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: text,
			}),
		);
		expect(legacyResponse.status).toBe(200);
		expect(legacyInput).toEqual({ a: "x", b: 1 });
	});

	it("preserves parsed input and the original request body through the runtime", async () => {
		const text = '{  "b": 1,\r\n  "a": "x"  }';
		let legacyInput: unknown;
		let requestText = "";
		const response = await invoke(
			{
				public: true,
				handler: async ({ input, request }) => {
					legacyInput = input;
					requestText = await request.clone().text();
					return { ok: true };
				},
			},
			new Request("https://example.com/_emdash/api/plugins/raw-demo/test", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: text,
			}),
		);

		expect(legacyInput).toEqual({ a: "x", b: 1 });
		expect(requestText).toBe(text);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ success: true, data: { ok: true } });
	});

	it("keeps default native routes JSON-enveloped when a handler returns a Response", async () => {
		const response = await invoke(
			{
				public: true,
				handler: async () =>
					new Response("<script>alert(1)</script>", {
						status: 201,
						headers: { "content-type": "text/html", "set-cookie": "session=abc" },
					}),
			},
			new Request("https://example.com/_emdash/api/plugins/raw-demo/test"),
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("application/json");
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(await response.text()).not.toContain("<script>");
	});

	it("returns a bounded request error before invoking the handler", async () => {
		let invoked = false;
		const response = await invoke(
			definePluginRoute({
				public: true,
				request: { body: "bytes", maxBytes: 2 },
				handler: async () => {
					invoked = true;
					return null;
				},
			}),
			new Request("https://example.com/_emdash/api/plugins/raw-demo/test", {
				method: "POST",
				body: new Uint8Array([1, 2, 3]),
			}),
		);
		expect(response.status).toBe(413);
		expect(invoked).toBe(false);
	});
});
