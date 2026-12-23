/**
 * Content read endpoint authorization.
 *
 * content:read is granted to SUBSCRIBER so member-only published content can
 * be read via the admin API. Drafts, scheduled, trashed items, and editor
 * views (revisions, compare, preview-url) are gated on content:read_drafts
 * (CONTRIBUTOR+):
 *
 *   - GET /content/:c forces status=published for SUBSCRIBER, ignoring any
 *     caller-supplied status filter.
 *   - GET /content/:c/:id returns 404 to SUBSCRIBER for non-published items
 *     (404 to avoid leaking existence via status code).
 *   - /compare, /revisions, /trash, /preview-url require content:read_drafts.
 *   - /translations filters non-published locales out for SUBSCRIBER.
 */

import { Role, type RoleLevel } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import { describe, it, expect, vi } from "vitest";

import { GET as getItem } from "../../../src/astro/routes/api/content/[collection]/[id].js";
import { DELETE as deleteItem } from "../../../src/astro/routes/api/content/[collection]/[id].js";
import { GET as getCompare } from "../../../src/astro/routes/api/content/[collection]/[id]/compare.js";
import { DELETE as deletePermanent } from "../../../src/astro/routes/api/content/[collection]/[id]/permanent.js";
import { POST as postPreviewUrl } from "../../../src/astro/routes/api/content/[collection]/[id]/preview-url.js";
import { GET as getParents } from "../../../src/astro/routes/api/content/[collection]/[id]/references/[relation]/parents.js";
import { POST as restoreItem } from "../../../src/astro/routes/api/content/[collection]/[id]/restore.js";
import { GET as getRevisions } from "../../../src/astro/routes/api/content/[collection]/[id]/revisions.js";
import { DELETE as unscheduleItem } from "../../../src/astro/routes/api/content/[collection]/[id]/schedule.js";
import { GET as getTranslations } from "../../../src/astro/routes/api/content/[collection]/[id]/translations.js";
import { GET as getList } from "../../../src/astro/routes/api/content/[collection]/index.js";
import { GET as getTrash } from "../../../src/astro/routes/api/content/[collection]/trash.js";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

interface StubUser {
	id: string;
	role: RoleLevel;
}

const subscriber: StubUser = { id: "u-sub", role: Role.SUBSCRIBER };
const contributor: StubUser = { id: "u-con", role: Role.CONTRIBUTOR };
const author: StubUser = { id: "u-auth", role: Role.AUTHOR };
const editor: StubUser = { id: "u-edit", role: Role.EDITOR };
const admin: StubUser = { id: "u-admin", role: Role.ADMIN };

interface StubItem {
	id: string;
	type: string;
	slug: string | null;
	status: string;
	data: Record<string, unknown>;
	authorId: string | null;
	primaryBylineId: string | null;
	createdAt: string;
	updatedAt: string;
	publishedAt: string | null;
	scheduledAt: string | null;
	liveRevisionId: string | null;
	draftRevisionId: string | null;
	version: number;
	locale: string | null;
	translationGroup: string | null;
	liveData?: Record<string, unknown>;
}

function makeItem(partial: Partial<StubItem> & { id: string; status: string }): StubItem {
	return {
		type: "post",
		slug: partial.id,
		data: {},
		authorId: null,
		primaryBylineId: null,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		publishedAt: partial.status === "published" ? "2026-01-01T00:00:00Z" : null,
		scheduledAt: null,
		liveRevisionId: null,
		draftRevisionId: null,
		version: 1,
		locale: null,
		translationGroup: null,
		...partial,
	};
}

