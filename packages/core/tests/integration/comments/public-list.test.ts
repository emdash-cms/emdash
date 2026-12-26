import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handleCommentList } from "../../../src/api/handlers/comments.js";
import { GET as listComments } from "../../../src/astro/routes/api/comments/[collection]/[contentId]/index.js";
import { CommentRepository } from "../../../src/database/repositories/comment.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("public comment list", (dialect) => {
	let ctx: DialectTestContext;
	let content: ContentRepository;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		content = new ContentRepository(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function createPost(id: string, status: "draft" | "published", withComment = true) {
		await content.create({
			id,
			type: "post",
			slug: id,
			data: { title: id },
			status,
			publishedAt: status === "published" ? new Date().toISOString() : undefined,
		});
		if (withComment) {
			await new CommentRepository(ctx.db).create({
				collection: "post",
				contentId: id,
				authorName: "Dana",
				authorEmail: "dana@example.net",
				body: `comment on ${id}`,
				status: "approved",
			});
		}
	}

	async function seedComments(contentId: string, total: number) {
		const createdAt = "2024-01-01T00:00:00.000Z";
		const rows = Array.from({ length: total }, (_, index) => ({
			id: `comment-${String(index).padStart(3, "0")}`,
			collection: "post",
			content_id: contentId,
			parent_id: index === 0 ? null : "comment-000",
			author_name: "Dana",
			author_email: "dana@example.net",
			author_user_id: null,
			body: `comment-${index}`,
			status: "approved" as const,
			ip_hash: "private-ip-hash",
			user_agent: "private-user-agent",
			moderation_metadata: JSON.stringify({ private: true }),
			created_at: createdAt,
			updated_at: createdAt,
		}));

		for (let offset = 0; offset < rows.length; offset += 50) {
			await ctx.db
				.insertInto("_emdash_comments")
				.values(rows.slice(offset, offset + 50))
				.execute();
		}
		return rows.map((row) => row.id);
	}

	const notFound = { success: false, error: { code: "NOT_FOUND", message: "Content not found" } };

	describe("handleCommentList", () => {
		it.each([100, 101, 231, 500, 501])(
			"returns the threaded comments up to the 500-comment cap for %i approved comments",
			async (total) => {
				await createPost("post-threaded", "published", false);
				const expectedIds = await seedComments("post-threaded", total);

				const result = await handleCommentList(ctx.db, "post", "post-threaded", {
					threaded: true,
				});
				expect(result.success).toBe(true);
				if (!result.success) return;

				const returned = result.data.items.flatMap((comment) => [
					comment,
					...(comment.replies ?? []),
				]);
				const expectedCount = Math.min(total, 500);
				expect(result.data.total).toBe(total);
				expect(result.data.nextCursor).toBeUndefined();
				expect(result.data.items).toHaveLength(1);
				expect(result.data.items[0].replies).toHaveLength(expectedCount - 1);
				expect(returned).toHaveLength(expectedCount);
				expect(new Set(returned.map((comment) => comment.id)).size).toBe(expectedCount);
				expect(returned.map((comment) => comment.id)).toEqual(expectedIds.slice(0, expectedCount));
				for (const comment of returned) {
					expect(comment).not.toHaveProperty("authorEmail");
					expect(comment).not.toHaveProperty("ipHash");
					expect(comment).not.toHaveProperty("userAgent");
					expect(comment).not.toHaveProperty("moderationMetadata");
				}
			},
		);

		it("excludes unapproved comments and comments for other content", async () => {
			await createPost("post-filtered", "published", false);
			const expectedIds = await seedComments("post-filtered", 101);
			const repo = new CommentRepository(ctx.db);
			await repo.create({
				collection: "post",
				contentId: "post-filtered",
				authorName: "Dana",
				authorEmail: "dana@example.net",
				body: "pending",
				status: "pending",
			});
			await repo.create({
				collection: "post",
				contentId: "other-content",
				authorName: "Dana",
				authorEmail: "dana@example.net",
				body: "other content",
				status: "approved",
			});
			await repo.create({
				collection: "other",
				contentId: "post-filtered",
				authorName: "Dana",
				authorEmail: "dana@example.net",
				body: "other collection",
				status: "approved",
			});

			const result = await handleCommentList(ctx.db, "post", "post-filtered", { threaded: true });
			expect(result.success).toBe(true);
			if (!result.success) return;
			const returned = result.data.items.flatMap((comment) => [
				comment,
				...(comment.replies ?? []),
			]);
			expect(result.data.total).toBe(101);
			expect(returned.map((comment) => comment.id)).toEqual(expectedIds);
		});

		it("returns an empty result for threaded and unthreaded lists", async () => {
			await createPost("post-empty", "published", false);
			for (const threaded of [false, true]) {
				const result = await handleCommentList(ctx.db, "post", "post-empty", { threaded });
				expect(result).toEqual({
					success: true,
					data: { items: [], nextCursor: undefined, total: 0 },
				});
			}
		});

		it("continues an unthreaded list with its cursor", async () => {
			await createPost("post-cursor", "published", false);
			const expectedIds = await seedComments("post-cursor", 101);
			const first = await handleCommentList(ctx.db, "post", "post-cursor", { limit: 100 });
			expect(first.success).toBe(true);
			if (!first.success) return;
			expect(first.data.items.map((comment) => comment.id)).toEqual(expectedIds.slice(0, 100));
			expect(first.data.nextCursor).toBeDefined();
			const second = await handleCommentList(ctx.db, "post", "post-cursor", {
				limit: 100,
				cursor: first.data.nextCursor,
			});
			expect(second.success).toBe(true);
			if (!second.success) return;
			expect(second.data.total).toBe(101);
			expect(second.data.nextCursor).toBeUndefined();
			expect(second.data.items).toHaveLength(1);
			expect(second.data.items[0]?.id).toBe(expectedIds[100]);
		});

		it("lists the approved comments of a published entry", async () => {
			await createPost("post-1", "published");

			for (const threaded of [false, true]) {
				const result = await handleCommentList(ctx.db, "post", "post-1", { threaded });
				expect(result.success).toBe(true);
				if (!result.success) return;
				expect(result.data.total).toBe(1);
				expect(result.data.items.map((c) => c.body)).toEqual(["comment on post-1"]);
			}
		});

		it("returns NOT_FOUND for a draft entry", async () => {
			await createPost("post-1", "draft");
			expect(await handleCommentList(ctx.db, "post", "post-1")).toEqual(notFound);
		});

		it("returns NOT_FOUND once an entry is unpublished", async () => {
			await createPost("post-1", "published");
			await content.unpublish("post", "post-1");

			for (const threaded of [false, true]) {
				expect(await handleCommentList(ctx.db, "post", "post-1", { threaded })).toEqual(notFound);
			}
		});

		it("returns NOT_FOUND once an entry is moved to the trash", async () => {
			await createPost("post-1", "published");
			await content.delete("post", "post-1");
			expect(await handleCommentList(ctx.db, "post", "post-1")).toEqual(notFound);
		});

		it("returns NOT_FOUND for an entry that does not exist", async () => {
			expect(await handleCommentList(ctx.db, "post", "does-not-exist")).toEqual(notFound);
		});
	});

	describe("GET /_emdash/api/comments/{collection}/{contentId}", () => {
		function listAnonymously(contentId: string, query = "") {
			return listComments({
				params: { collection: "post", contentId },
				url: new URL(`http://localhost/_emdash/api/comments/post/${contentId}${query}`),
				locals: { emdash: { db: ctx.db } },
			} as unknown as Parameters<typeof listComments>[0]);
		}

		beforeEach(async () => {
			await new SchemaRegistry(ctx.db).updateCollection("post", { commentsEnabled: true });
			await createPost("post-1", "published");
		});

		it("returns 200 with the comments of a published entry", async () => {
			const response = await listAnonymously("post-1");
			expect(response.status).toBe(200);
			expect(await response.text()).toContain("comment on post-1");
		});

		it("returns all threaded comments beyond the repository page size", async () => {
			await createPost("post-route-threaded", "published", false);
			await seedComments("post-route-threaded", 101);

			const response = await listAnonymously("post-route-threaded", "?threaded=true");
			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.success).toBe(true);
			const returned = body.data.items.flatMap((comment: { replies?: unknown[] }) => [
				comment,
				...(comment.replies ?? []),
			]);
			expect(body.data.total).toBe(101);
			expect(returned).toHaveLength(101);
		});

		it("returns 404 without the comments of an unpublished entry", async () => {
			await content.unpublish("post", "post-1");

			const response = await listAnonymously("post-1");
			expect(response.status).toBe(404);
			expect(await response.text()).not.toContain("comment on post-1");
		});

		it("returns 404 without the comments of a trashed entry", async () => {
			await content.delete("post", "post-1");

			const response = await listAnonymously("post-1");
			expect(response.status).toBe(404);
			expect(await response.text()).not.toContain("comment on post-1");
		});
	});
});
