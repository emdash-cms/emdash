/**
 * Every API route that accepts a request body reads it within a budget.
 *
 * Each route module under `src/astro/routes/api` is imported, and each of its
 * body methods is called against a real runtime with a body that never ends
 * and sends no `Content-Length`. A route that reads the body through the
 * bounded reader stops at its budget. The stream counts what each handler
 * pulls, and errors once a handler pulls past the largest budget any route
 * has, so a route that read without a limit fails here instead of hanging.
 * Each handler whose source reads a body must refuse the endless body for at
 * least one content type; the few that cannot reach their read here are
 * listed with the reason.
 *
 * Astro's dev server buffers a whole request body before routing, so this runs
 * the handlers in-process rather than over HTTP.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DEFAULT_REQUEST_BODY_BYTES, multipartBudget } from "../../../src/api/request-body.js";
import { DEFAULT_MAX_UPLOAD_SIZE } from "../../../src/api/schemas/media.js";
import { WXR_UPLOAD_BODY_BYTES } from "../../../src/astro/routes/api/import/wordpress/analyze.js";
import type { Database } from "../../../src/database/types.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { LocalStorage } from "../../../src/storage/local.js";
import { createTestRuntime, handlersFromRuntime } from "../../utils/mcp-runtime.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
	sequence: (...handlers: unknown[]) => handlers[0],
}));

const ROUTES_DIR = resolve(import.meta.dirname, "../../../src/astro/routes/api");
const METHOD_EXPORT = /export const (POST|PUT|PATCH|DELETE)\b/g;
const TS_EXT = /\.ts$/;
const CHUNK = 64 * 1024;

/** Routes whose budget is larger than the default, from the route inventory. */
const ROUTE_BUDGETS: Record<string, number> = {
	"media.ts": multipartBudget(DEFAULT_MAX_UPLOAD_SIZE),
	"media/[id]/replace.ts": multipartBudget(DEFAULT_MAX_UPLOAD_SIZE),
	"media/providers/[providerId]/index.ts": multipartBudget(DEFAULT_MAX_UPLOAD_SIZE),
	"mcp.ts": Math.ceil(DEFAULT_MAX_UPLOAD_SIZE / 3) * 4 + DEFAULT_REQUEST_BODY_BYTES,
	"import/wordpress/analyze.ts": WXR_UPLOAD_BODY_BYTES,
	"import/wordpress/execute.ts": WXR_UPLOAD_BODY_BYTES,
};

/** Past this, a handler is reading without any limit. */
const UNBOUNDED_AFTER =
	Math.max(DEFAULT_REQUEST_BODY_BYTES, ...Object.values(ROUTE_BUDGETS)) + CHUNK;

/** Route modules that need the Astro build environment to load. */
const UNIMPORTABLE_ROUTES: string[] = [
	// Imports the middleware, which needs the virtual modules of a real build. It reads no body.
	"dev/scheduled-tasks.ts",
];

const NO_PLUGIN =
	"no plugin is registered here; request-body-entry-points.test.ts covers plugin input";

/**
 * Handlers that read a body but answer before reaching the read in this
 * harness, with the status they answer and why. Every other body-reading
 * handler must refuse the endless body for at least one content type.
 */
const ANSWERS_BEFORE_READING: Record<string, { status: string; reason: string }> = {
	"DELETE plugins/[pluginId]/[...path].ts": { status: "404", reason: NO_PLUGIN },
	"PATCH plugins/[pluginId]/[...path].ts": { status: "404", reason: NO_PLUGIN },
	"POST plugins/[pluginId]/[...path].ts": { status: "404", reason: NO_PLUGIN },
	"PUT plugins/[pluginId]/[...path].ts": { status: "404", reason: NO_PLUGIN },
	"PUT admin/plugins/[id]/settings.ts": { status: "404", reason: NO_PLUGIN },
	"PUT admin/hooks/exclusive/[hookName].ts": { status: "400", reason: NO_PLUGIN },
	"POST content/[collection]/[id]/plugin-extensions/[pluginId]/[kind]/[extensionId].ts": {
		status: "404",
		reason: NO_PLUGIN,
	},
	"POST media/providers/[providerId]/index.ts": {
		status: "404",
		reason: "no media provider is configured here",
	},
	"PATCH auth/passkey/[id].ts": { status: "404", reason: "looks up a registered passkey first" },
	"PUT admin/users/[id]/index.ts": { status: "404", reason: "looks up another user first" },
	"POST schema/block-types/[slug]/versions/[version]/activate.ts": {
		status: "400",
		reason: "checks the block type version first",
	},
	"POST auth/signup/request.ts": { status: "503", reason: "needs an email provider" },
	"POST settings/email.ts": { status: "503", reason: "needs an email provider" },
	"POST setup/admin-verify.ts": { status: "400", reason: "needs setup in progress" },
	"PUT admin/transfer/imports/[id]/files/[...path].ts": {
		status: "411",
		reason:
			"streams to storage and requires Content-Length; api-routes.test.ts covers a longer body",
	},
	"PUT media/[id]/upload.ts": {
		status: "400",
		reason: "streams to storage and requires the pending type; covered by the streamed cases below",
	},
};

