/**
 * Every plugin operation runs through each transport with the same inputs:
 * the workerd HTTP bridge, the Cloudflare `PluginBridge` RPC entrypoint and,
 * for the operations it serves, `PluginRuntimeBridge`. Each case starts from
 * a copy of the same seeded database, so the replies and the rows each call
 * adds or removes must match exactly once values generated during the call
 * (new IDs, timestamps and digests of them) are masked. The workerd reply and
 * state for each case are also recorded in a snapshot.
 */

import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Kysely, SqliteDialect, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	WorkerEntrypoint: class {
		ctx: unknown;
		env: unknown;
		constructor(ctx: unknown, env: unknown) {
			this.ctx = ctx;
			this.env = env;
		}
	},
	// eslint-disable-next-line typescript/no-extraneous-class -- Cloudflare RPC base class stub
	RpcTarget: class {},
}));

import { assertSiteWriteAllowed, parsePluginOperationInput } from "emdash/internal/plugins/host";
import { PLUGIN_OPERATIONS, type PluginOperationName } from "emdash/internal/plugins/operations";

import { BylineRepository } from "../../../../core/src/database/repositories/byline.js";
import { CommentRepository } from "../../../../core/src/database/repositories/comment.js";
import { openNodeSqliteDatabase } from "../../../../core/src/db/node-sqlite-compat.js";
import { createTaxonomyAccessWithWrite } from "../../../../core/src/plugins/context.js";
import { resetTaxonomyDefsCacheForTests } from "../../../../core/src/taxonomies/index.js";
import { createSandboxTestRuntime } from "../../../../core/tests/utils/sandbox-runtime.js";
import { setupTestDatabaseWithCollections } from "../../../../core/tests/utils/test-db.js";
import { createBridgeHandler } from "../../../../workerd/src/sandbox/bridge-handler.js";
import { createD1Shim, kyselyExecutor } from "../../utils/d1-shim.js";
import { PRE_CHANGE_MESSAGES } from "./pre-change-messages.js";

/**
 * The Cloudflare bridges, loaded in a module graph of their own. Core caches
 * whether the database supports transactions once per module instance, and
 * the SQLite seed would otherwise answer that for D1, which has none.
 */
let cloudflare: typeof import("../../../src/sandbox/bridge.js") &
	typeof import("../../../src/sandbox/runtime-bridge.js");

const PLUGIN_ID = "conformance";
const RUNTIME_ID = "conformance-runtime";
const HTTP_KEY = "conformance-http";
const ALLOWED_HOST = "93.184.215.14";
const NOW = new Date("2030-01-01T00:00:00.000Z");
const CAPABILITIES = [
	...new Set(
		Object.values(PLUGIN_OPERATIONS).flatMap(({ capability }) =>
			capability === null ? [] : [capability],
		),
	),
];
const MEDIA_BYTES = [1, 2, 3, 4];

interface Fixture {
	draftId: string;
	draftRev: string;
	publishedId: string;
	publishedRev: string;
	trashedId: string;
	trashedRev: string;
	revisionId: string;
	termId: string;
	commentId: string;
	bylineId: string;
	redirectId: string;
	redirectRev: string;
	kvRev: string;
	settingsRev: string;
	storageRev: string;
}

type Expectation = "ok" | { error: string; code?: string };

/** Which part of a content write's contract a case exercises. */
type ContentWriteKind = "success" | "invalid-collection" | "unknown-field" | "missing-entry";

interface Case {
	name: string;
	op: PluginOperationName;
	args: (fx: Fixture) => Record<string, unknown>;
	/** Positional RPC arguments. */
	rpc: (fx: Fixture) => unknown[];
	/** The workerd HTTP body when its encoding differs from the named arguments. */
	wire?: (fx: Fixture) => Record<string, unknown>;
	expect: Expectation;
	kind?: ContentWriteKind;
}

const MISSING = "01ZZZZZZZZZZZZZZZZZZZZZZZZ";

function contentWriteCases(): Case[] {
	return [
		{
			name: "creates an entry",
			op: "content/create",
			kind: "success",
			args: () => ({ collection: "post", data: { title: "Created" } }),
			rpc: () => ["post", { title: "Created" }],
			expect: "ok",
		},
		{
			name: "creates a translation in a locale",
			op: "content/create",
			kind: "success",
			args: (fx) => ({
				collection: "post",
				data: { title: "Traduit" },
				options: { locale: "fr", translationOf: fx.publishedId },
			}),
			rpc: (fx) => ["post", { title: "Traduit" }, { locale: "fr", translationOf: fx.publishedId }],
			expect: "ok",
		},
		{
			name: "create refuses an unknown collection",
			op: "content/create",
			kind: "invalid-collection",
			args: () => ({ collection: "nope", data: { title: "x" } }),
			rpc: () => ["nope", { title: "x" }],
			expect: { error: "nope" },
		},
		{
			name: "create refuses an unknown field",
			op: "content/create",
			kind: "unknown-field",
			args: () => ({ collection: "post", data: { title: "x", nope: 1 } }),
			rpc: () => ["post", { title: "x", nope: 1 }],
			expect: { error: "nope" },
		},
		{
			name: "create refuses status in data",
			op: "content/create",
			kind: "unknown-field",
			args: () => ({ collection: "post", data: { title: "x", status: "published" } }),
			rpc: () => ["post", { title: "x", status: "published" }],
			expect: { error: "status" },
		},
		{
			name: "updates an entry",
			op: "content/update",
			kind: "success",
			args: (fx) => ({ collection: "post", id: fx.draftId, data: { title: "Updated" } }),
			rpc: (fx) => ["post", fx.draftId, { title: "Updated" }],
			expect: "ok",
		},
		{
			name: "update sets the slug",
			op: "content/update",
			kind: "success",
			args: (fx) => ({ collection: "post", id: fx.draftId, data: { slug: "renamed" } }),
			rpc: (fx) => ["post", fx.draftId, { slug: "renamed" }],
			expect: "ok",
		},
		{
			name: "update refuses an unknown collection",
			op: "content/update",
			kind: "invalid-collection",
			args: (fx) => ({ collection: "nope", id: fx.draftId, data: { title: "x" } }),
			rpc: (fx) => ["nope", fx.draftId, { title: "x" }],
			expect: { error: "nope" },
		},
		{
			name: "update refuses an unknown field",
			op: "content/update",
			kind: "unknown-field",
			args: (fx) => ({ collection: "post", id: fx.draftId, data: { nope: 1 } }),
			rpc: (fx) => ["post", fx.draftId, { nope: 1 }],
			expect: { error: "nope" },
		},
		{
			name: "update refuses status in data",
			op: "content/update",
			kind: "unknown-field",
			args: (fx) => ({
				collection: "post",
				id: fx.draftId,
				data: { title: "Updated", status: "published" },
			}),
			rpc: (fx) => ["post", fx.draftId, { title: "Updated", status: "published" }],
			expect: { error: "status", code: "VALIDATION_ERROR" },
		},
		{
			name: "update refuses a status that is not a string",
			op: "content/update",
			kind: "unknown-field",
			args: (fx) => ({ collection: "post", id: fx.draftId, data: { status: 1 } }),
			rpc: (fx) => ["post", fx.draftId, { status: 1 }],
			expect: { error: "status", code: "VALIDATION_ERROR" },
		},
		{
			name: "update refuses authorId in data",
			op: "content/update",
			kind: "unknown-field",
			args: (fx) => ({ collection: "post", id: fx.draftId, data: { authorId: "user-1" } }),
			rpc: (fx) => ["post", fx.draftId, { authorId: "user-1" }],
			expect: { error: "authorId", code: "VALIDATION_ERROR" },
		},
		{
			name: "update refuses a missing entry",
			op: "content/update",
			kind: "missing-entry",
			args: () => ({ collection: "post", id: MISSING, data: { title: "x" } }),
			rpc: () => ["post", MISSING, { title: "x" }],
			expect: { error: "not found" },
		},
		{
			name: "moves an entry to Trash",
			op: "content/delete",
			kind: "success",
			args: (fx) => ({ collection: "post", id: fx.draftId }),
			rpc: (fx) => ["post", fx.draftId],
			expect: "ok",
		},
		{
			name: "delete refuses an unknown collection",
			op: "content/delete",
			kind: "invalid-collection",
			args: (fx) => ({ collection: "nope", id: fx.draftId }),
			rpc: (fx) => ["nope", fx.draftId],
			expect: { error: "Failed to delete content" },
		},
		{
			name: "delete reports a missing entry",
			op: "content/delete",
			kind: "missing-entry",
			args: () => ({ collection: "post", id: MISSING }),
			rpc: () => ["post", MISSING],
			expect: "ok",
		},
	];
}

