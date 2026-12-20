import { Role } from "@emdash-cms/auth";
import { ulid } from "ulidx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock("virtual:emdash/auth", () => ({ authenticate: vi.fn() }), { virtual: true });
vi.mock("virtual:emdash/config", () => ({ default: {} }), { virtual: true });
vi.mock("virtual:emdash/wait-until", () => ({ waitUntil: undefined }), { virtual: true });

import { handleApiTokenCreate } from "../../../src/api/handlers/api-tokens.js";
import { handleMenuCreate } from "../../../src/api/handlers/menus.js";
import { handleTaxonomyCreate } from "../../../src/api/handlers/taxonomies.js";
import { onRequest as authMiddleware } from "../../../src/astro/middleware/auth.js";
import { POST as postCacheInvalidate } from "../../../src/astro/routes/api/settings/cache/invalidate.js";
import { AuditRepository } from "../../../src/database/repositories/audit.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { __setObjectCacheBackendForTests } from "../../../src/object-cache/index.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

type AuthContext = Parameters<typeof authMiddleware>[0];
type RouteContext = Parameters<typeof postCacheInvalidate>[0];

describe("POST /_emdash/api/settings/cache/invalidate", () => {
	let db: Awaited<ReturnType<typeof setupTestDatabaseWithCollections>>;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		__setObjectCacheBackendForTests(null);
		await db
			.insertInto("users")
			.values([
				{
					id: "admin-1",
					email: "admin@example.com",
					name: "Admin",
					role: Role.ADMIN,
					email_verified: 1,
				},
				{
					id: "editor-1",
					email: "editor@example.com",
					name: "Editor",
					role: Role.EDITOR,
					email_verified: 1,
				},
			])
			.execute();
	});

	afterEach(async () => {
		__setObjectCacheBackendForTests(null);
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	async function runThroughAuth(options: {
		userId?: string;
		token?: string;
		csrfHeader?: boolean;
		body?: unknown;
		rawBody?: string;
		cache?: { enabled: boolean; invalidate: ReturnType<typeof vi.fn> };
	}) {
		const headers: Record<string, string> = {
			"Content-Type": "application/json",
		};
		if (options.token) {
			headers.Authorization = `Bearer ${options.token}`;
		}
		if (options.csrfHeader !== false) {
			headers["X-EmDash-Request"] = "1";
		}

		const request = new Request("http://localhost/_emdash/api/settings/cache/invalidate", {
			method: "POST",
			headers,
			body: options.rawBody !== undefined ? options.rawBody : JSON.stringify(options.body),
		});

		const cache = options.cache ?? {
			enabled: true,
			invalidate: vi.fn().mockResolvedValue(undefined),
		};

		const locals: Record<string, unknown> = {
			emdash: { db, storage: null, config: {} },
		};

		const sessionGet = vi.fn(async (key: string) => {
			if (key === "user" && options.userId) {
				return { id: options.userId };
			}
			return undefined;
		});

		const context = {
			params: {},
			request,
			url: new URL(request.url),
			locals,
			cache,
			redirect: vi.fn(),
			session: { get: sessionGet, set: vi.fn(), destroy: vi.fn() },
		} as unknown as AuthContext;

		const response = await authMiddleware(context, async () =>
			postCacheInvalidate(context as unknown as RouteContext),
		);
		return { response, cache };
	}

	it("succeeds for an Admin session and writes one cache_invalidate audit log entry", async () => {
		const { response, cache } = await runThroughAuth({
			userId: "admin-1",
			body: { paths: ["/blog"] },
		});

		expect(response.status).toBe(200);
		const json = (await response.json()) as {
			data: { routeCache: string; objectCache: string; tags: string[]; paths: string[] };
		};
		expect(json.data).toEqual({
			routeCache: "invalidated",
			objectCache: "not_requested",
			tags: [],
			paths: ["/blog", "/blog/"],
		});
		expect(cache.invalidate).toHaveBeenCalledTimes(2);

		const logs = await new AuditRepository(db).findMany({ action: "cache_invalidate" });
		expect(logs.items).toHaveLength(1);
		expect(logs.items[0]?.actorId).toBe("admin-1");
	});

	it("succeeds for an Admin API token with settings:manage scope", async () => {
		const token = await handleApiTokenCreate(db, "admin-1", {
			name: "cache-cli",
			scopes: ["settings:manage"],
		});
		if (!token.success) throw new Error(token.error.message);

		const { response } = await runThroughAuth({
			token: token.data.token,
			csrfHeader: false,
			body: { tags: ["all"] },
		});

		expect(response.status).toBe(200);
		const json = (await response.json()) as { data: { tags: string[] } };
		expect(json.data.tags).toEqual(["all"]);
	});

	it("requires content:read scope for token entry targets without leaking unpublished slugs", async () => {
		const draft = await new ContentRepository(db).create({
			type: "post",
			slug: "unannounced-launch",
			status: "draft",
			authorId: "admin-1",
			data: { title: "Unannounced" },
		});

		const settingsOnly = await handleApiTokenCreate(db, "admin-1", {
			name: "settings-only",
			scopes: ["settings:manage"],
		});
		if (!settingsOnly.success) throw new Error(settingsOnly.error.message);

		for (const slug of ["unannounced-launch", "does-not-exist"]) {
			const { response, cache } = await runThroughAuth({
				token: settingsOnly.data.token,
				csrfHeader: false,
				body: { entries: [{ collection: "post", id: slug }] },
			});
			expect(response.status, slug).toBe(403);
			const json = (await response.json()) as { error: { code: string } };
			expect(json.error.code, slug).toBe("INSUFFICIENT_SCOPE");
			expect(cache.invalidate, slug).not.toHaveBeenCalled();
		}

		const { response: pathResponse } = await runThroughAuth({
			token: settingsOnly.data.token,
			csrfHeader: false,
			body: { paths: ["/blog"] },
		});
		expect(pathResponse.status).toBe(200);

		const { response: tagResponse } = await runThroughAuth({
			token: settingsOnly.data.token,
			csrfHeader: false,
			body: { tags: ["all"] },
		});
		expect(tagResponse.status).toBe(200);

		const { response: allResponse } = await runThroughAuth({
			token: settingsOnly.data.token,
			csrfHeader: false,
			body: { all: true },
		});
		expect(allResponse.status).toBe(200);

		const withContentRead = await handleApiTokenCreate(db, "admin-1", {
			name: "settings-and-content",
			scopes: ["settings:manage", "content:read"],
		});
		if (!withContentRead.success) throw new Error(withContentRead.error.message);

		const { response: entryResponse } = await runThroughAuth({
			token: withContentRead.data.token,
			csrfHeader: false,
			body: { entries: [{ collection: "post", id: "unannounced-launch" }] },
		});
		expect(entryResponse.status).toBe(200);
		const entryJson = (await entryResponse.json()) as { data: { tags: string[] } };
		expect(entryJson.data.tags).toEqual(["post", draft.id]);

		const { response: sessionResponse } = await runThroughAuth({
			userId: "admin-1",
			body: { entries: [{ collection: "post", id: "unannounced-launch" }] },
		});
		expect(sessionResponse.status).toBe(200);
	});

	it("redacts database-derived resource names from all:true responses for tokens without read scopes", async () => {
		const menuRes = await handleMenuCreate(db, { name: "internal-nav", label: "Internal Nav" });
		expect(menuRes.success).toBe(true);
		const taxonomyRes = await handleTaxonomyCreate(db, {
			name: "secret_topic",
			label: "Secret Topic",
		});
		expect(taxonomyRes.success).toBe(true);
		await db
			.insertInto("_emdash_widget_areas")
			.values({
				id: ulid(),
				name: "private-sidebar",
				label: "Private Sidebar",
				description: null,
			})
			.execute();

		const settingsOnly = await handleApiTokenCreate(db, "admin-1", {
			name: "settings-only-all",
			scopes: ["settings:manage"],
		});
		if (!settingsOnly.success) throw new Error(settingsOnly.error.message);

		const { response: settingsOnlyRes, cache: settingsOnlyCache } = await runThroughAuth({
			token: settingsOnly.data.token,
			csrfHeader: false,
			body: { all: true },
		});
		expect(settingsOnlyRes.status).toBe(200);
		const settingsOnlyJson = (await settingsOnlyRes.json()) as { data: { tags: string[] } };
		expect(settingsOnlyJson.data.tags).toEqual(["emdash:settings"]);
		const purgedTags = (settingsOnlyCache.invalidate.mock.calls as [{ tags: string[] }][]).flatMap(
			([arg]) => arg.tags,
		);
		expect(purgedTags).toContain("post");
		expect(purgedTags).toContain("emdash:settings");
		expect(purgedTags).toContain("emdash:menu:internal-nav");
		expect(purgedTags).toContain("emdash:taxonomy:secret_topic");
		expect(purgedTags).toContain("emdash:widget-area:private-sidebar");

		const schemaOnly = await handleApiTokenCreate(db, "admin-1", {
			name: "settings-and-schema",
			scopes: ["settings:manage", "schema:read"],
		});
		if (!schemaOnly.success) throw new Error(schemaOnly.error.message);
		const { response: schemaOnlyRes } = await runThroughAuth({
			token: schemaOnly.data.token,
			csrfHeader: false,
			body: { all: true },
		});
		expect(schemaOnlyRes.status).toBe(200);
		const schemaOnlyJson = (await schemaOnlyRes.json()) as { data: { tags: string[] } };
		expect(schemaOnlyJson.data.tags).toContain("post");
		expect(schemaOnlyJson.data.tags).toContain("emdash:settings");
		expect(schemaOnlyJson.data.tags).not.toContain("emdash:menu:internal-nav");
		expect(schemaOnlyJson.data.tags).not.toContain("emdash:taxonomy:secret_topic");
		expect(schemaOnlyJson.data.tags).not.toContain("emdash:widget-area:private-sidebar");

		const contentOnly = await handleApiTokenCreate(db, "admin-1", {
			name: "settings-and-content-all",
			scopes: ["settings:manage", "content:read"],
		});
		if (!contentOnly.success) throw new Error(contentOnly.error.message);
		const { response: contentOnlyRes } = await runThroughAuth({
			token: contentOnly.data.token,
			csrfHeader: false,
			body: { all: true },
		});
		expect(contentOnlyRes.status).toBe(200);
		const contentOnlyJson = (await contentOnlyRes.json()) as { data: { tags: string[] } };
		expect(contentOnlyJson.data.tags).not.toContain("post");
		expect(contentOnlyJson.data.tags).toContain("emdash:settings");
		expect(contentOnlyJson.data.tags).toContain("emdash:menu:internal-nav");
		expect(contentOnlyJson.data.tags).toContain("emdash:taxonomy:secret_topic");
		expect(contentOnlyJson.data.tags).toContain("emdash:widget-area:private-sidebar");

		const adminToken = await handleApiTokenCreate(db, "admin-1", {
			name: "admin-scope-all",
			scopes: ["admin"],
		});
		if (!adminToken.success) throw new Error(adminToken.error.message);
		const { response: adminTokenRes } = await runThroughAuth({
			token: adminToken.data.token,
			csrfHeader: false,
			body: { all: true },
		});
		expect(adminTokenRes.status).toBe(200);
		const adminTokenJson = (await adminTokenRes.json()) as { data: { tags: string[] } };
		expect(adminTokenJson.data.tags).toContain("post");
		expect(adminTokenJson.data.tags).toContain("emdash:settings");
		expect(adminTokenJson.data.tags).toContain("emdash:menu:internal-nav");
		expect(adminTokenJson.data.tags).toContain("emdash:taxonomy:secret_topic");
		expect(adminTokenJson.data.tags).toContain("emdash:widget-area:private-sidebar");

		const { response: sessionRes } = await runThroughAuth({
			userId: "admin-1",
			body: { all: true },
		});
		expect(sessionRes.status).toBe(200);
		const sessionJson = (await sessionRes.json()) as { data: { tags: string[] } };
		expect(sessionJson.data.tags).toContain("post");
		expect(sessionJson.data.tags).toContain("emdash:menu:internal-nav");
		expect(sessionJson.data.tags).toContain("emdash:taxonomy:secret_topic");
		expect(sessionJson.data.tags).toContain("emdash:widget-area:private-sidebar");
	});

	it("returns 403 for an Editor session without purging or auditing", async () => {
		const { response, cache } = await runThroughAuth({
			userId: "editor-1",
			body: { paths: ["/blog"] },
		});

		expect(response.status).toBe(403);
		expect(cache.invalidate).not.toHaveBeenCalled();
		const logs = await new AuditRepository(db).findMany({ action: "cache_invalidate" });
		expect(logs.items).toHaveLength(0);
	});

	it("returns 403 for tokens with only settings:read or content:write", async () => {
		for (const scopes of [["settings:read"], ["content:write"]]) {
			const token = await handleApiTokenCreate(db, "admin-1", {
				name: `limited-${scopes[0]}`,
				scopes,
			});
			if (!token.success) throw new Error(token.error.message);

			const { response, cache } = await runThroughAuth({
				token: token.data.token,
				csrfHeader: false,
				body: { tags: ["all"] },
			});
			expect(response.status).toBe(403);
			expect(cache.invalidate).not.toHaveBeenCalled();
		}
		const logs = await new AuditRepository(db).findMany({ action: "cache_invalidate" });
		expect(logs.items).toHaveLength(0);
	});

	it("returns 403 for session writes missing X-EmDash-Request", async () => {
		const { response, cache } = await runThroughAuth({
			userId: "admin-1",
			csrfHeader: false,
			body: { paths: ["/blog"] },
		});

		expect(response.status).toBe(403);
		const json = (await response.json()) as { error: { code: string } };
		expect(json.error.code).toBe("CSRF_REJECTED");
		expect(cache.invalidate).not.toHaveBeenCalled();
		const auditLogs = await new AuditRepository(db).findMany({ action: "cache_invalidate" });
		expect(auditLogs.items).toHaveLength(0);
	});

	it("returns 400 VALIDATION_ERROR for an empty body and invalid payloads", async () => {
		const { response: emptyResponse, cache: emptyCache } = await runThroughAuth({
			userId: "admin-1",
			rawBody: "",
		});
		expect(emptyResponse.status).toBe(400);
		const emptyJson = (await emptyResponse.json()) as { error: { code: string } };
		expect(emptyJson.error.code).toBe("VALIDATION_ERROR");
		expect(emptyCache.invalidate).not.toHaveBeenCalled();

		const invalidBodies = [
			{},
			{ all: true, tags: ["all"] },
			{ all: true, tags: [] },
			{ all: true, tag: ["all"] },
			{ paths: ["blog"] },
			{ paths: ["//evil.com"] },
			{ paths: ["/blog?page=2"] },
			{ paths: ["/blog#top"] },
			{ tags: ["a,b"] },
			{ tags: ["a".repeat(1025)] },
			{ tags: Array.from({ length: 101 }, (_, i) => `tag-${i}`) },
		];

		for (const body of invalidBodies) {
			const { response, cache } = await runThroughAuth({
				userId: "admin-1",
				body,
			});
			expect(response.status, JSON.stringify(body)).toBe(400);
			const json = (await response.json()) as { error: { code: string } };
			expect(json.error.code, JSON.stringify(body)).toBe("VALIDATION_ERROR");
			expect(cache.invalidate, JSON.stringify(body)).not.toHaveBeenCalled();
		}

		const auditLogs = await new AuditRepository(db).findMany({ action: "cache_invalidate" });
		expect(auditLogs.items).toHaveLength(0);
	});

	it("returns 400 INVALID_JSON for malformed JSON and 200 when audit logging fails after purge", async () => {
		const { response: malformedResponse, cache: malformedCache } = await runThroughAuth({
			userId: "admin-1",
			rawBody: "{",
		});
		expect(malformedResponse.status).toBe(400);
		const malformedJson = (await malformedResponse.json()) as { error: { code: string } };
		expect(malformedJson.error.code).toBe("INVALID_JSON");
		expect(malformedCache.invalidate).not.toHaveBeenCalled();

		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(AuditRepository.prototype, "log").mockRejectedValueOnce(new Error("audit db error"));
		const { response: auditResponse, cache: auditCache } = await runThroughAuth({
			userId: "admin-1",
			body: { tags: ["all"] },
		});
		expect(auditResponse.status).toBe(200);
		expect(auditCache.invalidate).toHaveBeenCalledTimes(1);
		const auditJson = (await auditResponse.json()) as {
			data: {
				routeCache: string;
				objectCache: string;
				tags: string[];
				paths: string[];
			};
		};
		expect(auditJson.data).toEqual({
			routeCache: "invalidated",
			objectCache: "not_requested",
			tags: ["all"],
			paths: [],
		});
		expect(errorSpy).toHaveBeenCalledWith(
			"[cache] Failed to write cache invalidation audit log:",
			expect.any(Error),
		);
		errorSpy.mockRestore();
	});

	it("returns 500 CACHE_INVALIDATE_FAILED when the cache provider throws", async () => {
		const { response } = await runThroughAuth({
			userId: "admin-1",
			body: { tags: ["all"] },
			cache: {
				enabled: true,
				invalidate: vi.fn().mockRejectedValue(new Error("secret internal error")),
			},
		});

		expect(response.status).toBe(500);
		const json = (await response.json()) as { error: { code: string; message: string } };
		expect(json.error.code).toBe("CACHE_INVALIDATE_FAILED");
		expect(json.error.message).not.toContain("secret internal error");
	});

	it("returns 200 with not_configured when route caching is disabled", async () => {
		const { response, cache } = await runThroughAuth({
			userId: "admin-1",
			body: { all: true },
			cache: {
				enabled: false,
				invalidate: vi.fn().mockRejectedValue(new Error("should not be called")),
			},
		});

		expect(response.status).toBe(200);
		expect(cache.invalidate).not.toHaveBeenCalled();
		const json = (await response.json()) as {
			data: { routeCache: string; objectCache: string };
		};
		expect(json.data.routeCache).toBe("not_configured");
		expect(json.data.objectCache).toBe("not_configured");
	});
});
