import { PermissionError, Role, type Actor } from "@emdash-cms/auth";
import { LayoutRejected } from "@emdash-cms/visual-builder/document";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { layoutTag } from "../../src/cache/chrome-tags.js";
import type { RouteCache } from "../../src/cache/route-cache.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import {
	createLayoutStore,
	createRequestLayoutStore,
	LayoutStoreError,
	type LayoutStore,
} from "../../src/visual-builder/store.js";
import { createTestRuntime, handlersFromRuntime } from "../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../utils/test-db.js";

const actor = (id: string, role: Actor["role"]): Actor => ({ id, role });
const CONTRIBUTOR = actor("u-contributor", Role.CONTRIBUTOR);
const AUTHOR = actor("u-author", Role.AUTHOR);
const EDITOR = actor("u-editor", Role.EDITOR);

function layout(text: string, url = "/contact") {
	return {
		sections: [
			{
				style: { base: {} },
				columns: [
					{
						share: 12,
						blocks: [
							{ type: "heading", text, level: 1, style: { base: {} } },
							{ type: "button", label: "Go", url, newTab: false, style: { base: {} } },
						],
					},
				],
			},
		],
	};
}

const HEADER = { kind: "header" } as const;
const FOOTER = { kind: "footer" } as const;

function headingText(doc: { sections: Array<{ columns: Array<{ blocks: unknown[] }> }> } | null) {
	const block = doc?.sections[0]?.columns[0]?.blocks[0] as { text?: string } | undefined;
	return block?.text;
}

