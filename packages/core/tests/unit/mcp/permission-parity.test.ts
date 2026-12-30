import { hasPermission, Permissions, Role, scopesForRole } from "@emdash-cms/auth";
import type { Permission } from "@emdash-cms/auth";
import type { APIRoute } from "astro";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as byline from "../../../src/astro/routes/api/admin/bylines/[id]/index.js";
import * as bylines from "../../../src/astro/routes/api/admin/bylines/index.js";
import * as mediaUsageRepair from "../../../src/astro/routes/api/admin/media-usage/repair.js";
import * as transferCapabilities from "../../../src/astro/routes/api/admin/transfer/capabilities.js";
import * as exportStatus from "../../../src/astro/routes/api/admin/transfer/exports/[id]/index.js";
import * as transferExports from "../../../src/astro/routes/api/admin/transfer/exports/index.js";
import * as importAdvance from "../../../src/astro/routes/api/admin/transfer/imports/[id]/advance.js";
import * as importAnalyze from "../../../src/astro/routes/api/admin/transfer/imports/[id]/analyze.js";
import * as importExecute from "../../../src/astro/routes/api/admin/transfer/imports/[id]/execute.js";
import * as importStatus from "../../../src/astro/routes/api/admin/transfer/imports/[id]/index.js";
import * as importReceipt from "../../../src/astro/routes/api/admin/transfer/imports/[id]/receipt.js";
import * as contentEntry from "../../../src/astro/routes/api/content/[collection]/[id].js";
import * as compare from "../../../src/astro/routes/api/content/[collection]/[id]/compare.js";
import * as discardDraft from "../../../src/astro/routes/api/content/[collection]/[id]/discard-draft.js";
import * as duplicate from "../../../src/astro/routes/api/content/[collection]/[id]/duplicate.js";
import * as permanent from "../../../src/astro/routes/api/content/[collection]/[id]/permanent.js";
import * as publish from "../../../src/astro/routes/api/content/[collection]/[id]/publish.js";
import * as restore from "../../../src/astro/routes/api/content/[collection]/[id]/restore.js";
import * as revisions from "../../../src/astro/routes/api/content/[collection]/[id]/revisions.js";
import * as schedule from "../../../src/astro/routes/api/content/[collection]/[id]/schedule.js";
import * as unpublish from "../../../src/astro/routes/api/content/[collection]/[id]/unpublish.js";
import * as contentList from "../../../src/astro/routes/api/content/[collection]/index.js";
import * as trash from "../../../src/astro/routes/api/content/[collection]/trash.js";
import * as mediaList from "../../../src/astro/routes/api/media.js";
import * as mediaItem from "../../../src/astro/routes/api/media/[id].js";
import * as mediaConfirm from "../../../src/astro/routes/api/media/[id]/confirm.js";
import * as menu from "../../../src/astro/routes/api/menus/[name].js";
import * as menuItems from "../../../src/astro/routes/api/menus/[name]/items.js";
import * as menus from "../../../src/astro/routes/api/menus/index.js";
import * as revisionRestore from "../../../src/astro/routes/api/revisions/[revisionId]/restore.js";
import * as blockType from "../../../src/astro/routes/api/schema/block-types/[slug]/index.js";
import * as blockTypeActivate from "../../../src/astro/routes/api/schema/block-types/[slug]/versions/[version]/activate.js";
import * as blockTypes from "../../../src/astro/routes/api/schema/block-types/index.js";
import * as field from "../../../src/astro/routes/api/schema/collections/[slug]/fields/[fieldSlug].js";
import * as fields from "../../../src/astro/routes/api/schema/collections/[slug]/fields/index.js";
import * as fieldReorder from "../../../src/astro/routes/api/schema/collections/[slug]/fields/reorder.js";
import * as collection from "../../../src/astro/routes/api/schema/collections/[slug]/index.js";
import * as collections from "../../../src/astro/routes/api/schema/collections/index.js";
import * as settings from "../../../src/astro/routes/api/settings.js";
import * as taxonomy from "../../../src/astro/routes/api/taxonomies/[name].js";
import * as term from "../../../src/astro/routes/api/taxonomies/[name]/terms/[slug].js";
import * as terms from "../../../src/astro/routes/api/taxonomies/[name]/terms/index.js";
import * as taxonomies from "../../../src/astro/routes/api/taxonomies/index.js";
import type { EmDashHandlers } from "../../../src/astro/types.js";
import type { Database } from "../../../src/database/types.js";
import { connectMcpHarness, type McpHarness } from "../../utils/mcp-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