const CASES: Case[] = [
	// KV
	{
		name: "reads a value",
		op: "kv/get",
		args: () => ({ key: "k" }),
		rpc: () => ["k"],
		expect: "ok",
	},
	{
		name: "writes a value",
		op: "kv/set",
		args: () => ({ key: "k2", value: { a: 1 } }),
		rpc: () => ["k2", { a: 1 }],
		expect: "ok",
	},
	{
		name: "reads a versioned value",
		op: "kv/getVersioned",
		args: () => ({ key: "k" }),
		rpc: () => ["k"],
		expect: "ok",
	},
	{
		name: "compare-and-sets a value",
		op: "kv/compareAndSet",
		args: (fx) => ({ key: "k", expectedRevision: fx.kvRev, value: 2 }),
		rpc: (fx) => ["k", fx.kvRev, 2],
		expect: "ok",
	},
	{
		name: "compare-and-set reports a stale revision",
		op: "kv/compareAndSet",
		args: () => ({ key: "k", expectedRevision: "stale", value: 2 }),
		rpc: () => ["k", "stale", 2],
		expect: "ok",
	},
	{
		name: "compare-and-deletes a value",
		op: "kv/compareAndDelete",
		args: (fx) => ({ key: "k", expectedRevision: fx.kvRev }),
		rpc: (fx) => ["k", fx.kvRev],
		expect: "ok",
	},
	{
		name: "deletes a value",
		op: "kv/delete",
		args: () => ({ key: "k" }),
		rpc: () => ["k"],
		expect: "ok",
	},
	{
		name: "lists values by prefix",
		op: "kv/list",
		args: () => ({ prefix: "k" }),
		rpc: () => ["k"],
		expect: "ok",
	},
	{
		name: "reads a key with the settings prefix",
		op: "kv/get",
		args: () => ({ key: "settings:s" }),
		rpc: () => ["settings:s"],
		expect: "ok",
	},

	// Settings
	{
		name: "reads a setting",
		op: "settings/get",
		args: () => ({ key: "s" }),
		rpc: () => ["s"],
		expect: "ok",
	},
	{
		name: "writes a setting",
		op: "settings/set",
		args: () => ({ key: "s2", value: "v" }),
		rpc: () => ["s2", "v"],
		expect: "ok",
	},
	{
		name: "reads a versioned setting",
		op: "settings/getVersioned",
		args: () => ({ key: "s" }),
		rpc: () => ["s"],
		expect: "ok",
	},
	{
		name: "compare-and-sets a setting",
		op: "settings/compareAndSet",
		args: (fx) => ({ key: "s", expectedRevision: fx.settingsRev, value: "w" }),
		rpc: (fx) => ["s", fx.settingsRev, "w"],
		expect: "ok",
	},
	{
		name: "compare-and-deletes a setting",
		op: "settings/compareAndDelete",
		args: (fx) => ({ key: "s", expectedRevision: fx.settingsRev }),
		rpc: (fx) => ["s", fx.settingsRev],
		expect: "ok",
	},
	{
		name: "deletes a setting",
		op: "settings/delete",
		args: () => ({ key: "s" }),
		rpc: () => ["s"],
		expect: "ok",
	},
	{
		name: "lists settings",
		op: "settings/list",
		args: () => ({}),
		rpc: () => [],
		expect: "ok",
	},

	// Plugin storage
	{
		name: "reads a document",
		op: "storage/get",
		args: () => ({ collection: "items", id: "a" }),
		rpc: () => ["items", "a"],
		expect: "ok",
	},
	{
		name: "storage refuses an undeclared collection",
		op: "storage/get",
		args: () => ({ collection: "other", id: "a" }),
		rpc: () => ["other", "a"],
		expect: { error: "other" },
	},
	{
		name: "reads a versioned document",
		op: "storage/getVersioned",
		args: () => ({ collection: "items", id: "a" }),
		rpc: () => ["items", "a"],
		expect: "ok",
	},
	{
		name: "compare-and-sets a document",
		op: "storage/compareAndSet",
		args: (fx) => ({
			collection: "items",
			id: "a",
			expectedRevision: fx.storageRev,
			data: { n: 2 },
		}),
		rpc: (fx) => ["items", "a", fx.storageRev, { n: 2 }],
		expect: "ok",
	},
	{
		name: "compare-and-deletes a document",
		op: "storage/compareAndDelete",
		args: (fx) => ({ collection: "items", id: "a", expectedRevision: fx.storageRev }),
		rpc: (fx) => ["items", "a", fx.storageRev],
		expect: "ok",
	},
	{
		name: "updates a document conditionally",
		op: "storage/updateIf",
		args: () => ({
			collection: "items",
			id: "a",
			args: { where: { n: 1 }, set: { n: 3 } },
		}),
		rpc: () => ["items", "a", { where: { n: 1 }, set: { n: 3 } }],
		expect: "ok",
	},
	{
		name: "writes a document",
		op: "storage/put",
		args: () => ({ collection: "items", id: "c", data: { n: 9 } }),
		rpc: () => ["items", "c", { n: 9 }],
		expect: "ok",
	},
	{
		name: "deletes a document",
		op: "storage/delete",
		args: () => ({ collection: "items", id: "a" }),
		rpc: () => ["items", "a"],
		expect: "ok",
	},
	{
		name: "queries documents",
		op: "storage/query",
		args: () => ({ collection: "items", limit: 1 }),
		rpc: () => ["items", { limit: 1 }],
		expect: "ok",
	},
	{
		name: "counts documents",
		op: "storage/count",
		args: () => ({ collection: "items" }),
		rpc: () => ["items"],
		expect: "ok",
	},
	{
		name: "reads several documents",
		op: "storage/getMany",
		args: () => ({ collection: "items", ids: ["a", "b", "missing"] }),
		rpc: () => ["items", ["a", "b", "missing"]],
		expect: "ok",
	},
	{
		name: "writes several documents",
		op: "storage/putMany",
		args: () => ({
			collection: "items",
			items: [
				{ id: "d", data: { n: 4 } },
				{ id: "e", data: { n: 5 } },
			],
		}),
		rpc: () => [
			"items",
			[
				{ id: "d", data: { n: 4 } },
				{ id: "e", data: { n: 5 } },
			],
		],
		expect: "ok",
	},
	{
		name: "deletes several documents",
		op: "storage/deleteMany",
		args: () => ({ collection: "items", ids: ["a", "b"] }),
		rpc: () => ["items", ["a", "b"]],
		expect: "ok",
	},

	// Content reads
	{
		name: "reads an entry",
		op: "content/get",
		args: (fx) => ({ collection: "post", id: fx.publishedId }),
		rpc: (fx) => ["post", fx.publishedId],
		expect: "ok",
	},
	{
		name: "get refuses an unknown collection",
		op: "content/get",
		args: (fx) => ({ collection: "nope", id: fx.publishedId }),
		rpc: (fx) => ["nope", fx.publishedId],
		expect: { error: "nope" },
	},
	{
		name: "lists entries",
		op: "content/list",
		args: () => ({ collection: "post", limit: 10, orderBy: { title: "asc" } }),
		rpc: () => ["post", { limit: 10, orderBy: { title: "asc" } }],
		expect: "ok",
	},
	{
		name: "lists entries by status",
		op: "content/list",
		args: () => ({ collection: "post", where: { status: "published", locale: "en" } }),
		rpc: () => ["post", { where: { status: "published", locale: "en" } }],
		expect: "ok",
	},
	{
		name: "lists translations",
		op: "content/translations",
		args: (fx) => ({ collection: "post", id: fx.publishedId }),
		rpc: (fx) => ["post", fx.publishedId],
		expect: "ok",
	},
	{
		name: "builds a public URL",
		op: "content/publicUrl",
		args: (fx) => ({ collection: "post", id: fx.publishedId }),
		rpc: (fx) => ["post", fx.publishedId],
		expect: "ok",
	},
	{
		name: "lists revisions",
		op: "content/listRevisions",
		args: (fx) => ({ collection: "post", id: fx.publishedId, options: { limit: 5 } }),
		rpc: (fx) => ["post", fx.publishedId, { limit: 5 }],
		expect: "ok",
	},
	{
		name: "reads a revision",
		op: "content/getRevision",
		args: (fx) => ({ collection: "post", id: fx.publishedId, revisionId: fx.revisionId }),
		rpc: (fx) => ["post", fx.publishedId, fx.revisionId],
		expect: "ok",
	},
	...contentWriteCases(),

	// Content lifecycle
	{
		name: "reads an entry with its revision",
		op: "content/getVersioned",
		args: (fx) => ({ collection: "post", id: fx.draftId }),
		rpc: (fx) => ["post", fx.draftId],
		expect: "ok",
	},
	{
		name: "publishes an entry",
		op: "content/publish",
		args: (fx) => ({ collection: "post", id: fx.draftId, revision: fx.draftRev }),
		rpc: (fx) => ["post", fx.draftId, fx.draftRev],
		expect: "ok",
	},
	{
		name: "publish refuses a stale revision",
		op: "content/publish",
		args: (fx) => ({ collection: "post", id: fx.draftId, revision: fx.publishedRev }),
		rpc: (fx) => ["post", fx.draftId, fx.publishedRev],
		expect: { error: "Revision precondition did not match", code: "CONFLICT" },
	},
	{
		name: "unpublishes an entry",
		op: "content/unpublish",
		args: (fx) => ({ collection: "post", id: fx.publishedId, revision: fx.publishedRev }),
		rpc: (fx) => ["post", fx.publishedId, fx.publishedRev],
		expect: "ok",
	},
	{
		name: "schedules an entry",
		op: "content/schedule",
		args: (fx) => ({
			collection: "post",
			id: fx.draftId,
			scheduledAt: "2031-01-01T00:00:00.000Z",
			revision: fx.draftRev,
		}),
		rpc: (fx) => ["post", fx.draftId, "2031-01-01T00:00:00.000Z", fx.draftRev],
		expect: "ok",
	},
	{
		name: "unschedules an entry that is not scheduled",
		op: "content/unschedule",
		args: (fx) => ({ collection: "post", id: fx.draftId, revision: fx.draftRev }),
		rpc: (fx) => ["post", fx.draftId, fx.draftRev],
		expect: "ok",
	},
	{
		name: "reads a trashed entry",
		op: "content/getTrashedVersioned",
		args: (fx) => ({ collection: "post", id: fx.trashedId }),
		rpc: (fx) => ["post", fx.trashedId],
		expect: "ok",
	},
	{
		name: "restores a trashed entry",
		op: "content/restore",
		args: (fx) => ({ collection: "post", id: fx.trashedId, revision: fx.trashedRev }),
		rpc: (fx) => ["post", fx.trashedId, fx.trashedRev],
		expect: "ok",
	},

	// Schema
	{
		name: "lists collections",
		op: "schema/listCollections",
		args: () => ({}),
		rpc: () => [],
		expect: "ok",
	},
	{
		name: "reads a collection",
		op: "schema/getCollection",
		args: () => ({ slug: "post" }),
		rpc: () => ["post"],
		expect: "ok",
	},

	// Comments
	{
		name: "reads a comment",
		op: "comments/get",
		args: (fx) => ({ id: fx.commentId }),
		rpc: (fx) => [fx.commentId],
		expect: "ok",
	},
	{
		name: "lists comments",
		op: "comments/list",
		args: () => ({ collection: "post", status: "pending" }),
		rpc: () => [{ collection: "post", status: "pending" }],
		expect: "ok",
	},
	{
		name: "counts comments",
		op: "comments/count",
		args: () => ({ collection: "post" }),
		rpc: () => [{ collection: "post" }],
		expect: "ok",
	},
	{
		name: "moderates a comment",
		op: "comments/setStatus",
		args: (fx) => ({ id: fx.commentId, status: "approved", expectedStatus: "pending" }),
		rpc: (fx) => [fx.commentId, "approved", "pending"],
		expect: "ok",
	},
	{
		name: "moderation reports a status conflict",
		op: "comments/setStatus",
		args: (fx) => ({ id: fx.commentId, status: "spam", expectedStatus: "approved" }),
		rpc: (fx) => [fx.commentId, "spam", "approved"],
		expect: {
			error: "Comment status changed; read the current comment before retrying",
			code: "COMMENT_STATUS_CONFLICT",
		},
	},

	// Taxonomies
	{
		name: "lists taxonomies",
		op: "taxonomy/list",
		args: () => ({}),
		rpc: () => [],
		expect: "ok",
	},
	{
		name: "lists terms",
		op: "taxonomy/terms",
		args: () => ({ taxonomy: "category" }),
		rpc: () => ["category"],
		expect: "ok",
	},
	{
		name: "lists terms in a locale",
		op: "taxonomy/terms",
		args: () => ({ taxonomy: "category", locale: "fr" }),
		rpc: () => ["category", { locale: "fr" }],
		expect: "ok",
	},
	{
		name: "lists an entry's terms",
		op: "taxonomy/entryTerms",
		args: (fx) => ({ collection: "post", entryId: fx.publishedId }),
		rpc: (fx) => ["post", fx.publishedId],
		expect: "ok",
	},
	{
		name: "lists an entry's terms in one taxonomy",
		op: "taxonomy/entryTerms",
		args: (fx) => ({ collection: "post", entryId: fx.publishedId, taxonomy: "tag" }),
		rpc: (fx) => ["post", fx.publishedId, { taxonomy: "tag" }],
		expect: "ok",
	},
	{
		name: "creates a term",
		op: "taxonomy/createTerm",
		args: () => ({ taxonomy: "category", input: { label: "Sport" } }),
		rpc: () => ["category", { label: "Sport" }],
		expect: "ok",
	},
	{
		name: "adds terms to an entry",
		op: "taxonomy/addEntryTerms",
		args: (fx) => ({
			collection: "post",
			entryId: fx.draftId,
			taxonomy: "category",
			termIds: [fx.termId],
		}),
		rpc: (fx) => ["post", fx.draftId, "category", [fx.termId]],
		expect: "ok",
	},
	{
		name: "removes terms from an entry",
		op: "taxonomy/removeEntryTerms",
		args: (fx) => ({
			collection: "post",
			entryId: fx.publishedId,
			taxonomy: "category",
			termIds: [fx.termId],
		}),
		rpc: (fx) => ["post", fx.publishedId, "category", [fx.termId]],
		expect: "ok",
	},

	// Bylines
	{
		name: "reads a byline",
		op: "bylines/get",
		args: (fx) => ({ id: fx.bylineId }),
		rpc: (fx) => [fx.bylineId],
		expect: "ok",
	},
	{
		name: "lists bylines",
		op: "bylines/list",
		args: () => ({ limit: 5 }),
		rpc: () => [{ limit: 5 }],
		expect: "ok",
	},
	{
		name: "lists entries' bylines",
		op: "bylines/entriesBylines",
		args: (fx) => ({ collection: "post", entryIds: [fx.publishedId] }),
		rpc: (fx) => ["post", [fx.publishedId]],
		expect: "ok",
	},

	// Redirects
	{
		name: "lists redirects",
		op: "redirect/list",
		args: () => ({ limit: 5 }),
		rpc: () => [{ limit: 5 }],
		expect: "ok",
	},
	{
		name: "reads a redirect",
		op: "redirect/get",
		args: (fx) => ({ id: fx.redirectId }),
		rpc: (fx) => [fx.redirectId],
		expect: "ok",
	},
	{
		name: "creates a redirect",
		op: "redirect/create",
		args: () => ({ input: { source: "/a", destination: "/b" } }),
		rpc: () => [{ source: "/a", destination: "/b" }],
		expect: "ok",
	},
	{
		name: "updates a redirect",
		op: "redirect/update",
		args: (fx) => ({ id: fx.redirectId, input: { destination: "/c", _rev: fx.redirectRev } }),
		rpc: (fx) => [fx.redirectId, { destination: "/c", _rev: fx.redirectRev }],
		expect: "ok",
	},
	{
		name: "deletes a redirect",
		op: "redirect/delete",
		args: (fx) => ({ id: fx.redirectId, revision: fx.redirectRev }),
		rpc: (fx) => [fx.redirectId, fx.redirectRev],
		expect: "ok",
	},

	// Media
	{
		name: "reads media",
		op: "media/get",
		args: () => ({ id: "media-1" }),
		rpc: () => ["media-1"],
		expect: "ok",
	},
	{
		name: "lists media",
		op: "media/list",
		args: () => ({ limit: 5, mimeType: "image/" }),
		rpc: () => [{ limit: 5, mimeType: "image/" }],
		expect: "ok",
	},
	{
		name: "reads media bytes",
		op: "media/readBytes",
		args: () => ({ id: "media-1" }),
		rpc: () => ["media-1"],
		expect: "ok",
	},
	{
		name: "readBytes refuses a file over the limit",
		op: "media/readBytes",
		args: () => ({ id: "media-1", maxBytes: 2 }),
		rpc: () => ["media-1", 2],
		expect: { error: "Media exceeds the requested 2-byte limit" },
	},
	{
		name: "updates media metadata",
		op: "media/updateMetadata",
		args: () => ({ id: "media-1", patch: { alt: "A photo" } }),
		rpc: () => ["media-1", { alt: "A photo" }],
		expect: "ok",
	},
	{
		name: "uploads media",
		op: "media/upload",
		args: () => ({ filename: "a.png", contentType: "image/png", bytes: [9, 8] }),
		rpc: () => ["a.png", "image/png", new Uint8Array([9, 8]).buffer],
		wire: () => ({
			filename: "a.png",
			contentType: "image/png",
			bytes: Buffer.from([9, 8]).toString("base64"),
			encoding: "base64",
		}),
		expect: "ok",
	},
	{
		name: "deletes media",
		op: "media/delete",
		args: () => ({ id: "media-2" }),
		rpc: () => ["media-2"],
		expect: "ok",
	},

	// Network, email, users, cron and logging
	{
		name: "fetches from an allowed host",
		op: "http/fetch",
		args: () => ({ url: `http://${ALLOWED_HOST}/ok` }),
		rpc: () => [`http://${ALLOWED_HOST}/ok`],
		expect: "ok",
	},
	{
		name: "fetch refuses a host that is not allowed",
		op: "http/fetch",
		args: () => ({ url: "http://198.51.100.7/" }),
		rpc: () => ["http://198.51.100.7/"],
		expect: { error: "198.51.100.7" },
	},
	{
		name: "sends email",
		op: "email/send",
		args: () => ({ message: { to: "a@example.com", subject: "Hi", text: "Hello" } }),
		rpc: () => [{ to: "a@example.com", subject: "Hi", text: "Hello" }],
		expect: "ok",
	},
	{
		name: "email refuses an incomplete message",
		op: "email/send",
		args: () => ({ message: { to: "a@example.com" } }),
		rpc: () => [{ to: "a@example.com" }],
		expect: { error: "email/send requires message" },
	},
	{
		name: "reads a user",
		op: "users/get",
		args: () => ({ id: "user-1" }),
		rpc: () => ["user-1"],
		expect: "ok",
	},
	{
		name: "reads a user by email",
		op: "users/getByEmail",
		args: () => ({ email: "Person@Example.com" }),
		rpc: () => ["Person@Example.com"],
		expect: "ok",
	},
	{
		name: "lists users",
		op: "users/list",
		args: () => ({ role: 50, limit: 5 }),
		rpc: () => [{ role: 50, limit: 5 }],
		expect: "ok",
	},
	{
		name: "schedules a cron task",
		op: "cron/schedule",
		args: () => ({ name: "hourly", schedule: "0 * * * *", data: { a: 1 } }),
		rpc: () => ["hourly", { schedule: "0 * * * *", data: { a: 1 } }],
		expect: "ok",
	},
	{
		name: "cancels a cron task",
		op: "cron/cancel",
		args: () => ({ name: "nightly" }),
		rpc: () => ["nightly"],
		expect: "ok",
	},
	{
		name: "lists cron tasks",
		op: "cron/list",
		args: () => ({}),
		rpc: () => [],
		expect: "ok",
	},
	{
		name: "logs a message",
		op: "log",
		args: () => ({ level: "info", msg: "hello", data: { a: 1 } }),
		rpc: () => ["info", "hello", { a: 1 }],
		expect: "ok",
	},
	{
		name: "log refuses an unknown level",
		op: "log",
		args: () => ({ level: "loud", msg: "hello" }),
		rpc: () => ["loud", "hello"],
		expect: { error: "Parameter level must be one of: debug, info, warn, error" },
	},
];

