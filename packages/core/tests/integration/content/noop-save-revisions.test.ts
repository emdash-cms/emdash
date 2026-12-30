import { Role, type RoleLevel } from "@emdash-cms/auth";
import { afterEach, beforeEach, expect, it } from "vitest";

import { saveContent } from "../../../src/api/content-save.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { RelationRepository } from "../../../src/database/repositories/relation.js";
import { RevisionRepository } from "../../../src/database/repositories/revision.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const EDITOR = { id: "user_editor", role: Role.EDITOR as RoleLevel };

describeEachDialect("no-op saves on revision-enabled collections", (dialect) => {
	let ctx: DialectTestContext;
	let runtime: EmDashRuntime;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({ slug: "posts", label: "Posts", hasSeo: true });
		await registry.createField("posts", { slug: "title", label: "Title", type: "string" });
		await registry.createField("posts", { slug: "excerpt", label: "Excerpt", type: "string" });
		await registry.createField("posts", { slug: "featured", label: "Featured", type: "boolean" });
		await registry.createField("posts", { slug: "meta", label: "Meta", type: "json" });

		await registry.createCollection({ slug: "authors", label: "Authors" });
		await registry.createField("authors", { slug: "name", label: "Name", type: "string" });
		await new RelationRepository(ctx.db).create({
			slug: "posts_contributors",
			parentCollection: "posts",
			childCollection: "authors",
			parentLabel: "Posts",
			childLabel: "Contributors",
		});
		await registry.createField("posts", {
			slug: "contributors",
			label: "Contributors",
			type: "reference",
			validation: {
				relation: "posts_contributors",
				relationSide: "parent",
				targetCollection: "authors",
			},
		});

		runtime = createTestRuntime(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function listRevisions(id: string) {
		const list = await runtime.handleRevisionList("posts", id);
		if (!list.success) throw new Error(list.error.message);
		return list.data.items;
	}

	it("does not create duplicate revisions when a fresh draft receives a no-op update before publish", async () => {
		const created = await runtime.handleContentCreate("posts", {
			slug: "work-in-progress",
			status: "draft",
			data: {
				title: "Work in Progress",
				featured: false,
				meta: { a: 1, b: 2 },
			},
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;

		const noop = await runtime.handleContentUpdate("posts", id, {
			slug: "work-in-progress",
			data: {
				title: "Work in Progress",
				excerpt: null,
				featured: false,
				meta: { b: 2, a: 1 },
			},
			actor: EDITOR,
		});
		expect(noop.success).toBe(true);
		expect(await listRevisions(id)).toHaveLength(0);

		const published = await runtime.handleContentPublish("posts", id, { actor: EDITOR });
		expect(published.success).toBe(true);
		const revisions = await listRevisions(id);
		expect(revisions).toHaveLength(1);
		expect(revisions[0]?.data.title).toBe("Work in Progress");
	});

	it("does not create another revision on a no-op update of an already-saved draft", async () => {
		const created = await runtime.handleContentCreate("posts", {
			slug: "saved-draft",
			status: "draft",
			data: { title: "Initial" },
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;

		const firstEdit = await runtime.handleContentUpdate("posts", id, {
			slug: "saved-draft-v2",
			data: { title: "Edited" },
			actor: EDITOR,
		});
		if (!firstEdit.success) throw new Error(firstEdit.error.message);
		const revisionsAfterEdit = await listRevisions(id);
		expect(revisionsAfterEdit).toHaveLength(2);

		const noop = await runtime.handleContentUpdate("posts", id, {
			slug: "saved-draft-v2",
			data: { title: "Edited" },
			_rev: firstEdit.data._rev,
			actor: EDITOR,
		});
		expect(noop.success).toBe(true);
		if (!noop.success) return;
		expect(noop.data.item.draftRevisionId).toBe(firstEdit.data.item.draftRevisionId);
		expect(noop.data._rev).toBe(firstEdit.data._rev);
		expect(await listRevisions(id)).toHaveLength(2);
	});

	it("marks an existing autosave kept in place on a manual no-op update without adding a duplicate", async () => {
		const created = await runtime.handleContentCreate("posts", {
			slug: "autosaved-draft",
			status: "draft",
			data: { title: "Initial" },
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;

		const autosaved = await runtime.handleContentUpdate("posts", id, {
			data: { title: "Autosaved" },
			skipRevision: true,
			actor: EDITOR,
		});
		if (!autosaved.success) throw new Error(autosaved.error.message);
		const autosaveRevisionId = autosaved.data.item.draftRevisionId!;
		expect(await listRevisions(id)).toHaveLength(2);

		const kept = await runtime.handleContentUpdate("posts", id, {
			data: { title: "Autosaved" },
			_rev: autosaved.data._rev,
			actor: EDITOR,
		});
		expect(kept.success).toBe(true);
		if (!kept.success) return;
		expect(kept.data.item.draftRevisionId).toBe(autosaveRevisionId);
		expect(await listRevisions(id)).toHaveLength(2);

		const row = await ctx.db
			.selectFrom("revisions")
			.select("kind")
			.where("id", "=", autosaveRevisionId)
			.executeTakeFirstOrThrow();
		expect(row.kind).toBeNull();
	});

	it("does not stage a phantom draft on a no-op update of a clean published entry", async () => {
		const created = await runtime.handleContentCreate("posts", {
			slug: "published-post",
			status: "published",
			data: { title: "Live", featured: true },
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;
		const before = await listRevisions(id);

		const noop = await runtime.handleContentUpdate("posts", id, {
			slug: "published-post",
			data: { title: "Live", featured: true },
			actor: EDITOR,
		});
		expect(noop.success).toBe(true);
		if (!noop.success) return;
		expect(noop.data.item.draftRevisionId).toBeNull();
		expect(await listRevisions(id)).toHaveLength(before.length);
	});

	it("updates live metadata without creating a duplicate draft revision when draft fields are unchanged", async () => {
		const created = await runtime.handleContentCreate("posts", {
			slug: "meta-only",
			status: "published",
			data: { title: "Live" },
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;
		const beforeCount = (await listRevisions(id)).length;

		const updated = await saveContent(runtime, {
			collection: "posts",
			id,
			user: EDITOR,
			body: {
				slug: "meta-only",
				data: { title: "Live" },
				seo: { title: "SEO Title" },
			},
		});
		expect(updated.success).toBe(true);
		if (!updated.success) return;
		expect(updated.liveContentChanged).toBe(true);
		expect(updated.saved).toBeUndefined();
		expect(updated.data.item.draftRevisionId).toBeNull();
		expect(updated.data.item.seo?.title).toBe("SEO Title");
		expect(await listRevisions(id)).toHaveLength(beforeCount);
	});

	it("preserves the saveContent saved snapshot on a pure no-op without writing a revision", async () => {
		const created = await runtime.handleContentCreate("posts", {
			slug: "room-noop",
			status: "draft",
			data: { title: "Same" },
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;

		const result = await saveContent(runtime, {
			collection: "posts",
			id,
			user: EDITOR,
			body: { slug: "room-noop", data: { title: "Same" } },
		});
		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.saved).toEqual({
			rev: result.data._rev,
			data: result.data.item.data,
			slug: "room-noop",
		});
		expect(await listRevisions(id)).toHaveLength(0);
	});

	it("stages an explicit null that clears a live-inherited field omitted from an older draft", async () => {
		const created = await runtime.handleContentCreate("posts", {
			slug: "inherited-field",
			status: "published",
			data: { title: "Live", excerpt: "Live summary" },
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;

		const olderDraft = await new RevisionRepository(ctx.db).create({
			collection: "posts",
			entryId: id,
			data: { title: "Older draft" },
			authorId: EDITOR.id,
		});
		await new ContentRepository(ctx.db).setDraftRevision("posts", id, olderDraft.id);

		const beforeClear = await runtime.handleContentGet("posts", id);
		expect(beforeClear.success).toBe(true);
		if (!beforeClear.success) return;
		expect(beforeClear.data.item.data).toMatchObject({
			title: "Older draft",
			excerpt: "Live summary",
		});

		const cleared = await runtime.handleContentUpdate("posts", id, {
			data: { excerpt: null },
			actor: EDITOR,
		});
		expect(cleared.success).toBe(true);
		if (!cleared.success) return;
		expect(cleared.data.item.draftRevisionId).not.toBe(olderDraft.id);
		expect(cleared.data.item.data.excerpt).toBeNull();

		const published = await runtime.handleContentPublish("posts", id, { actor: EDITOR });
		expect(published.success).toBe(true);
		if (!published.success) return;
		expect(published.data.item.data.excerpt).toBeUndefined();
	});

	it("skips unchanged reference selections and stages additions or order changes", async () => {
		const authorA = await runtime.handleContentCreate("authors", {
			slug: "alice",
			data: { name: "Alice" },
		});
		const authorB = await runtime.handleContentCreate("authors", {
			slug: "bob",
			data: { name: "Bob" },
		});
		if (!authorA.success || !authorB.success) throw new Error("author create failed");

		const created = await runtime.handleContentCreate("posts", {
			slug: "reference-post",
			status: "draft",
			data: { title: "Start" },
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;

		const noopRefs = await runtime.handleContentUpdate("posts", id, {
			references: { contributors: [] },
			actor: EDITOR,
		});
		expect(noopRefs.success).toBe(true);
		expect(await listRevisions(id)).toHaveLength(0);

		const addRefs = await runtime.handleContentUpdate("posts", id, {
			references: { contributors: [authorA.data.item.id, authorB.data.item.id] },
			actor: EDITOR,
		});
		expect(addRefs.success).toBe(true);
		expect(await listRevisions(id)).toHaveLength(2);

		const sameRefs = await runtime.handleContentUpdate("posts", id, {
			references: { contributors: [authorA.data.item.id, authorB.data.item.id] },
			actor: EDITOR,
		});
		expect(sameRefs.success).toBe(true);
		expect(await listRevisions(id)).toHaveLength(2);

		const reordered = await runtime.handleContentUpdate("posts", id, {
			references: { contributors: [authorB.data.item.id, authorA.data.item.id] },
			actor: EDITOR,
		});
		expect(reordered.success).toBe(true);
		expect(await listRevisions(id)).toHaveLength(3);
	});

	it("stages revisions when a boolean field or staged slug changes or reverts", async () => {
		const created = await runtime.handleContentCreate("posts", {
			slug: "changing-post",
			status: "draft",
			data: { title: "Start", featured: false },
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;

		const flipped = await runtime.handleContentUpdate("posts", id, {
			slug: "renamed-post",
			data: { featured: true },
			actor: EDITOR,
		});
		expect(flipped.success).toBe(true);
		expect(await listRevisions(id)).toHaveLength(2);

		const revertedSlug = await runtime.handleContentUpdate("posts", id, {
			slug: "changing-post",
			data: { featured: true },
			actor: EDITOR,
		});
		expect(revertedSlug.success).toBe(true);
		expect(await listRevisions(id)).toHaveLength(3);

		const stored = await new ContentRepository(ctx.db).findById("posts", id);
		expect(stored?.draftRevisionId).toBeTruthy();
	});
});
