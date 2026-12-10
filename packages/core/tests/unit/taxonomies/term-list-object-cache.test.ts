/**
 * Taxonomy term lists and entry-term hydration use independent cache lifetimes.
 *
 * Without an object cache backend `cachedQuery` runs its loader every time and
 * a missing invalidation is invisible — these tests inject one so it isn't.
 */

import type { Kysely, KyselyPlugin } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("virtual:emdash/wait-until", () => ({ waitUntil: undefined }), { virtual: true });

vi.mock("../../../src/loader.js", () => ({
	getDb: vi.fn(),
	resetTaxonomyNamesCache: vi.fn(),
}));

import { handleBulkTag } from "../../../src/api/handlers/bulk-tag.js";
import { handleContentUpdate } from "../../../src/api/handlers/content.js";
import { handleTermReorder } from "../../../src/api/handlers/taxonomies.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { TaxonomyRepository } from "../../../src/database/repositories/taxonomy.js";
import type { Database } from "../../../src/database/types.js";
import { getDb } from "../../../src/loader.js";
import {
	__setObjectCacheBackendForTests,
	type ObjectCacheBackend,
} from "../../../src/object-cache/index.js";
import { runWithContext } from "../../../src/request-context.js";
import {
	getEntryTerms,
	getTaxonomyTerms,
	resetTaxonomyDefsCacheForTests,
} from "../../../src/taxonomies/index.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

function memoryBackend(): ObjectCacheBackend {
	const store = new Map<string, string>();
	return {
		get: (k) => Promise.resolve(store.get(k) ?? null),
		set: (k, v) => {
			store.set(k, v);
			return Promise.resolve();
		},
		delete: (k) => {
			store.delete(k);
			return Promise.resolve();
		},
	};
}

async function flush(): Promise<void> {
	await new Promise((r) => setTimeout(r, 0));
}