// ── Fixture ──────────────────────────────────────────────────────────────

let workDir: string;
let templatePath: string;
let fixture: Fixture;
let copies = 0;

function openDatabase(path: string): Kysely<any> {
	return new Kysely<any>({
		dialect: new SqliteDialect({ database: openNodeSqliteDatabase(path) }),
	});
}

async function post(
	handler: (request: Request) => Promise<Response>,
	op: string,
	body: Record<string, unknown>,
): Promise<any> {
	const response = await handler(
		new Request(`http://bridge/${op}`, { method: "POST", body: JSON.stringify(body) }),
	);
	const reply = (await response.json()) as { result?: unknown; error?: unknown };
	if (reply.error !== undefined)
		throw new Error(`seed ${op} failed: ${JSON.stringify(reply.error)}`);
	return reply.result;
}

async function seed(db: Kysely<any>): Promise<Fixture> {
	const runtime = createSandboxTestRuntime(db);
	const seeder = createBridgeHandler({
		pluginId: PLUGIN_ID,
		version: "1.0.0",
		capabilities: CAPABILITIES,
		allowedHosts: [],
		storageCollections: ["items"],
		db,
		emailSend: () => null,
		contentCreate: runtime.contentCreate,
		contentActions: () => runtime.contentActions,
		taxonomyWrite: createTaxonomyAccessWithWrite(db),
	});

	for (const table of ["_emdash_taxonomy_defs", "_emdash_taxonomy_def_groups"]) {
		await db
			.updateTable(table)
			.set({ collections: JSON.stringify(["post"]) })
			.execute();
	}
	resetTaxonomyDefsCacheForTests();
	await db
		.insertInto("users")
		.values({
			id: "user-1",
			email: "person@example.com",
			name: "Person",
			role: 50,
			created_at: "2029-01-01T00:00:00.000Z",
		})
		.execute();
	for (const id of ["media-1", "media-2"]) {
		await db
			.insertInto("media")
			.values({
				id,
				filename: `${id}.jpg`,
				mime_type: "image/jpeg",
				size: MEDIA_BYTES.length,
				storage_key: `${id}.jpg`,
				status: "ready",
				created_at: "2029-01-01T00:00:00.000Z",
			})
			.execute();
	}

	const draft = await post(seeder, "content/create", {
		collection: "post",
		data: { title: "Draft" },
	});
	const published = await post(seeder, "content/create", {
		collection: "post",
		data: { title: "Published" },
	});
	const trashed = await post(seeder, "content/create", {
		collection: "post",
		data: { title: "Trashed" },
	});
	const publishedBefore = await post(seeder, "content/getVersioned", {
		collection: "post",
		id: published.id,
	});
	await post(seeder, "content/publish", {
		collection: "post",
		id: published.id,
		revision: publishedBefore._rev,
	});
	await post(seeder, "content/delete", { collection: "post", id: trashed.id });

	const term = await post(seeder, "taxonomy/createTerm", {
		taxonomy: "category",
		input: { label: "News" },
	});
	await post(seeder, "taxonomy/addEntryTerms", {
		collection: "post",
		entryId: published.id,
		taxonomy: "category",
		termIds: [term.id],
	});

	const comment = await new CommentRepository(db).create({
		collection: "post",
		contentId: published.id,
		authorName: "Reader",
		authorEmail: "reader@example.com",
		body: "Nice",
		status: "pending",
	});
	const byline = await new BylineRepository(db).create({ slug: "writer", displayName: "Writer" });

	const redirect = await post(seeder, "redirect/create", {
		input: { source: "/old", destination: "/new" },
	});

	await post(seeder, "kv/set", { key: "k", value: 1 });
	await post(seeder, "settings/set", { key: "s", value: "v" });
	await post(seeder, "storage/put", { collection: "items", id: "a", data: { n: 1 } });
	await post(seeder, "storage/put", { collection: "items", id: "b", data: { n: 2 } });
	await post(seeder, "cron/schedule", { name: "nightly", schedule: "0 0 * * *" });

	const [draftVersioned, publishedVersioned, trashedVersioned, revisions, redirectVersioned] =
		await Promise.all([
			post(seeder, "content/getVersioned", { collection: "post", id: draft.id }),
			post(seeder, "content/getVersioned", { collection: "post", id: published.id }),
			post(seeder, "content/getTrashedVersioned", { collection: "post", id: trashed.id }),
			post(seeder, "content/listRevisions", { collection: "post", id: published.id }),
			post(seeder, "redirect/get", { id: redirect.value.redirect.id }),
		]);
	const kv = await post(seeder, "kv/getVersioned", { key: "k" });
	const settings = await post(seeder, "settings/getVersioned", { key: "s" });
	const storage = await post(seeder, "storage/getVersioned", { collection: "items", id: "a" });

	return {
		draftId: draft.id,
		draftRev: draftVersioned._rev,
		publishedId: published.id,
		publishedRev: publishedVersioned._rev,
		trashedId: trashed.id,
		trashedRev: trashedVersioned._rev,
		revisionId: revisions[0]?.id ?? MISSING,
		termId: term.id,
		commentId: comment.id,
		bylineId: byline.id,
		redirectId: redirect.value.redirect.id,
		redirectRev: redirectVersioned.value._rev,
		kvRev: kv.revision,
		settingsRev: settings.revision,
		storageRev: storage.revision,
	};
}

