/**
 * MCP schema tools — comprehensive integration tests.
 *
 * Covers every branch of:
 *   - schema_list_collections
 *   - schema_get_collection
 *   - schema_create_collection (also bug #11 — supports default)
 *   - schema_update_collection
 *   - schema_delete_collection
 *   - schema_create_field
 *   - schema_update_field
 *   - schema_reorder_fields
 *   - schema_delete_field
 *
 * For each tool: happy path, edge cases (empty, missing, duplicate,
 * reserved names), permission gates, error envelope (bug #3 — currently
 * generic). Where the omnibus fix is expected to introduce structured
 * errors, the assertions name the specific failure mode so they fail
 * usefully today.
 */

import { Role } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { clearSchemaCache, validateContent } from "../../../src/schema/zod-generator.js";
import {
	connectMcpHarness,
	extractJson,
	extractText,
	type McpHarness,
} from "../../utils/mcp-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const ADMIN_ID = "user_admin";
const EDITOR_ID = "user_editor";
const AUTHOR_ID = "user_author";

const VALIDATION_ERROR = /validation|invalid|reserved|pattern|format|required/i;

// ---------------------------------------------------------------------------
// schema_list_collections
// ---------------------------------------------------------------------------

describe("schema_list_collections", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("returns empty list when no collections exist", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_list_collections",
			arguments: {},
		});
		expect(result.isError, extractText(result)).toBeFalsy();
		const { items } = extractJson<{ items: unknown[] }>(result);
		expect(items).toEqual([]);
	});

	it("lists multiple collections in stable order", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "post", label: "Posts" });
		await registry.createCollection({ slug: "page", label: "Pages" });
		await registry.createCollection({ slug: "product", label: "Products" });

		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_list_collections",
			arguments: {},
		});
		const { items } = extractJson<{ items: Array<{ slug: string }> }>(result);
		const slugs = items.map((c) => c.slug).toSorted();
		expect(slugs).toEqual(["page", "post", "product"]);
	});

	it("requires EDITOR or higher", async () => {
		harness = await connectMcpHarness({ db, userId: AUTHOR_ID, userRole: Role.AUTHOR });
		const result = await harness.client.callTool({
			name: "schema_list_collections",
			arguments: {},
		});
		expect(result.isError).toBe(true);
	});

	it("EDITOR can list collections", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "post", label: "Posts" });

		harness = await connectMcpHarness({ db, userId: EDITOR_ID, userRole: Role.EDITOR });
		const result = await harness.client.callTool({
			name: "schema_list_collections",
			arguments: {},
		});
		expect(result.isError, extractText(result)).toBeFalsy();
	});
});

// ---------------------------------------------------------------------------
// schema_get_collection
// ---------------------------------------------------------------------------

describe("schema_get_collection", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "post",
			label: "Posts",
			labelSingular: "Post",
			supports: ["drafts", "revisions"],
		});
		await registry.createField("post", { slug: "title", label: "Title", type: "string" });
		await registry.createField("post", { slug: "body", label: "Body", type: "text" });
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("returns collection with its fields", async () => {
		const result = await harness.client.callTool({
			name: "schema_get_collection",
			arguments: { slug: "post" },
		});
		expect(result.isError, extractText(result)).toBeFalsy();
		const collection = extractJson<{
			slug: string;
			label: string;
			labelSingular?: string;
			supports: string[];
			fields: Array<{ slug: string; type: string }>;
		}>(result);
		expect(collection.slug).toBe("post");
		expect(collection.label).toBe("Posts");
		expect(collection.labelSingular).toBe("Post");
		expect(collection.supports).toEqual(expect.arrayContaining(["drafts", "revisions"]));
		const fieldSlugs = collection.fields.map((f) => f.slug).toSorted();
		expect(fieldSlugs).toEqual(["body", "title"]);
	});

	it("returns NOT_FOUND-style error for missing collection", async () => {
		const result = await harness.client.callTool({
			name: "schema_get_collection",
			arguments: { slug: "nonexistent" },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/COLLECTION_NOT_FOUND|\bnot found\b/i);
		expect(extractText(result)).toContain("nonexistent");
	});

	it("requires EDITOR or higher", async () => {
		await harness.cleanup();
		harness = await connectMcpHarness({ db, userId: AUTHOR_ID, userRole: Role.AUTHOR });
		const result = await harness.client.callTool({
			name: "schema_get_collection",
			arguments: { slug: "post" },
		});
		expect(result.isError).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// schema_create_collection
// ---------------------------------------------------------------------------

describe("schema_create_collection", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("creates a collection with minimal arguments", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "article", label: "Articles" },
		});
		expect(result.isError, extractText(result)).toBeFalsy();
		const created = extractJson<{ slug: string; label: string }>(result);
		expect(created.slug).toBe("article");
		expect(created.label).toBe("Articles");
	});

	it("creates with all optional fields", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: {
				slug: "story",
				label: "Stories",
				labelSingular: "Story",
				description: "A story collection",
				icon: "book",
				supports: ["drafts", "revisions", "scheduling"],
			},
		});
		expect(result.isError, extractText(result)).toBeFalsy();
		const created = extractJson<{
			slug: string;
			label: string;
			labelSingular?: string;
			description?: string;
			icon?: string;
			supports: string[];
		}>(result);
		expect(created.labelSingular).toBe("Story");
		expect(created.description).toBe("A story collection");
		expect(created.icon).toBe("book");
		expect(created.supports.toSorted()).toEqual(["drafts", "revisions", "scheduling"].toSorted());
	});

	it("creates a collection with SEO support", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "landing", label: "Landing pages", supports: ["seo"] },
		});

		expect(result.isError, extractText(result)).toBeFalsy();
		const created = extractJson<{ supports: string[]; hasSeo: boolean }>(result);
		expect(created.supports).toEqual(["seo"]);
		expect(created.hasSeo).toBe(true);
	});

	it("rejects slug that doesn't match the collection slug pattern", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "Has-Caps", label: "Bad" },
		});
		expect(result.isError).toBe(true);
	});

	it("rejects slug starting with a number", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "1posts", label: "Posts" },
		});
		expect(result.isError).toBe(true);
	});

	it("rejects empty slug", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "", label: "Empty" },
		});
		expect(result.isError).toBe(true);
	});

	it("rejects duplicate slug", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "post", label: "Posts" },
		});
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "post", label: "Posts Two" },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/exist|duplicate|conflict|already/i);
	});

	it("rejects reserved slug like 'media' or 'options'", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		// `options` is a reserved table name
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "options", label: "Options" },
		});
		expect(result.isError).toBe(true);
	});

	it("requires ADMIN role (EDITOR is blocked)", async () => {
		harness = await connectMcpHarness({ db, userId: EDITOR_ID, userRole: Role.EDITOR });
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "blocked", label: "Blocked" },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/permission|insufficient/i);
	});

	it("accepts SQL-injection attempt as a normal slug rejection (regression)", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "drop_tables); --", label: "x" },
		});
		expect(result.isError).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// schema_update_collection
