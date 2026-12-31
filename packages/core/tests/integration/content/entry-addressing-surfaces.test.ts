/**
 * Every surface that writes to an entry named by caller input resolves that
 * name the same way: REST, `EmDashClient` (and so the CLI), MCP, and the plugin
 * bridge. Each case runs the same fixture through every surface and expects the
 * same entry, or NOT_FOUND.
 */

import { Role } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { encodeRev } from "../../../src/api/rev.js";
import { POST as publishRoute } from "../../../src/astro/routes/api/content/[collection]/[id]/publish.js";
import { POST as restoreRoute } from "../../../src/astro/routes/api/content/[collection]/[id]/restore.js";
import { EmDashApiError, EmDashClient } from "../../../src/client/index.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import {
	connectMcpHarness,
	createTestRuntime,
	extractText,
	handlersFromRuntime,
	type McpHarness,
} from "../../utils/mcp-runtime.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

const ADMIN = { id: "user_admin", role: Role.ADMIN };
const NOT_FOUND = "NOT_FOUND";
const AMBIGUOUS = "AMBIGUOUS_LOCALE";
const ID_SHAPED_SLUG = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

type Action = "publish" | "restore";

interface Row {
	label: string;
	slug: string;
	locale: string;
	trashed?: boolean;
}

interface Ref {
	/** A literal identifier, or the label of a fixture row to address by its ID. */
	id: string | { label: string };
	locale?: string;
	expected: string;
}

interface Case {
	name: string;
	rows: Row[];
	action: Action;
	refs: Ref[];
}

const CASES: Case[] = [
	{
		name: "one slug in the default locale and in another",
		rows: [
			{ label: "en", slug: "shared", locale: "en" },
			{ label: "fr", slug: "shared", locale: "fr" },
		],
		action: "publish",
		refs: [
			{ id: "shared", expected: AMBIGUOUS },
			{ id: "shared", locale: "fr", expected: "fr" },
			{ id: { label: "fr" }, expected: "fr" },
		],
	},
	{
		name: "a slug only outside the default locale",
		rows: [{ label: "fr", slug: "ailleurs", locale: "fr" }],
		action: "publish",
		refs: [
			{ id: "ailleurs", expected: "fr" },
			{ id: "ailleurs", locale: "fr", expected: "fr" },
		],
	},
	{
		name: "a slug that parses as an entry ID",
		rows: [{ label: "legacy", slug: ID_SHAPED_SLUG, locale: "en" }],
		action: "publish",
		refs: [
			{ id: ID_SHAPED_SLUG, expected: NOT_FOUND },
			{ id: { label: "legacy" }, expected: "legacy" },
		],
	},
	{
		name: "a trashed and a live row with one slug",
		rows: [
			{ label: "en", slug: "retour", locale: "en", trashed: true },
			{ label: "fr", slug: "retour", locale: "fr" },
		],
		action: "restore",
		refs: [
			{ id: "retour", expected: "en" },
			{ id: "retour", locale: "en", expected: "en" },
			{ id: "retour", locale: "fr", expected: "CONFLICT" },
			{ id: { label: "en" }, expected: "en" },
		],
	},
];

interface Fixture {
	db: Kysely<Database>;
	runtime: EmDashRuntime;
	ids: Map<string, string>;
	/** The row whose revision token a surface that needs one sends. */
	revLabel: string;
}

/** Runs `action` on the entry `id` names; returns the error code it failed with, if any. */
type Surface = (
	fixture: Fixture,
	action: Action,
	id: string,
	locale: string | undefined,
) => Promise<string | undefined>;

function routeContext(fixture: Fixture, collection: string, id: string, url: URL): APIContext {
	return {
		params: { collection, id },
		request: new Request(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		}),
		url,
		locals: { emdash: handlersFromRuntime(fixture.runtime), user: ADMIN },
		cache: { enabled: false },
	} as unknown as APIContext;
}

async function errorCode(response: Response): Promise<string | undefined> {
	if (response.ok) return undefined;
	const body = (await response.json()) as { error?: { code?: string } };
	return body.error?.code ?? `HTTP_${response.status}`;
}

const ROUTES = { publish: publishRoute, restore: restoreRoute };

const rest: Surface = async (fixture, action, id, locale) => {
	const url = new URL(`http://localhost/_emdash/api/content/post/${id}/${action}`);
	if (locale) url.searchParams.set("locale", locale);
	return errorCode(await ROUTES[action](routeContext(fixture, "post", id, url)));
};

const MCP_ERROR_CODE = /^\[([A-Z_]+)\]/;

const ROUTE_PATH = /^\/_emdash\/api\/content\/([^/]+)\/([^/]+)\/(publish|restore)$/;

const client: Surface = async (fixture, action, id, locale) => {
	const emdash = new EmDashClient({
		baseUrl: "http://localhost",
		interceptors: [
			async (request) => {
				const url = new URL(request.url);
				const match = ROUTE_PATH.exec(url.pathname);
				if (!match) throw new Error(`Unexpected request: ${url.pathname}`);
				const [, collection, entryId, routeAction] = match;
				const context = routeContext(fixture, collection!, decodeURIComponent(entryId!), url);
				return ROUTES[routeAction as Action](context);
			},
		],
	});
	try {
		await emdash[action]("post", id, { locale });
		return undefined;
	} catch (error) {
		if (error instanceof EmDashApiError) return error.code;
		throw error;
	}
};

let harness: McpHarness | undefined;

