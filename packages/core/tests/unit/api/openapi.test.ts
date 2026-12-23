import { describe, expect, it } from "vitest";

import { generateOpenApiDocument } from "../../../src/api/openapi/document.js";
import { mediaUsageRepairResponseSchema } from "../../../src/api/schemas/media-usage.js";

describe("OpenAPI document generation", () => {
	it("generates a valid OpenAPI 3.1 document", () => {
		const doc = generateOpenApiDocument();

		expect(doc.openapi).toBe("3.1.0");
		expect(doc.info.title).toBe("EmDash CMS API");
		expect(doc.info.version).toBe("0.1.0");
	});

	it("includes content paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/content/{collection}");
		expect(paths).toContain("/_emdash/api/content/{collection}/{id}");
		expect(paths).toContain("/_emdash/api/content/{collection}/{id}/publish");
		expect(paths).toContain("/_emdash/api/content/{collection}/{id}/schedule");
		expect(paths).toContain("/_emdash/api/content/{collection}/{id}/duplicate");
		expect(paths).toContain("/_emdash/api/content/{collection}/{id}/compare");
		expect(paths).toContain("/_emdash/api/content/{collection}/{id}/translations");
		expect(paths).toContain("/_emdash/api/content/{collection}/{id}/terms/{taxonomy}");
		expect(paths).toContain("/_emdash/api/content/{collection}/trash");
	});

	it("includes media paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/media");
		expect(paths).toContain("/_emdash/api/media/folders");
		expect(paths).toContain("/_emdash/api/media/folders/{id}");
		expect(paths).toContain("/_emdash/api/media/{id}");
		expect(paths).toContain("/_emdash/api/media/{id}/usage");
		expect(paths).toContain("/_emdash/api/media/upload-url");
		expect(paths).toContain("/_emdash/api/media/{id}/confirm");
		expect(paths).toContain("/_emdash/api/media/{id}/upload");
		expect(paths).toContain("/_emdash/api/admin/media-usage/repair");
		expect(doc.paths?.["/_emdash/api/media/{id}/confirm"]?.post?.responses).toHaveProperty("409");
	});

	it("documents media folder filters, CRUD operations, and errors", () => {
		const doc = generateOpenApiDocument();
		const mediaList = doc.paths?.["/_emdash/api/media"]?.get as {
			parameters?: Array<{ name?: string; in?: string }>;
		};
		const mediaUpdate = doc.paths?.["/_emdash/api/media/{id}"]?.put;
		const folders = doc.paths?.["/_emdash/api/media/folders"];
		const folder = doc.paths?.["/_emdash/api/media/folders/{id}"];

		expect(mediaList.parameters).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: "folderId", in: "query" })]),
		);
		expect(mediaUpdate?.requestBody).toBeDefined();
		expect(JSON.stringify(doc.components?.schemas?.MediaUpdateBody)).toContain("folderId");
		expect(folders?.get?.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"400": expect.any(Object),
				"401": expect.any(Object),
				"403": expect.any(Object),
				"500": expect.any(Object),
			}),
		);
		expect(folders?.get?.parameters).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: "q", in: "query" })]),
		);
		expect(folder?.get?.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"400": expect.any(Object),
				"404": expect.any(Object),
			}),
		);
		expect(folders?.post?.responses).toEqual(
			expect.objectContaining({
				"201": expect.any(Object),
				"400": expect.any(Object),
				"409": expect.any(Object),
			}),
		);
		expect(folder?.put?.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"400": expect.any(Object),
				"404": expect.any(Object),
				"409": expect.any(Object),
			}),
		);
		expect(folder?.delete?.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"400": expect.any(Object),
				"404": expect.any(Object),
			}),
		);
		expect(JSON.stringify(folders?.get?.responses?.["200"])).toContain("MediaFolderListResponse");
	});

	it("documents media usage summary opt-in parameters and read responses", () => {
		const doc = generateOpenApiDocument();
		const list = doc.paths?.["/_emdash/api/media"]?.get as {
			parameters?: Array<{ name?: string; in?: string }>;
			responses?: Record<string, unknown>;
		};
		const get = doc.paths?.["/_emdash/api/media/{id}"]?.get as {
			parameters?: Array<{ name?: string; in?: string }>;
			responses?: Record<string, unknown>;
		};

		expect(list.parameters).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: "includeUsage", in: "query" })]),
		);
		expect(get.parameters).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: "includeUsage", in: "query" })]),
		);
		expect(JSON.stringify(list.responses?.["200"])).toContain("MediaListReadResponse");
		expect(JSON.stringify(get.responses?.["200"])).toContain("MediaReadResponse");
	});

	it("documents the media usage details operation", () => {
		const doc = generateOpenApiDocument();
		const get = doc.paths?.["/_emdash/api/media/{id}/usage"]?.get as {
			operationId?: string;
			tags?: string[];
			parameters?: Array<{ name?: string; in?: string }>;
			responses?: Record<string, unknown>;
		};

		expect(get.operationId).toBe("getMediaUsage");
		expect(get.tags).toEqual(["Media"]);
		expect(get.parameters).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "id", in: "path" }),
				expect.objectContaining({ name: "limit", in: "query" }),
				expect.objectContaining({ name: "cursor", in: "query" }),
			]),
		);
		expect(get.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"400": expect.any(Object),
				"401": expect.any(Object),
				"403": expect.any(Object),
				"404": expect.any(Object),
				"500": expect.any(Object),
			}),
		);
		expect(JSON.stringify(get.responses?.["200"])).toContain("MediaUsageDetailsResponse");
	});

	it("documents the media usage repair operation", () => {
		const doc = generateOpenApiDocument();
		const path = doc.paths?.["/_emdash/api/admin/media-usage/repair"];
		const post = path?.post as {
			operationId?: string;
			tags?: string[];
			description?: string;
			requestBody?: unknown;
			responses?: Record<string, unknown>;
		};

		expect(post).toBeDefined();
		expect(post.operationId).toBe("repairMediaUsage");
		expect(post.tags).toEqual(["Media"]);
		expect(post.description).toContain("failed");
		expect(post.description).toContain("stale");
		expect(post.requestBody).toBeDefined();
		expect(post.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"400": expect.any(Object),
				"401": expect.any(Object),
				"403": expect.any(Object),
				"413": expect.any(Object),
				"500": expect.any(Object),
			}),
		);
	});

	it("documents the media usage activation status operation", () => {
		const doc = generateOpenApiDocument();
		const path = doc.paths?.["/_emdash/api/admin/media-usage/activation"];
		const get = path?.get as {
			operationId?: string;
			responses?: Record<string, unknown>;
		};
		const post = path?.post as {
			operationId?: string;
			description?: string;
			requestBody?: unknown;
			responses?: Record<string, unknown>;
		};

		expect(get.operationId).toBe("getMediaUsageActivation");
		expect(get.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"401": expect.any(Object),
				"403": expect.any(Object),
				"409": expect.any(Object),
				"500": expect.any(Object),
			}),
		);
		expect(JSON.stringify(get.responses?.["200"])).toContain("MediaUsageActivationStatus");
		expect(post.operationId).toBe("advanceMediaUsageActivation");
		expect(post.description).toContain("progress endpoint");
		expect(post.description).not.toContain("automatic maintenance");
		expect(post.requestBody).toBeDefined();
		expect(post.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"400": expect.any(Object),
				"401": expect.any(Object),
				"403": expect.any(Object),
				"409": expect.any(Object),
				"500": expect.any(Object),
			}),
		);
	});

	it("documents aggregate media usage indexing progress", () => {
		const doc = generateOpenApiDocument();
		const path = doc.paths?.["/_emdash/api/admin/media-usage/progress"];
		const get = path?.get as
			| { operationId?: string; responses?: Record<string, unknown> }
			| undefined;
		const post = path?.post as
			| { operationId?: string; requestBody?: unknown; responses?: Record<string, unknown> }
			| undefined;

		expect(get?.operationId).toBe("getMediaUsageProgress");
		expect(get?.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"401": expect.any(Object),
				"403": expect.any(Object),
				"409": expect.any(Object),
				"500": expect.any(Object),
			}),
		);
		expect(JSON.stringify(get?.responses?.["200"])).toContain("MediaUsageProgress");
		expect(post?.operationId).toBe("advanceMediaUsageProgress");
		expect(post?.requestBody).toBeUndefined();
		expect(post?.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"401": expect.any(Object),
				"403": expect.any(Object),
				"409": expect.any(Object),
				"500": expect.any(Object),
			}),
		);
		expect(JSON.stringify(post?.responses?.["200"])).toContain("MediaUsageProgressAdvanceResponse");
	});

	it("includes schema paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/schema/collections");
		expect(paths).toContain("/_emdash/api/schema/collections/{slug}");
		expect(paths).toContain("/_emdash/api/schema/collections/{slug}/fields");
		expect(paths).toContain("/_emdash/api/schema/collections/{slug}/fields/{fieldSlug}");
		expect(paths).toContain("/_emdash/api/schema/block-types");
		expect(paths).toContain("/_emdash/api/schema/block-types/{slug}");
		expect(paths).toContain("/_emdash/api/schema/block-types/{slug}/versions/{version}/activate");
		expect(paths).toContain("/_emdash/api/schema/orphans");
	});

	it("includes comments paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/comments/{collection}/{contentId}");
		expect(paths).toContain("/_emdash/api/admin/comments");
		expect(paths).toContain("/_emdash/api/admin/comments/counts");
		expect(paths).toContain("/_emdash/api/admin/comments/bulk");
		expect(paths).toContain("/_emdash/api/admin/comments/{id}");
	});

	it("includes taxonomy paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/taxonomies");
		expect(paths).toContain("/_emdash/api/taxonomies/{name}/terms");
		expect(paths).toContain("/_emdash/api/taxonomies/{name}/terms/{slug}");
	});

	it("includes menu paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/menus");
		expect(paths).toContain("/_emdash/api/menus/{name}");
		expect(paths).toContain("/_emdash/api/menus/{name}/items");
		expect(paths).toContain("/_emdash/api/menus/{name}/reorder");
	});

	it("includes section paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/sections");
		expect(paths).toContain("/_emdash/api/sections/{slug}");
	});

	it("includes widget paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/widget-areas");
		expect(paths).toContain("/_emdash/api/widget-areas/{name}");
		expect(paths).toContain("/_emdash/api/widget-areas/{name}/widgets");
		expect(paths).toContain("/_emdash/api/widget-areas/{name}/widgets/{id}");
		expect(paths).toContain("/_emdash/api/widget-areas/{name}/reorder");
	});

	it("includes settings paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/settings");
	});

	it("includes search paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/search");
		expect(paths).toContain("/_emdash/api/search/suggest");
		expect(paths).toContain("/_emdash/api/search/rebuild");
		expect(paths).toContain("/_emdash/api/search/enable");
		expect(paths).toContain("/_emdash/api/search/stats");
	});

	it("includes redirect paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/redirects");
		expect(paths).toContain("/_emdash/api/redirects/{id}");
		expect(paths).toContain("/_emdash/api/redirects/404s");
		expect(paths).toContain("/_emdash/api/redirects/404s/summary");
	});

	it("includes user paths", () => {
		const doc = generateOpenApiDocument();
		const paths = Object.keys(doc.paths ?? {});

		expect(paths).toContain("/_emdash/api/admin/users");
		expect(paths).toContain("/_emdash/api/admin/users/{id}");
		expect(paths).toContain("/_emdash/api/admin/users/{id}/disable");
		expect(paths).toContain("/_emdash/api/admin/users/{id}/enable");
		expect(paths).toContain("/_emdash/api/admin/allowed-domains");
		expect(paths).toContain("/_emdash/api/admin/allowed-domains/{domain}");
	});

	it("documents content terms operations at the nested taxonomy path", () => {
		const doc = generateOpenApiDocument();
		const termsPath = doc.paths?.["/_emdash/api/content/{collection}/{id}/terms/{taxonomy}"];

		expect(termsPath).toBeDefined();
		expect(termsPath).toHaveProperty("get");
		expect(termsPath).toHaveProperty("post");
		expect(termsPath).not.toHaveProperty("put");

		const getOp = termsPath?.get as {
			operationId?: string;
			parameters?: Array<{ name?: string; in?: string }>;
			responses?: Record<string, unknown>;
		};
		expect(getOp.operationId).toBe("getContentTerms");
		expect(getOp.parameters).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: "taxonomy", in: "path" })]),
		);
		expect(getOp.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"400": expect.any(Object),
				"401": expect.any(Object),
				"403": expect.any(Object),
				"404": expect.any(Object),
				"500": expect.any(Object),
			}),
		);

		const postOp = termsPath?.post as {
			operationId?: string;
			requestBody?: unknown;
			responses?: Record<string, unknown>;
		};
		expect(postOp.operationId).toBe("setContentTerms");
		expect(postOp.requestBody).toBeDefined();
		expect(postOp.responses).toEqual(
			expect.objectContaining({
				"200": expect.any(Object),
				"400": expect.any(Object),
				"401": expect.any(Object),
				"403": expect.any(Object),
				"404": expect.any(Object),
				"500": expect.any(Object),
			}),
		);

		expect(doc.paths).not.toHaveProperty("/_emdash/api/content/{collection}/{id}/terms");
	});

	it("has correct HTTP methods on content collection endpoint", () => {
		const doc = generateOpenApiDocument();
		const collectionPath = doc.paths?.["/_emdash/api/content/{collection}"];

		expect(collectionPath).toBeDefined();
		expect(collectionPath).toHaveProperty("get");
		expect(collectionPath).toHaveProperty("post");
	});

	it("has correct HTTP methods on content item endpoint", () => {
		const doc = generateOpenApiDocument();
		const itemPath = doc.paths?.["/_emdash/api/content/{collection}/{id}"];

		expect(itemPath).toBeDefined();
		expect(itemPath).toHaveProperty("get");
		expect(itemPath).toHaveProperty("put");
		expect(itemPath).toHaveProperty("delete");
	});

	it("documents locale query parameter on content item update", () => {
		const doc = generateOpenApiDocument();
		const itemPath = doc.paths?.["/_emdash/api/content/{collection}/{id}"];
		const updateOp = itemPath?.put as {
			parameters?: Array<{ name?: string; in?: string }>;
		};

		expect(updateOp.parameters).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: "locale", in: "query" })]),
		);
	});

	it.each([
		["/_emdash/api/content/{collection}/{id}/compare", "get"],
		["/_emdash/api/content/{collection}/{id}/translations", "get"],
		["/_emdash/api/content/{collection}/{id}/duplicate", "post"],
		["/_emdash/api/content/{collection}/{id}/terms/{taxonomy}", "get"],
		["/_emdash/api/content/{collection}/{id}/terms/{taxonomy}", "post"],
	] as const)("documents the locale query parameter on %s %s", (path, method) => {
		const doc = generateOpenApiDocument();
		const op = doc.paths?.[path]?.[method] as {
			parameters?: Array<{ name?: string; in?: string }>;
		};

		expect(op.parameters).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: "locale", in: "query" })]),
		);
	});

	it("documents the entry ID in the content translations response", () => {
		const doc = generateOpenApiDocument();
		const schema = doc.components?.schemas?.ContentTranslationsResponse as {
			properties?: Record<string, unknown>;
			required?: string[];
		};

		expect(schema.required).toEqual(expect.arrayContaining(["entryId"]));
		expect(schema.properties?.entryId).toMatchObject({ type: "string" });
	});

	it("documents the 422 a rejected save returns on content create and update", () => {
		const doc = generateOpenApiDocument();
		const createResponses = doc.paths?.["/_emdash/api/content/{collection}"]?.post?.responses as
			| Record<string, { description?: string }>
			| undefined;
		const updateResponses = doc.paths?.["/_emdash/api/content/{collection}/{id}"]?.put
			?.responses as Record<string, { description?: string }> | undefined;

		expect(createResponses?.["422"]?.description).toBe("Unprocessable Entity");
		expect(updateResponses?.["422"]?.description).toBe("Unprocessable Entity");
	});

	it("generates unique operation IDs for all operations", () => {
		const doc = generateOpenApiDocument();
		const operationIds: string[] = [];

		for (const pathItem of Object.values(doc.paths ?? {})) {
			for (const method of ["get", "post", "put", "delete", "patch"] as const) {
				const op = (pathItem as Record<string, unknown>)?.[method] as
					| { operationId?: string }
					| undefined;
				if (op?.operationId) {
					operationIds.push(op.operationId);
				}
			}
		}

		// Content operations
		expect(operationIds).toContain("listContent");
		expect(operationIds).toContain("createContent");
		expect(operationIds).toContain("getContent");
		expect(operationIds).toContain("updateContent");
		expect(operationIds).toContain("deleteContent");
		expect(operationIds).toContain("publishContent");
		expect(operationIds).toContain("duplicateContent");
		expect(operationIds).toContain("getContentTerms");
		expect(operationIds).toContain("setContentTerms");

		// Media operations
		expect(operationIds).toContain("listMedia");
		expect(operationIds).toContain("getMedia");
		expect(operationIds).toContain("getMediaUsage");
		expect(operationIds).toContain("deleteMedia");
		expect(operationIds).toContain("getMediaUploadUrl");
		expect(operationIds).toContain("repairMediaUsage");
		expect(operationIds).toContain("listMediaUsageWork");
		expect(operationIds).toContain("retryMediaUsageWork");

		// Schema operations
		expect(operationIds).toContain("listCollections");
		expect(operationIds).toContain("createCollection");
		expect(operationIds).toContain("listFields");
		expect(operationIds).toContain("createField");

		// Comments operations
		expect(operationIds).toContain("listPublicComments");
		expect(operationIds).toContain("createComment");
		expect(operationIds).toContain("listAdminComments");
		expect(operationIds).toContain("bulkCommentAction");

		// Taxonomy operations
		expect(operationIds).toContain("listTaxonomies");
		expect(operationIds).toContain("listTerms");
		expect(operationIds).toContain("createTerm");

		// Menu operations
		expect(operationIds).toContain("listMenus");
		expect(operationIds).toContain("createMenu");
		expect(operationIds).toContain("createMenuItem");

		// Section operations
		expect(operationIds).toContain("listSections");
		expect(operationIds).toContain("createSection");

		// Widget operations
		expect(operationIds).toContain("listWidgetAreas");
		expect(operationIds).toContain("createWidget");

		// Settings operations
		expect(operationIds).toContain("getSettings");
		expect(operationIds).toContain("updateSettings");

		// Search operations
		expect(operationIds).toContain("search");
		expect(operationIds).toContain("rebuildSearchIndex");

		// Redirect operations
		expect(operationIds).toContain("listRedirects");
		expect(operationIds).toContain("createRedirect");
		expect(operationIds).toContain("listNotFoundEntries");

		// User operations
		expect(operationIds).toContain("listUsers");
		expect(operationIds).toContain("getUser");
		expect(operationIds).toContain("disableUser");

		// No duplicate operation IDs
		const uniqueIds = new Set(operationIds);
		expect(uniqueIds.size).toBe(operationIds.length);
	});

	it("includes reusable component schemas", () => {
		const doc = generateOpenApiDocument();
		const schemas = doc.components?.schemas ?? {};

		// Content schemas
		expect(schemas).toHaveProperty("ContentCreateBody");
		expect(schemas).toHaveProperty("ContentUpdateBody");
		expect(schemas).toHaveProperty("ContentItem");
		expect(schemas).toHaveProperty("ContentResponse");
		expect(schemas).toHaveProperty("ContentListResponse");
		expect(schemas).toHaveProperty("ContentTermsResponse");
		expect(schemas).toHaveProperty("ContentEntryTerm");

		// Media schemas
		expect(schemas).toHaveProperty("MediaItem");
		expect(schemas).toHaveProperty("MediaListResponse");
		expect(schemas).toHaveProperty("MediaReadResponse");
		expect(schemas).toHaveProperty("MediaListReadResponse");
		expect(schemas).toHaveProperty("MediaUsageCoverage");
		expect(schemas).toHaveProperty("MediaUsageSummary");
		expect(schemas).toHaveProperty("MediaUsageOccurrenceDetail");
		expect(schemas).toHaveProperty("MediaUsageSourceDetail");
		expect(schemas).toHaveProperty("MediaUsageEntryDetail");
		expect(schemas).toHaveProperty("MediaUsageDetailsResponse");
		expect(schemas).toHaveProperty("MediaUsageRepairBody");
		expect(schemas).toHaveProperty("MediaUsageRepairResponse");

		// Schema schemas
		expect(schemas).toHaveProperty("Collection");
		expect(schemas).toHaveProperty("CollectionListResponse");

		// Comment schemas
		expect(schemas).toHaveProperty("PublicComment");
		expect(schemas).toHaveProperty("Comment");
		expect(schemas).toHaveProperty("CommentBulkBody");

		// Taxonomy schemas
		expect(schemas).toHaveProperty("Term");
		expect(schemas).toHaveProperty("TermListResponse");

		// Menu schemas
		expect(schemas).toHaveProperty("MenuWithItems");

		// User schemas
		expect(schemas).toHaveProperty("User");
		expect(schemas).toHaveProperty("UserListResponse");
	});

	it("accepts stale media usage repair responses with null completion time", () => {
		expect(
			mediaUsageRepairResponseSchema.parse({
				status: "stale",
				indexedSourceCount: 0,
				failedSourceCount: 0,
				skippedSourceCount: 1,
				deletedSourceCount: 0,
				collections: [
					{
						collection: "posts",
						status: "stale",
						indexedSourceCount: 0,
						failedSourceCount: 0,
						skippedSourceCount: 1,
						deletedSourceCount: 0,
						lastErrorCode: "CONTENT_USAGE_REPAIR_CONFLICT",
						startedAt: "2026-07-07T00:00:00.000Z",
						completedAt: null,
					},
				],
			}),
		).toMatchObject({
			status: "stale",
			collections: [expect.objectContaining({ completedAt: null })],
		});
	});

	it("wraps success responses in { data } envelope", () => {
		const doc = generateOpenApiDocument();
		const listPath = doc.paths?.["/_emdash/api/content/{collection}"];
		const getResponse = (listPath as Record<string, unknown>)?.get as {
			responses: Record<string, { content: Record<string, { schema: Record<string, unknown> }> }>;
		};
		const schema = getResponse?.responses?.["200"]?.content?.["application/json"]?.schema;

		expect(schema).toBeDefined();
		// The envelope should have a "data" property
		expect(schema).toHaveProperty("properties");
		const props = (schema as Record<string, unknown>).properties as Record<string, unknown>;
		expect(props).toHaveProperty("data");
	});

	it("includes error response schemas", () => {
		const doc = generateOpenApiDocument();
		const listPath = doc.paths?.["/_emdash/api/content/{collection}"];
		const getOp = (listPath as Record<string, unknown>)?.get as {
			responses: Record<string, unknown>;
		};

		// Should have auth error responses
		expect(getOp?.responses).toHaveProperty("401");
		expect(getOp?.responses).toHaveProperty("403");
	});

	it("includes security schemes", () => {
		const doc = generateOpenApiDocument();
		const schemes = doc.components?.securitySchemes;

		expect(schemes).toHaveProperty("session");
		expect(schemes).toHaveProperty("bearer");
	});

	it("tags all 14 domains", () => {
		const doc = generateOpenApiDocument();
		const tagNames = (doc.tags ?? []).map((t: { name: string }) => t.name);

		expect(tagNames).toContain("Content");
		expect(tagNames).toContain("Media");
		expect(tagNames).toContain("Schema");
		expect(tagNames).toContain("Comments");
		expect(tagNames).toContain("Editorial comments");
		expect(tagNames).toContain("Taxonomies");
		expect(tagNames).toContain("Menus");
		expect(tagNames).toContain("Sections");
		expect(tagNames).toContain("Widgets");
		expect(tagNames).toContain("Settings");
		expect(tagNames).toContain("Search");
		expect(tagNames).toContain("Redirects");
		expect(tagNames).toContain("Users");
		expect(tagNames).toContain("Transfer");
		expect(tagNames).toHaveLength(14);
	});

	it("produces valid JSON output", () => {
		const doc = generateOpenApiDocument();
		const json = JSON.stringify(doc);

		// Should not throw
		const parsed = JSON.parse(json);
		expect(parsed.openapi).toBe("3.1.0");
	});
});