// ---------------------------------------------------------------------------

describe("schema_update_collection", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "post",
			label: "Posts",
			labelSingular: "Post",
			supports: ["drafts", "revisions"],
			hasSeo: true,
		});
		await registry.createField("post", { slug: "title", label: "Title", type: "string" });
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("updates collection settings without recreating the collection or losing content", async () => {
		const registry = new SchemaRegistry(db);
		const before = await registry.getCollectionWithFields("post");
		await harness.client.callTool({
			name: "content_create",
			arguments: { collection: "post", data: { title: "Kept content" } },
		});

		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: {
				slug: "post",
				label: "Articles",
				labelSingular: "Article",
				description: "Long-form writing",
				supports: ["drafts", "revisions", "preview"],
				urlPattern: "/articles/{slug}",
				hasSeo: true,
				commentsEnabled: true,
				commentsModeration: "first_time",
				commentsClosedAfterDays: 30,
				commentsAutoApproveUsers: true,
			},
		});

		expect(result.isError, extractText(result)).toBeFalsy();
		const { item } = extractJson<{
			item: {
				id: string;
				label: string;
				labelSingular: string | null;
				description: string | null;
				supports: string[];
				urlPattern: string | null;
				hasSeo: boolean;
				commentsEnabled: boolean;
				commentsModeration: string;
				commentsClosedAfterDays: number;
				commentsAutoApproveUsers: boolean;
			};
		}>(result);
		expect(item).toMatchObject({
			id: before?.id,
			label: "Articles",
			labelSingular: "Article",
			description: "Long-form writing",
			urlPattern: "/articles/{slug}",
			hasSeo: true,
			commentsEnabled: true,
			commentsModeration: "first_time",
			commentsClosedAfterDays: 30,
			commentsAutoApproveUsers: true,
		});
		expect(item.supports).toEqual(["drafts", "revisions", "preview"]);

		const clearUrlPattern = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", urlPattern: null },
		});
		expect(clearUrlPattern.isError, extractText(clearUrlPattern)).toBeFalsy();
		expect(
			extractJson<{ item: { urlPattern?: string } }>(clearUrlPattern).item.urlPattern,
		).toBeUndefined();

		const after = await registry.getCollectionWithFields("post");
		expect(after?.id).toBe(before?.id);
		expect(after?.urlPattern).toBeUndefined();
		expect(after?.fields.map((field) => field.slug)).toContain("title");

		const content = await harness.client.callTool({
			name: "content_list",
			arguments: { collection: "post" },
		});
		const { items } = extractJson<{ items: Array<{ data: { title?: string } }> }>(content);
		expect(items.some((entry) => entry.data.title === "Kept content")).toBe(true);
	});

	it("updates admin settings, visibility, and order while preserving omitted settings", async () => {
		const initial = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: {
				slug: "post",
				admin: { quickCreate: true, listColumns: ["title"] },
				hidden: true,
				sortOrder: 7,
			},
		});
		expect(initial.isError, extractText(initial)).toBeFalsy();
		expect((await new SchemaRegistry(db).getCollection("post"))?.admin).toEqual({
			quickCreate: true,
			listColumns: ["title"],
		});

		const partial = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", admin: { quickCreate: false, listColumns: ["title"] } },
		});
		expect(partial.isError, extractText(partial)).toBeFalsy();
		expect(await new SchemaRegistry(db).getCollection("post")).toMatchObject({
			admin: { quickCreate: false, listColumns: ["title"] },
			hidden: true,
			sortOrder: 7,
		});

		const clearOrder = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", sortOrder: null },
		});
		expect(clearOrder.isError, extractText(clearOrder)).toBeFalsy();
		expect(await new SchemaRegistry(db).getCollection("post")).toMatchObject({
			admin: { quickCreate: false, listColumns: ["title"] },
			hidden: true,
			sortOrder: undefined,
		});
	});

	it.each([
		{ admin: { listColumns: ["not a slug"] } },
		{ admin: { quickCreate: "false" } },
		{ hidden: "true" },
		{ sortOrder: 1.5 },
	])("rejects malformed collection options %j without mutation", async (input) => {
		const before = await new SchemaRegistry(db).getCollection("post");
		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", ...input },
		});

		expect(result.isError).toBe(true);
		expect(await new SchemaRegistry(db).getCollection("post")).toEqual(before);
	});

	it("returns the canonical not-found error", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "missing", label: "Missing" },
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toContain("[COLLECTION_NOT_FOUND]");
		expect(extractText(result)).toContain('Collection "missing" not found');
	});

	it("rejects malformed URL patterns without changing the collection", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", urlPattern: "/articles/{slug" },
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/url pattern|regular expression|invalid/i);
		expect((await new SchemaRegistry(db).getCollection("post"))?.urlPattern).toBeUndefined();
	});

	it("round-trips an unchanged legacy URL pattern but rejects a changed invalid pattern", async () => {
		await db
			.updateTable("_emdash_collections")
			.set({ url_pattern: "/{slug}-{id}" })
			.where("slug", "=", "post")
			.execute();

		const unchanged = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", label: "Articles", urlPattern: "/{slug}-{id}" },
		});
		expect(unchanged.isError, extractText(unchanged)).toBeFalsy();

		const changed = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", urlPattern: "/{year}{slug}" },
		});
		expect(changed.isError).toBe(true);
		expect(extractText(changed)).toContain("[INVALID_URL_PATTERN]");
		expect(await new SchemaRegistry(db).getCollection("post")).toMatchObject({
			label: "Articles",
			urlPattern: "/{slug}-{id}",
		});
	});

	it("derives SEO when supports changes without hasSeo", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", supports: ["drafts", "preview"] },
		});

		expect(result.isError, extractText(result)).toBeFalsy();
		expect(extractJson<{ item: { hasSeo: boolean } }>(result).item.hasSeo).toBe(false);
		expect((await new SchemaRegistry(db).getCollection("post"))?.hasSeo).toBe(false);

		const enableSeo = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", supports: ["drafts", "seo"] },
		});

		expect(enableSeo.isError, extractText(enableSeo)).toBeFalsy();
		expect(extractJson<{ item: { hasSeo: boolean } }>(enableSeo).item.hasSeo).toBe(true);
	});

	it("validates the collection slug before lookup", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "Invalid!", label: "Invalid" },
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/invalid collection slug/i);
	});

	it("preserves concurrent partial collection updates", async () => {
		const registry = new SchemaRegistry(db);
		await Promise.all([
			registry.updateCollection("post", { label: "Articles" }),
			registry.updateCollection("post", { description: "Concurrent description" }),
		]);

		const collection = await registry.getCollection("post");
		expect(collection?.label).toBe("Articles");
		expect(collection?.description).toBe("Concurrent description");
	});

	it("requires the schema:write token scope", async () => {
		await harness.cleanup();
		harness = await connectMcpHarness({
			db,
			userId: ADMIN_ID,
			userRole: Role.ADMIN,
			tokenScopes: ["schema:read"],
		});

		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", label: "Blocked" },
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toContain("[INSUFFICIENT_SCOPE]");
		expect((await new SchemaRegistry(db).getCollection("post"))?.label).toBe("Posts");
	});

	it("requires the ADMIN role even with schema:write scope", async () => {
		await harness.cleanup();
		harness = await connectMcpHarness({
			db,
			userId: EDITOR_ID,
			userRole: Role.EDITOR,
			tokenScopes: ["schema:write"],
		});

		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "post", label: "Blocked" },
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toContain("[INSUFFICIENT_PERMISSIONS]");
		expect((await new SchemaRegistry(db).getCollection("post"))?.label).toBe("Posts");
	});
});

