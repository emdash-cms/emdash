import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { Role } from "@emdash-cms/auth";
import { describe, it, expect } from "vitest";

import { GET as schemaGET } from "../../../src/astro/routes/api/schema/index.js";
import { customHeadersInterceptor } from "../../../src/client/cf-access.js";
import { EmDashClient, EmDashApiError } from "../../../src/client/index.js";
import type { Interceptor } from "../../../src/client/transport.js";
import { BlockTypeRegistry } from "../../../src/schema/block-type-registry.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

// Regex patterns for route matching
const CONTENT_POSTS_ABC_REGEX = /\/content\/posts\/abc/;

// ---------------------------------------------------------------------------
// Mock backend
// ---------------------------------------------------------------------------

interface MockRoute {
	method: string;
	path: RegExp | string;
	handler: (req: Request) => Response | Promise<Response>;
}

/**
 * Creates a mock HTTP backend as an interceptor.
 * Routes are matched in order. Unmatched requests return 404.
 */
function createMockBackend(routes: MockRoute[]): Interceptor {
	return async (req) => {
		const url = new URL(req.url);
		const path = url.pathname + url.search;

		for (const route of routes) {
			if (req.method !== route.method) continue;
			if (typeof route.path === "string") {
				if (!path.includes(route.path)) continue;
			} else {
				if (!route.path.test(path)) continue;
			}
			return route.handler(req);
		}

		return new Response(
			JSON.stringify({ error: { code: "NOT_FOUND", message: "No matching route" } }),
			{ status: 404, headers: { "Content-Type": "application/json" } },
		);
	};
}

/**
 * Mirrors the API response envelope: `{ success: true, data }` on 2xx and
 * `{ success: false, error }` on 4xx/5xx.
 */