function buildEmdash(
	opts: {
		listItems?: StubItem[];
		getItem?: StubItem | null;
		translations?: Array<{
			id: string;
			status: string;
			locale: string | null;
			slug: string | null;
			updatedAt: string;
		}>;
		trashItems?: StubItem[];
		revisions?: Array<{ id: string }>;
		compare?: { hasChanges: boolean; live: unknown; draft: unknown };
	} = {},
) {
	const handleContentList = vi.fn(
		async (
			_collection: string,
			params: { status?: string; fieldFilters?: Record<string, unknown> },
		) => {
			const items = params.status
				? (opts.listItems ?? []).filter((i) => i.status === params.status)
				: (opts.listItems ?? []);
			return { success: true as const, data: { items, nextCursor: undefined } };
		},
	);

	const handleContentGet = vi.fn(async (_collection: string, _id: string) => {
		if (!opts.getItem) {
			return { success: false as const, error: { code: "NOT_FOUND", message: "not found" } };
		}
		return { success: true as const, data: { item: opts.getItem, _rev: "rev1" } };
	});

	// A slug names the first (default-locale) translation, as the handler resolves it.
	const handleContentTranslations = vi.fn(async (_collection: string, id: string) => {
		const translations = opts.translations ?? [];
		const entry = translations.find((t) => t.id === id) ?? translations[0];
		return {
			success: true as const,
			data: { entryId: entry?.id ?? id, translationGroup: "tg-1", translations },
		};
	});

	const handleContentListTrashed = vi.fn(async () => ({
		success: true as const,
		data: { items: opts.trashItems ?? [], nextCursor: undefined },
	}));

	const handleRevisionList = vi.fn(async () => ({
		success: true as const,
		data: { items: opts.revisions ?? [] },
	}));

	const handleContentCompare = vi.fn(async () => ({
		success: true as const,
		data: opts.compare ?? { hasChanges: false, live: null, draft: null },
	}));

	const handleContentPermanentDelete = vi.fn(async () => ({
		success: true as const,
		data: { deleted: true as const },
	}));
	const handleContentDelete = vi.fn(async () => ({
		success: true as const,
		data: { item: opts.getItem },
	}));
	const handleContentRestore = vi.fn(async () => ({
		success: true as const,
		data: { item: opts.getItem },
	}));
	const handleContentUnschedule = vi.fn(async () => ({
		success: true as const,
		data: { item: opts.getItem },
	}));

	const writeItem = opts.getItem ?? makeItem({ id: "p1", status: "draft" });

	const handleContentGetForWrite = vi.fn(async (_collection: string, id: string) => ({
		success: true as const,
		data: { item: { id: id === "hello" ? "resolved-id" : id }, _rev: "rev1" },
	}));
	return {
		// Routes treat a missing db as "runtime not initialized" (500 before any
		// permission check), so the mock carries one to exercise the authz path.
		db: {},
		handleContentList,
		handleContentGet,
		handleContentTranslations,
		handleContentListTrashed,
		handleRevisionList,
		handleContentCompare,
		handleContentPermanentDelete,
		handleContentGetForWrite,
		handleContentDelete,
		handleContentRestore,
		handleContentUnschedule,
		handleContentGetIncludingTrashed: vi.fn(async () => ({
			success: true as const,
			data: { item: writeItem },
		})),
	};
}

function ctx(opts: {
	user: StubUser | null;
	emdash: ReturnType<typeof buildEmdash>;
	params?: Record<string, string>;
	url?: string;
	request?: Request;
}): APIContext {
	const url = new URL(opts.url ?? "http://localhost/");
	return {
		params: opts.params ?? { collection: "post" },
		url,
		request: opts.request ?? new Request(url),
		locals: {
			user: opts.user,
			emdash: opts.emdash,
		},
		cache: { enabled: false, invalidate: vi.fn() },
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub for tests
	} as unknown as APIContext;
}

// ---------------------------------------------------------------------------
// LIST endpoint
// ---------------------------------------------------------------------------