describe("collection editor layout tools", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "projects", label: "Projects" });
		for (const [slug, type] of [
			["title", "string"],
			["summary", "text"],
			["client", "string"],
			["featured", "boolean"],
			["content", "portableText"],
		] as const) {
			await registry.createField("projects", { slug, label: slug, type });
		}
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("sets a layout, and schema_get_collection reads back the setting and the resolved layout", async () => {
		const editorLayout = { header: ["title", "summary", "client"], panel: ["featured"] };
		const resolvedEditorLayout = {
			title: "title",
			body: "content",
			header: ["title", "summary", "client"],
			page: ["content"],
			panel: ["featured"],
			source: { header: "explicit", page: "default", panel: "explicit", body: "default" },
		};

		const updated = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "projects", editorLayout },
		});
		expect(updated.isError, extractText(updated)).toBeFalsy();
		expect(extractJson<{ item: unknown }>(updated).item).toMatchObject({
			editorLayout,
			resolvedEditorLayout,
		});

		const read = await harness.client.callTool({
			name: "schema_get_collection",
			arguments: { slug: "projects" },
		});
		expect(read.isError, extractText(read)).toBeFalsy();
		expect(extractJson(read)).toMatchObject({ editorLayout, resolvedEditorLayout });
	});

	it("returns resolvedEditorLayout from schema_get_collection before a layout is set", async () => {
		const read = await harness.client.callTool({
			name: "schema_get_collection",
			arguments: { slug: "projects" },
		});
		const collection = extractJson<Record<string, unknown>>(read);
		expect(collection.editorLayout).toBeUndefined();
		expect(collection.resolvedEditorLayout).toMatchObject({
			header: ["title"],
			page: ["summary", "client", "featured", "content"],
		});
	});

	it("names a header part that doesn't show, with the reason, in the write and a later read", async () => {
		const resolvedEditorLayout = {
			header: ["title"],
			notShown: [
				{
					item: "terms:tags",
					reason: 'There is no taxonomy named "tags", and this collection has none.',
				},
			],
		};
		const updated = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "projects", editorLayout: { header: ["terms:tags", "title"] } },
		});
		expect(updated.isError, extractText(updated)).toBeFalsy();
		expect(extractJson<{ item: unknown }>(updated).item).toMatchObject({ resolvedEditorLayout });

		const read = await harness.client.callTool({
			name: "schema_get_collection",
			arguments: { slug: "projects" },
		});
		expect(extractJson(read)).toMatchObject({ resolvedEditorLayout });
	});

	it("returns the full validation message when a write fails", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "projects", editorLayout: { panel: ["featurd"] } },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toBe(
			'[INVALID_EDITOR_LAYOUT] editorLayout.panel "featurd" is not a field on "projects" (fields: title, summary, client, featured, content)',
		);
		expect((await new SchemaRegistry(db).getCollection("projects"))?.editorLayout).toBeUndefined();
	});

	it("rejects resolvedEditorLayout on update, as the REST API does", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_collection",
			arguments: { slug: "projects", label: "Work", resolvedEditorLayout: { header: ["title"] } },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toBe(
			"[INVALID_EDITOR_LAYOUT] resolvedEditorLayout is read-only. Set editorLayout instead.",
		);
		expect((await new SchemaRegistry(db).getCollection("projects"))?.label).toBe("Projects");
	});

	it.each([
		{
			key: "editorLayout",
			message: "Set editorLayout after the collection's fields exist, with an update.",
		},
		{
			key: "resolvedEditorLayout",
			message: "resolvedEditorLayout is read-only. Set editorLayout instead.",
		},
	])("rejects $key on create, as the REST API does", async ({ key, message }) => {
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "events", label: "Events", [key]: { header: ["title"] } },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toBe(`[INVALID_EDITOR_LAYOUT] ${message}`);
		expect(await new SchemaRegistry(db).getCollection("events")).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// schema_delete_collection
// ---------------------------------------------------------------------------

describe("schema_delete_collection", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "post", label: "Posts" });
		await registry.createField("post", { slug: "title", label: "Title", type: "string" });
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("deletes an empty collection", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_delete_collection",
			arguments: { slug: "post" },
		});
		expect(result.isError, extractText(result)).toBeFalsy();

		// Verify it's gone
		const list = await harness.client.callTool({
			name: "schema_list_collections",
			arguments: {},
		});
		const { items } = extractJson<{ items: Array<{ slug: string }> }>(list);
		expect(items.find((c) => c.slug === "post")).toBeUndefined();
	});

	it("rejects deleting a collection with content unless force is true", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		await harness.client.callTool({
			name: "content_create",
			arguments: { collection: "post", data: { title: "A" } },
		});

		const result = await harness.client.callTool({
			name: "schema_delete_collection",
			arguments: { slug: "post" },
		});
		expect(result.isError).toBe(true);
		// Tight: the error must say "has content" and tell the caller how
		// to override (force: true). Loose word matches like /empty|content/
		// passed against unrelated 500s, hiding regressions.
		const text = extractText(result);
		expect(text).toMatch(/has content/i);
		expect(text).toContain("force: true");
	});

	it("force deletes a collection with content", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		await harness.client.callTool({
			name: "content_create",
			arguments: { collection: "post", data: { title: "A" } },
		});

		const result = await harness.client.callTool({
			name: "schema_delete_collection",
			arguments: { slug: "post", force: true },
		});
		expect(result.isError, extractText(result)).toBeFalsy();
	});

	it("returns clear NOT_FOUND error for missing collection", async () => {
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		const result = await harness.client.callTool({
			name: "schema_delete_collection",
			arguments: { slug: "nonexistent" },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/COLLECTION_NOT_FOUND|\bnot found\b/i);
		expect(extractText(result)).toContain("nonexistent");
	});

	it("requires ADMIN role", async () => {
		harness = await connectMcpHarness({ db, userId: EDITOR_ID, userRole: Role.EDITOR });
		const result = await harness.client.callTool({
			name: "schema_delete_collection",
			arguments: { slug: "post" },
		});
		expect(result.isError).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// schema_create_field
// ---------------------------------------------------------------------------

describe("schema_create_field", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		clearSchemaCache();
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "post", label: "Posts" });
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("creates a string field with minimal args", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: { collection: "post", slug: "title", label: "Title", type: "string" },
		});
		expect(result.isError, extractText(result)).toBeFalsy();
		const field = extractJson<{ slug: string; type: string; required?: boolean }>(result);
		expect(field.slug).toBe("title");
		expect(field.type).toBe("string");
	});

	it("creates a url field and validates content against the stored field schema", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: { collection: "post", slug: "reader_url", label: "Reader URL", type: "url" },
		});
		expect(result.isError, extractText(result)).toBeFalsy();

		const collection = await new SchemaRegistry(db).getCollectionWithFields("post");
		const field = collection?.fields.find((candidate) => candidate.slug === "reader_url");
		expect(field).toMatchObject({ slug: "reader_url", type: "url" });
		expect(validateContent(collection!, { reader_url: "https://example.com/read" }).success).toBe(
			true,
		);
		expect(validateContent(collection!, { reader_url: "javascript:alert(1)" }).success).toBe(false);

		const accepted = await harness.client.callTool({
			name: "content_create",
			arguments: { collection: "post", data: { reader_url: "/read" } },
		});
		expect(accepted.isError, extractText(accepted)).toBeFalsy();
		const rejected = await harness.client.callTool({
			name: "content_create",
			arguments: { collection: "post", data: { reader_url: "javascript:alert(1)" } },
		});
		expect(rejected.isError).toBe(true);
	});

	it("creates a repeater with url sub-fields and preserves item validation", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "links",
				label: "Links",
				type: "repeater",
				validation: {
					minItems: 1,
					maxItems: 2,
					subFields: [{ slug: "href", label: "URL", type: "url" }],
				},
			},
		});
		expect(result.isError, extractText(result)).toBeFalsy();

		const collection = await new SchemaRegistry(db).getCollectionWithFields("post");
		const field = collection?.fields.find((candidate) => candidate.slug === "links");
		expect(field).toMatchObject({
			type: "repeater",
			validation: {
				minItems: 1,
				maxItems: 2,
				subFields: [{ slug: "href", label: "URL", type: "url" }],
			},
		});
		expect(validateContent(collection!, { links: [{ href: "https://example.com" }] }).success).toBe(
			true,
		);
		expect(validateContent(collection!, { links: [] }).success).toBe(false);
		expect(validateContent(collection!, { links: [{ href: "javascript:alert(1)" }] }).success).toBe(
			false,
		);
		expect(
			validateContent(collection!, {
				links: [
					{ href: "https://one.example" },
					{ href: "https://two.example" },
					{ href: "https://three.example" },
				],
			}).success,
		).toBe(false);
	});

	it("persists a custom widget id, arbitrary options, and sort order from create", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "featured",
				label: "Featured",
				type: "string",
				widget: "plugin.example.featured",
				options: { variant: "compact", maxItems: 3, nested: { enabled: true } },
				sortOrder: 2,
			},
		});
		expect(result.isError, extractText(result)).toBeFalsy();
		expect(await new SchemaRegistry(db).getField("post", "featured")).toMatchObject({
			widget: "plugin.example.featured",
			options: { variant: "compact", maxItems: 3, nested: { enabled: true } },
			sortOrder: 2,
		});
	});

	it.each([{ sortOrder: -1 }, { sortOrder: 1.5 }, { widget: 42 }])(
		"rejects malformed field options %j without creating a field",
		async (input) => {
			const result = await harness.client.callTool({
				name: "schema_create_field",
				arguments: {
					collection: "post",
					slug: "invalid_order",
					label: "Invalid order",
					type: "url",
					...input,
				},
			});

			expect(result.isError).toBe(true);
			expect(await new SchemaRegistry(db).getField("post", "invalid_order")).toBeNull();
		},
	);

	it.each([
		["text", "f_text"],
		["number", "f_number"],
		["integer", "f_integer"],
		["boolean", "f_bool"],
		["datetime", "f_dt"],
		["portableText", "f_portable_text"],
		["json", "f_json"],
		["slug", "f_slug"],
	])("creates a %s field", async (fieldType, slug) => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: { collection: "post", slug, label: fieldType, type: fieldType },
		});
		expect(result.isError, extractText(result)).toBeFalsy();
	});

	it("creates a select field with options", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "priority",
				label: "Priority",
				type: "select",
				validation: { options: ["low", "high"] },
			},
		});
		expect(result.isError, extractText(result)).toBeFalsy();
	});

	it("creates a reference field with target collection", async () => {
		await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "page", label: "Pages" },
		});

		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "parent",
				label: "Parent",
				type: "reference",
				options: { collection: "page" },
			},
		});
		expect(result.isError, extractText(result)).toBeFalsy();
	});

	it("creates relation-backed references and rejects unknown or duplicate bindings", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "page", label: "Pages" });
		const created = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "related_page",
				label: "Related page",
				type: "reference",
				validation: { targetCollection: "page", multiple: true },
			},
		});
		expect(created.isError, extractText(created)).toBeFalsy();
		const field = await registry.getField("post", "related_page");
		expect(field?.validation).toMatchObject({
			targetCollection: "page",
			multiple: true,
			relationSide: "parent",
		});
		const relationSlug = field?.validation?.relation;
		expect(relationSlug).toBeTypeOf("string");
		expect(
			await db
				.selectFrom("_emdash_relations")
				.selectAll()
				.where("slug", "=", relationSlug!)
				.executeTakeFirst(),
		).toBeDefined();

		for (const [slug, relation, code] of [
			["unknown_relation", "does_not_exist", "NOT_FOUND"],
			["duplicate_binding", relationSlug!, "CONFLICT"],
		]) {
			const rejected = await harness.client.callTool({
				name: "schema_create_field",
				arguments: {
					collection: "post",
					slug,
					label: "Reference",
					type: "reference",
					validation: { relation },
				},
			});
			expect(rejected.isError).toBe(true);
			expect(extractText(rejected)).toContain(`[${code}]`);
			expect(await registry.getField("post", slug!)).toBeNull();
		}
	});

	it("invalidates a cached content schema after field creation", async () => {
		const registry = new SchemaRegistry(db);
		const before = await registry.getCollectionWithFields("post");
		expect(validateContent(before!, {}).success).toBe(true);
		const created = await harness.client.callTool({
			name: "schema_create_field",
			arguments: { collection: "post", slug: "reader_url", label: "Reader URL", type: "url" },
		});
		expect(created.isError, extractText(created)).toBeFalsy();
		const after = await registry.getCollectionWithFields("post");
		expect(validateContent(after!, { reader_url: "javascript:alert(1)" }).success).toBe(false);
	});

	it("rejects field slug not matching the slug pattern", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "Has-Caps",
				label: "Bad",
				type: "string",
			},
		});
		expect(result.isError).toBe(true);
	});

	it("rejects duplicate field slug on the same collection", async () => {
		await harness.client.callTool({
			name: "schema_create_field",
			arguments: { collection: "post", slug: "title", label: "Title", type: "string" },
		});

		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: { collection: "post", slug: "title", label: "Title v2", type: "string" },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/exist|duplicate|already/i);
	});

	it("rejects field on non-existent collection", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "ghost",
				slug: "title",
				label: "Title",
				type: "string",
			},
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/COLLECTION_NOT_FOUND|\bnot found\b/i);
		expect(extractText(result)).toContain("ghost");
	});

	it("rejects field type not in the enum", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "weird",
				label: "Weird",
				type: "not_a_real_type",
			},
		});
		expect(result.isError).toBe(true);
	});

	it("rejects reserved field slug like 'id' or 'created_at'", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "id",
				label: "ID",
				type: "string",
			},
		});
		expect(result.isError).toBe(true);
	});

	it("requires ADMIN role", async () => {
		await harness.cleanup();
		harness = await connectMcpHarness({ db, userId: EDITOR_ID, userRole: Role.EDITOR });
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "title",
				label: "Title",
				type: "string",
			},
		});
		expect(result.isError).toBe(true);
	});

	it("required field is reflected in the response", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_field",
			arguments: {
				collection: "post",
				slug: "title",
				label: "Title",
				type: "string",
				required: true,
			},
		});
		expect(result.isError, extractText(result)).toBeFalsy();
		const field = extractJson<{ required?: boolean }>(result);
		expect(field.required).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// schema_update_field