type Method = "GET" | "POST" | "PUT" | "DELETE";

interface Operation {
	tool: string;
	args: Record<string, unknown>;
	/** The caller needs one of these. */
	permissions: readonly Permission[];
	rest: {
		module: Partial<Record<Method, APIRoute>>;
		method: Method;
		path: string;
		params?: Record<string, string>;
		body?: unknown;
	};
}

const ID = "01PARITY0000000000000000AA";
const REV = "c3R1Yi1yZXY=";
const DIGEST = `sha256:${"0".repeat(64)}`;
const FINGERPRINT = "fingerprint";

const OPERATIONS: Operation[] = [
	{
		tool: "content_create",
		args: { collection: "post", data: { title: "Hi" } },
		permissions: ["content:create"],
		rest: {
			module: contentList,
			method: "POST",
			path: "/content/post",
			params: { collection: "post" },
			body: { data: { title: "Hi" } },
		},
	},
	{
		tool: "content_update",
		args: { collection: "post", id: ID, _rev: REV, data: { title: "Hi" } },
		permissions: ["content:edit_own", "content:edit_own_drafts"],
		rest: {
			module: contentEntry,
			method: "PUT",
			path: `/content/post/${ID}`,
			params: { collection: "post", id: ID },
			body: { data: { title: "Hi" }, _rev: REV },
		},
	},
	{
		tool: "content_delete",
		args: { collection: "post", id: ID },
		permissions: ["content:delete_own"],
		rest: {
			module: contentEntry,
			method: "DELETE",
			path: `/content/post/${ID}`,
			params: { collection: "post", id: ID },
		},
	},
	{
		tool: "content_restore",
		args: { collection: "post", id: ID },
		permissions: ["content:edit_own"],
		rest: {
			module: restore,
			method: "POST",
			path: `/content/post/${ID}/restore`,
			params: { collection: "post", id: ID },
		},
	},
	{
		tool: "content_permanent_delete",
		args: { collection: "post", id: ID },
		permissions: ["content:delete_permanent"],
		rest: {
			module: permanent,
			method: "DELETE",
			path: `/content/post/${ID}/permanent`,
			params: { collection: "post", id: ID },
		},
	},
	{
		tool: "content_publish",
		args: { collection: "post", id: ID, _rev: REV },
		permissions: ["content:publish_own"],
		rest: {
			module: publish,
			method: "POST",
			path: `/content/post/${ID}/publish`,
			params: { collection: "post", id: ID },
			body: { _rev: REV },
		},
	},
	{
		tool: "content_unpublish",
		args: { collection: "post", id: ID, _rev: REV },
		permissions: ["content:publish_own"],
		rest: {
			module: unpublish,
			method: "POST",
			path: `/content/post/${ID}/unpublish`,
			params: { collection: "post", id: ID },
			body: { _rev: REV },
		},
	},
	{
		tool: "content_schedule",
		args: { collection: "post", id: ID, _rev: REV, scheduledAt: "2099-01-01T00:00:00.000Z" },
		permissions: ["content:publish_own"],
		rest: {
			module: schedule,
			method: "POST",
			path: `/content/post/${ID}/schedule`,
			params: { collection: "post", id: ID },
			body: { _rev: REV, scheduledAt: "2099-01-01T00:00:00.000Z" },
		},
	},
	{
		tool: "content_unschedule",
		args: { collection: "post", id: ID },
		permissions: ["content:publish_own"],
		rest: {
			module: schedule,
			method: "DELETE",
			path: `/content/post/${ID}/schedule`,
			params: { collection: "post", id: ID },
		},
	},
	{
		tool: "content_discard_draft",
		args: { collection: "post", id: ID, _rev: REV },
		permissions: ["content:edit_own"],
		rest: {
			module: discardDraft,
			method: "POST",
			path: `/content/post/${ID}/discard-draft`,
			params: { collection: "post", id: ID },
			body: { _rev: REV },
		},
	},
	{
		tool: "content_duplicate",
		args: { collection: "post", id: ID },
		permissions: ["content:create"],
		rest: {
			module: duplicate,
			method: "POST",
			path: `/content/post/${ID}/duplicate`,
			params: { collection: "post", id: ID },
		},
	},
	{
		tool: "content_compare",
		args: { collection: "post", id: ID },
		permissions: ["content:read_drafts"],
		rest: {
			module: compare,
			method: "GET",
			path: `/content/post/${ID}/compare`,
			params: { collection: "post", id: ID },
		},
	},
	{
		tool: "content_list_trashed",
		args: { collection: "post" },
		permissions: ["content:read_drafts"],
		rest: {
			module: trash,
			method: "GET",
			path: "/content/post/trash",
			params: { collection: "post" },
		},
	},
	{
		tool: "revision_list",
		args: { collection: "post", id: ID },
		permissions: ["content:read_drafts"],
		rest: {
			module: revisions,
			method: "GET",
			path: `/content/post/${ID}/revisions`,
			params: { collection: "post", id: ID },
		},
	},
	{
		tool: "revision_restore",
		args: { revisionId: ID },
		permissions: ["content:edit_own"],
		rest: {
			module: revisionRestore,
			method: "POST",
			path: `/revisions/${ID}/restore`,
			params: { revisionId: ID },
		},
	},
	{
		tool: "byline_create",
		args: { slug: "ada", displayName: "Ada" },
		permissions: ["bylines:manage"],
		rest: {
			module: bylines,
			method: "POST",
			path: "/admin/bylines",
			body: { slug: "ada", displayName: "Ada" },
		},
	},
	{
		tool: "byline_update",
		args: { id: ID, displayName: "Ada" },
		permissions: ["bylines:manage"],
		rest: {
			module: byline,
			method: "PUT",
			path: `/admin/bylines/${ID}`,
			params: { id: ID },
			body: { displayName: "Ada" },
		},
	},
	{
		tool: "byline_delete",
		args: { id: ID },
		permissions: ["bylines:manage"],
		rest: { module: byline, method: "DELETE", path: `/admin/bylines/${ID}`, params: { id: ID } },
	},
	{
		tool: "schema_list_collections",
		args: {},
		permissions: ["schema:read"],
		rest: { module: collections, method: "GET", path: "/schema/collections" },
	},
	{
		tool: "schema_get_collection",
		args: { slug: "post" },
		permissions: ["schema:read"],
		rest: {
			module: collection,
			method: "GET",
			path: "/schema/collections/post",
			params: { slug: "post" },
		},
	},
	{
		tool: "schema_list_block_types",
		args: {},
		permissions: ["schema:read"],
		rest: { module: blockTypes, method: "GET", path: "/schema/block-types" },
	},
	{
		tool: "schema_get_block_type",
		args: { slug: "callout" },
		permissions: ["schema:read"],
		rest: {
			module: blockType,
			method: "GET",
			path: "/schema/block-types/callout",
			params: { slug: "callout" },
		},
	},
	{
		tool: "schema_create_block_type",
		args: {
			slug: "callout",
			label: "Callout",
			fields: [{ slug: "text", label: "Text", type: "string" }],
		},
		permissions: ["schema:manage"],
		rest: {
			module: blockTypes,
			method: "POST",
			path: "/schema/block-types",
			body: {
				slug: "callout",
				label: "Callout",
				fields: [{ slug: "text", label: "Text", type: "string" }],
			},
		},
	},
	{
		tool: "schema_update_block_type",
		args: { slug: "callout", expectedFingerprint: FINGERPRINT, label: "Callout" },
		permissions: ["schema:manage"],
		rest: {
			module: blockType,
			method: "PUT",
			path: "/schema/block-types/callout",
			params: { slug: "callout" },
			body: { expectedFingerprint: FINGERPRINT, label: "Callout" },
		},
	},
	{
		tool: "schema_activate_block_type_version",
		args: { slug: "callout", version: 1, expectedFingerprint: FINGERPRINT },
		permissions: ["schema:manage"],
		rest: {
			module: blockTypeActivate,
			method: "POST",
			path: "/schema/block-types/callout/versions/1/activate",
			params: { slug: "callout", version: "1" },
			body: { expectedFingerprint: FINGERPRINT },
		},
	},
	{
		tool: "schema_create_collection",
		args: { slug: "books", label: "Books" },
		permissions: ["schema:manage"],
		rest: {
			module: collections,
			method: "POST",
			path: "/schema/collections",
			body: { slug: "books", label: "Books" },
		},
	},
	{
		tool: "schema_update_collection",
		args: { slug: "books", label: "Books" },
		permissions: ["schema:manage"],
		rest: {
			module: collection,
			method: "PUT",
			path: "/schema/collections/books",
			params: { slug: "books" },
			body: { label: "Books" },
		},
	},
	{
		tool: "schema_delete_collection",
		args: { slug: "books" },
		permissions: ["schema:manage"],
		rest: {
			module: collection,
			method: "DELETE",
			path: "/schema/collections/books",
			params: { slug: "books" },
		},
	},
	{
		tool: "schema_create_field",
		args: { collection: "books", slug: "subtitle", label: "Subtitle", type: "string" },
		permissions: ["schema:manage"],
		rest: {
			module: fields,
			method: "POST",
			path: "/schema/collections/books/fields",
			params: { slug: "books" },
			body: { slug: "subtitle", label: "Subtitle", type: "string" },
		},
	},
	{
		tool: "schema_update_field",
		args: { collection: "books", fieldSlug: "subtitle", label: "Subtitle" },
		permissions: ["schema:manage"],
		rest: {
			module: field,
			method: "PUT",
			path: "/schema/collections/books/fields/subtitle",
			params: { slug: "books", fieldSlug: "subtitle" },
			body: { label: "Subtitle" },
		},
	},
	{
		tool: "schema_delete_field",
		args: { collection: "books", fieldSlug: "subtitle" },
		permissions: ["schema:manage"],
		rest: {
			module: field,
			method: "DELETE",
			path: "/schema/collections/books/fields/subtitle",
			params: { slug: "books", fieldSlug: "subtitle" },
		},
	},
	{
		tool: "schema_reorder_fields",
		args: { collection: "books", fieldSlugs: ["subtitle"] },
		permissions: ["schema:manage"],
		rest: {
			module: fieldReorder,
			method: "POST",
			path: "/schema/collections/books/fields/reorder",
			params: { slug: "books" },
			body: { fieldSlugs: ["subtitle"] },
		},
	},
	{
		tool: "media_create",
		args: { storageKey: "uploads/photo.png" },
		permissions: ["media:upload"],
		rest: {
			module: mediaConfirm,
			method: "POST",
			path: `/media/${ID}/confirm`,
			params: { id: ID },
			body: {},
		},
	},
	{
		tool: "media_upload",
		args: { filename: "photo.png", base64: "AA==", contentType: "image/png" },
		permissions: ["media:upload"],
		rest: { module: mediaList, method: "POST", path: "/media" },
	},
	{
		tool: "media_update",
		args: { id: ID, alt: "A photo" },
		permissions: ["media:edit_own"],
		rest: {
			module: mediaItem,
			method: "PUT",
			path: `/media/${ID}`,
			params: { id: ID },
			body: { alt: "A photo" },
		},
	},
	{
		tool: "media_delete",
		args: { id: ID },
		permissions: ["media:delete_own"],
		rest: { module: mediaItem, method: "DELETE", path: `/media/${ID}`, params: { id: ID } },
	},
	{
		tool: "media_usage_repair",
		args: { scope: "all" },
		permissions: ["schema:manage"],
		rest: {
			module: mediaUsageRepair,
			method: "POST",
			path: "/admin/media-usage/repair",
			body: { scope: "all" },
		},
	},
	{
		tool: "taxonomy_create",
		args: { name: "genre", label: "Genres" },
		permissions: ["taxonomies:manage"],
		rest: {
			module: taxonomies,
			method: "POST",
			path: "/taxonomies",
			body: { name: "genre", label: "Genres" },
		},
	},
	{
		tool: "taxonomy_update",
		args: { name: "genre", label: "Genres" },
		permissions: ["taxonomies:manage"],
		rest: {
			module: taxonomy,
			method: "PUT",
			path: "/taxonomies/genre",
			params: { name: "genre" },
			body: { label: "Genres" },
		},
	},
	{
		tool: "taxonomy_delete",
		args: { name: "genre" },
		permissions: ["taxonomies:manage"],
		rest: {
			module: taxonomy,
			method: "DELETE",
			path: "/taxonomies/genre",
			params: { name: "genre" },
		},
	},
	{
		tool: "taxonomy_create_term",
		args: { taxonomy: "genre", label: "Poetry" },
		permissions: ["taxonomies:manage"],
		rest: {
			module: terms,
			method: "POST",
			path: "/taxonomies/genre/terms",
			params: { name: "genre" },
			body: { slug: "poetry", label: "Poetry" },
		},
	},
	{
		tool: "taxonomy_update_term",
		args: { taxonomy: "genre", termSlug: "poetry", label: "Poetry" },
		permissions: ["taxonomies:manage"],
		rest: {
			module: term,
			method: "PUT",
			path: "/taxonomies/genre/terms/poetry",
			params: { name: "genre", slug: "poetry" },
			body: { label: "Poetry" },
		},
	},
	{
		tool: "taxonomy_delete_term",
		args: { taxonomy: "genre", termSlug: "poetry" },
		permissions: ["taxonomies:manage"],
		rest: {
			module: term,
			method: "DELETE",
			path: "/taxonomies/genre/terms/poetry",
			params: { name: "genre", slug: "poetry" },
		},
	},
	{
		tool: "menu_create",
		args: { name: "main", label: "Main" },
		permissions: ["menus:manage"],
		rest: { module: menus, method: "POST", path: "/menus", body: { name: "main", label: "Main" } },
	},
	{
		tool: "menu_update",
		args: { name: "main", label: "Main" },
		permissions: ["menus:manage"],
		rest: {
			module: menu,
			method: "PUT",
			path: "/menus/main",
			params: { name: "main" },
			body: { label: "Main" },
		},
	},
	{
		tool: "menu_delete",
		args: { name: "main" },
		permissions: ["menus:manage"],
		rest: { module: menu, method: "DELETE", path: "/menus/main", params: { name: "main" } },
	},
	{
		tool: "menu_set_items",
		args: { name: "main", items: [{ label: "Home", type: "custom", customUrl: "/" }] },
		permissions: ["menus:manage"],
		rest: {
			module: menuItems,
			method: "POST",
			path: "/menus/main/items",
			params: { name: "main" },
			body: { label: "Home", type: "custom", customUrl: "/" },
		},
	},
	{
		tool: "settings_get",
		args: {},
		permissions: ["settings:read"],
		rest: { module: settings, method: "GET", path: "/settings" },
	},
	{
		tool: "settings_update",
		args: { title: "Site" },
		permissions: ["settings:manage"],
		rest: { module: settings, method: "POST", path: "/settings", body: { title: "Site" } },
	},
	{
		tool: "site_transfer_capabilities",
		args: {},
		permissions: ["transfer:export", "transfer:import"],
		rest: { module: transferCapabilities, method: "GET", path: "/admin/transfer/capabilities" },
	},
	{
		tool: "site_export_start",
		args: {},
		permissions: ["transfer:export"],
		rest: { module: transferExports, method: "POST", path: "/admin/transfer/exports", body: {} },
	},
	{
		tool: "site_export_status",
		args: { operationId: ID },
		permissions: ["transfer:export"],
		rest: {
			module: exportStatus,
			method: "GET",
			path: `/admin/transfer/exports/${ID}`,
			params: { id: ID },
		},
	},
	{
		tool: "site_import_analyze",
		args: { operationId: ID },
		permissions: ["transfer:import"],
		rest: {
			module: importAnalyze,
			method: "POST",
			path: `/admin/transfer/imports/${ID}/analyze`,
			params: { id: ID },
			body: {},
		},
	},
	{
		tool: "site_import_start",
		args: { operationId: ID, packageDigest: DIGEST, planDigest: DIGEST },
		permissions: ["transfer:import"],
		rest: {
			module: importExecute,
			method: "POST",
			path: `/admin/transfer/imports/${ID}/execute`,
			params: { id: ID },
			body: { packageDigest: DIGEST, planDigest: DIGEST },
		},
	},
	{
		tool: "site_import_status",
		args: { operationId: ID },
		permissions: ["transfer:import"],
		rest: {
			module: importStatus,
			method: "GET",
			path: `/admin/transfer/imports/${ID}`,
			params: { id: ID },
		},
	},
	{
		tool: "site_import_resume",
		args: { operationId: ID },
		permissions: ["transfer:import"],
		rest: {
			module: importAdvance,
			method: "POST",
			path: `/admin/transfer/imports/${ID}/advance`,
			params: { id: ID },
		},
	},
	{
		tool: "site_import_receipt",
		args: { operationId: ID },
		permissions: ["transfer:import"],
		rest: {
			module: importReceipt,
			method: "GET",
			path: `/admin/transfer/imports/${ID}/receipt`,
			params: { id: ID },
		},
	},
];