const mcp: Surface = async (fixture, action, id, locale) => {
	harness ??= await connectMcpHarness({ db: fixture.db, userId: ADMIN.id, userRole: ADMIN.role });
	const revRow = await new ContentRepository(fixture.db).findByIdIncludingTrashed(
		"post",
		fixture.ids.get(fixture.revLabel)!,
	);
	const result = await harness.client.callTool({
		name: action === "publish" ? "content_publish" : "content_restore",
		arguments: {
			collection: "post",
			id,
			...(locale ? { locale } : {}),
			...(action === "publish" ? { _rev: encodeRev(revRow!) } : {}),
		},
	});
	if (!result.isError) return undefined;
	const text = extractText(result);
	return MCP_ERROR_CODE.exec(text)?.[1] ?? text;
};

const bridge: Surface = async (fixture, action, id) => {
	const { contentActions } = EmDashRuntime.sandboxContentCallbacks(() => fixture.runtime);
	try {
		const current =
			action === "publish"
				? await contentActions.getVersioned!("entry-test", "post", id)
				: await contentActions.getTrashedVersioned!("entry-test", "post", id);
		if (!current) return NOT_FOUND;
		await contentActions[action]!("entry-test", "post", id, { _rev: current._rev });
		return undefined;
	} catch (error) {
		const code = (error as { code?: string }).code;
		return code ?? String(error);
	}
};

const SURFACES: Array<{ name: string; surface: Surface; takesLocale: boolean }> = [
	{ name: "REST", surface: rest, takesLocale: true },
	{ name: "EmDashClient", surface: client, takesLocale: true },
	{ name: "MCP", surface: mcp, takesLocale: true },
	{ name: "plugin bridge", surface: bridge, takesLocale: false },
];

async function seed(db: Kysely<Database>, rows: Row[]): Promise<Map<string, string>> {
	const repo = new ContentRepository(db);
	const ids = new Map<string, string>();
	for (const row of rows) {
		const item = await repo.create({
			type: "post",
			slug: `${row.label}-${row.locale}-fixture`,
			locale: row.locale,
			data: { title: row.label },
			authorId: ADMIN.id,
		});
		// Set afterwards: a new slug may not parse as an entry ID, but a row that
		// already holds one keeps it.
		await sql`UPDATE ec_post SET slug = ${row.slug} WHERE id = ${item.id}`.execute(db);
		if (row.trashed) await repo.delete("post", item.id);
		ids.set(row.label, item.id);
	}
	return ids;
}

/** The label of the row the action changed, or the surface's error code. */
async function outcome(
	fixture: Fixture,
	action: Action,
	before: Map<string, { status: string; deletedAt: string | null }>,
	error: string | undefined,
): Promise<string> {
	const repo = new ContentRepository(fixture.db);
	const changed: string[] = [];
	for (const [label, id] of fixture.ids) {
		const row = await repo.findByIdIncludingTrashed("post", id);
		const was = before.get(label)!;
		if (action === "publish" && row?.status === "published" && was.status !== "published") {
			changed.push(label);
		}
		if (action === "restore" && row?.deletedAt === null && was.deletedAt !== null) {
			changed.push(label);
		}
	}
	if (changed.length > 0) return changed.join(",");
	return error ?? "NO_CHANGE";
}

describe("entry addressing is the same on every write surface", () => {
	let fixture: Fixture;

	beforeEach(() => {
		harness = undefined;
	});

	afterEach(async () => {
		if (harness) await harness.cleanup();
		harness = undefined;
		if (fixture) await teardownTestDatabase(fixture.db);
	});

	for (const testCase of CASES) {
		for (const { name, surface, takesLocale } of SURFACES) {
			for (const ref of testCase.refs) {
				if (ref.locale && !takesLocale) continue;
				const target = typeof ref.id === "string" ? ref.id : `the ID of "${ref.id.label}"`;
				const label = `${testCase.name}: ${name} ${testCase.action} ${target}${ref.locale ? ` in ${ref.locale}` : ""} -> ${ref.expected}`;
				it(label, async () => {
					const db = await setupTestDatabaseWithCollections();
					const ids = await seed(db, testCase.rows);
					const revLabel = ids.has(ref.expected) ? ref.expected : testCase.rows[0]!.label;
					fixture = { db, runtime: createTestRuntime(db), ids, revLabel };
					const repo = new ContentRepository(db);
					const before = new Map<string, { status: string; deletedAt: string | null }>();
					for (const [rowLabel, id] of ids) {
						const row = await repo.findByIdIncludingTrashed("post", id);
						before.set(rowLabel, { status: row!.status, deletedAt: row!.deletedAt });
					}
					const id = typeof ref.id === "string" ? ref.id : ids.get(ref.id.label)!;

					const error = await surface(fixture, testCase.action, id, ref.locale);

					expect(await outcome(fixture, testCase.action, before, error)).toBe(ref.expected);
				});
			}
		}
	}
});

describe("plugin trash actions", () => {
	let db: Kysely<Database>;

	afterEach(async () => {
		if (db) await teardownTestDatabase(db);
	});

	it("treat a slug that only live entries hold as missing", async () => {
		db = await setupTestDatabaseWithCollections();
		await seed(db, [
			{ label: "en", slug: "vivant", locale: "en" },
			{ label: "fr", slug: "vivant", locale: "fr" },
		]);
		const runtime = createTestRuntime(db);
		const { contentActions } = EmDashRuntime.sandboxContentCallbacks(() => runtime);

		expect(await contentActions.getTrashedVersioned!("entry-test", "post", "vivant")).toBeNull();
		await expect(
			contentActions.restore!("entry-test", "post", "vivant", { _rev: "unused" }),
		).rejects.toMatchObject({ code: NOT_FOUND });
	});
});
