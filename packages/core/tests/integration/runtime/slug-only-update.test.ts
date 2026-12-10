import { Role } from "@emdash-cms/auth";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PUT as updateContent } from "../../../src/astro/routes/api/content/[collection]/[id].js";
import type { EmDashHandlers } from "../../../src/astro/types.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { ContentSaveRejectedError } from "../../../src/plugins/save-rejection.js";
import type { ContentHookEvent } from "../../../src/plugins/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime, handlersFromRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const editor = { id: "slug-update-editor", role: Role.EDITOR };

describeEachDialect("slug-only content updates", (dialect) => {
	let ctx: DialectTestContext;
	let runtime: EmDashRuntime;
	let handlers: EmDashHandlers;
	let saveEvents: ContentHookEvent[];
	let rejectSave: boolean;
	let hookSlug: string | undefined;
	let rejectPublish: boolean;
	let publishCalls: number;
	let publishedSlugs: unknown[];

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		const registry = new SchemaRegistry(ctx.db);
		await registry.updateCollection("post", {
			supports: ["drafts", "revisions"],
			urlPattern: "/posts/{slug}",
		});
		saveEvents = [];
		rejectSave = false;
		hookSlug = undefined;
		rejectPublish = false;
		publishCalls = 0;
		publishedSlugs = [];
		runtime = createTestRuntime(ctx.db, {
			plugins: [
				definePlugin({
					id: "slug-save-policy",
					version: "1.0.0",
					capabilities: ["content:read", "content:write", "hooks.content-policy:register"],
					hooks: {
						"content:beforeSave": async (event) => {
							saveEvents.push(event);
							if (rejectSave) throw new ContentSaveRejectedError("Save refused");
							if (hookSlug !== undefined) return { ...event.content, slug: hookSlug };
						},
						"content:beforePublish": async (event) => {
							publishCalls++;
							publishedSlugs.push(event.content.slug);
							if (rejectPublish) return { cancel: true, reason: "Publish refused" };
						},
					},
				}),
			],
		});
		handlers = handlersFromRuntime(runtime);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownForDialect(ctx);
	});

	async function put(collection: string, id: string, body: Record<string, unknown>) {
		return updateContent({
			params: { collection, id },
			request: new Request(`http://localhost/_emdash/api/content/${collection}/${id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
			locals: { emdash: handlers, user: editor },
			cache: { enabled: true, invalidate: vi.fn() },
		} as unknown as Parameters<typeof updateContent>[0]);
	}

	async function published(collection = "post", slug = "live-post") {
		const created = await runtime.handleContentCreate(collection, {
			data: { title: "Live title" },
			slug,
		});
		expect(created.success).toBe(true);
		if (!created.success) throw new Error(created.error.message);
		const result = await runtime.handleContentPublish(collection, created.data.item.id);
		expect(result.success).toBe(true);
		return created.data.item.id;
	}

	async function state(collection: string, id: string) {
		const item = await new ContentRepository(ctx.db).findById(collection, id);
		const revisions = await ctx.db
			.selectFrom("revisions")
			.selectAll()
			.where("entry_id", "=", id)
			.orderBy("id")
			.execute();
		const redirects = await ctx.db.selectFrom("_emdash_redirects").selectAll().execute();
		return { item, revisions, redirects };
	}

	it("stages a slug-only update until publish", async () => {
		const id = await published();
		const before = await state("post", id);
		saveEvents = [];
		publishCalls = 0;
		const response = await put("post", id, { slug: "moved-post" });
		const body = await response.json();

		expect(response.status).toBe(200);
		expect(body.data.item.slug).toBe("live-post");
		expect(body.data.item.draftRevisionId).toBeTruthy();
		const staged = await state("post", id);
		expect(staged.item).toMatchObject({
			slug: "live-post",
			data: { title: "Live title" },
			liveRevisionId: before.item?.liveRevisionId,
		});
		expect(staged.item?.draftRevisionId).toBeTruthy();
		expect(JSON.parse(staged.revisions.at(-1)!.data)).toMatchObject({ _slug: "moved-post" });
		expect(staged.redirects).toHaveLength(0);
		expect(saveEvents).toHaveLength(1);
		expect(saveEvents[0]).toMatchObject({ id, isNew: false, locale: "en" });
		expect(saveEvents[0]?.content).toEqual({});
		expect(publishCalls).toBe(0);

		const publishedResult = await runtime.handleContentPublish("post", id);
		expect(publishedResult.success).toBe(true);
		expect(publishCalls).toBe(1);
		const after = await state("post", id);
		expect(after.item).toMatchObject({ slug: "moved-post", draftRevisionId: null });
		expect(after.redirects).toHaveLength(1);
		expect(after.redirects[0]).toMatchObject({
			source: "/posts/live-post",
			destination: "/posts/moved-post",
		});
	});

	it("preserves the internal save-hook bypass while staging a slug-only save", async () => {
		const id = await published();
		saveEvents = [];
		rejectSave = true;

		const result = await runtime.handleContentUpdate(
			"post",
			id,
			{ slug: "internal-draft" },
			{ skipSaveHooks: true },
		);

		expect(result.success).toBe(true);
		expect(saveEvents).toHaveLength(0);
		const current = await state("post", id);
		expect(current.item?.slug).toBe("live-post");
		expect(JSON.parse(current.revisions.at(-1)!.data)).toMatchObject({ _slug: "internal-draft" });
		expect(current.redirects).toHaveLength(0);
	});

	it("stages a slug returned by a save hook instead of moving the live URL", async () => {
		const id = await published();
		hookSlug = "hook-draft";

		expect((await put("post", id, { slug: "requested-draft" })).status).toBe(200);

		const current = await state("post", id);
		expect(current.item?.slug).toBe("live-post");
		expect(JSON.parse(current.revisions.at(-1)!.data)).toMatchObject({ _slug: "hook-draft" });
		expect(current.redirects).toHaveLength(0);
	});

	it("does not write a slug or revision when beforeSave rejects", async () => {
		const id = await published();
		const before = await state("post", id);
		rejectSave = true;
		const response = await put("post", id, { slug: "refused-post" });
		expect(response.status).toBe(422);
		expect(await response.json()).toMatchObject({ error: { code: "SAVE_REJECTED" } });
		expect(await state("post", id)).toEqual(before);
	});

	it("keeps the live URL unchanged when beforePublish rejects the staged slug", async () => {
		const id = await published();
		rejectPublish = true;
		expect((await put("post", id, { slug: "refused-post" })).status).toBe(200);
		const result = await runtime.handleContentPublish("post", id);
		expect(result).toMatchObject({ success: false, error: { code: "PUBLISH_REJECTED" } });
		const current = await state("post", id);
		expect(current.item?.slug).toBe("live-post");
		expect(current.item?.draftRevisionId).toBeTruthy();
		expect(current.redirects).toHaveLength(0);
	});

	it("merges a slug-only save into an existing draft", async () => {
		const id = await published();
		expect(
			(await put("post", id, { data: { title: "Draft title" }, slug: "first-post" })).status,
		).toBe(200);
		expect((await put("post", id, { slug: "second-post" })).status).toBe(200);
		const current = await state("post", id);
		expect(current.item?.data).toMatchObject({ title: "Live title" });
		expect(JSON.parse(current.revisions.at(-1)!.data)).toMatchObject({
			title: "Draft title",
			_slug: "second-post",
		});
		expect(current.redirects).toHaveLength(0);
	});

	it("changes the slug immediately for a collection without revisions", async () => {
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({
			slug: "plain_posts",
			label: "Plain Posts",
			supports: [],
			urlPattern: "/posts/{slug}",
		});
		await registry.createField("plain_posts", { slug: "title", label: "Title", type: "string" });
		const id = await published("plain_posts", "plain-post");
		saveEvents = [];
		const response = await put("plain_posts", id, { slug: "plain-moved" });
		expect(response.status).toBe(200);
		expect(saveEvents).toHaveLength(1);
		expect(saveEvents[0]).toMatchObject({ collection: "plain_posts", id });
		expect(saveEvents[0]?.content).toEqual({});
		const current = await state("plain_posts", id);
		expect(current.item).toMatchObject({ slug: "plain-moved", draftRevisionId: null });
		expect(current.redirects).toHaveLength(1);
		expect(current.redirects[0]).toMatchObject({
			source: "/posts/plain-post",
			destination: "/posts/plain-moved",
		});
	});

	it.each([{ slug: null }, { slug: null, data: { title: "Draft title" } }])(
		"clears a non-routable entry's slug only on publish: %j",
		async (body) => {
			await new SchemaRegistry(ctx.db).updateCollection("post", { routable: false });
			const id = await published();
			const before = await state("post", id);

			const response = await put("post", id, body);

			expect(response.status).toBe(200);
			const staged = await state("post", id);
			expect(staged.item).toMatchObject({
				slug: "live-post",
				liveRevisionId: before.item?.liveRevisionId,
			});
			expect(JSON.parse(staged.revisions.at(-1)!.data)).toMatchObject({ _slug: null });
			expect(staged.redirects).toHaveLength(0);
			const draft = await runtime.handleContentGet("post", id, undefined, undefined, {
				includeStagedSlug: true,
			});
			expect(draft).toMatchObject({ success: true, data: { item: { slug: null } } });
			const saved = await runtime.handleContentUpdate("post", id, { slug: null });
			expect(saved).toMatchObject({ success: true, saved: { slug: null } });

			expect((await runtime.handleContentPublish("post", id)).success).toBe(true);
			expect(publishedSlugs.at(-1)).toBeNull();
			const after = await state("post", id);
			expect(after.item).toMatchObject({ slug: null, draftRevisionId: null });
			expect(after.redirects).toHaveLength(0);
		},
	);

	it("refuses to publish a cleared slug on a routable entry", async () => {
		const id = await published();
		expect((await put("post", id, { slug: null })).status).toBe(200);
		const before = await state("post", id);
		const result = await runtime.handleContentPublish("post", id);
		expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
		expect(publishedSlugs.at(-1)).toBeNull();
		expect(await state("post", id)).toEqual(before);
	});

	it("still clears a non-routable entry's slug without revisions", async () => {
		await new SchemaRegistry(ctx.db).updateCollection("post", {
			supports: [],
			routable: false,
		});
		const id = await published();
		const response = await put("post", id, { slug: null });
		expect(response.status).toBe(200);
		const after = await state("post", id);
		expect(after.item).toMatchObject({ slug: null, draftRevisionId: null });
		expect(after.redirects).toHaveLength(0);
	});

	it("does not create a draft for a no-op slug save", async () => {
		const id = await published();
		const response = await put("post", id, { slug: "live-post" });
		expect(response.status).toBe(200);
		const current = await state("post", id);
		expect(current.item?.draftRevisionId).toBeNull();
		expect(current.redirects).toHaveLength(0);
	});

	it("rejects a stale slug save without changing the draft", async () => {
		const id = await published();
		const initial = await put("post", id, { data: { title: "Draft title" }, slug: "first-post" });
		const initialBody = await initial.json();
		const first = await put("post", id, { slug: "second-post" });
		expect(first.status).toBe(200);
		const conflict = await put("post", id, { slug: "stale-post", _rev: initialBody.data._rev });
		expect(conflict.status).toBe(409);
		const current = await state("post", id);
		expect(current.item?.data).toMatchObject({ title: "Live title" });
		expect(JSON.parse(current.revisions.at(-1)!.data)).toMatchObject({ _slug: "second-post" });
	});
});
