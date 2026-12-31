import { afterEach, beforeEach, expect, it } from "vitest";

import { handleContentCreate } from "../../src/api/index.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { RevisionRepository } from "../../src/database/repositories/revision.js";
import { emdashLoader } from "../../src/loader.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import {
	describeEachDialect,
	type DialectTestContext,
	setupForDialectWithCollections,
	teardownForDialect,
} from "../utils/test-db.js";

describeEachDialect("Nested media in JSON fields", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		await new SchemaRegistry(ctx.db).createField("post", {
			slug: "gallery",
			label: "Gallery",
			type: "json",
		});
	});

	afterEach(() => teardownForDialect(ctx));

	it("keeps nested media in previews independent of published content and later reads", async () => {
		const { db } = ctx;
		const loader = emdashLoader();
		const gallery = (src: string) => ({
			slides: [
				null,
				{ image: { provider: "local", src } },
				{ image: { provider: "local", id: "keep", src: "original" } },
				{ image: { provider: "remote", src: "external" } },
			],
		});
		const result = await handleContentCreate(db, "post", {
			data: { title: "Published", gallery: gallery("live") },
			status: "published",
		});
		if (!result.success) throw new Error("Failed to create post");
		const id = result.data!.item.id;
		const revision = await new RevisionRepository(db).create({
			collection: "post",
			entryId: id,
			data: { title: "Preview", gallery: gallery("draft") },
		});
		await new ContentRepository(db).setDraftRevision("post", id, revision.id);

		const load = (revisionId?: string) =>
			runWithContext({ db, editMode: false }, () =>
				loader.loadEntry!({ filter: { type: "post", id, revisionId } }),
			);
		const expected = (key: string) => ({
			slides: [
				null,
				{ image: { provider: "local", src: "/_emdash/api/media/file/" + key, id: key } },
				{ image: { provider: "local", src: "/_emdash/api/media/file/original", id: "keep" } },
				{ image: { provider: "remote", src: "external" } },
			],
		});
		const list = await runWithContext({ db, editMode: false }, () =>
			loader.loadCollection!({ filter: { type: "post", draftRevisions: "all" } }),
		);
		const preview = list.entries![0]!.data.gallery as ReturnType<typeof gallery>;
		expect(preview).toStrictEqual(expected("draft"));
		preview.slides[1]!.image.src = "changed";
		preview.slides.pop();
		expect((await load(revision.id))!.data.gallery).toStrictEqual(expected("draft"));
		// PostgreSQL returns a decoded JSON column. Only serialized fields go through media normalization.
		const published = dialect === "postgres" ? gallery("live") : expected("live");
		expect((await load())!.data.gallery).toStrictEqual(published);
	});
});
