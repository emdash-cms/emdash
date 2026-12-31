import { afterEach, beforeEach, expect, it } from "vitest";

import { BylineRepository } from "../../../src/database/repositories/byline.js";
import { resolveImportByline } from "../../../src/import/utils.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("WXR guest authors", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	function resolve(scope: string) {
		return resolveImportByline(
			"guest",
			"Guest",
			undefined,
			new BylineRepository(ctx.db),
			new Map(),
			scope,
		);
	}

	it("converges on one guest when requests race and separates independent imports", async () => {
		const [a, b] = await Promise.all([resolve("first"), resolve("first")]);
		expect(a).toBeTruthy();
		expect(b).toBe(a);
		const next = await resolve("second");
		expect(next).not.toBe(a);
		const rows = await ctx.db.selectFrom("_emdash_bylines").select("id").execute();
		expect(rows).toHaveLength(2);
	});

	it("preserves the original credit and edits when a guest is linked to a user", async () => {
		const id = await resolve("first");
		if (!id) throw new Error("Missing guest");
		await ctx.db
			.insertInto("users")
			.values({
				id: "editor",
				email: "editor@example.com",
				name: "Editor",
				role: 30,
				email_verified: 1,
			})
			.execute();
		const repo = new BylineRepository(ctx.db);
		await repo.update(id, { isGuest: false, userId: "editor", displayName: "Updated name" });
		expect(await resolve("first")).toBe(id);
		expect(await repo.findById(id)).toMatchObject({
			isGuest: false,
			userId: "editor",
			displayName: "Updated name",
		});
	});
});
