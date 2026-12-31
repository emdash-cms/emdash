import { Role } from "@emdash-cms/auth";
import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
	handleContentCreate,
	handleContentRestore,
	handleContentUpdate,
} from "../../../src/api/handlers/content.js";
import { handleRevisionRestore } from "../../../src/api/handlers/revision.js";
import { handleRecoveryRevisionCreate } from "../../../src/api/handlers/rooms.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { RevisionRepository } from "../../../src/database/repositories/revision.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const ID_SHAPED = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const ADMIN = { id: "user_admin", role: Role.ADMIN };
const refused = { success: false, error: { code: "VALIDATION_ERROR" } };

describeEachDialect("slugs that have the form of an entry ID", (dialect) => {
	let ctx: DialectTestContext;
	let repo: ContentRepository;
	let runtime: EmDashRuntime;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		await ctx.db
			.insertInto("users")
			.values({ id: ADMIN.id, email: "admin@example.com", role: ADMIN.role, email_verified: 1 })
			.execute();
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({ slug: "note", label: "Notes", supports: ["revisions"] });
		await registry.createField("note", { slug: "title", label: "Title", type: "string" });
		repo = new ContentRepository(ctx.db);
		runtime = createTestRuntime(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	function create(type: string, slug = "plain") {
		return repo.create({ type, slug, data: { title: "Entry" }, authorId: ADMIN.id });
	}

	async function slugOf(type: string, id: string) {
		return (await repo.findById(type, id))?.slug;
	}

	async function stagedSlugOf(id: string) {
		const item = await repo.findById("note", id);
		if (!item?.draftRevisionId) return undefined;
		return (await new RevisionRepository(ctx.db).findById(item.draftRevisionId))?.data._slug;
	}

	async function publishedNote() {
		const note = await create("note");
		const published = await runtime.handleContentPublish("note", note.id);
		expect(published.success).toBe(true);
		return note;
	}

	it("refuses one on create", async () => {
		const result = await handleContentCreate(ctx.db, "post", {
			data: { title: "Entry" },
			slug: ID_SHAPED,
		});

		expect(result).toMatchObject(refused);
		expect(await repo.findBySlug("post", ID_SHAPED)).toBeNull();
	});

	it("refuses a change to one through the update handler and the runtime", async () => {
		const post = await create("post");

		expect(await handleContentUpdate(ctx.db, "post", post.id, { slug: ID_SHAPED })).toMatchObject(
			refused,
		);
		expect(await runtime.handleContentUpdate("post", post.id, { slug: ID_SHAPED })).toMatchObject(
			refused,
		);
		expect(await slugOf("post", post.id)).toBe("plain");
	});

	it("refuses one staged in a draft", async () => {
		const note = await publishedNote();

		expect(await runtime.handleContentUpdate("note", note.id, { slug: ID_SHAPED })).toMatchObject(
			refused,
		);
		expect(await handleContentUpdate(ctx.db, "note", note.id, { slug: ID_SHAPED })).toMatchObject(
			refused,
		);
		expect(await slugOf("note", note.id)).toBe("plain");
		expect(await stagedSlugOf(note.id)).not.toBe(ID_SHAPED);
	});

	it("refuses one that a save hook returns, before staging it in a draft", async () => {
		const note = await publishedNote();
		const hooked = createTestRuntime(ctx.db, {
			plugins: [
				definePlugin({
					id: "slug-setter",
					version: "1.0.0",
					capabilities: ["content:write"],
					hooks: {
						"content:beforeSave": async ({ content }) => ({ ...content, slug: ID_SHAPED }),
					},
				}),
			],
		});

		const result = await hooked.handleContentUpdate("note", note.id, { data: { title: "Edited" } });

		expect(result).toMatchObject(refused);
		expect(await stagedSlugOf(note.id)).not.toBe(ID_SHAPED);
	});

	it("refuses one restored from a revision, onto the entry or into its draft", async () => {
		const post = await create("post");
		const postRevision = await new RevisionRepository(ctx.db).create({
			collection: "post",
			entryId: post.id,
			data: { title: "Old", _slug: ID_SHAPED },
		});
		expect(await handleRevisionRestore(ctx.db, postRevision.id, ADMIN.id)).toMatchObject(refused);
		expect(await slugOf("post", post.id)).toBe("plain");

		const note = await publishedNote();
		const noteRevision = await new RevisionRepository(ctx.db).create({
			collection: "note",
			entryId: note.id,
			data: { title: "Old", _slug: ID_SHAPED },
		});
		expect(
			await runtime.handleRevisionRestore(noteRevision.id, ADMIN.id, ADMIN.role),
		).toMatchObject(refused);
		expect(await stagedSlugOf(note.id)).not.toBe(ID_SHAPED);
	});

	it("refuses one in a recovery revision", async () => {
		const post = await create("post");

		const result = await handleRecoveryRevisionCreate(ctx.db, {
			collection: "post",
			id: post.id,
			user: ADMIN,
			data: { title: "Recovered" },
			slug: ID_SHAPED,
		});

		expect(result).toMatchObject(refused);
	});

	it("does not restore an entry by a slug that has the form of an entry ID", async () => {
		const post = await create("post");
		await sql`UPDATE ec_post SET slug = ${ID_SHAPED}, deleted_at = ${new Date().toISOString()} WHERE id = ${post.id}`.execute(
			ctx.db,
		);

		expect(await handleContentRestore(ctx.db, "post", ID_SHAPED)).toMatchObject({
			success: false,
			error: { code: "NOT_FOUND" },
		});
		expect(await repo.isTrashed("post", post.id)).toBe(true);
	});

	it("lets an entry that already holds one keep it", async () => {
		const post = await create("post");
		await sql`UPDATE ec_post SET slug = ${ID_SHAPED} WHERE id = ${post.id}`.execute(ctx.db);

		const updated = await runtime.handleContentUpdate("post", post.id, {
			data: { title: "Renamed" },
			slug: ID_SHAPED,
		});
		expect(updated.success).toBe(true);

		const recovered = await handleRecoveryRevisionCreate(ctx.db, {
			collection: "post",
			id: post.id,
			user: ADMIN,
			data: { title: "Recovered" },
			slug: ID_SHAPED,
		});
		expect(recovered.success).toBe(true);

		const revision = await new RevisionRepository(ctx.db).create({
			collection: "post",
			entryId: post.id,
			data: { title: "Old", _slug: ID_SHAPED },
		});
		expect((await handleRevisionRestore(ctx.db, revision.id, ADMIN.id)).success).toBe(true);
	});

	it("lets an entry whose draft stages one keep it", async () => {
		const note = await publishedNote();
		const staged = await new RevisionRepository(ctx.db).create({
			collection: "note",
			entryId: note.id,
			data: { title: "Staged", _slug: ID_SHAPED },
		});
		await sql`UPDATE ec_note SET draft_revision_id = ${staged.id} WHERE id = ${note.id}`.execute(
			ctx.db,
		);

		const updated = await runtime.handleContentUpdate("note", note.id, {
			data: { title: "Edited" },
			slug: ID_SHAPED,
		});

		expect(updated.success).toBe(true);
		expect(await stagedSlugOf(note.id)).toBe(ID_SHAPED);
	});
});
