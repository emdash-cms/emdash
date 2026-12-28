import { Role } from "@emdash-cms/auth";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PUT as updateContent } from "../../../src/astro/routes/api/content/[collection]/[id].js";
import type { EmDashHandlers } from "../../../src/astro/types.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime, handlersFromRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const editor = { id: "schema-error-editor", role: Role.EDITOR };

describeEachDialect("content update schema read failures", (dialect) => {
	let ctx: DialectTestContext;
	let runtime: EmDashRuntime;
	let handlers: EmDashHandlers;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({ slug: "plain_posts", label: "Plain Posts", supports: [] });
		await registry.createField("plain_posts", {
			slug: "title",
			label: "Title",
			type: "string",
		});
		runtime = createTestRuntime(ctx.db);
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

	async function publishedPost() {
		const created = await runtime.handleContentCreate("post", {
			data: { title: "Live title" },
			slug: "live-post",
		});
		expect(created.success).toBe(true);
		if (!created.success) throw new Error(created.error.message);
		const published = await runtime.handleContentPublish("post", created.data.item.id);
		expect(published.success).toBe(true);
		return created.data.item.id;
	}

	async function snapshot(id: string) {
		const item = await new ContentRepository(ctx.db).findById("post", id);
		const revisions = await ctx.db
			.selectFrom("revisions")
			.selectAll()
			.where("entry_id", "=", id)
			.orderBy("id")
			.execute();
		return { item, revisions };
	}

	it.each([{ slug: "draft-post", data: { title: "Draft title" } }, { slug: "draft-post" }])(
		"refuses a save without changing live content or revisions when schema loading fails: %j",
		async (body) => {
			const id = await publishedPost();
			const before = await snapshot(id);
			const error = new Error("transient schema database failure");
			const logged = vi.spyOn(console, "error").mockImplementation(() => {});
			vi.spyOn(SchemaRegistry.prototype, "getCollectionWithFields").mockRejectedValueOnce(error);

			const response = await put("post", id, body);

			expect(response.status).toBe(500);
			expect(await response.json()).toEqual({
				success: false,
				error: { code: "CONTENT_UPDATE_ERROR", message: "Failed to update content" },
			});
			expect(logged).toHaveBeenCalledWith("Content update error:", error);
			expect(await snapshot(id)).toEqual(before);

			const retry = await put("post", id, body);
			expect(retry.status).toBe(200);
			const afterRetry = await snapshot(id);
			expect(afterRetry.item).toMatchObject({ slug: "live-post", status: "published" });
			expect(afterRetry.item?.data).toEqual({ title: "Live title" });
			expect(afterRetry.item?.draftRevisionId).toBeTruthy();
			expect(afterRetry.revisions).toHaveLength(before.revisions.length + 1);
			const content = await new SchemaRegistry(ctx.db).getField("post", "content");
			if (!content) throw new Error("Missing content field");
			expect(JSON.parse(afterRetry.revisions.at(-1)!.data)).toEqual({
				title: body.data?.title ?? "Live title",
				_emptyFields: { [content.id]: null },
				_slug: "draft-post",
			});
		},
	);

	it("refuses a references-only save when the schema read fails", async () => {
		const id = await publishedPost();
		const before = await snapshot(id);
		const error = new Error("references schema read failed");
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(SchemaRegistry.prototype, "getCollectionWithFields").mockRejectedValueOnce(error);

		const response = await put("post", id, { references: {} });

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({
			success: false,
			error: { code: "CONTENT_UPDATE_ERROR", message: "Failed to update content" },
		});
		expect(logged).toHaveBeenCalledWith("Content update error:", error);
		expect(await snapshot(id)).toEqual(before);
	});

	it("refuses a data save for a collection without revisions when the schema read fails", async () => {
		const created = await runtime.handleContentCreate("plain_posts", {
			data: { title: "Plain title" },
			slug: "plain-post",
		});
		expect(created.success).toBe(true);
		if (!created.success) throw new Error(created.error.message);
		const before = await new ContentRepository(ctx.db).findById(
			"plain_posts",
			created.data.item.id,
		);
		const error = new Error("plain collection schema read failed");
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(SchemaRegistry.prototype, "getCollectionWithFields").mockRejectedValueOnce(error);

		const response = await put("plain_posts", created.data.item.id, {
			data: { title: "Changed plain title" },
		});

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({
			success: false,
			error: { code: "CONTENT_UPDATE_ERROR", message: "Failed to update content" },
		});
		expect(logged).toHaveBeenCalledWith("Content update error:", error);
		expect(
			await new ContentRepository(ctx.db).findById("plain_posts", created.data.item.id),
		).toEqual(before);
	});
});