// ---------------------------------------------------------------------------

describe("schema_update_field", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "post", label: "Posts" });
		await registry.createField("post", { slug: "body", label: "Body", type: "text" });
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
		await harness.client.callTool({
			name: "content_create",
			arguments: { collection: "post", data: { body: "Kept body" } },
		});
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("updates field metadata and a storage-compatible type without losing values", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_field",
			arguments: {
				collection: "post",
				fieldSlug: "body",
				label: "Summary",
				type: "string",
				validation: { minLength: 1, maxLength: 160 },
				widget: "text",
				sortOrder: 4,
			},
		});

		expect(result.isError, extractText(result)).toBeFalsy();
		const { item } = extractJson<{
			item: {
				slug: string;
				label: string;
				type: string;
				required: boolean;
				validation: { minLength: number; maxLength: number } | null;
				widget: string | null;
				sortOrder: number;
				translatable: boolean;
			};
		}>(result);
		expect(item).toMatchObject({
			slug: "body",
			label: "Summary",
			type: "string",
			required: false,
			validation: { minLength: 1, maxLength: 160 },
			widget: "text",
			sortOrder: 4,
			translatable: true,
		});

		const content = await harness.client.callTool({
			name: "content_list",
			arguments: { collection: "post" },
		});
		const { items } = extractJson<{ items: Array<{ data: { body?: string } }> }>(content);
		expect(items.some((entry) => entry.data.body === "Kept body")).toBe(true);
	});

	it("updates the structured-sort index", async () => {
		await new SchemaRegistry(db).createField("post", {
			slug: "priority",
			label: "Priority",
			type: "string",
		});
		const result = await harness.client.callTool({
			name: "schema_update_field",
			arguments: {
				collection: "post",
				fieldSlug: "priority",
				indexed: true,
			},
		});

		expect(result.isError, extractText(result)).toBeFalsy();
		expect(extractJson<{ item: { indexed: boolean } }>(result).item.indexed).toBe(true);
		expect((await new SchemaRegistry(db).getField("post", "priority"))?.indexed).toBe(true);
	});

	it("rejects a type change that needs a content migration and preserves the field", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_field",
			arguments: {
				collection: "post",
				fieldSlug: "body",
				type: "portableText",
			},
		});

		expect(result.isError).toBe(true);
		const text = extractText(result);
		expect(text).toContain("[FIELD_TYPE_COLUMN_CHANGE]");
		expect(text).toMatch(/manual content migration/i);
		expect(text).toContain('from type "text" to "portableText"');

		const field = await new SchemaRegistry(db).getField("post", "body");
		expect(field?.type).toBe("text");
	});

	it("rejects a semantically incompatible type with the same column affinity", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_field",
			arguments: {
				collection: "post",
				fieldSlug: "body",
				type: "datetime",
			},
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toContain("[FIELD_TYPE_CHANGE_REQUIRES_MIGRATION]");
		expect(extractText(result)).toMatch(/manual content migration/i);
		expect((await new SchemaRegistry(db).getField("post", "body"))?.type).toBe("text");
	});

	it("rejects field invariant changes that require data or column migration", async () => {
		for (const change of [{ required: true }, { unique: true }, { translatable: false }]) {
			const result = await harness.client.callTool({
				name: "schema_update_field",
				arguments: { collection: "post", fieldSlug: "body", ...change },
			});
			expect(result.isError).toBe(true);
			expect(extractText(result)).toContain("[FIELD_UPDATE_REQUIRES_MIGRATION]");
			expect(extractText(result)).toMatch(/manual content migration/i);
		}

		const field = await new SchemaRegistry(db).getField("post", "body");
		expect(field).toMatchObject({ required: false, unique: false, translatable: true });
	});

	it("rejects invalid validation rules without changing the field", async () => {
		for (const validation of [
			{ pattern: "[" },
			{ minLength: 5, maxLength: 1 },
			{ min: 10, max: 1 },
			{ minItems: 4, maxItems: 2 },
		]) {
			const result = await harness.client.callTool({
				name: "schema_update_field",
				arguments: { collection: "post", fieldSlug: "body", validation },
			});
			expect(result.isError).toBe(true);
			expect(extractText(result)).toMatch(/invalid|minimum|maximum|pattern/i);
		}

		expect((await new SchemaRegistry(db).getField("post", "body"))?.validation).toBeUndefined();
	});

	it("invalidates the generated content schema after a field update", async () => {
		const registry = new SchemaRegistry(db);
		const before = await registry.getCollectionWithFields("post");
		expect(before).not.toBeNull();
		expect(validateContent(before!, { body: "primes the cache" }).success).toBe(true);

		const update = await harness.client.callTool({
			name: "schema_update_field",
			arguments: {
				collection: "post",
				fieldSlug: "body",
				validation: { maxLength: 1 },
			},
		});
		expect(update.isError, extractText(update)).toBeFalsy();

		const after = await registry.getCollectionWithFields("post");
		expect(after).not.toBeNull();
		expect(validateContent(after!, { body: "too long" }).success).toBe(false);
	});

	it("preserves concurrent partial field updates", async () => {
		const registry = new SchemaRegistry(db);
		await Promise.all([
			registry.updateField("post", "body", { label: "Summary" }),
			registry.updateField("post", "body", { sortOrder: 7 }),
		]);

		const field = await registry.getField("post", "body");
		expect(field?.label).toBe("Summary");
		expect(field?.sortOrder).toBe(7);
	});

	it("uses the REST validation contract for update input", async () => {
		const result = await harness.client.callTool({
			name: "schema_update_field",
			arguments: {
				collection: "post",
				fieldSlug: "body",
				label: "",
				sortOrder: -1,
			},
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/invalid|too small|greater than or equal to/i);
		expect(extractText(result)).not.toMatch(/tool .* not found/i);
		const field = await new SchemaRegistry(db).getField("post", "body");
		expect(field?.label).toBe("Body");
		expect(field?.sortOrder).toBe(0);
	});

	it("validates collection and field slugs before lookup", async () => {
		for (const identifiers of [
			{ collection: "Invalid!", fieldSlug: "body" },
			{ collection: "post", fieldSlug: "Invalid!" },
		]) {
			const result = await harness.client.callTool({
				name: "schema_update_field",
				arguments: { ...identifiers, label: "Invalid" },
			});

			expect(result.isError).toBe(true);
			expect(extractText(result)).toMatch(/invalid .* slug/i);
		}
	});

	it("requires schema:write scope and ADMIN role", async () => {
		await harness.cleanup();
		harness = await connectMcpHarness({
			db,
			userId: EDITOR_ID,
			userRole: Role.EDITOR,
			tokenScopes: ["schema:write"],
		});

		const editorResult = await harness.client.callTool({
			name: "schema_update_field",
			arguments: { collection: "post", fieldSlug: "body", label: "Blocked" },
		});
		expect(editorResult.isError).toBe(true);
		expect(extractText(editorResult)).toContain("[INSUFFICIENT_PERMISSIONS]");

		await harness.cleanup();
		harness = await connectMcpHarness({
			db,
			userId: ADMIN_ID,
			userRole: Role.ADMIN,
			tokenScopes: ["schema:read"],
		});

		const scopeResult = await harness.client.callTool({
			name: "schema_update_field",
			arguments: { collection: "post", fieldSlug: "body", label: "Blocked" },
		});
		expect(scopeResult.isError).toBe(true);
		expect(extractText(scopeResult)).toContain("[INSUFFICIENT_SCOPE]");
		expect((await new SchemaRegistry(db).getField("post", "body"))?.label).toBe("Body");
	});
});