describe("GET /content/:collection — subscriber drafts leak", () => {
	const items = [
		makeItem({ id: "draft-1", status: "draft" }),
		makeItem({ id: "pub-1", status: "published" }),
		makeItem({ id: "sched-1", status: "scheduled" }),
	];

	it("forces status=published filter for SUBSCRIBER", async () => {
		const emdash = buildEmdash({ listItems: items });
		const res = await getList(ctx({ user: subscriber, emdash }));
		expect(res.status).toBe(200);
		expect(emdash.handleContentList).toHaveBeenCalledWith(
			"post",
			expect.objectContaining({ status: "published" }),
		);
		const body = (await res.json()) as { data: { items: StubItem[] } };
		expect(body.data.items.map((i) => i.id)).toEqual(["pub-1"]);
	});

	it("rejects subscriber attempt to override status filter to draft", async () => {
		const emdash = buildEmdash({ listItems: items });
		const res = await getList(
			ctx({
				user: subscriber,
				emdash,
				url: "http://localhost/?status=draft",
			}),
		);
		expect(res.status).toBe(200);
		// The route must not honour ?status=draft for SUBSCRIBER — should still
		// be forced to published.
		expect(emdash.handleContentList).toHaveBeenCalledWith(
			"post",
			expect.objectContaining({ status: "published" }),
		);
		const body = (await res.json()) as { data: { items: StubItem[] } };
		expect(body.data.items.every((i) => i.status === "published")).toBe(true);
	});

	it("returns full set for CONTRIBUTOR (has read_drafts)", async () => {
		const emdash = buildEmdash({ listItems: items });
		const res = await getList(ctx({ user: contributor, emdash }));
		expect(res.status).toBe(200);
		// status param is undefined (caller-controlled), not forced
		const call = emdash.handleContentList.mock.calls[0]?.[1];
		expect(call?.status).toBeUndefined();
	});

	it("hides a published item's pending draft from SUBSCRIBER", async () => {
		const pending = makeItem({
			id: "pub-2",
			status: "published",
			draftRevisionId: "rev-2",
			version: 3,
		});
		const emdash = buildEmdash({ listItems: [pending] });
		const res = await getList(ctx({ user: subscriber, emdash }));
		expect(res.status).toBe(200);
		const body = (await res.json()) as { data: { items: StubItem[] } };
		expect(body.data.items.map((i) => i.id)).toEqual(["pub-2"]);
		expect(body.data.items[0]).not.toHaveProperty("draftRevisionId");
		expect(body.data.items[0]).not.toHaveProperty("version");
	});

	it("lists a published item's pending draft for CONTRIBUTOR", async () => {
		const pending = makeItem({
			id: "pub-2",
			status: "published",
			draftRevisionId: "rev-2",
			version: 3,
		});
		const emdash = buildEmdash({ listItems: [pending] });
		const res = await getList(ctx({ user: contributor, emdash }));
		expect(res.status).toBe(200);
		const body = (await res.json()) as { data: { items: StubItem[] } };
		expect(body.data.items[0]).toMatchObject({ draftRevisionId: "rev-2", version: 3 });
	});

	it("parses indexed field filters before calling the runtime", async () => {
		const emdash = buildEmdash({ listItems: items });
		const fieldFilters = encodeURIComponent(
			JSON.stringify({ priority: { in: ["urgent", "high"] }, resolved: false }),
		);
		const res = await getList(
			ctx({
				user: contributor,
				emdash,
				url: `http://localhost/?fieldFilters=${fieldFilters}`,
			}),
		);

		expect(res.status).toBe(200);
		expect(emdash.handleContentList).toHaveBeenCalledWith(
			"post",
			expect.objectContaining({
				fieldFilters: { priority: { in: ["urgent", "high"] }, resolved: false },
			}),
		);
	});
});

// ---------------------------------------------------------------------------
// GET single item
// ---------------------------------------------------------------------------