const CONTENT_TYPES = [
	"application/json",
	"application/x-www-form-urlencoded",
	"multipart/form-data; boundary=surface",
	"text/plain",
] as const;

function listRouteFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return listRouteFiles(path);
		return TS_EXT.test(entry.name) ? [path] : [];
	});
}

interface BodyRoute {
	file: string;
	methods: string[];
	/** Methods whose handler source reads the request body. */
	readers: Set<string>;
}

const BODY_READ =
	/parseBody\(|parseOptionalBody\(|readRequest\w*\(|boundedRequest\(|request\.body|^\s+request,$/m;
const ALIAS_EXPORT = /^export const \w+ = \w+;/;

/**
 * The source of `method`'s handler: from its export to the next export, or the
 * whole module when the export only aliases a shared handler.
 */
function handlerSource(source: string, method: string): string {
	const start = source.search(new RegExp(`^export const ${method}\\b`, "m"));
	const rest = source.slice(start);
	if (ALIAS_EXPORT.test(rest)) return source;
	const next = rest.slice(1).search(/^export /m);
	return next === -1 ? rest : rest.slice(0, next + 1);
}

function bodyRoutes(): BodyRoute[] {
	return listRouteFiles(ROUTES_DIR)
		.map((path) => {
			const source = readFileSync(path, "utf8");
			const methods = [...new Set(Array.from(source.matchAll(METHOD_EXPORT), (m) => m[1]!))];
			return {
				file: relative(ROUTES_DIR, path).replaceAll("\\", "/"),
				methods,
				readers: new Set(methods.filter((m) => BODY_READ.test(handlerSource(source, m)))),
			};
		})
		.filter((route) => route.methods.length > 0);
}

/** A body that never ends; `pulled()` is how much the handler read. */
function endlessBody() {
	let pulled = 0;
	const chunk = new Uint8Array(CHUNK).fill(0x20);
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (pulled > UNBOUNDED_AFTER) {
				controller.error(new Error("read without a limit"));
				return;
			}
			pulled += CHUNK;
			// Yield to the event loop so a handler that reads forever can't starve timers.
			if (pulled % (16 * CHUNK) === 0) await new Promise((r) => setImmediate(r));
			controller.enqueue(chunk);
		},
	});
	return { stream, pulled: () => pulled };
}

/** A body that sends `bytes` and then ends, without `Content-Length`. */
function chunkedBody(bytes: Uint8Array): ReadableStream<Uint8Array> {
	let offset = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (offset >= bytes.byteLength) {
				controller.close();
				return;
			}
			controller.enqueue(bytes.slice(offset, offset + 256 * 1024));
			offset += 256 * 1024;
		},
	});
}

async function encodeForm(form: FormData): Promise<{ bytes: Uint8Array; contentType: string }> {
	const encoded = new Request("http://localhost/", { method: "POST", body: form });
	return {
		bytes: new Uint8Array(await encoded.arrayBuffer()),
		contentType: encoded.headers.get("Content-Type")!,
	};
}

type RouteHandler = (context: APIContext) => Promise<Response>;

const PNG_1X1 = Uint8Array.from(
	atob(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	),
	(c) => c.charCodeAt(0),
);

/** Just over the default request body budget. */
const OVER_DEFAULT = DEFAULT_REQUEST_BODY_BYTES + 1024 * 1024;

