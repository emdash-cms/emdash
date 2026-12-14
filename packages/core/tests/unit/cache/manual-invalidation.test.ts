import { type Kysely, sql } from "kysely";
import { ulid } from "ulidx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("virtual:emdash/wait-until", () => ({ waitUntil: undefined }), { virtual: true });

import { handleMenuCreate } from "../../../src/api/handlers/menus.js";
import { handleRedirectCreate } from "../../../src/api/handlers/redirects.js";
import { handleTaxonomyCreate } from "../../../src/api/handlers/taxonomies.js";
import { handleManualCacheInvalidate } from "../../../src/cache/manual-invalidation.js";
import type { RouteCache } from "../../../src/cache/route-cache.js";
import { AuditRepository } from "../../../src/database/repositories/audit.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import { waitForDeferredTasks } from "../../../src/deferred-tasks.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import {
	__setObjectCacheBackendForTests,
	CacheNamespace,
	cachedQuery,
	contentNamespace,
} from "../../../src/object-cache/index.js";
import { publishRedirectArtifacts } from "../../../src/redirects/artifacts.js";
import { runWithContext } from "../../../src/request-context.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { runRebuild } from "../../../src/transfer/import/rebuild.js";
import { TransferStepBudget } from "../../../src/transfer/ops/budget.js";
import {
	type DialectTestContext,
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
} from "../../utils/test-db.js";

function createIsolatedMemoryBackend() {
	const store = new Map<string, string>();
	return {
		async get(key: string) {
			return store.get(key) ?? null;
		},
		async set(key: string, value: string) {
			store.set(key, value);
		},
		async delete(key: string) {
			store.delete(key);
		},
	};
}

function createRecordingCache(
	enabled = true,
	failAtCall?: number,
): {
	cache: RouteCache;
	calls: Array<{ tags?: string[]; path?: string }>;
} {
	const calls: Array<{ tags?: string[]; path?: string }> = [];
	const cache: RouteCache = {
		enabled,
		invalidate: vi.fn(async (target: { tags?: string[]; path?: string }) => {
			if (failAtCall !== undefined && calls.length + 1 === failAtCall) {
				throw new Error("provider failure");
			}
			calls.push(target);
		}),
	};
	return { cache, calls };
}

