import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { FTSManager } from "../../../src/search/fts-manager.js";
import { searchCollection, searchWithDb } from "../../../src/search/query.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

describe.each(["cross-collection", "single-collection"] as const)("%s snippet selection", (api) => {
	let db: Kysely<Database>;
	let repo: ContentRepository;

	beforeEach(async () => {
		db = await setupTestDatabase();
		repo = new ContentRepository(db);
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "post", label: "Posts", supports: ["search"] });
		await registry.createField("post", {
			slug: "title",
			label: "Title",
			type: "string",
			searchable: true,
		});
		await registry.createField("post", {
			slug: "body",
			label: "Body",
			type: "text",
			searchable: true,
		});
		await new FTSManager(db).enableSearch("post");
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	function search(query: string) {
		return api === "cross-collection"
			? searchWithDb(db, query, { collections: ["post"] })
			: searchCollection(db, "post", query);
	}

	it("highlights a body-only match instead of repeating the title", async () => {
		await repo.create({
			type: "post",
			slug: "travel-guide",
			status: "published",
			data: { title: "Travel guide", body: "Visit Houston & explore <downtown>." },
		});

		const { items } = await search("houston");

		expect(items).toHaveLength(1);
		expect(items[0].title).toBe("Travel guide");
		expect(items[0].snippet).toBe("Visit <mark>Houston</mark> &amp; explore &lt;downtown&gt;.");
	});

	it("highlights a title-only match", async () => {
		await repo.create({
			type: "post",
			slug: "houston-guide",
			status: "published",
			data: { title: "Houston guide", body: "Plan your next trip." },
		});

		const { items } = await search("houston");

		expect(items).toHaveLength(1);
		expect(items[0].snippet).toBe("<mark>Houston</mark> guide");
	});

	it("selects matching body text when the title is null", async () => {
		await repo.create({
			type: "post",
			slug: "untitled",
			status: "published",
			data: { title: null, body: "Visit Houston today." },
		});

		const { items } = await search("houston");

		expect(items).toHaveLength(1);
		expect(items[0].title).toBeUndefined();
		expect(items[0].snippet).toBe("Visit <mark>Houston</mark> today.");
	});
});
