import { Role } from "@emdash-cms/auth";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { POST as saveRecovery } from "../../../src/astro/routes/api/content/[collection]/[id]/revisions.js";
import { POST as joinRoom } from "../../../src/astro/routes/api/content/[collection]/[id]/room.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const USER = { id: "user_editor", role: Role.EDITOR, name: "Editor" } as const;
const INVALID_COLLECTIONS = ["case-studies", "Posts"] as const;

describeEachDialect("invalid collection route boundaries", (dialect) => {
	let ctx: DialectTestContext;
	let runtime: EmDashRuntime;
	let entryId: string;
	let fingerprint: { version: string; commit: string; hash: string };

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		await ctx.db
			.insertInto("users")
			.values({ ...USER, email: "editor@example.com", email_verified: 1 })
			.execute();
		const entry = await new ContentRepository(ctx.db).create({
			type: "post",
			data: { title: "Original" },
			slug: "original",
			status: "draft",
			authorId: USER.id,
		});
		entryId = entry.id;
		runtime = createTestRuntime(ctx.db);
		const manifest = await runtime.getManifest();
		fingerprint = { version: manifest.version, commit: manifest.commit ?? "", hash: manifest.hash };
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function expectCollectionNotFound(response: Response) {
		expect(response.status).toBe(404);
		const body = (await response.json()) as { success: false; error: { code: string } };
		expect(body.error.code).toBe("COLLECTION_NOT_FOUND");
	}

	describe.each(INVALID_COLLECTIONS)("%s", (collection) => {
		it("returns collection-not-found for a room join with a valid body and user", async () => {
			const url = new URL(`http://localhost/_emdash/api/content/${collection}/${entryId}/room`);
			const response = await joinRoom({
				params: { collection, id: entryId },
				request: new Request(url, {
					method: "POST",
					headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
					body: JSON.stringify({ fingerprint }),
				}),
				url,
				locals: { user: USER, emdash: runtime },
			} as never);

			await expectCollectionNotFound(response);
		});

		it("returns collection-not-found for recovery with a valid body and user", async () => {
			const url = new URL(
				`http://localhost/_emdash/api/content/${collection}/${entryId}/revisions`,
			);
			const response = await saveRecovery({
				params: { collection, id: entryId },
				request: new Request(url, {
					method: "POST",
					headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
					body: JSON.stringify({ data: { title: "Unsaved" }, slug: "unsaved" }),
				}),
				url,
				locals: { user: USER, emdash: { db: ctx.db } },
			} as never);

			await expectCollectionNotFound(response);
		});
	});
});