describeEachDialect("visual builder store", (dialect) => {
	let ctx: DialectTestContext;
	let store: LayoutStore;

	async function countRows() {
		const revisions = await ctx.db.selectFrom("_emdash_layout_revisions").select("id").execute();
		const documents = await ctx.db.selectFrom("_emdash_layout_documents").select("kind").execute();
		return { revisions: revisions.length, documents: documents.length };
	}

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		store = createLayoutStore(ctx.db, handlersFromRuntime(createTestRuntime(ctx.db)), undefined);
		for (const user of [CONTRIBUTOR, AUTHOR, EDITOR]) {
			await ctx.db
				.insertInto("users")
				.values({ id: user.id, email: `${user.id}@example.com`, role: user.role })
				.execute();
		}
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	describe("header and footer", () => {
		it("denies a Contributor publishing a header and leaves the published header alone", async () => {
			await store.saveDraft(EDITOR, HEADER, "en", layout("v1"));
			await store.publish(EDITOR, HEADER, "en");
			await store.saveDraft(EDITOR, HEADER, "en", layout("v2"));

			await expect(store.publish(CONTRIBUTOR, HEADER, "en")).rejects.toBeInstanceOf(
				PermissionError,
			);

			expect(headingText(await store.readPublished(HEADER, "en"))).toBe("v1");
		});

		it("denies an Author saving a header draft and writes nothing", async () => {
			await expect(store.saveDraft(AUTHOR, HEADER, "en", layout("v1"))).rejects.toBeInstanceOf(
				PermissionError,
			);
			await expect(store.saveDraft(CONTRIBUTOR, FOOTER, "en", layout("v1"))).rejects.toBeInstanceOf(
				PermissionError,
			);
			await expect(store.saveDraft(null, HEADER, "en", layout("v1"))).rejects.toMatchObject({
				code: "unauthorized",
			});

			expect(await countRows()).toEqual({ revisions: 0, documents: 0 });
			expect(await store.readPublished(HEADER, "en")).toBeNull();
		});

		it("denies restoring a revision without permission", async () => {
			const saved = await store.saveDraft(EDITOR, HEADER, "en", layout("v1"));
			await expect(store.restoreRevision(AUTHOR, HEADER, "en", saved.id)).rejects.toBeInstanceOf(
				PermissionError,
			);
			expect((await countRows()).revisions).toBe(1);
		});

		it("keeps a draft out of readPublished until an Editor publishes it", async () => {
			expect(await store.readPublished(HEADER, "en")).toBeNull();

			await store.saveDraft(EDITOR, HEADER, "en", layout("v1"));
			expect(await store.readPublished(HEADER, "en")).toBeNull();

			await store.publish(EDITOR, HEADER, "en");
			expect(headingText(await store.readPublished(HEADER, "en"))).toBe("v1");

			await store.saveDraft(EDITOR, HEADER, "en", layout("v2"));
			expect(headingText(await store.readPublished(HEADER, "en"))).toBe("v1");

			await store.publish(EDITOR, HEADER, "en");
			expect(headingText(await store.readPublished(HEADER, "en"))).toBe("v2");
		});

		it("purges the layout cache tag when a header or footer is published", async () => {
			const invalidate = vi.fn().mockResolvedValue(undefined);
			const cached = createLayoutStore(ctx.db, handlersFromRuntime(createTestRuntime(ctx.db)), {
				enabled: true,
				invalidate,
			} as unknown as RouteCache);
			await cached.saveDraft(EDITOR, HEADER, "fr", layout("v1"));
			await cached.publish(EDITOR, HEADER, "fr");
			await cached.saveDraft(EDITOR, FOOTER, "en", layout("v1"));
			await cached.publish(EDITOR, FOOTER, "en");

			expect(invalidate).toHaveBeenNthCalledWith(1, { tags: [layoutTag("header", "fr")] });
			expect(invalidate).toHaveBeenNthCalledWith(2, { tags: [layoutTag("footer", "en")] });
		});

		it("fails the publish and keeps the previous header when the cache purge fails", async () => {
			await store.saveDraft(EDITOR, HEADER, "en", layout("v1"));
			await store.publish(EDITOR, HEADER, "en");
			const draft = await store.saveDraft(EDITOR, HEADER, "en", layout("v2"));

			const invalidate = vi.fn().mockRejectedValue(new Error("purge failed"));
			const failing = createLayoutStore(ctx.db, handlersFromRuntime(createTestRuntime(ctx.db)), {
				enabled: true,
				invalidate,
			} as unknown as RouteCache);
			const logged = vi.spyOn(console, "error").mockImplementation(() => {});
			await expect(failing.publish(EDITOR, HEADER, "en")).rejects.toThrow("purge failed");

			// A second, non-throwing purge follows the rollback; its own failure is only logged.
			expect(invalidate).toHaveBeenCalledTimes(2);
			logged.mockRestore();
			expect(headingText(await store.readPublished(HEADER, "en"))).toBe("v1");
			const row = await ctx.db
				.selectFrom("_emdash_layout_documents")
				.select("draft_revision_id")
				.where("kind", "=", "header")
				.where("locale", "=", "en")
				.executeTakeFirst();
			expect(row?.draft_revision_id).toBe(draft.id);

			// The draft is still there, so publishing again once the purge works succeeds.
			await store.publish(EDITOR, HEADER, "en");
			expect(headingText(await store.readPublished(HEADER, "en"))).toBe("v2");
		});

		it("surfaces the purge error when the rollback after it also fails", async () => {
			await store.saveDraft(EDITOR, HEADER, "en", layout("v1"));
			await store.publish(EDITOR, HEADER, "en");
			await store.saveDraft(EDITOR, HEADER, "en", layout("v2"));
			const invalidate = vi.fn().mockRejectedValue(new Error("purge failed"));
			const failing = createLayoutStore(ctx.db, handlersFromRuntime(createTestRuntime(ctx.db)), {
				enabled: true,
				invalidate,
			} as unknown as RouteCache);

			const logged = vi.spyOn(console, "error").mockImplementation(() => {});
			const transaction = vi.spyOn(ctx.db, "transaction").mockImplementation(() => {
				throw new Error("rollback failed");
			});
			await expect(failing.publish(EDITOR, HEADER, "en")).rejects.toThrow("purge failed");
			transaction.mockRestore();

			expect(logged.mock.calls.some((call) => String(call[0]).includes("Could not undo"))).toBe(
				true,
			);
			logged.mockRestore();
			// Both purges ran, and the original error, not the rollback's, reached the caller.
			expect(invalidate).toHaveBeenCalledTimes(2);
		});

		it("purges when a header is published through the request store", async () => {
			const invalidate = vi.fn().mockResolvedValue(undefined);
			const request = createRequestLayoutStore({
				locals: { emdash: handlersFromRuntime(createTestRuntime(ctx.db)) },
				cache: { enabled: true, invalidate } as unknown as RouteCache,
			});
			await request.saveDraft(EDITOR, HEADER, "en", layout("v1"));
			await request.publish(EDITOR, HEADER, "en");

			expect(invalidate).toHaveBeenCalledWith({ tags: [layoutTag("header", "en")] });
		});

		it("refuses to build a request store without the runtime", () => {
			expect(() => createRequestLayoutStore({ locals: {} })).toThrow(
				"EmDash runtime is not initialized",
			);
		});

		it("keeps nothing published when the purge fails on a first publish", async () => {
			await store.saveDraft(EDITOR, FOOTER, "en", layout("v1"));
			const failing = createLayoutStore(ctx.db, handlersFromRuntime(createTestRuntime(ctx.db)), {
				enabled: true,
				invalidate: vi.fn().mockRejectedValue(new Error("purge failed")),
			} as unknown as RouteCache);
			await expect(failing.publish(EDITOR, FOOTER, "en")).rejects.toThrow("purge failed");
			expect(await store.readPublished(FOOTER, "en")).toBeNull();
		});

		it("restores the previously published document as a draft", async () => {
			const first = await store.saveDraft(EDITOR, HEADER, "en", layout("v1"));
			await store.publish(EDITOR, HEADER, "en");
			await store.saveDraft(EDITOR, HEADER, "en", layout("v2"));
			await store.publish(EDITOR, HEADER, "en");

			const restored = await store.restoreRevision(EDITOR, HEADER, "en", first.id);
			expect(restored.id).not.toBe(first.id);
			// Restoring only stages the draft.
			expect(headingText(await store.readPublished(HEADER, "en"))).toBe("v2");

			await store.publish(EDITOR, HEADER, "en");
			expect(headingText(await store.readPublished(HEADER, "en"))).toBe("v1");
		});

		it("keeps header, footer and locales separate", async () => {
			await store.saveDraft(EDITOR, HEADER, "en", layout("header en"));
			await store.saveDraft(EDITOR, HEADER, "fr", layout("header fr"));
			await store.saveDraft(EDITOR, FOOTER, "en", layout("footer en"));
			await store.publish(EDITOR, HEADER, "fr");

			expect(headingText(await store.readPublished(HEADER, "fr"))).toBe("header fr");
			expect(await store.readPublished(HEADER, "en")).toBeNull();
			expect(await store.readPublished(FOOTER, "en")).toBeNull();
			expect(await store.readPublished(FOOTER, "fr")).toBeNull();
		});

		it("refuses to restore a revision that belongs to another document", async () => {
			const footer = await store.saveDraft(EDITOR, FOOTER, "en", layout("footer"));
			const french = await store.saveDraft(EDITOR, HEADER, "fr", layout("header fr"));

			await expect(store.restoreRevision(EDITOR, HEADER, "en", footer.id)).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
			await expect(store.restoreRevision(EDITOR, HEADER, "en", french.id)).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
			await expect(store.restoreRevision(EDITOR, HEADER, "en", "missing")).rejects.toBeInstanceOf(
				LayoutStoreError,
			);
		});

		it("refuses to publish when there is no draft", async () => {
			await expect(store.publish(EDITOR, HEADER, "en")).rejects.toMatchObject({
				code: "NOTHING_TO_PUBLISH",
			});

			await store.saveDraft(EDITOR, HEADER, "en", layout("v1"));
			await store.publish(EDITOR, HEADER, "en");
			await expect(store.publish(EDITOR, HEADER, "en")).rejects.toMatchObject({
				code: "NOTHING_TO_PUBLISH",
			});
		});

		it("never writes a javascript: URL or an unknown key to the database", async () => {
			await expect(
				store.saveDraft(EDITOR, HEADER, "en", layout("v1", "javascript:alert(1)")),
			).rejects.toMatchObject({ code: "BAD_URL" });
			await expect(
				store.saveDraft(EDITOR, HEADER, "en", { ...layout("v1"), html: "<b>x</b>" }),
			).rejects.toBeInstanceOf(LayoutRejected);

			expect(await countRows()).toEqual({ revisions: 0, documents: 0 });

			// A rejected save after an accepted one leaves the earlier draft as it was.
			await store.saveDraft(EDITOR, HEADER, "en", layout("v1"));
			await expect(
				store.saveDraft(EDITOR, HEADER, "en", layout("v2", "javascript:alert(1)")),
			).rejects.toBeInstanceOf(LayoutRejected);
			await store.publish(EDITOR, HEADER, "en");
			expect(headingText(await store.readPublished(HEADER, "en"))).toBe("v1");
			expect(await countRows()).toEqual({ revisions: 1, documents: 1 });
		});

		it("rejects an empty locale and an unknown target", async () => {
			await expect(store.saveDraft(EDITOR, HEADER, "", layout("v1"))).rejects.toMatchObject({
				code: "INVALID_TARGET",
			});
			await expect(
				store.saveDraft(EDITOR, { kind: "sidebar" } as never, "en", layout("v1")),
			).rejects.toMatchObject({ code: "INVALID_TARGET" });
			expect(await countRows()).toEqual({ revisions: 0, documents: 0 });
		});
	});

	describe("page layouts", () => {
		const PAGE = { kind: "page", collection: "landing", id: "" } as const;

		async function createPage(
			authorId: string,
			options: { slug?: string; supports?: string[]; layoutType?: "json" | "string" | null } = {},
		) {
			const slug = options.slug ?? "landing";
			const registry = new SchemaRegistry(ctx.db);
			await registry.createCollection({
				slug,
				label: "Landing",
				labelSingular: "Landing",
				supports: options.supports ?? ["revisions"],
			});
			await registry.createField(slug, { slug: "title", label: "Title", type: "string" });
			if (options.layoutType !== null) {
				await registry.createField(slug, {
					slug: "layout",
					label: "Layout",
					type: options.layoutType ?? "json",
				});
			}
			const entry = await new ContentRepository(ctx.db).create({
				type: slug,
				slug: "home",
				data: { title: "Home" },
				status: "draft",
				authorId,
			});
			return { ...PAGE, collection: slug, id: entry.id };
		}

		it("rejects collections that cannot hold a layout safely", async () => {
			const cases = [
				await createPage(EDITOR.id, { slug: "no_revisions", supports: [] }),
				await createPage(EDITOR.id, { slug: "no_field", layoutType: null }),
				await createPage(EDITOR.id, { slug: "wrong_type", layoutType: "string" }),
			];
			for (const page of cases) {
				await expect(store.saveDraft(EDITOR, page, "en", layout("v1"))).rejects.toMatchObject({
					code: "INVALID_TARGET",
				});
				await expect(store.publish(EDITOR, page, "en")).rejects.toMatchObject({
					code: "INVALID_TARGET",
				});
				await expect(store.readPublished(page, "en")).rejects.toMatchObject({
					code: "INVALID_TARGET",
				});
				await expect(store.restoreRevision(EDITOR, page, "en", "anything")).rejects.toMatchObject({
					code: "INVALID_TARGET",
				});
			}
			await expect(
				store.saveDraft(EDITOR, { ...PAGE, collection: "missing", id: "x" }, "en", layout("v1")),
			).rejects.toMatchObject({ code: "INVALID_TARGET" });
			const entry = await new ContentRepository(ctx.db).findById("no_revisions", cases[0].id);
			expect(entry?.data.layout ?? null).toBeNull();
		});

		it("keeps the published layout when a draft is saved on a published page", async () => {
			const page = await createPage(EDITOR.id);
			await store.saveDraft(EDITOR, page, "en", layout("v1"));
			await store.publish(EDITOR, page, "en");

			await store.saveDraft(EDITOR, page, "en", layout("v2"));
			expect(headingText(await store.readPublished(page, "en"))).toBe("v1");

			await store.publish(EDITOR, page, "en");
			expect(headingText(await store.readPublished(page, "en"))).toBe("v2");
		});

		it("validates the layout before the content save", async () => {
			const page = await createPage(EDITOR.id);

			await expect(
				store.saveDraft(EDITOR, page, "en", layout("v1", "javascript:alert(1)")),
			).rejects.toBeInstanceOf(LayoutRejected);

			const entry = await new ContentRepository(ctx.db).findById("landing", page.id);
			expect(entry?.data.layout ?? null).toBeNull();
		});

		it("saves through the content draft path, publishes, and enforces entry permissions", async () => {
			const page = await createPage(AUTHOR.id);

			await expect(store.saveDraft(CONTRIBUTOR, page, "en", layout("v1"))).rejects.toBeInstanceOf(
				PermissionError,
			);

			const saved = await store.saveDraft(AUTHOR, page, "en", layout("v1"));
			expect(saved.rev).toBeTruthy();
			expect(await store.readPublished(page, "en")).toBeNull();

			await expect(store.publish(CONTRIBUTOR, page, "en")).rejects.toBeInstanceOf(PermissionError);
			await store.publish(AUTHOR, page, "en");
			expect(headingText(await store.readPublished(page, "en"))).toBe("v1");
		});

		it("keeps the content version check for page saves", async () => {
			const page = await createPage(EDITOR.id);
			const first = await store.saveDraft(EDITOR, page, "en", layout("v1"));
			await store.saveDraft(EDITOR, page, "en", layout("v2"), { rev: first.rev });

			await expect(
				store.saveDraft(EDITOR, page, "en", layout("v3"), { rev: first.rev }),
			).rejects.toMatchObject({ code: "CONFLICT" });
		});

		it("reports a missing page", async () => {
			await createPage(EDITOR.id);
			await expect(
				store.saveDraft(EDITOR, { ...PAGE, id: "missing" }, "en", layout("v1")),
			).rejects.toMatchObject({ code: "NOT_FOUND" });
		});
	});
});