describe("taxonomy term cache invalidation", () => {
	let db: Kysely<Database>;
	let repo: TaxonomyRepository;
	let termListReads: { count: number };

	beforeEach(async () => {
		const originalDb = await setupTestDatabaseWithCollections();
		termListReads = { count: 0 };
		const termListPlugin: KyselyPlugin = {
			transformQuery({ node, queryId }) {
				const sql = originalDb.getExecutor().compileQuery(node, queryId).sql;
				if (/\bfrom ["`]taxonomies["`]/i.test(sql)) termListReads.count++;
				return node;
			},
			transformResult: (args) => Promise.resolve(args.result),
		};
		db = originalDb.withPlugin(termListPlugin);
		vi.mocked(getDb).mockResolvedValue(db);
		await db
			.updateTable("_emdash_taxonomy_def_groups")
			.set({ collections: JSON.stringify(["post"]) })
			.where("name", "=", "category")
			.execute();
		await db
			.updateTable("_emdash_taxonomy_defs")
			.set({ collections: JSON.stringify(["post"]) })
			.where("name", "=", "category")
			.execute();
		resetTaxonomyDefsCacheForTests();
		__setObjectCacheBackendForTests(memoryBackend(), { revalidate: 60_000, defaultTtl: 3600 });
		repo = new TaxonomyRepository(originalDb);
	});

	afterEach(async () => {
		__setObjectCacheBackendForTests(null);
		await teardownTestDatabase(db);
		vi.restoreAllMocks();
	});

	/** Labels of `category`, read through the cached runtime helper. */
	function readLabels(): Promise<string[]> {
		return runWithContext({ editMode: false, db }, async () =>
			(await getTaxonomyTerms("category", { includeCounts: false })).map((term) => term.label),
		);
	}

	function readEntryLabels(entryId: string): Promise<string[]> {
		return runWithContext({ editMode: false, db }, async () =>
			(await getEntryTerms("post", entryId, "category")).map((term) => term.label),
		);
	}

	it("serves the new order after a reorder rather than the cached one", async () => {
		const zebra = await repo.create({ name: "category", slug: "z", label: "Zebra" });
		const apple = await repo.create({ name: "category", slug: "a", label: "Apple" });
		await flush();

		// Warm the cache with the creation order.
		expect(await readLabels()).toEqual(["Zebra", "Apple"]);
		await flush();

		const result = await handleTermReorder(db, "category", { ids: [apple.id, zebra.id] });
		expect(result.success).toBe(true);
		await flush();

		expect(await readLabels()).toEqual(["Apple", "Zebra"]);
	});

	it("keeps term lists warm while assignment and hydration caches refresh", async () => {
		const post = await new ContentRepository(db).create({
			type: "post",
			slug: "hello",
			status: "published",
			data: { title: "Hello" },
		});
		const zebra = await repo.create({ name: "category", slug: "z", label: "Zebra" });
		await flush();

		expect(await readLabels()).toEqual(["Zebra"]);
		expect(termListReads.count).toBe(1);
		expect(await readEntryLabels(post.id)).toEqual([]);

		termListReads.count = 0;
		await repo.attachToEntry("post", post.id, zebra.id);
		await flush();

		// Assignment invalidation must not evict the count-free list.
		expect(await readLabels()).toEqual(["Zebra"]);
		expect(termListReads.count).toBe(0);
		expect((await getTaxonomyTerms("category")).find((term) => term.id === zebra.id)?.count).toBe(
			1,
		);
		// Exercise the public hydration helper, rather than the repository's
		// uncached getTermsForEntry helper.
		expect(await readEntryLabels(post.id)).toEqual(["Zebra"]);

		termListReads.count = 0;
		await repo.detachFromEntry("post", post.id, zebra.id);
		await flush();
		expect(await readLabels()).toEqual(["Zebra"]);
		expect(termListReads.count).toBe(0);
		expect((await getTaxonomyTerms("category")).find((term) => term.id === zebra.id)?.count).toBe(
			0,
		);
		expect(await readEntryLabels(post.id)).toEqual([]);
	});

	it("keeps the term list warm when content update assigns terms", async () => {
		const post = await new ContentRepository(db).create({
			type: "post",
			slug: "update-post",
			status: "published",
			data: { title: "Update post" },
		});
		const zebra = await repo.create({ name: "category", slug: "z", label: "Zebra" });
		await flush();

		expect(await readLabels()).toEqual(["Zebra"]);
		expect(await readEntryLabels(post.id)).toEqual([]);
		expect((await getTaxonomyTerms("category")).find((term) => term.id === zebra.id)?.count).toBe(
			0,
		);

		const result = await handleContentUpdate(db, "post", post.id, {
			taxonomies: { category: ["z"] },
		});
		expect(result.success).toBe(true);
		await flush();
		termListReads.count = 0;

		expect(await readLabels()).toEqual(["Zebra"]);
		expect(termListReads.count).toBe(0);
		expect((await getTaxonomyTerms("category")).find((term) => term.id === zebra.id)?.count).toBe(
			1,
		);
		expect(await readEntryLabels(post.id)).toEqual(["Zebra"]);
	});

	it("keeps the term list warm when bulk tag applies a term", async () => {
		const post = await new ContentRepository(db).create({
			type: "post",
			slug: "bulk-post",
			status: "published",
			data: { title: "Bulk post" },
		});
		const zebra = await repo.create({ name: "category", slug: "z", label: "Zebra" });
		await flush();

		expect(await readLabels()).toEqual(["Zebra"]);
		expect(await readEntryLabels(post.id)).toEqual([]);
		expect((await getTaxonomyTerms("category")).find((term) => term.id === zebra.id)?.count).toBe(
			0,
		);

		const result = await handleBulkTag(db, "https://example.com", {
			termId: zebra.id,
			apply: true,
			items: [{ collection: "post", id: post.id }],
		});
		expect(result.success).toBe(true);
		await flush();
		termListReads.count = 0;

		expect(await readLabels()).toEqual(["Zebra"]);
		expect(termListReads.count).toBe(0);
		expect((await getTaxonomyTerms("category")).find((term) => term.id === zebra.id)?.count).toBe(
			1,
		);
		expect(await readEntryLabels(post.id)).toEqual(["Zebra"]);
	});

	it("refreshes the cached term list after creating a term", async () => {
		await repo.create({ name: "category", slug: "z", label: "Zebra" });
		expect(await readLabels()).toEqual(["Zebra"]);
		termListReads.count = 0;

		await repo.create({ name: "category", slug: "a", label: "Apple" });
		expect(await readLabels()).toEqual(["Zebra", "Apple"]);
		expect(termListReads.count).toBe(1);
	});

	it("refreshes the cached term list after updating a term", async () => {
		const zebra = await repo.create({ name: "category", slug: "z", label: "Zebra" });
		expect(await readLabels()).toEqual(["Zebra"]);
		termListReads.count = 0;

		await repo.update(zebra.id, { label: "Updated zebra" });
		expect(await readLabels()).toEqual(["Updated zebra"]);
		expect(termListReads.count).toBe(1);
	});

	it("refreshes the cached term list after deleting a term", async () => {
		const zebra = await repo.create({ name: "category", slug: "z", label: "Zebra" });
		await repo.create({ name: "category", slug: "a", label: "Apple" });
		expect(await readLabels()).toEqual(["Zebra", "Apple"]);
		termListReads.count = 0;

		await repo.delete(zebra.id);
		expect(await readLabels()).toEqual(["Apple"]);
		expect(termListReads.count).toBe(1);
	});

	it("serves a warm term list to a write that never invalidated", async () => {
		const zebra = await repo.create({ name: "category", slug: "z", label: "Zebra" });
		await repo.create({ name: "category", slug: "a", label: "Apple" });
		await flush();

		expect(await readLabels()).toEqual(["Zebra", "Apple"]);
		await flush();

		// Reorder behind the cache's back, so nothing bumps the epoch.
		await db.updateTable("taxonomies").set({ sort_order: 5 }).where("id", "=", zebra.id).execute();

		expect(await readLabels()).toEqual(["Zebra", "Apple"]);
	});
});
