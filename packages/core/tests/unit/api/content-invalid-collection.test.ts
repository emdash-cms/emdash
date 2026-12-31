import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrapResult } from "../../../src/api/error.js";
import {
	handleContentAuthors,
	handleContentCompare,
	handleContentGet,
	handleContentGetIncludingTrashed,
	handleContentList,
	handleContentListTrashed,
	handleContentTranslations,
} from "../../../src/api/handlers/content.js";
import { handleRevisionList } from "../../../src/api/handlers/revision.js";
import type { ApiResult } from "../../../src/api/types.js";
import type { Database } from "../../../src/database/types.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

describe("Content API invalid collection names", () => {
	let testDb: Kysely<Database>;

	beforeEach(async () => {
		testDb = await setupTestDatabaseWithCollections();
	});

	afterEach(async () => {
		await teardownTestDatabase(testDb);
	});

	const handlers: Array<{
		name: string;
		run: (db: Kysely<Database>, collection: string) => Promise<ApiResult<unknown>>;
	}> = [
		{ name: "list", run: (db, collection) => handleContentList(db, collection, {}) },
		{ name: "get", run: (db, collection) => handleContentGet(db, collection, "x") },
		{
			name: "get including trashed",
			run: (db, collection) => handleContentGetIncludingTrashed(db, collection, "x"),
		},
		{ name: "trash", run: (db, collection) => handleContentListTrashed(db, collection) },
		{ name: "authors", run: (db, collection) => handleContentAuthors(db, collection) },
		{ name: "compare", run: (db, collection) => handleContentCompare(db, collection, "x") },
		{
			name: "translations",
			run: (db, collection) => handleContentTranslations(db, collection, "x"),
		},
		{
			name: "revisions",
			run: (db, collection) => handleRevisionList(db, collection, "x"),
		},
	];

	describe.each(handlers)("$name", ({ run }) => {
		it.each(["case-studies", "Posts", "1posts", "a".repeat(129)])(
			"returns collection not found for %s",
			async (collection) => {
				const result = await run(testDb, collection);
				expect(result).toEqual({
					success: false,
					error: {
						code: "COLLECTION_NOT_FOUND",
						message: `Collection '${collection}' not found`,
					},
				});
				expect(unwrapResult(result).status).toBe(404);
			},
		);
	});

	it.each([
		{ name: "list", run: (db: Kysely<Database>) => handleContentList(db, "projects", {}) },
		{ name: "trash", run: (db: Kysely<Database>) => handleContentListTrashed(db, "projects") },
	])(
		"returns collection not found for a well-formed missing collection in $name",
		async ({ run }) => {
			const result = await run(testDb);
			expect(result.error?.code).toBe("COLLECTION_NOT_FOUND");
			expect(unwrapResult(result).status).toBe(404);
		},
	);

	it("still returns item not found for a missing entry in an existing collection", async () => {
		const result = await handleContentGet(testDb, "post", "x");
		expect(result.error?.code).toBe("NOT_FOUND");
		expect(unwrapResult(result).status).toBe(404);
	});
});
