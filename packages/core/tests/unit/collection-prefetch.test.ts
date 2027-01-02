import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runWithContext } from "../../src/request-context.js";
import { getCollectionInfo, prefetchCollectionInfo } from "../../src/schema/query.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../utils/test-db.js";

vi.mock("virtual:emdash/wait-until", () => ({ waitUntil: undefined }), { virtual: true });

describe("collection metadata prefetch", () => {
	let db: Awaited<ReturnType<typeof setupTestDatabaseWithCollections>>;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it.each([true, false])(
		"shares the settings read only on concurrent adapters (concurrent: %s)",
		async (concurrent) => {
			Object.defineProperty(db.getExecutor().adapter, "supportsMultipleConnections", {
				value: concurrent,
			});
			const tasks: Promise<unknown>[] = [];
			const execute = vi.spyOn(db.getExecutor(), "executeQuery");
			await runWithContext(
				{ db, editMode: false, hostWaitUntil: () => (task) => tasks.push(task) },
				async () => {
					prefetchCollectionInfo("post");
					await Promise.all(tasks);
					expect(execute).toHaveBeenCalledTimes(concurrent ? 1 : 0);

					const [first, second] = await Promise.all([
						getCollectionInfo("post"),
						getCollectionInfo("post"),
					]);
					expect(first?.slug).toBe("post");
					expect(second).toEqual(first);
					expect(execute).toHaveBeenCalledTimes(1);
				},
			);
		},
	);
});