beforeAll(async () => {
	workDir = mkdtempSync(join(tmpdir(), "emdash-operation-conformance-"));
	templatePath = join(workDir, "template.db");
	const db = await setupTestDatabaseWithCollections();
	fixture = await seed(db);
	await sql`VACUUM INTO ${templatePath}`.execute(db);
	templateRows = await tableRows(db);
	await db.destroy();
	vi.resetModules();
	cloudflare = {
		...(await import("../../../src/sandbox/bridge.js")),
		...(await import("../../../src/sandbox/runtime-bridge.js")),
	};
});

afterAll(() => {
	rmSync(workDir, { recursive: true, force: true });
});

function databaseCopy(): Kysely<any> {
	const path = join(workDir, `copy-${copies++}.db`);
	copyFileSync(templatePath, path);
	return openDatabase(path);
}

// ── State ────────────────────────────────────────────────────────────────

let templateRows: Map<string, string[]>;

async function tableRows(db: Kysely<any>): Promise<Map<string, string[]>> {
	const tables = await sql<{ name: string }>`
		SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name
	`.execute(db);
	const rows = new Map<string, string[]>();
	for (const { name } of tables.rows) {
		const found = await db.selectFrom(name).selectAll().execute();
		rows.set(
			name,
			found.map((row) => JSON.stringify(row)),
		);
	}
	return rows;
}