describeEachDialect("handleManualCacheInvalidate", (dialect) => {
	let ctx: DialectTestContext;
	let db: Kysely<Database>;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		db = ctx.db;
		setI18nConfig(null);
		__setObjectCacheBackendForTests(null);
	});

	afterEach(async () => {
		await waitForDeferredTasks();
		__setObjectCacheBackendForTests(null);
		setI18nConfig(null);
		vi.restoreAllMocks();
		await teardownForDialect(ctx);
	});

	it("resolves entry targets by ID, slug, and slug with locale to [collection, id]", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "de"] });
		const repo = new ContentRepository(db);

		const enPost = await repo.create({
			type: "post",
			slug: "hello-world",
			status: "published",
			data: { title: "Hello World" },
			locale: "en",
		});
		const dePost = await repo.create({
			type: "post",
			slug: "hallo-welt",
			status: "published",
			data: { title: "Hallo Welt" },
			locale: "de",
		});
		const byIdPost = await repo.create({
			type: "post",
			slug: "direct-id",
			status: "published",
			data: { title: "Direct ID" },
			locale: "en",
		});

		const { cache, calls } = createRecordingCache();
		const result = await handleManualCacheInvalidate({
			db,
			cache,
			input: {
				entries: [
					{ collection: "post", id: byIdPost.id },
					{ collection: "post", id: "hello-world" },
					{ collection: "post", id: "hallo-welt", locale: "de" },
				],
			},
			actorId: "admin-1",
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.routeCache).toBe("invalidated");
		expect(result.data.objectCache).toBe("not_configured");
		expect(result.data.tags).toEqual(["post", byIdPost.id, enPost.id, dePost.id]);
		expect(result.data.paths).toEqual([]);
		expect(calls).toEqual([{ tags: ["post", byIdPost.id, enPost.id, dePost.id] }]);
	});

	it("expands non-root paths to both slash forms while keeping root as one path", async () => {
		const { cache, calls } = createRecordingCache();
		const result = await handleManualCacheInvalidate({
			db,
			cache,
			input: {
				paths: ["/", "/blog", "/about/"],
			},
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.paths).toEqual(["/", "/blog", "/blog/", "/about/", "/about"]);
		expect(calls).toEqual([
			{ path: "/" },
			{ path: "/blog" },
			{ path: "/blog/" },
			{ path: "/about/" },
			{ path: "/about" },
		]);
	});

	it("passes custom tags through unchanged without touching object cache", async () => {
		const backend = createIsolatedMemoryBackend();
		__setObjectCacheBackendForTests(backend, { defaultTtl: 3600, revalidate: 0 });

		let callsCount = 0;
		await runWithContext({ editMode: false, db }, async () => {
			await cachedQuery({
				namespace: contentNamespace("post"),
				key: "list",
				load: async () => {
					callsCount++;
					return ["v1"];
				},
			});
		});

		const { cache, calls } = createRecordingCache();
		const result = await handleManualCacheInvalidate({
			db,
			cache,
			input: { tags: ["all", "emdash:media:01JD6Z8Y7Q0RJ4W1X2K3M5N6P7.jpg"] },
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.routeCache).toBe("invalidated");
		expect(result.data.objectCache).toBe("not_requested");
		expect(result.data.tags).toEqual(["all", "emdash:media:01JD6Z8Y7Q0RJ4W1X2K3M5N6P7.jpg"]);
		expect(calls).toEqual([{ tags: ["all", "emdash:media:01JD6Z8Y7Q0RJ4W1X2K3M5N6P7.jpg"] }]);

		await waitForDeferredTasks();
		const stillCached = await runWithContext({ editMode: false, db }, () =>
			cachedQuery({
				namespace: contentNamespace("post"),
				key: "list",
				load: async () => {
					callsCount++;
					return ["v2"];
				},
			}),
		);
		expect(stillCached).toEqual(["v1"]);
		expect(callsCount).toBe(1);
	});

	it("invalidates all collections and chrome tags in batches of at most 100", async () => {
		const registry = new SchemaRegistry(db);
		for (let i = 0; i < 105; i++) {
			await registry.createCollection({
				slug: `col_${String(i).padStart(3, "0")}`,
				label: `Col ${i}`,
			});
		}
		await handleMenuCreate(db, { name: "header", label: "Header" });
		await handleTaxonomyCreate(db, { name: "topic", label: "Topics" });
		await db
			.insertInto("_emdash_widget_areas")
			.values({
				id: ulid(),
				name: "footer",
				label: "Footer",
				description: null,
			})
			.execute();

		const { cache, calls } = createRecordingCache();
		const result = await handleManualCacheInvalidate({
			db,
			cache,
			input: { all: true },
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.data.tags).toContain("post");
		expect(result.data.tags).toContain("page");
		expect(result.data.tags).toContain("col_000");
		expect(result.data.tags).toContain("col_104");
		expect(result.data.tags).toContain("emdash:settings");
		expect(result.data.tags).toContain("emdash:menu:header");
		expect(result.data.tags).toContain("emdash:taxonomy:topic");
		expect(result.data.tags).toContain("emdash:widget-area:footer");

		expect(calls.length).toBe(2);
		expect(calls[0]?.tags?.length).toBe(100);
		expect((calls[0]?.tags?.length ?? 0) + (calls[1]?.tags?.length ?? 0)).toBe(
			result.data.tags.length,
		);
	});

	it("rejects unknown collections with VALIDATION_ERROR and unknown entries with NOT_FOUND", async () => {
		const { cache, calls } = createRecordingCache();

		const badCollection = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries: [{ collection: "nonexistent", id: "abc" }] },
		});
		expect(badCollection.success).toBe(false);
		if (!badCollection.success) {
			expect(badCollection.error.code).toBe("VALIDATION_ERROR");
			expect(badCollection.error.message).toContain("nonexistent");
		}

		const badEntry = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries: [{ collection: "post", id: "missing-slug" }] },
		});
		expect(badEntry.success).toBe(false);
		if (!badEntry.success) {
			expect(badEntry.error.code).toBe("NOT_FOUND");
			expect(badEntry.error.message).toContain("missing-slug");
		}
		expect(calls).toHaveLength(0);
	});

	it("enforces the 10 purge-request limit", async () => {
		const { cache, calls } = createRecordingCache();
		const result = await handleManualCacheInvalidate({
			db,
			cache,
			input: {
				paths: ["/p1", "/p2", "/p3", "/p4", "/p5", "/p6"],
			},
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.code).toBe("VALIDATION_ERROR");
			expect(result.error.message).toContain("12");
			expect(result.error.message).toContain("10");
		}
		expect(calls).toHaveLength(0);
	});

	it("invalidates collection, byline, and taxonomy object caches for entry targets", async () => {
		const backend = createIsolatedMemoryBackend();
		__setObjectCacheBackendForTests(backend, { defaultTtl: 3600, revalidate: 0 });

		const repo = new ContentRepository(db);
		const post = await repo.create({
			type: "post",
			slug: "cached-post",
			status: "published",
			data: { title: "Cached" },
		});

		const readCounts = { post: 0, page: 0, bylines: 0, taxonomies: 0 };
		await runWithContext({ editMode: false, db }, async () => {
			await cachedQuery({
				namespace: contentNamespace("post"),
				key: "k",
				load: async () => {
					readCounts.post++;
					return "p1";
				},
			});
			await cachedQuery({
				namespace: contentNamespace("page"),
				key: "k",
				load: async () => {
					readCounts.page++;
					return "pg1";
				},
			});
			await cachedQuery({
				namespace: CacheNamespace.BYLINES,
				key: "k",
				load: async () => {
					readCounts.bylines++;
					return "b1";
				},
			});
			await cachedQuery({
				namespace: CacheNamespace.TAXONOMIES,
				key: "k",
				load: async () => {
					readCounts.taxonomies++;
					return "t1";
				},
			});
		});

		const { cache } = createRecordingCache();
		const res = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries: [{ collection: "post", id: post.id }] },
		});
		expect(res.success).toBe(true);
		if (res.success) {
			expect(res.data.objectCache).toBe("invalidated");
		}

		await waitForDeferredTasks();
		await runWithContext({ editMode: false, db }, async () => {
			expect(
				await cachedQuery({
					namespace: contentNamespace("post"),
					key: "k",
					load: async () => {
						readCounts.post++;
						return "p2";
					},
				}),
			).toBe("p2");
			expect(
				await cachedQuery({
					namespace: contentNamespace("page"),
					key: "k",
					load: async () => {
						readCounts.page++;
						return "pg2";
					},
				}),
			).toBe("pg1");
			expect(
				await cachedQuery({
					namespace: CacheNamespace.BYLINES,
					key: "k",
					load: async () => {
						readCounts.bylines++;
						return "b2";
					},
				}),
			).toBe("b2");
			expect(
				await cachedQuery({
					namespace: CacheNamespace.TAXONOMIES,
					key: "k",
					load: async () => {
						readCounts.taxonomies++;
						return "t2";
					},
				}),
			).toBe("t2");
		});
		expect(readCounts).toEqual({ post: 2, page: 1, bylines: 2, taxonomies: 2 });
	});

	it("clears all object cache namespaces on all:true while keeping published redirect rules intact", async () => {
		const backend = createIsolatedMemoryBackend();
		__setObjectCacheBackendForTests(backend, { defaultTtl: 3600, revalidate: 0 });

		const created = await handleRedirectCreate(db, {
			source: "/old-page",
			destination: "/new-page",
			type: 301,
		});
		expect(created.success).toBe(true);
		await publishRedirectArtifacts(db);
		const before = await db
			.selectFrom("_emdash_redirect_state")
			.select(["generation", "generation_revision"])
			.where("id", "=", 1)
			.executeTakeFirst();
		expect(typeof before?.generation).toBe("string");
		expect(before?.generation?.length).toBeGreaterThan(0);
		expect(before?.generation_revision).toBeGreaterThanOrEqual(0);

		let settingsReads = 0;
		let postReads = 0;
		await runWithContext({ editMode: false, db }, async () => {
			await cachedQuery({
				namespace: CacheNamespace.SETTINGS,
				key: "k",
				load: async () => {
					settingsReads++;
					return "s1";
				},
			});
			await cachedQuery({
				namespace: contentNamespace("post"),
				key: "k",
				load: async () => {
					postReads++;
					return "p1";
				},
			});
		});

		const { cache } = createRecordingCache();
		const res = await handleManualCacheInvalidate({
			db,
			cache,
			input: { all: true },
		});
		expect(res.success).toBe(true);

		await waitForDeferredTasks();
		await runWithContext({ editMode: false, db }, async () => {
			expect(
				await cachedQuery({
					namespace: CacheNamespace.SETTINGS,
					key: "k",
					load: async () => {
						settingsReads++;
						return "s2";
					},
				}),
			).toBe("s2");
			expect(
				await cachedQuery({
					namespace: contentNamespace("post"),
					key: "k",
					load: async () => {
						postReads++;
						return "p2";
					},
				}),
			).toBe("p2");
		});
		expect(settingsReads).toBe(2);
		expect(postReads).toBe(2);

		// Redirect published state must remain untouched by manual cache invalidation
		const afterManual = await db
			.selectFrom("_emdash_redirect_state")
			.select(["generation", "generation_revision"])
			.where("id", "=", 1)
			.executeTakeFirst();
		expect(afterManual?.generation).toBe(before?.generation);
		expect(afterManual?.generation_revision).toBe(before?.generation_revision);

		// Site import's rebuild cache step must still detach published redirect artifacts
		const importContext = {
			db,
			budget: new TransferStepBudget({ queryCeiling: 100 }),
			allRecords: async () => [],
		} as unknown as Parameters<typeof runRebuild>[0];
		await runRebuild(importContext, { step: "caches", after: null }, async () => {});

		const afterImport = await db
			.selectFrom("_emdash_redirect_state")
			.select(["generation", "generation_revision"])
			.where("id", "=", 1)
			.executeTakeFirst();
		expect(afterImport?.generation).toBeNull();
		expect(afterImport?.generation_revision).toBe(-1);
	});

	it("enforces explicit locale on ID lookups, scopes default-locale slugs, and resolves soft-deleted rows", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "de"] });
		const repo = new ContentRepository(db);

		const deOnlyPost = await repo.create({
			type: "post",
			slug: "nur-deutsch",
			status: "published",
			data: { title: "Nur Deutsch" },
			locale: "de",
		});
		const trashedPost = await repo.create({
			type: "post",
			slug: "deleted-externally",
			status: "published",
			data: { title: "Trashed" },
			locale: "en",
		});
		await repo.delete("post", trashedPost.id);

		const { cache, calls } = createRecordingCache();

		// Explicit locale mismatch on ID lookup must return NOT_FOUND
		const wrongLocaleForId = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries: [{ collection: "post", id: deOnlyPost.id, locale: "en" }] },
		});
		expect(wrongLocaleForId.success).toBe(false);
		if (!wrongLocaleForId.success) {
			expect(wrongLocaleForId.error.code).toBe("NOT_FOUND");
		}

		// Slug without locale only resolves in default locale, not a non-default translation
		const nonDefaultWithoutLocale = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries: [{ collection: "post", id: "nur-deutsch" }] },
		});
		expect(nonDefaultWithoutLocale.success).toBe(false);
		if (!nonDefaultWithoutLocale.success) {
			expect(nonDefaultWithoutLocale.error.code).toBe("NOT_FOUND");
		}

		// Soft-deleted rows still resolve when no active match exists
		const trashedResult = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries: [{ collection: "post", id: "deleted-externally" }] },
		});
		expect(trashedResult.success).toBe(true);
		if (trashedResult.success) {
			expect(trashedResult.data.tags).toEqual(["post", trashedPost.id]);
		}
		expect(calls).toEqual([{ tags: ["post", trashedPost.id] }]);

		// Active row must win over a soft-deleted row when both match locale alias candidates
		setI18nConfig({
			defaultLocale: "en",
			locales: ["en", "de"],
			localeAliases: { "en-us": "en" },
		});
		const trashedExact = await repo.create({
			type: "post",
			slug: "deleted-fallback",
			status: "published",
			data: { title: "Trashed Exact" },
			locale: "en",
		});
		await repo.delete("post", trashedExact.id);
		const activeAliasId = ulid();
		const nowIso = new Date().toISOString();
		await sql`
			INSERT INTO ec_post (id, slug, status, locale, translation_group, title, created_at, updated_at, version)
			VALUES (${activeAliasId}, 'deleted-fallback', 'published', 'en-us', ${activeAliasId}, 'Active Alias', ${nowIso}, ${nowIso}, 1)
		`.execute(db);
		calls.length = 0;
		const activeWins = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries: [{ collection: "post", id: "deleted-fallback" }] },
		});
		expect(activeWins.success).toBe(true);
		if (activeWins.success) {
			expect(activeWins.data.tags).toEqual(["post", activeAliasId]);
		}
		expect(calls).toEqual([{ tags: ["post", activeAliasId] }]);
	});

	it("allows more than 10 route-cache requests when route caching is disabled so object cache still clears", async () => {
		const repo = new ContentRepository(db);
		const post = await repo.create({
			type: "post",
			slug: "disabled-route-cache-entry",
			status: "published",
			data: { title: "Cached" },
		});
		const backend = createIsolatedMemoryBackend();
		__setObjectCacheBackendForTests(backend, { defaultTtl: 3600, revalidate: 0 });
		const { cache, calls } = createRecordingCache(false);

		let loadCount = 0;
		await runWithContext({ editMode: false, db }, async () => {
			await cachedQuery({
				namespace: contentNamespace("post"),
				key: "disabled-route-key",
				load: async () => {
					loadCount++;
					return "v1";
				},
			});
		});

		const res = await handleManualCacheInvalidate({
			db,
			cache,
			input: {
				entries: [{ collection: "post", id: post.id }],
				paths: ["/a", "/b", "/c", "/d", "/e", "/f"],
			},
		});
		expect(res.success).toBe(true);
		if (!res.success) return;
		expect(res.data.routeCache).toBe("not_configured");
		expect(res.data.objectCache).toBe("invalidated");
		expect(calls).toHaveLength(0);

		await waitForDeferredTasks();
		await runWithContext({ editMode: false, db }, async () => {
			const next = await cachedQuery({
				namespace: contentNamespace("post"),
				key: "disabled-route-key",
				load: async () => {
					loadCount++;
					return "v2";
				},
			});
			expect(next).toBe("v2");
		});
		expect(loadCount).toBe(2);
	});

	it("reports not_configured when route cache is disabled and writes one audit log entry", async () => {
		const { cache, calls } = createRecordingCache(false);
		const res = await handleManualCacheInvalidate({
			db,
			cache,
			input: { paths: ["/blog"] },
			actorId: "admin-42",
			actorIp: "203.0.113.10",
		});

		expect(res.success).toBe(true);
		if (!res.success) return;
		expect(res.data.routeCache).toBe("not_configured");
		expect(res.data.objectCache).toBe("not_requested");
		expect(calls).toHaveLength(0);

		const auditLogs = await new AuditRepository(db).findMany({ action: "cache_invalidate" });
		expect(auditLogs.items).toHaveLength(1);
		expect(auditLogs.items[0]?.actorId).toBe("admin-42");
		expect(auditLogs.items[0]?.resourceType).toBe("cache");
	});

	it("returns CACHE_INVALIDATE_FAILED and notes partial completion when a later tag batch or path purge throws", async () => {
		// Fail on the 2nd tag batch (105 menus -> 2 tag batches) to verify partial tag-batch failure stops further purges
		for (let i = 0; i < 105; i++) {
			await handleMenuCreate(db, {
				name: `menu_${String(i).padStart(3, "0")}`,
				label: `Menu ${i}`,
			});
		}
		const { cache: tagFailCache, calls: tagFailCalls } = createRecordingCache(true, 2);
		const tagRes = await handleManualCacheInvalidate({
			db,
			cache: tagFailCache,
			input: { all: true },
		});
		expect(tagRes.success).toBe(false);
		if (!tagRes.success) {
			expect(tagRes.error.code).toBe("CACHE_INVALIDATE_FAILED");
			expect(tagRes.error.message).toContain("remain invalidated");
			expect(tagRes.error.message).not.toContain("provider failure");
		}
		expect(tagFailCalls).toHaveLength(1);

		const { cache } = createRecordingCache(true, 2);
		const res = await handleManualCacheInvalidate({
			db,
			cache,
			input: { paths: ["/blog"] },
		});

		expect(res.success).toBe(false);
		if (res.success) return;
		expect(res.error.code).toBe("CACHE_INVALIDATE_FAILED");
		expect(res.error.message).toContain("remain invalidated");
		expect(res.error.message).not.toContain("provider failure");
		expect(res.error.details).toEqual({ partial: true, completedPurges: 1 });
	});

	it("logs and returns success when audit logging throws after invalidation", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { cache, calls } = createRecordingCache();
		vi.spyOn(AuditRepository.prototype, "log").mockRejectedValueOnce(new Error("audit db failure"));

		const res = await handleManualCacheInvalidate({
			db,
			cache,
			input: { tags: ["all"] },
			actorId: "admin-1",
		});

		expect(calls).toEqual([{ tags: ["all"] }]);
		expect(res.success).toBe(true);
		if (!res.success) return;
		expect(res.data).toEqual({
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

	it("normalizes non-ASCII and unencoded paths before expanding trailing-slash variants", async () => {
		const { cache, calls } = createRecordingCache();
		const res = await handleManualCacheInvalidate({
			db,
			cache,
			input: { paths: ["/blog/café", "/blog/caf%C3%A9", "/blog/hello world"] },
			actorId: "admin-1",
		});

		expect(res.success).toBe(true);
		if (!res.success) return;
		expect(res.data.paths).toEqual([
			"/blog/caf%C3%A9",
			"/blog/caf%C3%A9/",
			"/blog/hello%20world",
			"/blog/hello%20world/",
		]);
		expect(calls).toEqual([
			{ path: "/blog/caf%C3%A9" },
			{ path: "/blog/caf%C3%A9/" },
			{ path: "/blog/hello%20world" },
			{ path: "/blog/hello%20world/" },
		]);

		for (const badPath of ["/\\evil.com/x", "/blog/..//x"]) {
			const badCalls: Array<{ tags?: string[]; path?: string }> = [];
			const badRes = await handleManualCacheInvalidate({
				db,
				cache: {
					enabled: true,
					invalidate: async (opts) => {
						badCalls.push(opts);
					},
				},
				input: { paths: [badPath] },
				actorId: "admin-1",
			});
			expect(badRes.success, badPath).toBe(false);
			if (!badRes.success) {
				expect(badRes.error.code, badPath).toBe("VALIDATION_ERROR");
			}
			expect(badCalls, badPath).toEqual([]);
		}
	});

	it("matches stored locale spelling case-sensitively when resolving slugs and locale-scoped IDs", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "de"] });
		const repo = new ContentRepository(db);
		const upperId = "01AAAAAAAAAAAAAAAAAAAAAAAA";
		const lowerId = "01ZZZZZZZZZZZZZZZZZZZZZZZZ";
		await sql`
			INSERT INTO ${sql.ref("ec_post")} (id, slug, status, locale, translation_group, title)
			VALUES (${upperId}, ${"case-slug"}, ${"published"}, ${"EN"}, ${ulid()}, ${"Upper EN"})
		`.execute(db);
		await sql`
			INSERT INTO ${sql.ref("ec_post")} (id, slug, status, locale, translation_group, title)
			VALUES (${lowerId}, ${"case-slug"}, ${"published"}, ${"en"}, ${ulid()}, ${"Lower en"})
		`.execute(db);
		expect(await repo.findBySlug("post", "case-slug", "en")).toMatchObject({ id: lowerId });

		const { cache, calls } = createRecordingCache();
		const slugRes = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries: [{ collection: "post", id: "case-slug" }] },
		});
		expect(slugRes.success).toBe(true);
		if (!slugRes.success) return;
		expect(slugRes.data.tags).toEqual(["post", lowerId]);
		expect(calls).toEqual([{ tags: ["post", lowerId] }]);

		const scopedIdMismatch = await handleManualCacheInvalidate({
			db,
			cache,
			input: { entries: [{ collection: "post", id: upperId, locale: "en" }] },
		});
		expect(scopedIdMismatch.success).toBe(false);
		if (!scopedIdMismatch.success) {
			expect(scopedIdMismatch.error.code).toBe("NOT_FOUND");
		}
	});
});