const ROLES = Object.entries(Role);
const CALLER_ID = "caller";
/** Every scope a token can hold, so only the user's permissions can refuse a call. */
const ALL_SCOPES = scopesForRole(Role.ADMIN);

let db: Kysely<Database>;
const harnesses = new Map<number, McpHarness>();

beforeAll(async () => {
	db = await setupTestDatabase();
	for (const [, role] of ROLES) {
		harnesses.set(
			role,
			await connectMcpHarness({ db, userId: CALLER_ID, userRole: role, tokenScopes: ALL_SCOPES }),
		);
	}
});

afterAll(async () => {
	for (const harness of harnesses.values()) await harness.cleanup();
	await teardownTestDatabase(db);
});

async function mcpErrorCode(operation: Operation, role: number): Promise<string | undefined> {
	const result = await harnesses.get(role)!.client.callTool({
		name: operation.tool,
		arguments: operation.args,
	});
	const meta = result._meta as { code?: string } | undefined;
	return result.isError ? (meta?.code ?? "UNKNOWN") : undefined;
}

async function restErrorCode(operation: Operation, role: number): Promise<string | undefined> {
	const { module, method, path, params = {}, body } = operation.rest;
	const handler = module[method]!;
	const url = new URL(`http://localhost/_emdash/api${path}`);
	const request = new Request(url, {
		method,
		headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const emdash: EmDashHandlers = harnesses.get(role)!.handlers;
	const response = await handler({
		params,
		request,
		url,
		locals: { emdash, user: { id: CALLER_ID, role }, tokenScopes: ALL_SCOPES },
		cache: { enabled: false, invalidate: async () => {} },
	} as unknown as Parameters<APIRoute>[0]);
	if (response.ok) return undefined;
	const json = (await response.json().catch(() => ({}))) as { error?: { code?: string } };
	return json.error?.code ?? String(response.status);
}

describe.each(OPERATIONS)("$tool and its REST route", (operation) => {
	it.each(ROLES)("admit or refuse %s alike", async (_name, role) => {
		const allowed = operation.permissions.some((permission) => hasPermission({ role }, permission));

		const mcp = await mcpErrorCode(operation, role);
		const rest = await restErrorCode(operation, role);

		if (allowed) {
			expect(mcp).not.toBe("INSUFFICIENT_PERMISSIONS");
			expect(rest).not.toBe("FORBIDDEN");
		} else {
			expect(mcp).toBe("INSUFFICIENT_PERMISSIONS");
			expect(rest).toBe("FORBIDDEN");
		}
	});

	it("both check the permission the table names", async () => {
		const levels: Record<string, number> = Permissions;
		const saved = operation.permissions.map((permission) => levels[permission]!);
		for (const permission of operation.permissions) levels[permission] = Number.POSITIVE_INFINITY;
		try {
			expect(await mcpErrorCode(operation, Role.ADMIN)).toBe("INSUFFICIENT_PERMISSIONS");
			expect(await restErrorCode(operation, Role.ADMIN)).toBe("FORBIDDEN");
		} finally {
			operation.permissions.forEach((permission, i) => {
				levels[permission] = saved[i]!;
			});
		}
	});
});