interface Change {
	added: unknown[];
	removed: unknown[];
}

type StateChange = Record<string, Change>;

function difference(before: string[], after: string[]): Change | null {
	const added = after.filter((row) => !before.includes(row));
	const removed = before.filter((row) => !after.includes(row));
	if (added.length === 0 && removed.length === 0) return null;
	const parse = (row: string): unknown => JSON.parse(row);
	return { added: added.map(parse), removed: removed.map(parse) };
}

/** The rows a call added to and removed from each table, and the media objects it changed. */
async function stateChange(db: Kysely<any>, media: MediaStore): Promise<StateChange> {
	const change: StateChange = {};
	for (const [name, rows] of await tableRows(db)) {
		const changed = difference(templateRows.get(name) ?? [], rows);
		if (changed) change[name] = changed;
	}
	const objects = difference(mediaStore().contents(), media.contents());
	if (objects) change["media objects"] = objects;
	return change;
}

interface Outcome {
	reply: Reply;
	state: StateChange;
}

// ── Transports ───────────────────────────────────────────────────────────

const SEEDED_MEDIA_IDS = ["media-1", "media-2"];

type MediaStore = ReturnType<typeof mediaStore>;

function mediaStore() {
	const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
	for (const id of SEEDED_MEDIA_IDS) {
		objects.set(`${id}.jpg`, { bytes: new Uint8Array(MEDIA_BYTES), contentType: "image/jpeg" });
	}
	const contents = () =>
		Array.from(objects, ([key, { bytes, contentType }]) =>
			JSON.stringify({ key, contentType, bytes: [...bytes] }),
		);
	const body = (bytes: Uint8Array) =>
		new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes);
				controller.close();
			},
		});
	return {
		contents,
		r2: {
			get: async (key: string) => {
				const object = objects.get(key);
				if (!object) return null;
				return {
					body: body(object.bytes),
					httpMetadata: { contentType: object.contentType },
					size: object.bytes.length,
				};
			},
			put: async (
				key: string,
				bytes: Uint8Array,
				options: { httpMetadata: { contentType: string } },
			) => {
				objects.set(key, { bytes, contentType: options.httpMetadata.contentType });
			},
			delete: async (key: string) => {
				objects.delete(key);
			},
		},
		storage: {
			download: async (key: string) => {
				const object = objects.get(key);
				if (!object) throw new Error(`File not found: ${key}`);
				return {
					body: body(object.bytes),
					contentType: object.contentType,
					size: object.bytes.length,
				};
			},
			upload: async ({
				key,
				body: bytes,
				contentType,
			}: {
				key: string;
				body: Uint8Array;
				contentType: string;
			}) => {
				objects.set(key, { bytes, contentType });
			},
			delete: async (key: string) => {
				objects.delete(key);
			},
		},
	};
}

const fakeFetch: typeof fetch = async () =>
	new Response("fetched", { status: 200, headers: { "content-type": "text/plain" } });