describe("GET /content/:collection/:id — subscriber drafts leak", () => {
	it("returns 404 to SUBSCRIBER fetching a draft", async () => {
		const emdash = buildEmdash({ getItem: makeItem({ id: "p1", status: "draft" }) });
		const res = await getItem(
			ctx({ user: subscriber, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(404);
	});

	it("returns 404 to SUBSCRIBER fetching a scheduled item", async () => {
		const emdash = buildEmdash({ getItem: makeItem({ id: "p1", status: "scheduled" }) });
		const res = await getItem(
			ctx({ user: subscriber, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(404);
	});

	it("allows SUBSCRIBER to fetch a published item", async () => {
		const emdash = buildEmdash({ getItem: makeItem({ id: "p1", status: "published" }) });
		const res = await getItem(
			ctx({ user: subscriber, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(200);
	});

	it("allows CONTRIBUTOR to fetch a draft", async () => {
		const emdash = buildEmdash({ getItem: makeItem({ id: "p1", status: "draft" }) });
		const res = await getItem(
			ctx({ user: contributor, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(200);
	});

	it("serves SUBSCRIBER the published values of an item with a pending draft", async () => {
		const emdash = buildEmdash({
			getItem: makeItem({
				id: "p1",
				status: "published",
				data: { title: "Unpublished edit" },
				liveData: { title: "Published title" },
				draftRevisionId: "rev-draft",
			}),
		});
		const res = await getItem(
			ctx({ user: subscriber, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { data: { item: Record<string, unknown>; _rev?: string } };
		expect(body.data.item.data).toEqual({ title: "Published title" });
		expect(body.data.item).not.toHaveProperty("liveData");
		expect(body.data.item).not.toHaveProperty("draftRevisionId");
		// Saving or discarding a draft advances `version`, and `_rev` encodes it.
		expect(body.data.item).not.toHaveProperty("version");
		expect(body.data).not.toHaveProperty("_rev");
	});

	it("serves CONTRIBUTOR the pending draft of a published item", async () => {
		const emdash = buildEmdash({
			getItem: makeItem({
				id: "p1",
				status: "published",
				data: { title: "Unpublished edit" },
				liveData: { title: "Published title" },
				draftRevisionId: "rev-draft",
			}),
		});
		const res = await getItem(
			ctx({ user: contributor, emdash, params: { collection: "post", id: "p1" } }),
		);
		const body = (await res.json()) as { data: { item: Record<string, unknown>; _rev?: string } };
		expect(body.data.item.data).toEqual({ title: "Unpublished edit" });
		expect(body.data.item.liveData).toEqual({ title: "Published title" });
		expect(body.data.item.draftRevisionId).toBe("rev-draft");
		expect(body.data.item.version).toBe(1);
		expect(body.data._rev).toBe("rev1");
	});
});

// ---------------------------------------------------------------------------
// Editor-only views — must require content:read_drafts
// ---------------------------------------------------------------------------

describe("editor-only content views require content:read_drafts", () => {
	it("denies SUBSCRIBER on /compare", async () => {
		const emdash = buildEmdash({ compare: { hasChanges: false, live: null, draft: null } });
		const res = await getCompare(
			ctx({ user: subscriber, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(403);
		expect(emdash.handleContentCompare).not.toHaveBeenCalled();
	});

	it("allows CONTRIBUTOR on /compare", async () => {
		const emdash = buildEmdash({ compare: { hasChanges: false, live: null, draft: null } });
		const res = await getCompare(
			ctx({ user: contributor, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(200);
	});

	it("denies SUBSCRIBER on /revisions", async () => {
		const emdash = buildEmdash({ revisions: [] });
		const res = await getRevisions(
			ctx({ user: subscriber, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(403);
		expect(emdash.handleRevisionList).not.toHaveBeenCalled();
	});

	it("denies SUBSCRIBER on /trash", async () => {
		const emdash = buildEmdash({ trashItems: [] });
		const res = await getTrash(ctx({ user: subscriber, emdash }));
		expect(res.status).toBe(403);
		expect(emdash.handleContentListTrashed).not.toHaveBeenCalled();
	});

	it("denies SUBSCRIBER on /preview-url POST", async () => {
		const emdash = buildEmdash({ getItem: makeItem({ id: "p1", status: "published" }) });
		const url = "http://localhost/";
		const res = await postPreviewUrl(
			ctx({
				user: subscriber,
				emdash,
				params: { collection: "post", id: "p1" },
				url,
				request: new Request(url, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: "{}",
				}),
			}),
		);
		expect(res.status).toBe(403);
		expect(emdash.handleContentGet).not.toHaveBeenCalled();
	});

	it("allows EDITOR on /trash", async () => {
		const emdash = buildEmdash({ trashItems: [] });
		const res = await getTrash(ctx({ user: editor, emdash }));
		expect(res.status).toBe(200);
	});
});

// ---------------------------------------------------------------------------
// Translations endpoint — must status-filter for SUBSCRIBER
// ---------------------------------------------------------------------------

describe("GET /content/:collection/:id/translations", () => {
	const translations = [
		{
			id: "t-en",
			locale: "en",
			slug: "p1",
			status: "published",
			updatedAt: "2026-01-01T00:00:00Z",
		},
		{ id: "t-fr", locale: "fr", slug: "p1", status: "draft", updatedAt: "2026-01-01T00:00:00Z" },
		{
			id: "t-de",
			locale: "de",
			slug: "p1",
			status: "scheduled",
			updatedAt: "2026-01-01T00:00:00Z",
		},
	];

	it("filters non-published translations for SUBSCRIBER", async () => {
		const emdash = buildEmdash({ translations });
		const res = await getTranslations(
			ctx({ user: subscriber, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			data: { translations: Array<{ id: string; status: string }> };
		};
		expect(body.data.translations.map((t) => t.id)).toEqual(["t-en"]);
	});

	it.each([
		{ entry: "a draft", id: "t-fr", status: 404 },
		{ entry: "a scheduled entry", id: "t-de", status: 404 },
		{ entry: "a published entry", id: "t-en", status: 200 },
	])("answers SUBSCRIBER asking for $entry with $status", async ({ id, status }) => {
		const emdash = buildEmdash({ translations });
		const res = await getTranslations(
			ctx({ user: subscriber, emdash, params: { collection: "post", id } }),
		);
		expect(res.status).toBe(status);
	});

	it("returns all translations for CONTRIBUTOR", async () => {
		const emdash = buildEmdash({ translations });
		const res = await getTranslations(
			ctx({ user: contributor, emdash, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			data: { translations: Array<{ id: string; status: string }> };
		};
		expect(body.data.translations).toHaveLength(3);
	});
});

// ---------------------------------------------------------------------------
// Content write routes propagate the authenticated actor to hook handlers.
// ---------------------------------------------------------------------------

describe("content write routes propagate the actor", () => {
	function writeCtx(emdash: ReturnType<typeof buildEmdash>, path: string, method: string) {
		const separator = path.includes("?") ? "&" : "?";
		const url = `http://localhost/_emdash/api/content/post/p1${path}${separator}overrideLock=true`;
		return ctx({
			user: editor,
			emdash,
			params: { collection: "post", id: "p1" },
			url,
			request: new Request(url, { method }),
		});
	}

	it("passes the actor to soft-delete", async () => {
		const emdash = buildEmdash({ getItem: makeItem({ id: "p1", status: "draft" }) });
		const res = await deleteItem(writeCtx(emdash, "", "DELETE"));
		expect(res.status).toBe(200);
		expect(emdash.handleContentDelete).toHaveBeenCalledWith("post", "p1", {
			actor: { id: editor.id, role: editor.role, source: "api" },
		});
	});

	it("passes the actor to restore", async () => {
		const emdash = buildEmdash({ getItem: makeItem({ id: "p1", status: "trashed" }) });
		const res = await restoreItem(writeCtx(emdash, "/restore", "POST"));
		expect(res.status).toBe(200);
		expect(emdash.handleContentRestore).toHaveBeenCalledWith("post", "p1", {
			actor: { id: editor.id, role: editor.role, source: "api" },
		});
	});

	it("passes the actor to unschedule", async () => {
		const emdash = buildEmdash({ getItem: makeItem({ id: "p1", status: "scheduled" }) });
		const res = await unscheduleItem(writeCtx(emdash, "/schedule", "DELETE"));
		expect(res.status).toBe(200);
		expect(emdash.handleContentUnschedule).toHaveBeenCalledWith("post", "p1", {
			actor: { id: editor.id, role: editor.role, source: "api" },
		});
	});
});

// ---------------------------------------------------------------------------
// DELETE /content/:collection/:id/permanent — must be ADMIN-only and gated on
// the content domain. Permanent deletion is irreversible and bypasses the
// trash safety net, so it sits at the same authorization tier as other
// destructive system actions (schema:manage, comments:delete, users:manage).
// Lower roles soft-delete via DELETE /:id (delete_own / delete_any); only
// ADMIN can empty the trash.
// ---------------------------------------------------------------------------

describe("DELETE /content/:collection/:id/permanent", () => {
	function permanentCtx(user: StubUser | null, emdash: ReturnType<typeof buildEmdash>) {
		const url = "http://localhost/";
		return ctx({
			user,
			emdash,
			params: { collection: "post", id: "p1" },
			url,
			request: new Request(url, { method: "DELETE" }),
		});
	}

	it("allows ADMIN to permanently delete (passes through to handler)", async () => {
		const emdash = buildEmdash();
		const res = await deletePermanent(permanentCtx(admin, emdash));
		expect(res.status).toBe(200);
		expect(emdash.handleContentPermanentDelete).toHaveBeenCalledWith("post", "p1", {
			id: admin.id,
			role: admin.role,
			source: "api",
		});
	});

	it("resolves a slug in the requested locale and deletes the resolved entry", async () => {
		const emdash = buildEmdash();
		const url = "http://localhost/?locale=de";
		const res = await deletePermanent(
			ctx({
				user: admin,
				emdash,
				params: { collection: "post", id: "hello" },
				url,
				request: new Request(url, { method: "DELETE" }),
			}),
		);
		expect(res.status).toBe(200);
		expect(emdash.handleContentGetForWrite).toHaveBeenCalledWith("post", "hello", "de", {
			includeTrashed: true,
		});
		expect(emdash.handleContentPermanentDelete).toHaveBeenCalledWith("post", "resolved-id", {
			id: admin.id,
			role: admin.role,
			source: "api",
		});
	});

	it("denies EDITOR (handler must not be called)", async () => {
		const emdash = buildEmdash();
		const res = await deletePermanent(permanentCtx(editor, emdash));
		expect(res.status).toBe(403);
		expect(emdash.handleContentPermanentDelete).not.toHaveBeenCalled();
	});

	it("denies AUTHOR (handler must not be called)", async () => {
		const emdash = buildEmdash();
		const res = await deletePermanent(permanentCtx(author, emdash));
		expect(res.status).toBe(403);
		expect(emdash.handleContentPermanentDelete).not.toHaveBeenCalled();
	});

	it("denies CONTRIBUTOR (handler must not be called)", async () => {
		const emdash = buildEmdash();
		const res = await deletePermanent(permanentCtx(contributor, emdash));
		expect(res.status).toBe(403);
		expect(emdash.handleContentPermanentDelete).not.toHaveBeenCalled();
	});

	it("denies SUBSCRIBER (handler must not be called)", async () => {
		const emdash = buildEmdash();
		const res = await deletePermanent(permanentCtx(subscriber, emdash));
		expect(res.status).toBe(403);
		expect(emdash.handleContentPermanentDelete).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// Uninitialized runtime (#2094)
// ---------------------------------------------------------------------------

describe("uninitialized runtime returns NOT_CONFIGURED, not UNAUTHORIZED", () => {
	// When runtime init fails, the middleware never sets locals.emdash and the
	// auth middleware never resolves a user — even for a valid token. The
	// routes must report the server fault (500) instead of blaming the
	// caller's credentials (401).
	const uninitialized = undefined as unknown as ReturnType<typeof buildEmdash>;

	it("GET /content/:collection → 500 NOT_CONFIGURED with no user", async () => {
		const res = await getList(ctx({ user: null, emdash: uninitialized }));
		expect(res.status).toBe(500);
		const body = (await res.json()) as { error: { code: string } };
		expect(body.error.code).toBe("NOT_CONFIGURED");
	});

	it("GET /content/:collection → 500 even for an authenticated admin", async () => {
		const res = await getList(ctx({ user: admin, emdash: uninitialized }));
		expect(res.status).toBe(500);
	});

	it("GET /content/:collection/:id → 500 NOT_CONFIGURED", async () => {
		const res = await getItem(
			ctx({ user: null, emdash: uninitialized, params: { collection: "post", id: "p1" } }),
		);
		expect(res.status).toBe(500);
		const body = (await res.json()) as { error: { code: string } };
		expect(body.error.code).toBe("NOT_CONFIGURED");
	});

	it("GET /content/:collection/trash → 500 NOT_CONFIGURED", async () => {
		const res = await getTrash(ctx({ user: null, emdash: uninitialized }));
		expect(res.status).toBe(500);
	});

	// A db-gated route (references) — the guard style differs from the
	// handler-presence checks above, so pin it separately.
	it("GET …/references/:relation/parents → 500 NOT_CONFIGURED", async () => {
		const url = "http://localhost/";
		const res = await getParents(
			ctx({
				user: admin,
				emdash: uninitialized,
				params: { collection: "post", id: "p1", relation: "rel" },
				url,
				request: new Request(url),
			}),
		);
		expect(res.status).toBe(500);
		const body = (await res.json()) as { error: { code: string } };
		expect(body.error.code).toBe("NOT_CONFIGURED");
	});

	// A handler-presence WRITE route — deletes must also blame the server, not
	// the caller's credentials, when the runtime never came up.
	it("DELETE …/:id/permanent → 500 NOT_CONFIGURED", async () => {
		const url = "http://localhost/";
		const res = await deletePermanent(
			ctx({
				user: null,
				emdash: uninitialized,
				params: { collection: "post", id: "p1" },
				url,
				request: new Request(url, { method: "DELETE" }),
			}),
		);
		expect(res.status).toBe(500);
		const body = (await res.json()) as { error: { code: string } };
		expect(body.error.code).toBe("NOT_CONFIGURED");
	});
});