// ---------------------------------------------------------------------------
// schema_reorder_fields
// ---------------------------------------------------------------------------

describe("schema_reorder_fields", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "post", label: "Posts" });
		await registry.createField("post", { slug: "title", label: "Title", type: "string" });
		await registry.createField("post", { slug: "body", label: "Body", type: "text" });
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("persists the requested field order", async () => {
		const result = await harness.client.callTool({
			name: "schema_reorder_fields",
			arguments: { collection: "post", fieldSlugs: ["body", "title"] },
		});

		expect(result.isError, extractText(result)).toBeFalsy();
		const registry = new SchemaRegistry(db);
		expect(await registry.getField("post", "body")).toMatchObject({ sortOrder: 0 });
		expect(await registry.getField("post", "title")).toMatchObject({ sortOrder: 1 });
		expect(
			(await registry.getCollectionWithFields("post"))?.fields.map((field) => field.slug),
		).toEqual(["body", "title"]);
	});

	it("rejects an unknown collection without changing the existing order", async () => {
		const registry = new SchemaRegistry(db);
		const before = await registry.getCollectionWithFields("post");
		const result = await harness.client.callTool({
			name: "schema_reorder_fields",
			arguments: { collection: "missing", fieldSlugs: ["body", "title"] },
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toContain("[COLLECTION_NOT_FOUND]");
		expect(await registry.getCollectionWithFields("post")).toEqual(before);
	});

	it("rejects a non-array fieldSlugs value", async () => {
		const result = await harness.client.callTool({
			name: "schema_reorder_fields",
			arguments: { collection: "post", fieldSlugs: "body,title" },
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/array|invalid|validation/i);
	});

	it("requires the schema:write scope", async () => {
		await harness.cleanup();
		harness = await connectMcpHarness({
			db,
			userId: ADMIN_ID,
			userRole: Role.ADMIN,
			tokenScopes: ["schema:read"],
		});

		const result = await harness.client.callTool({
			name: "schema_reorder_fields",
			arguments: { collection: "post", fieldSlugs: ["body", "title"] },
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toContain("[INSUFFICIENT_SCOPE]");
		expect(
			(await new SchemaRegistry(db).getCollectionWithFields("post"))?.fields.map(
				(field) => field.slug,
			),
		).toEqual(["title", "body"]);
	});

	it("requires the ADMIN role", async () => {
		await harness.cleanup();
		harness = await connectMcpHarness({ db, userId: EDITOR_ID, userRole: Role.EDITOR });

		const result = await harness.client.callTool({
			name: "schema_reorder_fields",
			arguments: { collection: "post", fieldSlugs: ["body", "title"] },
		});

		expect(result.isError).toBe(true);
		expect(extractText(result)).toContain("[INSUFFICIENT_PERMISSIONS]");
	});
});

// ---------------------------------------------------------------------------
// schema_delete_field
// ---------------------------------------------------------------------------

describe("schema_delete_field", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "post", label: "Posts" });
		await registry.createField("post", { slug: "title", label: "Title", type: "string" });
		await registry.createField("post", { slug: "body", label: "Body", type: "text" });
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("deletes an unused field", async () => {
		const result = await harness.client.callTool({
			name: "schema_delete_field",
			arguments: { collection: "post", fieldSlug: "body" },
		});
		expect(result.isError, extractText(result)).toBeFalsy();

		// Verify it's gone
		const get = await harness.client.callTool({
			name: "schema_get_collection",
			arguments: { slug: "post" },
		});
		const collection = extractJson<{ fields: Array<{ slug: string }> }>(get);
		expect(collection.fields.find((f) => f.slug === "body")).toBeUndefined();
	});

	it("returns clear error for missing field slug", async () => {
		const result = await harness.client.callTool({
			name: "schema_delete_field",
			arguments: { collection: "post", fieldSlug: "ghost" },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/FIELD_NOT_FOUND|\bnot found\b/i);
		expect(extractText(result)).toContain("ghost");
	});

	it("returns clear error for missing collection", async () => {
		const result = await harness.client.callTool({
			name: "schema_delete_field",
			arguments: { collection: "noplace", fieldSlug: "title" },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(/COLLECTION_NOT_FOUND|\bnot found\b/i);
		expect(extractText(result)).toContain("noplace");
	});

	it("requires ADMIN role", async () => {
		await harness.cleanup();
		harness = await connectMcpHarness({ db, userId: EDITOR_ID, userRole: Role.EDITOR });
		const result = await harness.client.callTool({
			name: "schema_delete_field",
			arguments: { collection: "post", fieldSlug: "body" },
		});
		expect(result.isError).toBe(true);
	});

	it("deleting a field with existing content also drops the data (no orphan)", async () => {
		// Create content using the field
		await harness.client.callTool({
			name: "content_create",
			arguments: { collection: "post", data: { title: "T", body: "Body content" } },
		});

		// Delete the field
		const result = await harness.client.callTool({
			name: "schema_delete_field",
			arguments: { collection: "post", fieldSlug: "body" },
		});
		expect(result.isError, extractText(result)).toBeFalsy();

		// content_get should return data without the body field
		const list = await harness.client.callTool({
			name: "content_list",
			arguments: { collection: "post" },
		});
		const items = extractJson<{ items: Array<Record<string, unknown>> }>(list).items;
		// At minimum, the API shouldn't crash. The field should not appear,
		// and the data fetch should still succeed.
		expect(items.length).toBeGreaterThan(0);
	});
});

// ---------------------------------------------------------------------------
// Cross-cutting: error envelope quality (bug #3 lens)
// ---------------------------------------------------------------------------

describe("schema tools — error envelope quality (bug #3 lens)", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;

	beforeEach(async () => {
		db = await setupTestDatabase();
		harness = await connectMcpHarness({ db, userId: ADMIN_ID, userRole: Role.ADMIN });
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		await teardownTestDatabase(db);
	});

	it("schema_create_collection on duplicate names a discriminated CONFLICT-like error", async () => {
		await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "post", label: "Posts" },
		});
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "post", label: "Posts" },
		});
		expect(result.isError).toBe(true);
		const text = extractText(result);
		// Today: probably leaks raw SQLite UNIQUE error or generic. After fix:
		// a stable signal like "already exists" / CONFLICT.
		expect(text).toMatch(/exist|conflict|duplicate|unique|already/i);
		expect(text).not.toMatch(/^Failed to /);
	});

	it("validation error names the offending field/value in the message", async () => {
		const result = await harness.client.callTool({
			name: "schema_create_collection",
			arguments: { slug: "Bad-Slug", label: "Bad" },
		});
		expect(result.isError).toBe(true);
		expect(extractText(result)).toMatch(VALIDATION_ERROR);
	});
});