const sendEmail = async () => undefined;

type Reply =
	| { ok: unknown }
	| { error: { code?: string; message: string; currentStatus?: string } };

const ENVELOPES = ["__emdashContentCreateError", "__emdashContentActionError"] as const;

function unwrapEnvelope(value: unknown): Reply | null {
	if (typeof value !== "object" || value === null) return null;
	for (const tag of ENVELOPES) {
		if (tag in value && "error" in value) {
			const { code, message } = value.error as { code: string; message: string };
			return { error: { code, message } };
		}
	}
	for (const tag of ["__emdashCommentError", "__emdashStorageError"] as const) {
		if (tag in value) {
			const { code, message, currentStatus } = (value as Record<string, any>)[tag];
			return { error: { code, message, ...(currentStatus ? { currentStatus } : {}) } };
		}
	}
	return null;
}

/** Workers RPC keeps only a thrown error's message. */
function errorReply(error: unknown): Reply {
	return { error: { message: error instanceof Error ? error.message : String(error) } };
}

function wireValue(op: PluginOperationName, value: unknown): unknown {
	if (op === "media/readBytes" && value && typeof value === "object" && "bytes" in value) {
		const bytes = (value as { bytes: Uint8Array }).bytes;
		return { ...value, bytes: Buffer.from(bytes).toString("base64"), encoding: "base64" };
	}
	if (op === "storage/getMany" && value instanceof Map) return [...value.entries()];
	return JSON.parse(
		JSON.stringify(value ?? null, (_key, inner: unknown) =>
			inner instanceof Uint8Array
				? { __emdashBytes: Buffer.from(inner).toString("base64") }
				: inner,
		),
	);
}

async function viaPluginBridge(testCase: Case, fx: Fixture): Promise<Outcome> {
	const db = databaseCopy();
	const media = mediaStore();
	const runtime = createSandboxTestRuntime(db);
	cloudflare.setContentCreateCallback(RUNTIME_ID, runtime.contentCreate);
	cloudflare.setContentActionsCallback(RUNTIME_ID, runtime.contentActions);
	cloudflare.setTaxonomyWriteCallback(RUNTIME_ID, createTaxonomyAccessWithWrite(db));
	cloudflare.setCommentModerateCallback(runtime.commentModerate);
	cloudflare.setEmailSendCallback(sendEmail);
	cloudflare.setHttpFetchCallback(HTTP_KEY, fakeFetch);
	cloudflare.setCronNowCallback(() => NOW);
	try {
		const bridge = new cloudflare.PluginBridge(
			{
				props: {
					pluginId: PLUGIN_ID,
					pluginVersion: "1.0.0",
					capabilities: CAPABILITIES,
					allowedHosts: [ALLOWED_HOST],
					storageCollections: ["items"],
					contentCreateRuntimeId: RUNTIME_ID,
					contentActionsRuntimeId: RUNTIME_ID,
					taxonomyWriteRuntimeId: RUNTIME_ID,
					httpFetchKey: HTTP_KEY,
				},
			} as never,
			{ DB: createD1Shim(kyselyExecutor(db)), MEDIA: media.r2 } as never,
		);
		const method = PLUGIN_OPERATIONS[testCase.op].rpcMethod;
		const reply = await callRpc(bridge, method, testCase, fx);
		return { reply, state: await stateChange(db, media) };
	} finally {
		cloudflare.setContentCreateCallback(RUNTIME_ID, null);
		cloudflare.setContentActionsCallback(RUNTIME_ID, null);
		cloudflare.setTaxonomyWriteCallback(RUNTIME_ID, null);
		cloudflare.setCommentModerateCallback(null);
		cloudflare.setEmailSendCallback(null);
		cloudflare.setHttpFetchCallback(HTTP_KEY, null);
		cloudflare.setCronNowCallback(null);
		await db.destroy();
	}
}

async function viaRuntimeBridge(testCase: Case, fx: Fixture): Promise<Outcome> {
	const db = databaseCopy();
	const media = mediaStore();
	const runtime = createSandboxTestRuntime(db);
	runtime.contentActions.begin?.(PLUGIN_ID, "invocation-1");
	try {
		const bridge = new cloudflare.PluginRuntimeBridge(
			PLUGIN_ID,
			CAPABILITIES,
			"invocation-1",
			{ DB: createD1Shim(kyselyExecutor(db)), MEDIA: media.r2 } as never,
			{
				contentCreate: runtime.contentCreate,
				contentActions: runtime.contentActions,
				taxonomyWrite: createTaxonomyAccessWithWrite(db),
				commentModerate: runtime.commentModerate,
				beforeContentWrite: () => assertSiteWriteAllowed(db),
			},
		);
		const method = PLUGIN_OPERATIONS[testCase.op].rpcMethod;
		const reply = await callRpc(bridge, method, testCase, fx);
		return { reply, state: await stateChange(db, media) };
	} finally {
		await db.destroy();
	}
}

async function callRpc(bridge: object, method: string, testCase: Case, fx: Fixture) {
	const fn: unknown = Reflect.get(bridge, method);
	if (typeof fn !== "function") throw new Error(`No RPC method ${method}`);
	try {
		const value: unknown = await Reflect.apply(fn, bridge, testCase.rpc(fx));
		return unwrapEnvelope(value) ?? { ok: wireValue(testCase.op, value) };
	} catch (error) {
		return errorReply(error);
	}
}

async function viaWorkerd(testCase: Case, fx: Fixture): Promise<Outcome> {
	const db = databaseCopy();
	const media = mediaStore();
	const runtime = createSandboxTestRuntime(db);
	try {
		const handler = createBridgeHandler({
			pluginId: PLUGIN_ID,
			version: "1.0.0",
			capabilities: CAPABILITIES,
			allowedHosts: [ALLOWED_HOST],
			storageCollections: ["items"],
			db,
			emailSend: () => sendEmail,
			contentCreate: runtime.contentCreate,
			contentActions: () => runtime.contentActions,
			taxonomyWrite: createTaxonomyAccessWithWrite(db),
			commentModerate: () => runtime.commentModerate,
			beforeContentWrite: () => assertSiteWriteAllowed(db),
			httpFetch: fakeFetch,
			now: () => NOW,
			storage: media.storage,
		});
		const body = (testCase.wire ?? testCase.args)(fx);
		const response = await handler(
			new Request(`http://bridge/${testCase.op}`, { method: "POST", body: JSON.stringify(body) }),
		);
		const result = (await response.json()) as { result?: unknown; error?: unknown };
		return { reply: workerdReply(result), state: await stateChange(db, media) };
	} finally {
		await db.destroy();
	}
}

function workerdReply({ result, error }: { result?: unknown; error?: unknown }): Reply {
	if (error !== undefined) {
		if (typeof error === "string") return { error: { message: error } };
		const { code, message, currentStatus } = error as Record<string, string>;
		return { error: { code, message, ...(currentStatus ? { currentStatus } : {}) } };
	}
	return unwrapEnvelope(result) ?? { ok: result ?? null };
}

// ── Comparison ───────────────────────────────────────────────────────────

const ULID = /[0-9A-HJKMNP-TV-Z]{26}/g;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/;
const DIGEST = /\b[0-9a-f]{64}\b/g;

function knownIds(fx: Fixture): Set<string> {
	return new Set(Object.values(fx));
}

/** Masks values generated during the call, and digests of them; seeded values stay as they are. */
function mask(value: unknown, known: Set<string>): unknown {
	if (typeof value === "string") {
		if (known.has(value)) return value;
		if (ISO_TIME.test(value) && !value.startsWith("2029-") && !value.startsWith("2031-")) {
			return "<generated time>";
		}
		return value
			.replace(ULID, (id) => (known.has(id) ? id : "<generated id>"))
			.replace(DIGEST, "<digest>");
	}
	if (Array.isArray(value)) return value.map((item) => mask(item, known));
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([key, inner]) => [
				key,
				key === "_rev" || key === "revision" || key === "storage_key" || key === "storageKey"
					? typeof inner === "string" && known.has(inner)
						? inner
						: "<generated>"
					: mask(inner, known),
			]),
		);
	}
	return value;
}