describe("API routes read request bodies within a budget", () => {
	let db: Kysely<Database>;
	let runtime: EmDashRuntime;
	let storageDir: string;
	let locals: Record<string, unknown>;
	let entryId: string;
	const seeded = { mediaId: "x", pendingMediaId: "x", redirectId: "x", widgetId: "x" };
	const routes = bodyRoutes();

	/** Params naming rows seeded in `beforeAll`, so routes that look a row up first reach their read. */
	function seededParams(file: string): Record<string, string> {
		if (file === "media/[id]/upload.ts") return { id: seeded.pendingMediaId };
		if (file.startsWith("media/[id]")) return { id: seeded.mediaId };
		if (file.startsWith("redirects/[id]")) return { id: seeded.redirectId };
		if (file.startsWith("widget-areas/[name]/widgets/[id]")) {
			return { name: "sidebar", id: seeded.widgetId };
		}
		if (file.startsWith("widget-areas/[name]")) return { name: "sidebar" };
		return {};
	}

	function routeContext(
		path: string,
		method: string,
		body: ReadableStream<Uint8Array>,
		headers: Record<string, string>,
		params: Record<string, string> = {},
	): APIContext {
		const url = new URL(`http://localhost/_emdash/api/${path}`);
		const request = new Request(url, {
			method,
			headers: {
				"X-EmDash-Request": "1",
				Origin: url.origin,
				Accept: "application/json, text/event-stream",
				...headers,
			},
			body,
			duplex: "half",
		} as RequestInit);
		return {
			params: new Proxy(params, {
				get: (target, name: string) =>
					target[name] ?? (name === "collection" ? "post" : name === "id" ? entryId : "x"),
			}),
			url,
			request,
			locals,
			site: url,
			cookies: { get: () => undefined, set: () => {}, delete: () => {}, has: () => false },
			session: {
				get: async () => undefined,
				set: () => {},
				delete: () => {},
				regenerate: async () => {},
				destroy: () => {},
			},
			redirect: (location: string, status = 302) =>
				new Response(null, { status, headers: { Location: location } }),
			clientAddress: "127.0.0.1",
		} as unknown as APIContext;
	}

	async function route(file: string, method: string): Promise<RouteHandler> {
		const module = (await import(`${ROUTES_DIR}/${file}`)) as Record<string, RouteHandler>;
		return module[method]!;
	}

	beforeAll(async () => {
		db = await setupTestDatabaseWithCollections();
		storageDir = mkdtempSync(join(tmpdir(), "emdash-body-surface-"));
		const storage = new LocalStorage({ directory: storageDir, baseUrl: "/_emdash/api/media/file" });
		runtime = createTestRuntime(db, { storage });
		const handlers = handlersFromRuntime(runtime) as unknown as Record<string | symbol, unknown>;
		const created = await runtime.handleContentCreate("post", { data: { title: "Entry" } });
		entryId = created.success ? created.data.item.id : "x";
		locals = {
			emdash: new Proxy(handlers, {
				get(target, property) {
					if (property in target) return target[property];
					const value: unknown = Reflect.get(runtime, property, runtime);
					return typeof value === "function" ? value.bind(runtime) : value;
				},
			}),
			user: { id: "admin", email: "admin@example.com", name: "Admin", role: 50 },
		};

		async function seed(file: string, path: string, body: unknown, params = {}) {
			const response = await (
				await route(file, "POST")
			)(
				routeContext(
					path,
					"POST",
					chunkedBody(new TextEncoder().encode(JSON.stringify(body))),
					{ "Content-Type": "application/json" },
					params,
				),
			);
			expect(response.status, `seeding ${path}`).toBeLessThan(300);
			return ((await response.json()) as { data: Record<string, unknown> }).data;
		}
		const form = new FormData();
		form.set("file", new File([PNG_1X1], "seed.png", { type: "image/png" }));
		const { bytes, contentType } = await encodeForm(form);
		const media = await (
			await route("media.ts", "POST")
		)(routeContext("media", "POST", chunkedBody(bytes), { "Content-Type": contentType }));
		seeded.mediaId = ((await media.json()) as { data: { item: { id: string } } }).data.item.id;
		const pending = await seed("media/upload-url.ts", "media/upload-url", {
			filename: "pending.pdf",
			contentType: "application/pdf",
			size: 1024,
		});
		seeded.pendingMediaId = String(pending.mediaId);
		const redirect = await seed("redirects/index.ts", "redirects", {
			source: "/old",
			destination: "/new",
		});
		seeded.redirectId = String(redirect.id);
		await seed("widget-areas/index.ts", "widget-areas", { name: "sidebar", label: "Sidebar" });
		const widget = await seed(
			"widget-areas/[name]/widgets.ts",
			"widget-areas/sidebar/widgets",
			{ type: "content", title: "Widget" },
			{ name: "sidebar" },
		);
		seeded.widgetId = String(widget.id);
	});

	afterAll(async () => {
		await teardownTestDatabase(db);
		rmSync(storageDir, { recursive: true, force: true });
	});

	it("finds the body routes", () => {
		expect(routes.length).toBeGreaterThan(100);
	});

	describe("routes with a larger budget accept a chunked body over the default", () => {
		it("multipart media upload", async () => {
			const form = new FormData();
			form.set(
				"file",
				new File([new Uint8Array(OVER_DEFAULT)], "large.pdf", { type: "application/pdf" }),
			);
			const { bytes, contentType } = await encodeForm(form);

			const response = await (
				await route("media.ts", "POST")
			)(routeContext("media", "POST", chunkedBody(bytes), { "Content-Type": contentType }));

			expect(response.status).toBe(201);
		});

		it("streamed media upload", async () => {
			const target = await (
				await route("media/upload-url.ts", "POST")
			)(
				routeContext(
					"media/upload-url",
					"POST",
					chunkedBody(
						new TextEncoder().encode(
							JSON.stringify({
								filename: "large.pdf",
								contentType: "application/pdf",
								size: OVER_DEFAULT,
							}),
						),
					),
					{ "Content-Type": "application/json" },
				),
			);
			expect(target.status).toBe(200);
			const { data } = (await target.json()) as { data: { mediaId: string } };

			const response = await (
				await route("media/[id]/upload.ts", "PUT")
			)(
				routeContext(
					`media/${data.mediaId}/upload`,
					"PUT",
					chunkedBody(new Uint8Array(OVER_DEFAULT)),
					{ "Content-Type": "application/pdf" },
					{ id: data.mediaId },
				),
			);

			expect(response.status).toBeLessThan(300);
		});

		it("WordPress import analysis", async () => {
			const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/"><channel><title>Large</title><description>${"x".repeat(OVER_DEFAULT)}</description></channel></rss>`;
			const form = new FormData();
			form.set("file", new File([wxr], "export.xml", { type: "text/xml" }));
			const { bytes, contentType } = await encodeForm(form);

			const response = await (
				await route("import/wordpress/analyze.ts", "POST")
			)(
				routeContext("import/wordpress/analyze", "POST", chunkedBody(bytes), {
					"Content-Type": contentType,
				}),
			);

			expect(response.status).toBe(200);
		});

		it("MCP endpoint", async () => {
			const message = JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "ping",
				params: { _meta: { padding: "x".repeat(OVER_DEFAULT) } },
			});

			const response = await (
				await route("mcp.ts", "POST")
			)(
				routeContext("mcp", "POST", chunkedBody(new TextEncoder().encode(message)), {
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				}),
			);

			expect(response.status).toBe(200);
		});

		it("a JSON route refuses the same size with the oversized-body error", async () => {
			const body = JSON.stringify({ data: { title: "x".repeat(OVER_DEFAULT) } });

			const response = await (
				await route("content/[collection]/index.ts", "POST")
			)(
				routeContext("content/post", "POST", chunkedBody(new TextEncoder().encode(body)), {
					"Content-Type": "application/json",
				}),
			);

			expect(response.status).toBe(413);
			expect(await response.json()).toMatchObject({ error: { code: "PAYLOAD_TOO_LARGE" } });
		});
	});

	describe("routes answer an endless body in their own error format", () => {
		it("streamed media upload stops at the pending item's declared size", async () => {
			const target = await (
				await route("media/upload-url.ts", "POST")
			)(
				routeContext(
					"media/upload-url",
					"POST",
					chunkedBody(
						new TextEncoder().encode(
							JSON.stringify({ filename: "small.pdf", contentType: "application/pdf", size: 4096 }),
						),
					),
					{ "Content-Type": "application/json" },
				),
			);
			const { data } = (await target.json()) as { data: { mediaId: string } };
			const body = endlessBody();

			const response = await (
				await route("media/[id]/upload.ts", "PUT")
			)(
				routeContext(
					`media/${data.mediaId}/upload`,
					"PUT",
					body.stream,
					{ "Content-Type": "application/pdf" },
					{ id: data.mediaId },
				),
			);

			expect(response.status).toBe(413);
			expect(await response.json()).toMatchObject({ error: { code: "PAYLOAD_TOO_LARGE" } });
			expect(body.pulled()).toBeLessThan(1024 * 1024);
		});

		it("MCP answers with a JSON-RPC error", async () => {
			const body = endlessBody();

			const response = await (
				await route("mcp.ts", "POST")
			)(routeContext("mcp", "POST", body.stream, { "Content-Type": "application/json" }));

			expect(response.status).toBe(413);
			expect(await response.json()).toEqual({
				jsonrpc: "2.0",
				error: { code: -32000, message: "Request body too large" },
				id: null,
			});
		});

		it("MCP checks Accept before reading the body", async () => {
			const body = endlessBody();

			const response = await (
				await route("mcp.ts", "POST")
			)(
				routeContext("mcp", "POST", body.stream, {
					"Content-Type": "application/json",
					Accept: "application/json",
				}),
			);

			expect(response.status).toBe(406);
			expect(body.pulled()).toBeLessThanOrEqual(2 * CHUNK);
		});

		for (const { name, headers, status } of [
			{
				name: "Accept",
				headers: { "Content-Type": "application/json", Accept: "application/json" },
				status: 406,
			},
			{
				name: "Content-Type",
				headers: { "Content-Type": "text/plain", Accept: "application/json, text/event-stream" },
				status: 415,
			},
		]) {
			it(`MCP keeps its ${name} refusal when the declared length is over budget`, async () => {
				const response = await (
					await route("mcp.ts", "POST")
				)(
					routeContext("mcp", "POST", endlessBody().stream, {
						...headers,
						"Content-Length": String(1024 * 1024 * 1024),
					}),
				);

				expect(response.status).toBe(status);
			});
		}

		it("the OAuth token endpoint answers with an OAuth error", async () => {
			const response = await (
				await route("oauth/token.ts", "POST")
			)(
				routeContext("oauth/token", "POST", endlessBody().stream, {
					"Content-Type": "application/x-www-form-urlencoded",
				}),
			);

			expect(response.status).toBe(413);
			expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
			expect(await response.json()).toEqual({
				error: "invalid_request",
				error_description: "Request body too large",
			});
		});
	});

	it(
		"every body route stops reading an endless body at its budget",
		{
			timeout: 20 * 60_000,
		},
		async () => {
			const overBudget: string[] = [];
			const unimportable = new Set<string>();
			const refused = new Set<string>();
			const answers = new Map<string, Set<number | "threw">>();
			for (const contentType of CONTENT_TYPES) {
				for (const { file, methods, readers } of routes) {
					const budget = ROUTE_BUDGETS[file] ?? DEFAULT_REQUEST_BODY_BYTES;
					for (const method of methods) {
						const key = `${method} ${file}`;
						let handler: RouteHandler;
						try {
							handler = await route(file, method);
						} catch {
							unimportable.add(file);
							break;
						}
						const body = endlessBody();
						const context = routeContext(
							file.replace(TS_EXT, ""),
							method,
							body.stream,
							{ "Content-Type": contentType },
							// A DELETE would remove the seeded row for the routes after it.
							method === "DELETE" ? { id: "missing" } : seededParams(file),
						);

						let response: Response | undefined;
						try {
							response = await handler(context);
						} catch {
							// A handler that fails on this synthetic context still must not over-read.
						}
						if (response?.status === 413) refused.add(key);
						else if (readers.has(method)) {
							const seen = answers.get(key) ?? new Set();
							seen.add(response?.status ?? "threw");
							answers.set(key, seen);
						}
						// Slack for what a stream queues ahead of its reader.
						if (body.pulled() > budget + 2 * CHUNK) {
							overBudget.push(`${key} (${contentType}): read ${body.pulled()} of budget ${budget}`);
						}
						await context.request.body?.cancel().catch(() => {});
					}
				}
			}

			const notReached = [...answers]
				.filter(([key]) => !refused.has(key))
				.map(([key, statuses]) => `${key} ${[...statuses].join("/")}`)
				.toSorted();
			const expected = Object.entries(ANSWERS_BEFORE_READING)
				.map(([key, { status }]) => `${key} ${status}`)
				.toSorted();
			expect(overBudget).toEqual([]);
			expect([...unimportable]).toEqual(UNIMPORTABLE_ROUTES);
			expect(notReached).toEqual(expected);
		},
	);
});
