/**
 * Plugin Integration Tests
 *
 * Exercises the bridge handler with the same operations that EmDash's
 * shipped plugins perform. Uses a real SQLite database with migrations
 * to test against the actual schema, not hand-rolled test tables.
 *
 * This validates that the workerd bridge handler produces the same
 * results as the Cloudflare PluginBridge for real plugin workloads.
 *
 * Tests are modeled after the sandboxed-test plugin's routes:
 * - kv/test: set, get, delete a KV entry
 * - storage/test: put, get, count in a declared storage collection
 * - content/list: list content with read:content capability
 * - content lifecycle: create, read, update, soft-delete
 */

import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SchemaRegistry } from "../../core/src/schema/registry.js";
import { createSandboxTestRuntime } from "../../core/tests/utils/sandbox-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../core/tests/utils/test-db.js";
import { createBridgeHandler } from "../src/sandbox/bridge-handler.js";

async function createPostsCollection(db: Kysely<any>, supports: string[] = []) {
	const registry = new SchemaRegistry(db);
	await registry.createCollection({
		slug: "posts",
		label: "Posts",
		labelSingular: "Post",
		supports: supports as never,
	});
	await registry.createField("posts", { slug: "title", label: "Title", type: "string" });
	await registry.createField("posts", { slug: "body", label: "Body", type: "text" });
}