/**
 * A masked value with each seeded value named after its fixture key, so it is
 * the same on every run.
 */
function forSnapshot(value: unknown, fx: Fixture): unknown {
	const names = new Map(Object.entries(fx).map(([name, seeded]) => [seeded, `<${name}>`]));
	const rename = (inner: unknown): unknown => {
		if (typeof inner === "string") {
			const named = names.get(inner);
			if (named) return named;
			return inner.replace(ULID, (id) => names.get(id) ?? id);
		}
		if (Array.isArray(inner)) return inner.map(rename);
		if (inner && typeof inner === "object") {
			return Object.fromEntries(
				Object.entries(inner).map(([key, v]) => [
					key,
					key === "cursor" && typeof v === "string" ? decodedCursor(v, fx) : rename(v),
				]),
			);
		}
		return inner;
	};
	return rename(value);
}

/** A page cursor's encoded position, which holds the seeded entry's time. */
function decodedCursor(cursor: string, fx: Fixture): unknown {
	const decoded: unknown = JSON.parse(Buffer.from(cursor, "base64").toString("utf8"));
	return { decoded: forSnapshot(mask(decoded, knownIds(fx)), fx) };
}

function checkExpectation(reply: Reply, expected: Expectation) {
	if (expected === "ok") {
		expect(reply, JSON.stringify(reply)).toHaveProperty("ok");
	} else {
		expect(reply, JSON.stringify(reply)).toHaveProperty("error");
		const { message } = (reply as { error: { message: string } }).error;
		expect(message.toLowerCase()).toContain(expected.error.toLowerCase());
		if (expected.code !== undefined) {
			expect(reply, JSON.stringify(reply)).toHaveProperty("error.code", expected.code);
		}
	}
}

function runtimeBridgeServes(method: string): boolean {
	return Object.getOwnPropertyNames(cloudflare.PluginRuntimeBridge.prototype).includes(method);
}

describe("plugin operation conformance", () => {
	it("covers every operation in the table", () => {
		const covered = new Set(CASES.map(({ op }) => op));
		const missing = Object.keys(PLUGIN_OPERATIONS).filter(
			(op) => !covered.has(op as PluginOperationName),
		);
		expect(missing).toEqual([]);
	});

	it("covers the contract of every content write", () => {
		const required: Record<string, ContentWriteKind[]> = {
			"content/create": ["success", "invalid-collection", "unknown-field"],
			"content/update": ["success", "invalid-collection", "unknown-field", "missing-entry"],
			"content/delete": ["success", "invalid-collection", "missing-entry"],
		};
		for (const [op, kinds] of Object.entries(required)) {
			const covered = new Set(CASES.filter((c) => c.op === op).map((c) => c.kind));
			expect(
				kinds.filter((kind) => !covered.has(kind)),
				op,
			).toEqual([]);
		}
	});

	it.each(CASES.map((testCase) => [`${testCase.op}: ${testCase.name}`, testCase] as const))(
		"%s",
		async (_label, testCase) => {
			const fx = fixture;
			const known = knownIds(fx);
			const workerd = await viaWorkerd(testCase, fx);
			checkExpectation(workerd.reply, testCase.expect);

			const { rpcMethod } = PLUGIN_OPERATIONS[testCase.op];
			const expected = mask(workerd, known);
			expect(forSnapshot(expected, fx)).toMatchSnapshot();
			expect(mask(await viaPluginBridge(testCase, fx), known)).toEqual(expected);
			if (runtimeBridgeServes(rpcMethod)) {
				expect(mask(await viaRuntimeBridge(testCase, fx), known)).toEqual(expected);
			}
		},
	);
});

// ── Declared input ───────────────────────────────────────────────────────
//
// Cases generated from each operation's input schema, starting from the
// operation's first successful case above.

const UNDECLARED = "__undeclaredArgument";

/** Stands in for the seeded fixture when cases are generated at collection time; only the types of its values matter. */
const PLACEHOLDER_FIXTURE = new Proxy({} as Fixture, { get: () => "placeholder" });

interface FieldSchema {
	safeParse(value: unknown): { success: boolean; data?: unknown };
}

type ObjectSchema = { shape: Record<string, FieldSchema> };

/** The declared arguments, including those of an input checked again after parsing. */
function inputShape(op: PluginOperationName): Record<string, FieldSchema> {
	const input = PLUGIN_OPERATIONS[op].input as unknown as ObjectSchema | { in: ObjectSchema };
	return "shape" in input ? input.shape : input.in.shape;
}

/** Whether the field's schema accepts the value; a parser that throws refuses it. */
function accepts(field: FieldSchema, value: unknown): boolean {
	try {
		return field.safeParse(value).success;
	} catch {
		return false;
	}
}

/** Values of a type other than the successful value's, or of two types when it has none. */
function wrongTypesFor(value: unknown): unknown[] {
	if (typeof value === "string") return [12345];
	if (typeof value === "number") return ["12"];
	if (typeof value === "boolean") return ["yes"];
	if (value === undefined) return [12345, "wrong"];
	return ["not-an-object"];
}

/** The arguments as the dispatcher receives them from the workerd adapter. */
function dispatchedArgs(op: PluginOperationName, args: Record<string, unknown>) {
	if (op === "media/upload" && Array.isArray(args.bytes)) {
		return { ...args, bytes: new Uint8Array(args.bytes) };
	}
	return args;
}

const OUT_OF_RANGE_LIMITS = [0, 101, 1.5];

interface InvalidInput {
	label: string;
	op: PluginOperationName;
	args: (fx: Fixture) => Record<string, unknown>;
	/** Whether the generated case reaches the transport with the same body. */
	viaWorkerd: boolean;
}

function firstSuccess(op: PluginOperationName): Case {
	const found = CASES.find((testCase) => testCase.op === op && testCase.expect === "ok");
	if (!found) throw new Error(`No successful case for ${op}`);
	return found;
}

/** Generated refusals, and the arguments that accept a wrong or out-of-range value. */
function generateInputCases(fx: Fixture) {
	const refused: InvalidInput[] = [];
	const lenient: string[] = [];
	for (const op of Object.keys(PLUGIN_OPERATIONS) as PluginOperationName[]) {
		const base = firstSuccess(op);
		const okArgs = base.args(fx);
		for (const [key, field] of Object.entries(inputShape(op))) {
			const refuse = (label: string, value: unknown) =>
				refused.push({
					label: `${op}: ${label}`,
					op,
					args: (inner) => {
						const args = { ...base.args(inner) };
						if (value === undefined) delete args[key];
						else args[key] = value;
						return args;
					},
					viaWorkerd: base.wire === undefined,
				});
			if (key in okArgs && !accepts(field, undefined)) refuse(`missing ${key}`, undefined);
			const wrongTypes = wrongTypesFor(okArgs[key]);
			const refusedTypes = wrongTypes.filter((wrong) => !accepts(field, wrong));
			if (refusedTypes.length === 0) lenient.push(`${op} ${key}: ${JSON.stringify(wrongTypes)}`);
			for (const wrong of refusedTypes) refuse(`${key} ${JSON.stringify(wrong)}`, wrong);
			if (key === "limit" && accepts(field, 50)) {
				for (const limit of OUT_OF_RANGE_LIMITS) {
					if (accepts(field, limit)) lenient.push(`${op} ${key}: ${limit}`);
					else refuse(`${key} ${limit}`, limit);
				}
			}
		}
		generateNestedCases(op, fx, refused, lenient);
	}
	return { refused, lenient };
}