function jsonResponse(body: unknown, status: number = 200): Response {
	// Error callers already pass `{ error: ... }`; add the discriminant so the
	// fixture matches what `apiError()` actually sends.
	const payload =
		status >= 400
			? { success: false, ...(typeof body === "object" && body !== null ? body : {}) }
			: { success: true, data: body };
	return new Response(JSON.stringify(payload), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function mediaUsageRepairCollection(
	collection: string,
	status: "complete" | "partial" | "failed" | "stale",
) {
	return {
		collection,
		status,
		indexedSourceCount: status === "complete" ? 1 : 0,
		failedSourceCount: status === "failed" ? 1 : 0,
		skippedSourceCount: status === "partial" || status === "stale" ? 1 : 0,
		deletedSourceCount: 0,
		lastErrorCode: status === "complete" ? null : "CONTENT_USAGE_REPAIR_CONFLICT",
		startedAt: "2026-07-07T00:00:00.000Z",
		completedAt: status === "stale" ? null : "2026-07-07T00:00:01.000Z",
	};
}

function mediaUsageRepairResponse(
	collection: string,
	status: "complete" | "partial" | "failed" | "stale",
) {
	const summary = mediaUsageRepairCollection(collection, status);
	return {
		status,
		indexedSourceCount: summary.indexedSourceCount,
		failedSourceCount: summary.failedSourceCount,
		skippedSourceCount: summary.skippedSourceCount,
		deletedSourceCount: summary.deletedSourceCount,
		collections: [summary],
	};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("EmDashClient", () => {
	it("surfaces setup-required dev bypass errors without calling the API", async () => {
		const originalFetch = globalThis.fetch;
		let apiRequestCalled = false;
		globalThis.fetch = async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.endsWith("/_emdash/api/auth/dev-bypass")) {
				return new Response(
					JSON.stringify({
						error: {
							code: "SETUP_REQUIRED",
							message: "Complete setup before using the dev bypass",
						},
					}),
					{ status: 409, headers: { "Content-Type": "application/json" } },
				);
			}
			apiRequestCalled = true;
			return new Response("unexpected API request", { status: 500 });
		};

		try {
			const client = new EmDashClient({ baseUrl: "http://localhost:4321", devBypass: true });
			await expect(client.collections()).rejects.toMatchObject({
				status: 409,
				code: "SETUP_REQUIRED",
				message: "Complete setup before using the dev bypass",
			});
			expect(apiRequestCalled).toBe(false);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("retries dev authentication after setup on the same client and shares concurrent attempts", async () => {
		const originalFetch = globalThis.fetch;
		let setupComplete = false;
		let bypassRequests = 0;
		const apiCookies: (string | null)[] = [];
		globalThis.fetch = async (input) => {
			const request = new Request(input);
			if (request.url.endsWith("/_emdash/api/auth/dev-bypass")) {
				bypassRequests++;
				if (!setupComplete) {
					return jsonResponse(
						{ error: { code: "SETUP_REQUIRED", message: "Complete setup first" } },
						409,
					);
				}
				return new Response("{}", {
					headers: { "Set-Cookie": "session=dev-session; Path=/; HttpOnly" },
				});
			}
			apiCookies.push(request.headers.get("cookie"));
			return jsonResponse({ items: [{ slug: "posts", label: "Posts", supports: [] }] });
		};

		try {
			const client = new EmDashClient({ baseUrl: "http://localhost:4321", devBypass: true });
			const failures = await Promise.allSettled([client.collections(), client.collections()]);
			for (const result of failures) {
				expect(result.status).toBe("rejected");
				if (result.status === "rejected") {
					expect(result.reason).toBeInstanceOf(EmDashApiError);
					expect(result.reason).toMatchObject({ status: 409, code: "SETUP_REQUIRED" });
				}
			}
			expect(bypassRequests).toBe(1);
			expect(apiCookies).toEqual([]);

			setupComplete = true;
			const recovered = await Promise.all([client.collections(), client.collections()]);
			for (const collections of recovered) {
				expect(collections).toMatchObject([{ slug: "posts" }]);
			}
			await client.collections();
			expect(bypassRequests).toBe(2);
			expect(apiCookies).toEqual(Array(3).fill("session=dev-session"));
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	describe("_rev token flow", () => {
		it("blind update (no _rev) succeeds", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections/posts",
					handler: () =>
						jsonResponse({
							item: {
								slug: "posts",
								label: "Posts",
								fields: [{ slug: "title", type: "string", label: "Title" }],
							},
						}),
				},
				{
					method: "PUT",
					path: CONTENT_POSTS_ABC_REGEX,
					handler: async (req) => {
						const body = (await req.json()) as Record<string, unknown>;
						// No _rev should be sent
						expect(body._rev).toBeUndefined();
						return jsonResponse({
							item: { id: "abc", data: { title: "Blind" } },
							_rev: "newrev",
						});
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const updated = await client.update("posts", "abc", {
				data: { title: "Blind" },
			});
			expect(updated.data.title).toBe("Blind");
		});

		it("get() returns _rev on the item", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections/posts",
					handler: () =>
						jsonResponse({
							item: {
								slug: "posts",
								label: "Posts",
								fields: [{ slug: "title", type: "string", label: "Title" }],
							},
						}),
				},
				{
					method: "GET",
					path: CONTENT_POSTS_ABC_REGEX,
					handler: () =>
						jsonResponse({
							item: {
								id: "abc",
								type: "posts",
								slug: "hello",
								status: "draft",
								data: { title: "Hello" },
								authorId: null,
								createdAt: "2026-01-01",
								updatedAt: "2026-01-01",
								publishedAt: null,
								scheduledAt: null,
								liveRevisionId: null,
								draftRevisionId: null,
							},
							_rev: "dGVzdHJldg",
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const post = await client.get("posts", "abc");
			expect(post.id).toBe("abc");
			expect(post._rev).toBe("dGVzdHJldg");
		});

		it("update() sends _rev when provided", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections/posts",
					handler: () =>
						jsonResponse({
							item: {
								slug: "posts",
								label: "Posts",
								fields: [{ slug: "title", type: "string", label: "Title" }],
							},
						}),
				},
				{
					method: "PUT",
					path: CONTENT_POSTS_ABC_REGEX,
					handler: async (req) => {
						const body = await req.json();
						expect((body as Record<string, unknown>)._rev).toBe("dGVzdHJldg");
						return jsonResponse({
							item: { id: "abc", data: { title: "Updated" } },
							_rev: "bmV3cmV2",
						});
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const updated = await client.update("posts", "abc", {
				data: { title: "Updated" },
				_rev: "dGVzdHJldg",
			});
			expect(updated.data.title).toBe("Updated");
			expect(updated._rev).toBe("bmV3cmV2");
		});

		it("update() appends locale for slug resolution", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections/posts",
					handler: () =>
						jsonResponse({
							item: {
								slug: "posts",
								label: "Posts",
								fields: [{ slug: "title", type: "string", label: "Title" }],
							},
						}),
				},
				{
					method: "PUT",
					path: "/content/posts/shared?locale=fr",
					handler: () =>
						jsonResponse({
							item: { id: "fr-id", locale: "fr", data: { title: "French Updated" } },
							_rev: "bmV3cmV2",
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const updated = await client.update("posts", "shared", {
				data: { title: "French Updated" },
				locale: "fr",
			});

			expect(updated.id).toBe("fr-id");
			expect(updated.locale).toBe("fr");
		});
	});

	describe("create()", () => {
		it("does not require a prior get()", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections/posts",
					handler: () =>
						jsonResponse({
							item: {
								slug: "posts",
								label: "Posts",
								fields: [{ slug: "title", type: "string", label: "Title" }],
							},
						}),
				},
				{
					method: "POST",
					path: "/content/posts",
					handler: () =>
						jsonResponse({
							item: {
								id: "new1",
								type: "posts",
								slug: "hello",
								status: "draft",
								data: { title: "Hello" },
								authorId: null,
								createdAt: "2026-01-01",
								updatedAt: "2026-01-01",
								publishedAt: null,
								scheduledAt: null,
								liveRevisionId: null,
								draftRevisionId: null,
							},
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const item = await client.create("posts", {
				data: { title: "Hello" },
				slug: "hello",
			});
			expect(item.id).toBe("new1");
		});
	});

	describe("content dates", () => {
		function captureBodies() {
			const bodies: Array<{ path: string; body: unknown }> = [];
			const backend: Interceptor = async (req) => {
				const path = new URL(req.url).pathname;
				const text = await req.text();
				bodies.push({ path, body: text ? JSON.parse(text) : undefined });
				return jsonResponse({ item: { id: "abc" } });
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});
			return { client, bodies };
		}

		it("sends publishedAt when updating, including null to clear it", async () => {
			const { client, bodies } = captureBodies();

			await client.update("posts", "abc", { publishedAt: "2019-04-01T00:00:00.000Z" });
			await client.update("posts", "abc", { publishedAt: null });
			await client.update("posts", "abc", { slug: "renamed" });

			expect(bodies.map(({ body }) => body)).toEqual([
				{ publishedAt: "2019-04-01T00:00:00.000Z" },
				{ publishedAt: null },
				{ slug: "renamed" },
			]);
		});

		it("sends publishedAt when publishing", async () => {
			const { client, bodies } = captureBodies();

			await client.publish("posts", "abc", { publishedAt: "2019-04-01T00:00:00.000Z" });
			await client.publish("posts", "abc", {
				publishedAt: "2019-04-01T00:00:00.000Z",
				overrideLock: true,
			});
			await client.publish("posts", "abc");

			expect(bodies).toEqual([
				{
					path: "/_emdash/api/content/posts/abc/publish",
					body: { publishedAt: "2019-04-01T00:00:00.000Z" },
				},
				{
					path: "/_emdash/api/content/posts/abc/publish",
					body: { publishedAt: "2019-04-01T00:00:00.000Z", overrideLock: true },
				},
				{ path: "/_emdash/api/content/posts/abc/publish", body: undefined },
			]);
		});
	});

	describe("API error handling", () => {
		it.each([
			["upstream timed out", "Internal Server Error", "upstream timed out"],
			[" \n upstream timed out \n ", "Internal Server Error", "upstream timed out"],
			["{invalid json", "Internal Server Error", "{invalid json"],
			["x".repeat(600), "Internal Server Error", "x".repeat(500)],
			["", "Internal Server Error", "Internal Server Error"],
			[" \n\t ", "Internal Server Error", "Internal Server Error"],
			["", "", "HTTP 500"],
		])("preserves a useful message for non-JSON body %j", async (body, statusText, message) => {
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [async () => new Response(body, { status: 500, statusText })],
			});

			await expect(client.list("posts")).rejects.toMatchObject({
				name: "EmDashApiError",
				status: 500,
				code: "UNKNOWN_ERROR",
				message,
			});
		});

		it("falls back to status text when the error body cannot be read", async () => {
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				interceptors: [
					async () =>
						new Response(
							new ReadableStream({
								start(controller) {
									controller.error(new Error("Connection closed"));
								},
							}),
							{ status: 502, statusText: "Bad Gateway" },
						),
				],
			});

			await expect(client.list("posts")).rejects.toMatchObject({
				name: "EmDashApiError",
				status: 502,
				code: "UNKNOWN_ERROR",
				message: "Bad Gateway",
			});
		});

		it("throws EmDashApiError on 4xx responses", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections",
					handler: () => jsonResponse({ error: { code: "FORBIDDEN", message: "No access" } }, 403),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			try {
				await client.collections();
				expect.fail("Should have thrown");
			} catch (error) {
				expect(error).toBeInstanceOf(EmDashApiError);
				const apiErr = error as EmDashApiError;
				expect(apiErr.status).toBe(403);
				expect(apiErr.code).toBe("FORBIDDEN");
				expect(apiErr.message).toBe("No access");
			}
		});

		it("throws EmDashApiError on 500 responses", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/manifest",
					handler: () =>
						jsonResponse(
							{
								error: {
									code: "INTERNAL_ERROR",
									message: "Something broke",
								},
							},
							500,
						),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			try {
				await client.manifest();
				expect.fail("Should have thrown");
			} catch (error) {
				expect(error).toBeInstanceOf(EmDashApiError);
				expect((error as EmDashApiError).status).toBe(500);
			}
		});
	});

	describe("list()", () => {
		it("returns items and nextCursor", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/content/posts",
					handler: () =>
						jsonResponse({
							items: [
								{
									id: "1",
									type: "posts",
									slug: "a",
									status: "published",
									data: {},
								},
								{
									id: "2",
									type: "posts",
									slug: "b",
									status: "published",
									data: {},
								},
							],
							nextCursor: "cursor123",
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.list("posts", { status: "published" });
			expect(result.items).toHaveLength(2);
			expect(result.nextCursor).toBe("cursor123");
		});

		it("serializes indexed field filters", async () => {
			let fieldFilters: string | null = null;
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/content/posts",
					handler: (request) => {
						fieldFilters = new URL(request.url).searchParams.get("fieldFilters");
						return jsonResponse({ items: [] });
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await client.list("posts", {
				fieldFilters: {
					priority: { in: ["urgent", "high"] },
					score: { gte: 80 },
					resolved: false,
				},
			});

			expect(JSON.parse(fieldFilters!)).toEqual({
				priority: { in: ["urgent", "high"] },
				score: { gte: 80 },
				resolved: false,
			});
		});
	});

	describe("listAll()", () => {
		it("follows cursors until exhaustion", async () => {
			let page = 0;
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/content/posts",
					handler: () => {
						page++;
						if (page === 1) {
							return jsonResponse({
								items: [{ id: "1", data: {} }],
								nextCursor: "page2",
							});
						}
						return jsonResponse({
							items: [{ id: "2", data: {} }],
						});
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const all = [];
			for await (const item of client.listAll("posts")) {
				all.push(item);
			}
			expect(all).toHaveLength(2);
			expect(all[0]?.id).toBe("1");
			expect(all[1]?.id).toBe("2");
		});
	});

	describe("delete/publish/unpublish/schedule/restore", () => {
		it("calls the correct endpoints", async () => {
			const calledPaths: string[] = [];

			const backend: Interceptor = async (req) => {
				calledPaths.push(`${req.method} ${new URL(req.url).pathname}`);
				return jsonResponse({});
			};

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await client.delete("posts", "abc");
			await client.publish("posts", "abc");
			await client.unpublish("posts", "abc");
			await client.schedule("posts", "abc", { at: "2026-03-01T00:00:00Z" });
			await client.restore("posts", "abc");

			expect(calledPaths).toEqual([
				"DELETE /_emdash/api/content/posts/abc",
				"POST /_emdash/api/content/posts/abc/publish",
				"POST /_emdash/api/content/posts/abc/unpublish",
				"POST /_emdash/api/content/posts/abc/schedule",
				"POST /_emdash/api/content/posts/abc/restore",
			]);
		});

		it("sends the locale for slug resolution", async () => {
			const calledPaths: string[] = [];
			const backend: Interceptor = async (req) => {
				const url = new URL(req.url);
				calledPaths.push(`${req.method} ${url.pathname}${url.search}`);
				return jsonResponse({});
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await client.delete("posts", "hello", { locale: "fr", overrideLock: true });
			await client.publish("posts", "hello", { locale: "fr" });
			await client.unpublish("posts", "hello", { locale: "fr" });
			await client.schedule("posts", "hello", { at: "2026-03-01T00:00:00Z", locale: "fr" });
			await client.restore("posts", "hello", { locale: "fr" });

			expect(calledPaths).toEqual([
				"DELETE /_emdash/api/content/posts/hello?overrideLock=true&locale=fr",
				"POST /_emdash/api/content/posts/hello/publish?locale=fr",
				"POST /_emdash/api/content/posts/hello/unpublish?locale=fr",
				"POST /_emdash/api/content/posts/hello/schedule?locale=fr",
				"POST /_emdash/api/content/posts/hello/restore?locale=fr",
			]);
		});
	});

	describe("schema methods", () => {
		it("deleteCollection sends force to the API as a query parameter", async () => {
			const calledPaths: string[] = [];
			const backend: Interceptor = async (req) => {
				const url = new URL(req.url);
				calledPaths.push(`${req.method} ${url.pathname}${url.search}`);
				return jsonResponse({});
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await client.deleteCollection("posts");
			await client.deleteCollection("posts", { force: false });
			await client.deleteCollection("posts", { force: true });

			expect(calledPaths).toEqual([
				"DELETE /_emdash/api/schema/collections/posts",
				"DELETE /_emdash/api/schema/collections/posts",
				"DELETE /_emdash/api/schema/collections/posts?force=true",
			]);
		});

		it("schema route wraps JSON exports in the API data envelope", async () => {
			const db = await setupTestDatabaseWithCollections();

			try {
				const response = await schemaGET({
					request: new Request("http://localhost:4321/_emdash/api/schema"),
					locals: {
						emdash: { db },
						user: { id: "user_1", role: Role.EDITOR },
					},
				} as never);

				expect(response.status).toBe(200);
				const version = response.headers.get("X-Schema-Version");
				expect(version).toBeTruthy();

				const body = await response.json();
				expect(body).toEqual({
					success: true,
					data: expect.objectContaining({
						collections: expect.arrayContaining([
							expect.objectContaining({ slug: "page" }),
							expect.objectContaining({ slug: "post" }),
						]),
						version,
					}),
				});
			} finally {
				await teardownTestDatabase(db);
			}
		});

		it("schema TypeScript export imports every type emitted by the interfaces", async () => {
			const db = await setupTestDatabaseWithCollections();

			try {
				const response = await schemaGET({
					request: new Request("http://localhost:4321/_emdash/api/schema?format=typescript"),
					locals: {
						emdash: { db },
						user: { id: "user_1", role: Role.EDITOR },
					},
				} as never);

				expect(response.status).toBe(200);
				expect(response.headers.get("Content-Type")).toBe("text/typescript");

				const body = await response.text();
				expect(body).toContain(
					'import type { BylineSummary, ContentBylineCredit, TaxonomyTerm, PortableTextBlock } from "emdash";',
				);
				expect(body).toContain("byline?: BylineSummary | null;");
				expect(body).toContain("bylines?: ContentBylineCredit[];");
				expect(body).toContain("terms?: Record<string, TaxonomyTerm[]>;");
			} finally {
				await teardownTestDatabase(db);
			}
		});

		it("schema TypeScript export types a blocks field as the union of its retained block versions", async () => {
			const db = await setupTestDatabaseWithCollections();

			try {
				const blocks = new BlockTypeRegistry(db);
				const hero = await blocks.createBlockType({
					slug: "hero",
					label: "Hero",
					fields: [{ slug: "heading", label: "Heading", type: "string", required: true }],
				});
				await blocks.updateBlockType("hero", {
					expectedFingerprint: hero.versions[0]!.fingerprint,
					breaking: true,
					fields: [
						{ slug: "heading", label: "Heading", type: "string", required: true },
						{ slug: "body", label: "Body", type: "portableText", required: true },
					],
				});
				await new SchemaRegistry(db).createField("page", {
					slug: "layout",
					label: "Layout",
					type: "blocks",
					validation: { allowedTypes: ["hero"] },
				});

				const response = await schemaGET({
					request: new Request("http://localhost:4321/_emdash/api/schema?format=typescript"),
					locals: {
						emdash: { db },
						user: { id: "user_1", role: Role.EDITOR },
					},
				} as never);

				expect(response.status).toBe(200);
				const body = await response.text();
				expect(body).toContain("  layout?: PageLayoutBlock[];");
				expect(body).toContain("export type PageLayoutBlock = PageLayoutHeroBlock;");
				expect(body).toContain(
					"export type PageLayoutHeroBlock = PageLayoutHeroV1Block | PageLayoutHeroV2Block;",
				);
				expect(body).toContain('  _type: "hero";');
				expect(body).toContain('  "body": PortableTextBlock[];');
				expect(body).not.toContain("unknown[]");
			} finally {
				await teardownTestDatabase(db);
			}
		});

		it("collections() returns list", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections",
					handler: () =>
						jsonResponse({
							items: [
								{ slug: "posts", label: "Posts", supports: [] },
								{ slug: "pages", label: "Pages", supports: [] },
							],
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const cols = await client.collections();
			expect(cols).toHaveLength(2);
			expect(cols[0]?.slug).toBe("posts");
		});

		it("schemaExport() returns collections and version", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema",
					handler: () =>
						jsonResponse({
							collections: [
								{
									slug: "posts",
									label: "Posts",
									labelSingular: "Post",
									supports: ["drafts"],
									fields: [
										{
											slug: "title",
											label: "Title",
											type: "string",
											required: true,
											unique: false,
										},
									],
								},
							],
							version: "schema-v1",
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const schema = await client.schemaExport();
			expect(schema.collections).toHaveLength(1);
			expect(schema.collections[0]?.slug).toBe("posts");
			expect(schema.version).toBe("schema-v1");
		});

		it("schemaTypes() returns raw TypeScript", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: /\/schema\?format=typescript$/,
					handler: () =>
						new Response("export interface Post { title: string }\n", {
							status: 200,
							headers: { "Content-Type": "text/typescript" },
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await expect(client.schemaTypes()).resolves.toBe("export interface Post { title: string }\n");
		});

		it("schemaExport() throws EmDashApiError on non-2xx responses", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema",
					handler: () =>
						jsonResponse(
							{
								error: {
									code: "SCHEMA_EXPORT_ERROR",
									message: "Schema export failed",
								},
							},
							500,
						),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await expect(client.schemaExport()).rejects.toMatchObject({
				status: 500,
				code: "SCHEMA_EXPORT_ERROR",
				message: "Schema export failed",
			});
		});

		it("createCollection() sends correct payload", async () => {
			let capturedBody: unknown;
			const backend = createMockBackend([
				{
					method: "POST",
					path: "/schema/collections",
					handler: async (req) => {
						capturedBody = await req.json();
						return jsonResponse({
							item: {
								slug: "events",
								label: "Events",
								labelSingular: "Event",
							},
						});
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await client.createCollection({
				slug: "events",
				label: "Events",
				labelSingular: "Event",
			});

			expect(capturedBody).toEqual({
				slug: "events",
				label: "Events",
				labelSingular: "Event",
			});
		});
	});

	describe("media usage reads", () => {
		it("serializes Main library and folder media filters", async () => {
			const capturedUrls: URL[] = [];
			const backend: Interceptor = async (req) => {
				capturedUrls.push(new URL(req.url));
				return jsonResponse({ items: [] });
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await client.mediaList({ folderId: null });
			await client.mediaList({ folderId: "folder/one" });

			expect(capturedUrls.map((url) => url.searchParams.get("folderId"))).toEqual([
				"unfiled",
				"folder/one",
			]);
		});

		it("lists and mutates media folders with encoded IDs", async () => {
			const requests: Array<{ method: string; url: URL; body: unknown }> = [];
			const backend: Interceptor = async (req) => {
				const url = new URL(req.url);
				const text = await req.text();
				requests.push({ method: req.method, url, body: text ? JSON.parse(text) : undefined });
				if (req.method === "GET" && url.pathname.endsWith("/media/folders/folder%2Fone")) {
					return jsonResponse({ item: { id: "folder/one", name: "One" } });
				}
				if (req.method === "GET") {
					return jsonResponse({ items: [{ id: "folder/one", name: "One" }], nextCursor: "next" });
				}
				if (req.method === "DELETE") return jsonResponse({ deleted: true });
				if (url.pathname.endsWith("/media/media%2Fone")) {
					return jsonResponse({
						item: { id: "media/one", folderId: null, focalX: 0.25, focalY: 0.75 },
					});
				}
				return jsonResponse({ item: { id: "folder/one", name: "Updated" } });
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const list = await client.mediaFolderList({
				limit: 25,
				cursor: "after / folder",
				q: "photo set",
			});
			const fetched = await client.mediaFolderGet("folder/one");
			const created = await client.mediaFolderCreate("Created");
			const updated = await client.mediaFolderUpdate("folder/one", "Updated");
			await client.mediaFolderDelete("folder/one");
			const media = await client.mediaSetFolder("media/one", null);

			expect(list).toEqual({ items: [{ id: "folder/one", name: "One" }], nextCursor: "next" });
			expect(created).toEqual({ id: "folder/one", name: "Updated" });
			expect(updated).toEqual({ id: "folder/one", name: "Updated" });
			expect(fetched).toEqual({ id: "folder/one", name: "One" });
			expect(media).toEqual({ id: "media/one", folderId: null });
			expect(Object.fromEntries(requests[0]?.url.searchParams ?? [])).toEqual({
				limit: "25",
				cursor: "after / folder",
				q: "photo set",
			});
			expect(
				requests.map(({ method, url, body }) => ({ method, path: url.pathname, body })).slice(1),
			).toEqual([
				{
					method: "GET",
					path: "/_emdash/api/media/folders/folder%2Fone",
					body: undefined,
				},
				{ method: "POST", path: "/_emdash/api/media/folders", body: { name: "Created" } },
				{
					method: "PUT",
					path: "/_emdash/api/media/folders/folder%2Fone",
					body: { name: "Updated" },
				},
				{
					method: "DELETE",
					path: "/_emdash/api/media/folders/folder%2Fone",
					body: undefined,
				},
				{
					method: "PUT",
					path: "/_emdash/api/media/media%2Fone",
					body: { folderId: null },
				},
			]);
		});

		it("requests a numbered media page and returns its total", async () => {
			let capturedUrl: URL | undefined;
			const backend: Interceptor = async (req) => {
				capturedUrl = new URL(req.url);
				return jsonResponse({ items: [{ id: "media-1" }], totalCount: 37 });
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.mediaList({ page: 2, limit: 25 });

			expect(Object.fromEntries(capturedUrl?.searchParams ?? [])).toEqual({
				limit: "25",
				page: "2",
			});
			expect(result).toEqual({ items: [{ id: "media-1" }], totalCount: 37 });
		});

		it("opts media list into usage summaries with an exact includeUsage value", async () => {
			let capturedUrl: URL | undefined;
			const backend: Interceptor = async (req) => {
				capturedUrl = new URL(req.url);
				return jsonResponse({
					items: [
						{
							id: "media-1",
							usage: {
								count: null,
								coverage: { scope: "all_content_collections", status: "partial" },
							},
						},
					],
					nextCursor: "next-media",
				});
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.mediaList({
				mimeType: "image/png",
				limit: 25,
				cursor: "after / one",
				includeUsage: true,
			});

			expect(capturedUrl?.pathname).toBe("/_emdash/api/media");
			expect(Object.fromEntries(capturedUrl?.searchParams ?? [])).toEqual({
				mimeType: "image/png",
				limit: "25",
				cursor: "after / one",
				includeUsage: "1",
			});
			expect(result).toEqual({
				items: [
					{
						id: "media-1",
						usage: {
							count: null,
							coverage: { scope: "all_content_collections", status: "partial" },
						},
					},
				],
				nextCursor: "next-media",
			});
		});

		it("omits includeUsage from media list when it is false", async () => {
			let capturedUrl: URL | undefined;
			const backend: Interceptor = async (req) => {
				capturedUrl = new URL(req.url);
				return jsonResponse({ items: [] });
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await client.mediaList({ includeUsage: false });

			expect(capturedUrl?.pathname).toBe("/_emdash/api/media");
			expect(capturedUrl?.search).toBe("");
		});

		it("opts media get into a usage summary without changing item unwrapping", async () => {
			let capturedUrl: URL | undefined;
			const backend: Interceptor = async (req) => {
				capturedUrl = new URL(req.url);
				return jsonResponse({
					item: {
						id: "media/one",
						usage: {
							count: 3,
							coverage: { scope: "all_content_collections", status: "complete" },
						},
					},
				});
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const item = await client.mediaGet("media/one", { includeUsage: true });

			expect(capturedUrl?.pathname).toBe("/_emdash/api/media/media%2Fone");
			expect(capturedUrl?.search).toBe("?includeUsage=1");
			expect(item).toEqual({
				id: "media/one",
				usage: {
					count: 3,
					coverage: { scope: "all_content_collections", status: "complete" },
				},
			});
		});

		it("omits includeUsage from media get when it is false", async () => {
			let capturedUrl: URL | undefined;
			const backend: Interceptor = async (req) => {
				capturedUrl = new URL(req.url);
				return jsonResponse({ item: { id: "media-1" } });
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await client.mediaGet("media-1", { includeUsage: false });

			expect(capturedUrl?.pathname).toBe("/_emdash/api/media/media-1");
			expect(capturedUrl?.search).toBe("");
		});

		it("serializes media usage detail pagination and unwraps grouped details", async () => {
			let capturedUrl: URL | undefined;
			const response = {
				items: [
					{
						collection: "posts",
						contentId: "post-1",
						title: "Launch notes",
						slug: "launch-notes",
						locale: "en",
						status: "published",
						scheduledAt: null,
						deletedAt: null,
						sources: [
							{
								variant: "columns",
								occurrences: [
									{
										fieldSlug: "hero",
										fieldPath: "hero",
										occurrenceIndex: 0,
										referenceType: "image_field",
									},
								],
							},
						],
					},
				],
				nextCursor: "next / group",
				coverage: { scope: "all_content_collections", status: "complete" },
			};
			const backend: Interceptor = async (req) => {
				capturedUrl = new URL(req.url);
				return jsonResponse(response);
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.mediaGetUsage("media/one", {
				limit: 25,
				cursor: "after / group",
			});

			expect(capturedUrl?.pathname).toBe("/_emdash/api/media/media%2Fone/usage");
			expect(Object.fromEntries(capturedUrl?.searchParams ?? [])).toEqual({
				limit: "25",
				cursor: "after / group",
			});
			expect(result).toEqual(response);
		});

		it.each([
			[403, "INSUFFICIENT_SCOPE", "Admin scope required"],
			[404, "NOT_FOUND", "Media not found"],
		] as const)(
			"throws EmDashApiError for media usage detail HTTP %i responses",
			async (status, code, message) => {
				const backend = createMockBackend([
					{
						method: "GET",
						path: "/media/media-1/usage",
						handler: () => jsonResponse({ error: { code, message } }, status),
					},
				]);
				const client = new EmDashClient({
					baseUrl: "http://localhost:4321",
					token: "test",
					interceptors: [backend],
				});

				await expect(client.mediaGetUsage("media-1")).rejects.toMatchObject({
					name: "EmDashApiError",
					status,
					code,
					message,
				});
			},
		);
	});

	describe("mediaRepairUsage()", () => {
		it("sends collection repair requests with the caller-provided body", async () => {
			let capturedPath = "";
			let capturedBody: unknown;
			const backend = createMockBackend([
				{
					method: "POST",
					path: "/admin/media-usage/repair",
					handler: async (req) => {
						capturedPath = new URL(req.url).pathname;
						capturedBody = await req.json();
						return jsonResponse(mediaUsageRepairResponse("posts", "complete"));
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.mediaRepairUsage({ scope: "collection", collection: "posts" });

			expect(capturedPath).toBe("/_emdash/api/admin/media-usage/repair");
			expect(capturedBody).toEqual({ scope: "collection", collection: "posts" });
			expect(result).toMatchObject({
				status: "complete",
				collections: [expect.objectContaining({ collection: "posts", status: "complete" })],
			});
		});

		it("sends all-content repair requests with the explicit all scope", async () => {
			let capturedBody: unknown;
			const backend = createMockBackend([
				{
					method: "POST",
					path: "/admin/media-usage/repair",
					handler: async (req) => {
						capturedBody = await req.json();
						return jsonResponse({
							...mediaUsageRepairResponse("posts", "complete"),
							collections: [
								mediaUsageRepairCollection("pages", "complete"),
								mediaUsageRepairCollection("posts", "complete"),
							],
						});
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.mediaRepairUsage({ scope: "all" });

			expect(capturedBody).toEqual({ scope: "all" });
			expect(result.collections.map((collection) => collection.collection)).toEqual([
				"pages",
				"posts",
			]);
		});

		it("returns structured failed and stale 200 responses without throwing", async () => {
			const statuses = ["failed", "stale"] as const;
			let call = 0;
			const backend = createMockBackend([
				{
					method: "POST",
					path: "/admin/media-usage/repair",
					handler: () => jsonResponse(mediaUsageRepairResponse("posts", statuses[call++]!)),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await expect(
				client.mediaRepairUsage({ scope: "collection", collection: "posts" }),
			).resolves.toMatchObject({ status: "failed" });
			await expect(client.mediaRepairUsage({ scope: "all" })).resolves.toMatchObject({
				status: "stale",
				collections: [expect.objectContaining({ completedAt: null })],
			});
		});
	});

	describe("media usage work operators", () => {
		it("reads aggregate media usage indexing progress", async () => {
			let capturedRequest: Request | undefined;
			const progress = {
				status: "indexing" as const,
				readyCollections: 2,
				totalCollections: 3,
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [
					async (request) => {
						capturedRequest = request;
						return jsonResponse(progress);
					},
				],
			});
			await expect(client.mediaGetUsageProgress()).resolves.toEqual(progress);
			expect(capturedRequest?.method).toBe("GET");
			expect(new URL(capturedRequest!.url).pathname).toBe(
				"/_emdash/api/admin/media-usage/progress",
			);
		});

		it("advances one media usage progress step without a request body", async () => {
			let capturedRequest: Request | undefined;
			const result = {
				activation: {
					state: "active" as const,
					collectionCursor: null,
					attemptCount: 1,
					drainConfirmedAt: "2026-08-12T09:00:00.000Z",
					lastAttemptedAt: "2026-08-12T09:00:00.000Z",
					lastErrorCode: null,
					leaseExpiresAt: null,
					activatedAt: "2026-08-12T09:00:01.000Z",
					updatedAt: "2026-08-12T09:00:01.000Z",
				},
				progress: { status: "ready" as const, readyCollections: 2, totalCollections: 2 },
				nextRequestInMs: null,
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [
					async (request) => {
						capturedRequest = request;
						return jsonResponse(result);
					},
				],
			});

			await expect(client.mediaAdvanceUsageProgress()).resolves.toEqual(result);
			expect(capturedRequest?.method).toBe("POST");
			expect(capturedRequest?.headers.get("X-EmDash-Request")).toBe("1");
			expect(capturedRequest?.body).toBeNull();
			expect(new URL(capturedRequest!.url).pathname).toBe(
				"/_emdash/api/admin/media-usage/progress",
			);
		});

		it("reads the redacted activation status", async () => {
			let capturedRequest: Request | undefined;
			const status = {
				state: "expanded" as const,
				collectionCursor: null,
				attemptCount: 0,
				drainConfirmedAt: null,
				lastAttemptedAt: null,
				lastErrorCode: null,
				leaseExpiresAt: null,
				activatedAt: null,
				updatedAt: "2026-08-12T09:00:00.000Z",
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [
					async (request) => {
						capturedRequest = request;
						return jsonResponse(status);
					},
				],
			});

			await expect(client.mediaGetUsageActivation()).resolves.toEqual(status);
			expect(capturedRequest?.method).toBe("GET");
			expect(new URL(capturedRequest!.url).pathname).toBe(
				"/_emdash/api/admin/media-usage/activation",
			);
		});

		it("advances one activation batch after writer confirmation", async () => {
			let capturedBody: unknown;
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [
					async (request) => {
						expect(request.method).toBe("POST");
						expect(request.headers.get("X-EmDash-Request")).toBe("1");
						capturedBody = await request.json();
						return jsonResponse({
							outcome: "active",
							processedCollections: 0,
							activation: {
								state: "active",
								collectionCursor: null,
								attemptCount: 1,
								drainConfirmedAt: "2026-08-12T09:00:00.000Z",
								lastAttemptedAt: "2026-08-12T09:00:00.000Z",
								lastErrorCode: null,
								leaseExpiresAt: null,
								activatedAt: "2026-08-12T09:00:01.000Z",
								updatedAt: "2026-08-12T09:00:01.000Z",
							},
						});
					},
				],
			});

			await client.mediaAdvanceUsageActivation({
				writersDrained: true,
			});
			expect(capturedBody).toEqual({ writersDrained: true });
		});

		it("reads status and sends collection actions and turn-off to their routes", async () => {
			const requests: string[] = [];
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [
					async (request) => {
						if (request.method === "POST") {
							expect(request.headers.get("X-EmDash-Request")).toBe("1");
						}
						requests.push(`${request.method} ${new URL(request.url).pathname}`);
						return jsonResponse({ slug: "blog_posts" });
					},
				],
			});

			await client.mediaGetUsageStatus();
			await client.mediaReindexUsageCollection("blog_posts");
			await client.mediaRetryUsageCollection("blog_posts");
			await client.mediaTurnOffUsageTracking();

			expect(requests).toEqual([
				"GET /_emdash/api/admin/media-usage/status",
				"POST /_emdash/api/admin/media-usage/collections/blog_posts/reindex",
				"POST /_emdash/api/admin/media-usage/collections/blog_posts/retry",
				"POST /_emdash/api/admin/media-usage/deactivation",
			]);
		});

		it("serializes a bounded work-list query and returns the cursor page", async () => {
			let capturedUrl: URL | undefined;
			const page = {
				items: [
					{
						collectionId: "collection-posts",
						collectionSlug: "posts",
						contentId: "entry-1",
						state: "failed" as const,
						attemptCount: 5,
						nextAttemptAt: "2026-08-07T12:00:00.000Z",
						leaseExpiresAt: null,
						lastAttemptedAt: "2026-08-07T11:59:00.000Z",
						lastErrorCode: "MEDIA_USAGE_PROCESSING_FAILED",
						updatedAt: "2026-08-07T12:00:00.000Z",
					},
				],
				nextCursor: "next / page",
			};
			const backend: Interceptor = async (request) => {
				capturedUrl = new URL(request.url);
				expect(request.method).toBe("GET");
				return jsonResponse(page);
			};
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.mediaListUsageWork({
				collection: "posts",
				state: "failed",
				limit: 25,
				cursor: "after / entry",
			});

			expect(capturedUrl?.pathname).toBe("/_emdash/api/admin/media-usage/work");
			expect(Object.fromEntries(capturedUrl?.searchParams ?? [])).toEqual({
				collection: "posts",
				state: "failed",
				limit: "25",
				cursor: "after / entry",
			});
			expect(result).toEqual(page);
		});

		it("sends an exact retry identity and returns the pending item", async () => {
			let capturedBody: unknown;
			const backend = createMockBackend([
				{
					method: "POST",
					path: "/admin/media-usage/work/retry",
					handler: async (request) => {
						expect(request.headers.get("X-EmDash-Request")).toBe("1");
						capturedBody = await request.json();
						return jsonResponse({
							changed: true,
							item: {
								collectionId: "collection-posts",
								collectionSlug: "posts",
								contentId: "entry-1",
								state: "pending",
								attemptCount: 0,
								nextAttemptAt: "2026-08-07T12:00:00.000Z",
								leaseExpiresAt: null,
								lastAttemptedAt: null,
								lastErrorCode: null,
								updatedAt: "2026-08-07T12:00:00.000Z",
							},
						});
					},
				},
			]);
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.mediaRetryUsageWork({
				collectionId: "collection-posts",
				contentId: "entry-1",
			});

			expect(capturedBody).toEqual({
				collectionId: "collection-posts",
				contentId: "entry-1",
			});
			expect(result).toEqual(
				expect.objectContaining({
					changed: true,
					item: expect.objectContaining({ state: "pending", attemptCount: 0 }),
				}),
			);
		});

		it("propagates a lease conflict and its redacted retry time", async () => {
			const backend = createMockBackend([
				{
					method: "POST",
					path: "/admin/media-usage/work/retry",
					handler: () =>
						jsonResponse(
							{
								error: {
									code: "WORK_LEASE_ACTIVE",
									message: "Media usage work is currently leased",
									details: { leaseExpiresAt: "2100-01-01T00:00:00.000Z" },
								},
							},
							409,
						),
				},
			]);
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await expect(
				client.mediaRetryUsageWork({
					collectionId: "collection-posts",
					contentId: "entry-1",
				}),
			).rejects.toMatchObject<Partial<EmDashApiError>>({
				status: 409,
				code: "WORK_LEASE_ACTIVE",
				details: { leaseExpiresAt: "2100-01-01T00:00:00.000Z" },
			});
		});
	});

	describe("PT <-> Markdown auto-conversion", () => {
		it("converts PT fields to markdown on get()", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections/posts",
					handler: () =>
						jsonResponse({
							item: {
								slug: "posts",
								label: "Posts",
								fields: [
									{ slug: "title", type: "string", label: "Title" },
									{ slug: "body", type: "portableText", label: "Body" },
								],
							},
						}),
				},
				{
					method: "GET",
					path: CONTENT_POSTS_ABC_REGEX,
					handler: () =>
						jsonResponse({
							item: {
								id: "abc",
								type: "posts",
								data: {
									title: "Hello",
									body: [
										{
											_type: "block",
											style: "normal",
											markDefs: [],
											children: [
												{
													_type: "span",
													text: "World",
													marks: [],
												},
											],
										},
									],
								},
							},
							_rev: "rev1",
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const item = await client.get("posts", "abc");
			expect(item.data.title).toBe("Hello");
			expect(typeof item.data.body).toBe("string");
			expect(item.data.body).toContain("World");
		});

		it("returns raw PT when raw: true", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections/posts",
					handler: () =>
						jsonResponse({
							item: {
								slug: "posts",
								fields: [{ slug: "body", type: "portableText", label: "Body" }],
							},
						}),
				},
				{
					method: "GET",
					path: CONTENT_POSTS_ABC_REGEX,
					handler: () =>
						jsonResponse({
							item: {
								id: "abc",
								data: {
									body: [
										{
											_type: "block",
											children: [{ _type: "span", text: "Raw" }],
										},
									],
								},
							},
							_rev: "rev1",
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const item = await client.get("posts", "abc", { raw: true });
			expect(Array.isArray(item.data.body)).toBe(true);
		});

		it("converts markdown to PT on create()", async () => {
			let capturedData: Record<string, unknown> | undefined;

			const backend = createMockBackend([
				{
					method: "GET",
					path: "/schema/collections/posts",
					handler: () =>
						jsonResponse({
							item: {
								slug: "posts",
								fields: [
									{ slug: "title", type: "string", label: "Title" },
									{ slug: "body", type: "portableText", label: "Body" },
								],
							},
						}),
				},
				{
					method: "POST",
					path: "/content/posts",
					handler: async (req) => {
						const body = (await req.json()) as Record<string, unknown>;
						capturedData = body.data as Record<string, unknown>;
						return jsonResponse({
							item: {
								id: "new1",
								data: capturedData,
							},
						});
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			await client.create("posts", {
				data: {
					title: "Hello",
					body: "Some **bold** text",
				},
			});

			expect(capturedData).toBeDefined();
			expect(capturedData!.title).toBe("Hello");
			expect(Array.isArray(capturedData!.body)).toBe(true);
		});

		it.each([false, true])(
			"converts nested Markdown for a single-type block with a preloaded schema: %s",
			async (preloadSchema) => {
				let capturedData: Record<string, unknown> | undefined;
				const backend = createMockBackend([
					{
						method: "GET",
						path: "/schema/collections/posts",
						handler: () =>
							jsonResponse({
								item: {
									slug: "posts",
									fields: [
										{
											slug: "layout",
											type: "blocks",
											validation: { allowedTypes: ["hero"] },
											blockTypes: [
												{
													slug: "hero",
													currentVersion: 1,
													versions: [
														{ version: 1, fields: [{ slug: "body", type: "portableText" }] },
													],
												},
											],
										},
									],
								},
							}),
					},
					{
						method: "POST",
						path: "/content/posts",
						handler: async (request) => {
							const body = (await request.json()) as { data: Record<string, unknown> };
							capturedData = body.data;
							return jsonResponse({ item: { id: "new1", data: {} } });
						},
					},
				]);
				const client = new EmDashClient({
					baseUrl: "http://localhost:4321",
					token: "test",
					interceptors: [backend],
				});
				if (preloadSchema) await client.collection("posts");
				await client.create("posts", { data: { layout: [{ body: "**Welcome**" }] } });
				expect(capturedData).toBeDefined();
				const block = (capturedData!.layout as Array<Record<string, unknown>>)[0]!;
				expect(block.body).toMatchObject([
					{ _type: "block", children: [{ text: "Welcome", marks: ["strong"] }] },
				]);
			},
		);
	});

	// -----------------------------------------------------------------------
	// Taxonomy & menu envelope bugs
	// -----------------------------------------------------------------------

	describe("taxonomies()", () => {
		it("returns taxonomy array from { taxonomies } envelope", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/taxonomies",
					handler: () =>
						jsonResponse({
							taxonomies: [
								{
									id: "t1",
									name: "categories",
									label: "Categories",
									hierarchical: true,
									collections: ["posts"],
								},
							],
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.taxonomies();
			expect(Array.isArray(result)).toBe(true);
			expect(result.length).toBe(1);
			expect(result[0]!.name).toBe("categories");
		});
	});

	describe("terms()", () => {
		it("returns ListResult with items mapped from { terms } envelope", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/taxonomies/categories/terms",
					handler: () =>
						jsonResponse({
							terms: [
								{ id: "t1", slug: "uncategorized", label: "Uncategorized", count: 3 },
								{ id: "t2", slug: "news", label: "News", count: 1 },
							],
						}),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.terms("categories");
			expect(result.items).toHaveLength(2);
			expect(result.items[0]!.slug).toBe("uncategorized");
			expect(result.items[1]!.slug).toBe("news");
			expect(result.nextCursor).toBeUndefined();
		});

		it("sends includeCounts=false and does not synthesize a count", async () => {
			let capturedUrl: URL | undefined;
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/taxonomies/categories/terms",
					handler: (request) => {
						capturedUrl = new URL(request.url);
						return jsonResponse({
							terms: [{ id: "t1", slug: "news", label: "News" }],
						});
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.terms("categories", { includeCounts: false });

			expect(capturedUrl?.search).toBe("?includeCounts=false");
			expect(Object.fromEntries(capturedUrl?.searchParams ?? [])).toEqual({
				includeCounts: "false",
			});
			expect(result).toEqual({ items: [{ id: "t1", slug: "news", label: "News" }] });
			expect(result.items[0]).not.toHaveProperty("count");
			expect(result.nextCursor).toBeUndefined();
		});

		it("sends includeCounts=true when counts are requested explicitly", async () => {
			let capturedUrl: URL | undefined;
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/taxonomies/categories/terms",
					handler: (request) => {
						capturedUrl = new URL(request.url);
						return jsonResponse({
							terms: [{ id: "t1", slug: "news", label: "News", count: 4 }],
						});
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.terms("categories", { includeCounts: true });

			expect(capturedUrl?.search).toBe("?includeCounts=true");
			expect(result).toEqual({
				items: [{ id: "t1", slug: "news", label: "News", count: 4 }],
			});
			expect(result.nextCursor).toBeUndefined();
		});

		it("omits includeCounts when the option is absent and keeps the terms envelope", async () => {
			const searches: string[] = [];
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/taxonomies/categories/terms",
					handler: (request) => {
						searches.push(new URL(request.url).search);
						return jsonResponse({
							terms: [{ id: "t1", slug: "uncategorized", label: "Uncategorized", count: 3 }],
						});
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const omitted = await client.terms("categories");
			const empty = await client.terms("categories", {});
			const explicitUndefined = await client.terms("categories", { includeCounts: undefined });

			expect(searches).toEqual(["", "", ""]);
			for (const result of [omitted, empty, explicitUndefined]) {
				expect(result).toEqual({
					items: [{ id: "t1", slug: "uncategorized", label: "Uncategorized", count: 3 }],
				});
				expect(result.nextCursor).toBeUndefined();
			}
		});

		it("encodes includeCounts=false with limit and a cursor that contains reserved characters", async () => {
			let capturedUrl: URL | undefined;
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/taxonomies/",
					handler: (request) => {
						capturedUrl = new URL(request.url);
						return jsonResponse({ terms: [] });
					},
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.terms("news/world", {
				limit: 25,
				cursor: "after / term?a=1&b=2",
				includeCounts: false,
			});

			expect(capturedUrl?.pathname).toBe("/_emdash/api/taxonomies/news%2Fworld/terms");
			expect(Object.fromEntries(capturedUrl?.searchParams ?? [])).toEqual({
				limit: "25",
				cursor: "after / term?a=1&b=2",
				includeCounts: "false",
			});
			expect(result).toEqual({ items: [] });
		});
	});

	describe("menus()", () => {
		it("returns menu array from bare-array envelope", async () => {
			const backend = createMockBackend([
				{
					method: "GET",
					path: "/menus",
					handler: () =>
						jsonResponse([
							{
								id: "m1",
								name: "primary",
								label: "Primary",
								itemCount: 3,
							},
						]),
				},
			]);

			const client = new EmDashClient({
				baseUrl: "http://localhost:4321",
				token: "test",
				interceptors: [backend],
			});

			const result = await client.menus();
			expect(Array.isArray(result)).toBe(true);
			expect(result.length).toBe(1);
			expect(result[0]!.name).toBe("primary");
		});
	});

	describe("request paths", () => {
		function capturingClient(): { client: EmDashClient; urls: string[] } {
			const urls: string[] = [];
			const client = new EmDashClient({
				baseUrl: "http://localhost:4321/",
				token: "test",
				interceptors: [
					async (req) => {
						urls.push(req.url);
						return jsonResponse({ item: { id: "x", data: {} } });
					},
				],
			});
			return { client, urls };
		}

		const BASE = "http://localhost:4321/_emdash/api/content/posts/";

		it.each([
			["abc123", "abc123"],
			["c++", "c++"],
			["a:b", "a:b"],
			["user@host", "user@host"],
			["a/b", "a%2Fb"],
			["a?b#c", "a%3Fb%23c"],
			["100%", "100%25"],
			["über", "%C3%BCber"],
		])("sends id %j as the segment %j", async (id, segment) => {
			const { client, urls } = capturingClient();
			await client.get("posts", id, { raw: true });
			await client.get("posts", id, { raw: true, locale: "fr" });
			await client.publish("posts", id);
			expect(urls).toEqual([
				`${BASE}${segment}`,
				`${BASE}${segment}?locale=fr`,
				`${BASE}${segment}/publish`,
			]);
		});

		it("sends each part of a package path as its own segment", async () => {
			const { client, urls } = capturingClient();
			await client.transferExportFile("op 1", "records/c++/000000.ndjson");
			expect(urls).toEqual([
				"http://localhost:4321/_emdash/api/admin/transfer/exports/op%201/files/records/c++/000000.ndjson",
			]);
		});
	});

	describe("token refresh", () => {
		it("refreshes an expired token behind a proxy that requires custom headers", async () => {
			const server = createServer((req, res) => {
				const json = (status: number, body: unknown) => {
					res.writeHead(status, { "Content-Type": "application/json" });
					res.end(JSON.stringify(body));
				};
				if (req.headers["cf-access-client-id"] !== "access-id") {
					json(403, { error: "blocked by proxy" });
				} else if (req.method === "POST" && req.url === "/_emdash/api/oauth/token/refresh") {
					json(200, { success: true, data: { access_token: "ec_oat_new", expires_in: 3600 } });
				} else if (req.headers.authorization === "Bearer ec_oat_new") {
					json(200, { success: true, data: { items: [{ slug: "posts" }] } });
				} else {
					json(401, { success: false, error: { code: "UNAUTHORIZED", message: "Expired" } });
				}
			});
			server.listen(0, "127.0.0.1");
			await once(server, "listening");
			const { port } = server.address() as AddressInfo;

			try {
				const client = new EmDashClient({
					baseUrl: `http://127.0.0.1:${port}`,
					token: "ec_oat_expired",
					refreshToken: "ec_ort_valid",
					interceptors: [customHeadersInterceptor({ "CF-Access-Client-Id": "access-id" })],
				});

				const collections = await client.collections();
				expect(collections.map((c) => c.slug)).toEqual(["posts"]);
			} finally {
				await new Promise<void>((done) => server.close(() => done()));
			}
		});
	});
});