describe("Plugin integration: sandboxed-test plugin operations", () => {
	let db: Kysely<any>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		await createPostsCollection(db);
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	/**
	 * Create a bridge handler matching the sandboxed-test plugin's capabilities:
	 * read:content, network:fetch with allowedHosts: ["httpbin.org"]
	 * storage: { events: { indexes: ["timestamp", "type"] } }
	 */
	function makePluginHandler() {
		return createBridgeHandler({
			pluginId: "sandboxed-test",
			version: "0.0.1",
			capabilities: ["read:content", "network:fetch"],
			allowedHosts: ["httpbin.org"],
			storageCollections: ["events"],
			db,
			emailSend: () => null,
		});
	}

	async function call(
		handler: ReturnType<typeof makePluginHandler>,
		method: string,
		body: Record<string, unknown> = {},
	) {
		const request = new Request(`http://bridge/${method}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		const response = await handler(request);
		return response.json() as Promise<{ result?: unknown; error?: string }>;
	}

	function bridgeResultState(result: { result?: unknown }): boolean | undefined {
		const value = result.result;
		if (typeof value !== "object" || value === null || !("ok" in value)) return undefined;
		return value.ok === true ? true : value.ok === false ? false : undefined;
	}

	// ── Mirrors sandboxed-test plugin's kv/test route ────────────────────

	it("KV round-trip: set, get, delete", async () => {
		const handler = makePluginHandler();

		// Set
		await call(handler, "kv/set", {
			key: "sandbox-test-key",
			value: { tested: true, time: 12345 },
		});

		// Get
		const getResult = await call(handler, "kv/get", { key: "sandbox-test-key" });
		expect(getResult.result).toEqual({ tested: true, time: 12345 });

		// Delete
		const deleteResult = await call(handler, "kv/delete", { key: "sandbox-test-key" });
		expect(deleteResult.result).toBe(true);

		// Verify deleted
		const afterDelete = await call(handler, "kv/get", { key: "sandbox-test-key" });
		expect(afterDelete.result).toBeNull();
	});

	it("redirect operations preserve version conflicts and host-owned markers", async () => {
		const handler = createBridgeHandler({
			pluginId: "redirect-plugin",
			version: "1.0.0",
			capabilities: ["redirects:write", "redirects:read"],
			allowedHosts: [],
			storageCollections: [],
			db,
			emailSend: () => null,
		});
		const created = await call(handler, "redirect/create", {
			input: { source: "/legacy", destination: "/current" },
		});
		const versioned = (created.result as { value: { redirect: { id: string }; _rev: string } })
			.value;

		const updated = await call(handler, "redirect/update", {
			id: versioned.redirect.id,
			input: { destination: "/latest", _rev: versioned._rev },
		});
		expect(updated.result).toMatchObject({
			ok: true,
			value: { redirect: { destination: "/latest", auto: false } },
		});

		const stale = await call(handler, "redirect/update", {
			id: versioned.redirect.id,
			input: { destination: "/lost", _rev: versioned._rev },
		});
		expect(stale.result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });

		const forged = await call(handler, "redirect/create", {
			input: { source: "/forged", destination: "/target", auto: true },
		});
		expect(forged.result).toMatchObject({
			ok: false,
			error: { code: "VALIDATION_ERROR" },
		});

		const concurrent = await Promise.all([
			call(handler, "redirect/create", {
				input: { source: "/same", destination: "/first" },
			}),
			call(handler, "redirect/create", {
				input: { source: "/same", destination: "/second" },
			}),
		]);
		expect(concurrent.filter((result) => bridgeResultState(result) === true)).toHaveLength(1);
		expect(concurrent.filter((result) => bridgeResultState(result) === false)).toHaveLength(1);
	});

	it("denies redirect reads without redirects:read", async () => {
		const handler = makePluginHandler();
		const result = await call(handler, "redirect/list");
		expect(result.error).toContain("redirects:read");
	});

	// ── Mirrors sandboxed-test plugin's storage/test route ───────────────

	it("Storage round-trip: put, get, count", async () => {
		const handler = makePluginHandler();

		// Put
		await call(handler, "storage/put", {
			collection: "events",
			id: "event-1",
			data: {
				timestamp: "2025-01-01T00:00:00Z",
				type: "test",
				message: "Sandboxed plugin storage test",
			},
		});

		// Get
		const getResult = await call(handler, "storage/get", {
			collection: "events",
			id: "event-1",
		});
		expect(getResult.result).toEqual({
			timestamp: "2025-01-01T00:00:00Z",
			type: "test",
			message: "Sandboxed plugin storage test",
		});

		// Count
		const countResult = await call(handler, "storage/count", { collection: "events" });
		expect(countResult.result).toBe(1);
	});

	// ── Mirrors sandboxed-test plugin's content/list route ───────────────

	it("Content list with read:content capability", async () => {
		const handler = makePluginHandler();

		// Seed some content
		const now = new Date().toISOString();
		await db
			.insertInto("ec_posts" as any)
			.values([
				{
					id: "post-1",
					slug: "hello",
					status: "published",
					title: "Hello World",
					created_at: now,
					updated_at: now,
					version: 1,
				},
				{
					id: "post-2",
					slug: "second",
					status: "draft",
					title: "Second Post",
					created_at: now,
					updated_at: now,
					version: 1,
				},
			])
			.execute();

		const result = await call(handler, "content/list", { collection: "posts", limit: 5 });
		expect(result.error).toBeUndefined();

		const data = result.result as {
			items: Array<{ id: string; type: string; data: Record<string, unknown> }>;
			hasMore: boolean;
		};
		expect(data.items).toHaveLength(2);
		expect(data.hasMore).toBe(false);
		// Items should be transformed via rowToContentItem
		expect(data.items[0]!.type).toBe("posts");
		expect(data.items[0]!.data.title).toBeDefined();
	});

	// ── Content lifecycle: create, read, update, soft-delete ─────────────

	describe("content lifecycle (requires read:content + write:content)", () => {
		function makeWriteHandler(i18nConfig?: { defaultLocale: string; locales: string[] } | null) {
			const { contentCreate, contentActions } = createSandboxTestRuntime(db);
			return createBridgeHandler({
				pluginId: "sandboxed-test",
				version: "0.0.1",
				capabilities: ["read:content", "write:content"],
				allowedHosts: [],
				storageCollections: [],
				i18nConfig,
				db,
				emailSend: () => null,
				contentCreate,
				contentActions: () => contentActions,
			});
		}

		it("create, read, update, delete", async () => {
			const handler = makeWriteHandler();

			// Create
			const createResult = await call(handler, "content/create", {
				collection: "posts",
				data: { title: "New Post", body: "Content here" },
			});
			expect(createResult.error).toBeUndefined();
			const created = createResult.result as {
				id: string;
				type: string;
				slug: string | null;
				status: string;
				data: Record<string, unknown>;
				locale: string;
				publishedAt: string | null;
			};
			expect(created.type).toBe("posts");
			expect(created.data.title).toBe("New Post");
			expect(created.locale).toBe("en");
			expect(created).toMatchObject({ status: "draft", publishedAt: null });
			expect(created.id).toBeTruthy();
			await expect(
				db
					.selectFrom("ec_posts" as any)
					.select("translation_group" as any)
					.where("id", "=", created.id)
					.executeTakeFirstOrThrow(),
			).resolves.toEqual({ translation_group: created.id });

			// Read
			const readResult = await call(handler, "content/get", {
				collection: "posts",
				id: created.id,
			});
			expect(readResult.error).toBeUndefined();
			const read = readResult.result as {
				id: string;
				data: Record<string, unknown>;
				locale: string;
			};
			expect(read.data.title).toBe("New Post");
			expect(read.locale).toBe("en");

			// Update
			const updateResult = await call(handler, "content/update", {
				collection: "posts",
				id: created.id,
				data: { title: "Updated Post", slug: "new-post" },
			});
			expect(updateResult.error).toBeUndefined();
			const updated = updateResult.result as {
				id: string;
				slug: string | null;
				status: string;
				data: Record<string, unknown>;
				locale: string;
				publishedAt: string | null;
			};
			expect(updated.data.title).toBe("Updated Post");
			expect(updated.locale).toBe("en");
			expect(updated).toMatchObject({ slug: "new-post", status: "draft", publishedAt: null });

			// Delete (soft-delete)
			const deleteResult = await call(handler, "content/delete", {
				collection: "posts",
				id: created.id,
			});
			expect(deleteResult.result).toBe(true);

			// Verify soft-deleted: get returns null
			const afterDelete = await call(handler, "content/get", {
				collection: "posts",
				id: created.id,
			});
			expect(afterDelete.result).toBeNull();
		});

		it("stages revision-enabled updates and returns the effective draft", async () => {
			await db
				.updateTable("_emdash_collections" as any)
				.set({ supports: '["revisions"]' })
				.where("slug", "=", "posts")
				.execute();
			const now = new Date().toISOString();
			await db
				.insertInto("revisions" as any)
				.values({
					id: "live-revision",
					collection: "posts",
					entry_id: "published-post",
					data: JSON.stringify({ title: "Live title", body: "Live body" }),
					author_id: null,
					created_at: now,
				})
				.execute();
			await db
				.insertInto("ec_posts" as any)
				.values({
					id: "published-post",
					slug: "published-post",
					status: "published",
					title: "Live title",
					body: "Live body",
					created_at: now,
					updated_at: now,
					version: 1,
					live_revision_id: "live-revision",
				})
				.execute();
			const handler = makeWriteHandler();

			const updateResult = await call(handler, "content/update", {
				collection: "posts",
				id: "published-post",
				data: { title: "Plugin title" },
			});

			expect(updateResult.error).toBeUndefined();
			expect(updateResult.result).toMatchObject({
				id: "published-post",
				data: { title: "Plugin title", body: "Live body" },
			});
			const row = await db
				.selectFrom("ec_posts" as any)
				.selectAll()
				.where("id", "=", "published-post")
				.executeTakeFirstOrThrow();
			expect(row).toMatchObject({
				title: "Live title",
				body: "Live body",
				live_revision_id: "live-revision",
				version: 2,
			});
			expect(row.draft_revision_id).toEqual(expect.any(String));
			const draft = await db
				.selectFrom("revisions" as any)
				.select("data")
				.where("id", "=", row.draft_revision_id)
				.executeTakeFirstOrThrow();
			expect(JSON.parse(draft.data)).toEqual({ title: "Plugin title", body: "Live body" });
		});

		it("forwards and normalizes an explicit locale", async () => {
			const handler = makeWriteHandler({ defaultLocale: "en", locales: ["en", "zh-TW"] });

			const result = await call(handler, "content/create", {
				collection: "posts",
				data: { title: "繁體中文" },
				options: { locale: "zh-tw" },
			});

			expect(result.error).toBeUndefined();
			expect(result.result).toMatchObject({ locale: "zh-TW" });
			const row = await db
				.selectFrom("ec_posts" as any)
				.select("locale" as any)
				.where("id", "=", (result.result as { id: string }).id)
				.executeTakeFirstOrThrow();
			expect(row.locale).toBe("zh-TW");
		});

		it("uses configured and no-i18n fallbacks when locale is omitted", async () => {
			const configured = await call(
				makeWriteHandler({ defaultLocale: "ja", locales: ["ja"] }),
				"content/create",
				{ collection: "posts", data: { title: "日本語" } },
			);
			const legacy = await call(makeWriteHandler(null), "content/create", {
				collection: "posts",
				data: { title: "English" },
			});

			expect(configured.result).toMatchObject({ locale: "ja" });
			expect(legacy.result).toMatchObject({ locale: "en" });
		});

		it("uses the configured default locale for batch creates", async () => {
			const result = await call(
				makeWriteHandler({ defaultLocale: "ja", locales: ["ja"] }),
				"content/createMany",
				{
					collection: "posts",
					items: [{ title: "一" }, { title: "二" }],
				},
			);

			expect(result.error).toBeUndefined();
			expect(result.result).toEqual([
				expect.objectContaining({ locale: "ja" }),
				expect.objectContaining({ locale: "ja" }),
			]);
			expect(
				await db
					.selectFrom("ec_posts" as any)
					.select("locale" as any)
					.execute(),
			).toEqual([{ locale: "ja" }, { locale: "ja" }]);
		});

		it("rejects invalid locale options before inserting", async () => {
			const handler = makeWriteHandler({ defaultLocale: "en", locales: ["en", "fr"] });

			const malformed = await call(handler, "content/create", {
				collection: "posts",
				data: { title: "Malformed" },
				options: { locale: "en_US" },
			});
			const unknown = await call(handler, "content/create", {
				collection: "posts",
				data: { title: "Unknown" },
				options: { locale: "de" },
			});

			expect(malformed.error).toMatchObject({
				code: "VALIDATION_ERROR",
				message: expect.stringMatching(/invalid locale code/i),
			});
			expect(unknown.error).toMatchObject({
				code: "VALIDATION_ERROR",
				message: expect.stringMatching(/not configured/i),
			});
			expect(
				await db
					.selectFrom("ec_posts" as any)
					.selectAll()
					.execute(),
			).toHaveLength(0);
		});
	});

	// ── Capability enforcement matches real plugin config ─────────────────

	it("sandboxed-test plugin cannot write content (only has read:content)", async () => {
		const handler = makePluginHandler();
		const result = await call(handler, "content/create", {
			collection: "posts",
			data: { title: "Should fail" },
		});
		expect(result.error).toContain("Missing capability: content:write");
	});

	it("content writes include the implied content read authority", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "pages", label: "Pages", labelSingular: "Page" });
		await registry.createField("pages", { slug: "title", label: "Title", type: "string" });
		const { contentCreate, contentActions } = createSandboxTestRuntime(db);

		const writeOnlyHandler = createBridgeHandler({
			pluginId: "write-only-plugin",
			version: "1.0.0",
			capabilities: ["write:content"],
			allowedHosts: [],
			storageCollections: [],
			db,
			emailSend: () => null,
			contentCreate,
			contentActions: () => contentActions,
		});

		const getResult = await call(writeOnlyHandler, "content/get", {
			collection: "pages",
			id: "any",
		});
		expect(getResult.error).toBeUndefined();

		const listResult = await call(writeOnlyHandler, "content/list", {
			collection: "pages",
		});
		expect(listResult.error).toBeUndefined();

		const createResult = await call(writeOnlyHandler, "content/create", {
			collection: "pages",
			data: { title: "Allowed" },
		});
		expect(createResult.error).toBeUndefined();
	});

	it("media writes include the implied media read authority", async () => {
		const writeOnlyHandler = createBridgeHandler({
			pluginId: "write-only-media",
			version: "1.0.0",
			capabilities: ["write:media"],
			allowedHosts: [],
			storageCollections: [],
			db,
			emailSend: () => null,
		});

		const getResult = await call(writeOnlyHandler, "media/get", { id: "any" });
		expect(getResult.error).toBeUndefined();

		const listResult = await call(writeOnlyHandler, "media/list", {});
		expect(listResult.error).toBeUndefined();
	});

	it("keeps media metadata, bytes, and metadata mutation independently gated", async () => {
		const metadataOnly = createBridgeHandler({
			pluginId: "metadata-only-media",
			version: "1.0.0",
			capabilities: ["media:read"],
			allowedHosts: [],
			storageCollections: [],
			db,
			emailSend: () => null,
		});
		const bytesResult = await call(metadataOnly, "media/readBytes", { id: "any" });
		expect(bytesResult.error).toContain("Missing capability: media:bytes:read");
		const updateResult = await call(metadataOnly, "media/updateMetadata", {
			id: "any",
			patch: { alt: "Changed" },
		});
		expect(updateResult.error).toContain("Missing capability: media:metadata:write");

		const bytesOnly = createBridgeHandler({
			pluginId: "bytes-only-media",
			version: "1.0.0",
			capabilities: ["media:bytes:read"],
			allowedHosts: [],
			storageCollections: [],
			db,
			emailSend: () => null,
		});
		const getResult = await call(bytesOnly, "media/get", { id: "any" });
		expect(getResult.error).toContain("Missing capability: media:read");
	});

	it("sandboxed-test plugin cannot send email (not in capabilities)", async () => {
		const handler = makePluginHandler();
		const result = await call(handler, "email/send", {
			message: { to: "a@b.com", subject: "hi", text: "hello" },
		});
		expect(result.error).toContain("Missing capability: email:send");
	});

	it("sandboxed-test plugin cannot access undeclared storage collections", async () => {
		const handler = makePluginHandler();
		const result = await call(handler, "storage/get", {
			collection: "secrets",
			id: "1",
		});
		expect(result.error).toContain("Storage collection not declared: secrets");
	});

	// ── Cross-plugin isolation ────────────────────────────────────────────

	it("two plugins cannot see each other's KV data", async () => {
		const pluginA = createBridgeHandler({
			pluginId: "plugin-a",
			version: "1.0.0",
			capabilities: [],
			allowedHosts: [],
			storageCollections: [],
			db,
			emailSend: () => null,
		});
		const pluginB = createBridgeHandler({
			pluginId: "plugin-b",
			version: "1.0.0",
			capabilities: [],
			allowedHosts: [],
			storageCollections: [],
			db,
			emailSend: () => null,
		});

		await call(pluginA, "kv/set", { key: "secret", value: "a-only" });

		const fromA = await call(pluginA, "kv/get", { key: "secret" });
		expect(fromA.result).toBe("a-only");

		const fromB = await call(pluginB, "kv/get", { key: "secret" });
		expect(fromB.result).toBeNull();
	});

	it("two plugins cannot see each other's storage documents", async () => {
		const pluginA = createBridgeHandler({
			pluginId: "plugin-a",
			version: "1.0.0",
			capabilities: [],
			allowedHosts: [],
			storageCollections: ["shared-name"],
			db,
			emailSend: () => null,
		});
		const pluginB = createBridgeHandler({
			pluginId: "plugin-b",
			version: "1.0.0",
			capabilities: [],
			allowedHosts: [],
			storageCollections: ["shared-name"],
			db,
			emailSend: () => null,
		});

		await call(pluginA, "storage/put", {
			collection: "shared-name",
			id: "doc-1",
			data: { owner: "a" },
		});

		const fromA = await call(pluginA, "storage/get", { collection: "shared-name", id: "doc-1" });
		expect((fromA.result as Record<string, unknown>).owner).toBe("a");

		const fromB = await call(pluginB, "storage/get", { collection: "shared-name", id: "doc-1" });
		expect(fromB.result).toBeNull();
	});
});