/**
 * Each nested argument of an object the operation's successful cases pass,
 * given a value of the wrong type. The whole input is parsed, since some
 * operations check a nested argument after the others.
 */
function generateNestedCases(
	op: PluginOperationName,
	fx: Fixture,
	refused: InvalidInput[],
	lenient: string[],
) {
	const input = PLUGIN_OPERATIONS[op].input as unknown as FieldSchema;
	const seen = new Set<string>();
	for (const base of CASES.filter((c) => c.op === op && c.expect === "ok")) {
		const okArgs = base.args(fx);
		for (const [key, value] of Object.entries(okArgs)) {
			if (!isPlainObject(value) || !isDeclaredObject(op, key, value)) continue;
			for (const [sub, inner] of Object.entries(value)) {
				const path = `${key}.${sub}`;
				if (seen.has(path)) continue;
				seen.add(path);
				const withSub = (args: Record<string, unknown>, wrong: unknown) => ({
					...args,
					[key]: { ...(args[key] as Record<string, unknown>), [sub]: wrong },
				});
				const wrongTypes = wrongTypesFor(inner);
				const refusedTypes = wrongTypes.filter((wrong) => !accepts(input, withSub(okArgs, wrong)));
				if (refusedTypes.length === 0) {
					lenient.push(`${op} ${path}: ${JSON.stringify(wrongTypes)}`);
				}
				for (const wrong of refusedTypes) {
					refused.push({
						label: `${op}: ${path} ${JSON.stringify(wrong)}`,
						op,
						args: (seeded) => withSub(base.args(seeded), wrong),
						viaWorkerd: base.wire === undefined,
					});
				}
			}
		}
	}
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Whether the argument declares its nested keys: its schema drops or refuses one it does not declare. */
function isDeclaredObject(op: PluginOperationName, key: string, value: Record<string, unknown>) {
	const field = inputShape(op)[key];
	if (!field) return false;
	const parsed = field.safeParse({ ...value, [UNDECLARED]: "ignored" });
	return !parsed.success || (isPlainObject(parsed.data) && !(UNDECLARED in parsed.data));
}

/**
 * Arguments whose schema takes a value of any type, or a page size outside
 * 1–100: open values, request options the handler parses, arguments the
 * operation coerces, ignores or clamps, and `originHook`, which `content/create`
 * checks after the site write fence.
 */
const ACCEPTS_ANY_VALUE = [
	'kv/set value: ["not-an-object"]',
	'kv/compareAndSet value: ["12"]',
	"settings/set value: [12345]",
	"settings/compareAndSet value: [12345]",
	'storage/compareAndSet data: ["not-an-object"]',
	'storage/updateIf args: ["not-an-object"]',
	'storage/put data: ["not-an-object"]',
	'storage/query limit: ["12"]',
	"storage/query limit: 0",
	"storage/query limit: 101",
	"storage/query limit: 1.5",
	'storage/query cursor: [12345,"wrong"]',
	'content/list limit: ["12"]',
	"content/list limit: 0",
	"content/list limit: 101",
	"content/list limit: 1.5",
	'content/listRevisions options.limit: ["12"]',
	'content/create originHook: [12345,"wrong"]',
	"redirect/list limit: 0",
	"redirect/list limit: 101",
	"redirect/list limit: 1.5",
	'media/list limit: ["12"]',
	"media/list limit: 0",
	"media/list limit: 101",
	"media/list limit: 1.5",
	'http/fetch init: [12345,"wrong"]',
	'users/list role: ["12"]',
	'users/list limit: ["12"]',
	"users/list limit: 0",
	"users/list limit: 101",
	"users/list limit: 1.5",
	'users/list cursor: [12345,"wrong"]',
	'log data: ["not-an-object"]',
];

describe("plugin operation declared input", () => {
	it("declares an input schema for every operation", () => {
		const undeclared = Object.entries(PLUGIN_OPERATIONS)
			.filter(([, operation]) => typeof operation.input?.safeParse !== "function")
			.map(([op]) => op);
		expect(undeclared).toEqual([]);
	});

	it.each(["content/create", "content/update"] as const)(
		"%s ignores host attribution in data and refuses other unknown fields",
		async (op) => {
			const fx = fixture;
			const known = knownIds(fx);
			const base = firstSuccess(op);
			const dataIndex = op === "content/create" ? 1 : 2;
			const withData = (extra: Record<string, unknown>): Case => ({
				...base,
				args: (inner) => {
					const args = base.args(inner);
					return { ...args, data: { ...(args.data as Record<string, unknown>), ...extra } };
				},
				rpc: (inner) =>
					base
						.rpc(inner)
						.map((value, index) =>
							index === dataIndex ? { ...(value as Record<string, unknown>), ...extra } : value,
						),
			});

			const expected = mask(await viaWorkerd(base, fx), known);
			const attributed = withData({ author_id: "someone", primary_byline_id: "someone" });
			expect(mask(await viaWorkerd(attributed, fx), known)).toEqual(expected);
			expect(mask(await viaPluginBridge(attributed, fx), known)).toEqual(expected);

			const unknownField = await viaWorkerd(withData({ not_a_field: 1 }), fx);
			expect(unknownField).toEqual({
				reply: {
					error: {
						code: "VALIDATION_ERROR",
						message: "not_a_field: unknown field on collection 'post'",
					},
				},
				state: {},
			});
		},
	);

	it("records which arguments accept any value", () => {
		expect(generateInputCases(fixture).lenient).toEqual(ACCEPTS_ANY_VALUE);
	});

	it.each(Object.keys(PLUGIN_OPERATIONS) as PluginOperationName[])(
		"%s: ignores an undeclared argument and does not pass it on",
		async (op) => {
			const fx = fixture;
			const known = knownIds(fx);
			const base = firstSuccess(op);
			const withExtra: Case = {
				...base,
				args: (inner) => ({ ...base.args(inner), [UNDECLARED]: "ignored" }),
				wire: base.wire && ((inner) => ({ ...base.wire!(inner), [UNDECLARED]: "ignored" })),
			};

			const { input, dropped } = parsePluginOperationInput(
				op,
				dispatchedArgs(op, withExtra.args(fx)),
			);
			expect(input).not.toHaveProperty(UNDECLARED);
			expect(dropped).toEqual([UNDECLARED]);

			const expected = mask(await viaWorkerd(base, fx), known);
			expect(expected).toHaveProperty("reply.ok");
			expect(mask(await viaWorkerd(withExtra, fx), known)).toEqual(expected);
		},
	);

	it("has a pre-change message for every generated refusal", () => {
		const labels = generateInputCases(PLACEHOLDER_FIXTURE).refused.map(({ label }) => label);
		expect(labels.toSorted()).toEqual(Object.keys(PRE_CHANGE_MESSAGES).toSorted());
	});

	it.each(
		generateInputCases(PLACEHOLDER_FIXTURE).refused.map(
			(testCase) => [testCase.label, testCase] as const,
		),
	)("refuses %s with the message the operation has always reported", async (label, testCase) => {
		const fx = fixture;
		const expected = PRE_CHANGE_MESSAGES[label];
		let thrown: unknown;
		try {
			parsePluginOperationInput(testCase.op, dispatchedArgs(testCase.op, testCase.args(fx)));
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(expected?.type === "TypeError" ? TypeError : Error);
		const { message, code } = thrown as Error & { code?: string };
		expect({ message, code }).toEqual({ message: expected?.message, code: expected?.code });
		if (!testCase.viaWorkerd) return;
		const outcome = await viaWorkerd(
			{ name: testCase.label, op: testCase.op, args: testCase.args, rpc: () => [], expect: "ok" },
			fx,
		);
		expect(outcome).toEqual({
			reply: { error: { message: expected?.message, code: expected?.code } },
			state: {},
		});
	});
});
