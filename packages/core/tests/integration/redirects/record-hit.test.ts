import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { RedirectRepository } from "../../../src/database/repositories/redirect.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const CREATED_AT = "2026-01-01T00:00:00.000Z";

describeEachDialect("RedirectRepository.recordHit", (dialect) => {
	let ctx: DialectTestContext;
	let repo: RedirectRepository;
	let id: string;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		repo = new RedirectRepository(ctx.db);
		id = (await repo.create({ source: "/old", destination: "/new" })).id;
		await ctx.db
			.updateTable("_emdash_redirects")
			.set({ updated_at: CREATED_AT })
			.where("id", "=", id)
			.execute();
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function readRedirect() {
		return ctx.db
			.selectFrom("_emdash_redirects")
			.select(["hits", "last_hit_at", "updated_at"])
			.where("id", "=", id)
			.executeTakeFirstOrThrow();
	}

	it("counts the hit without changing updated_at", async () => {
		await repo.recordHit(id);

		const row = await readRedirect();
		expect(row.hits).toBe(1);
		expect(row.last_hit_at).not.toBeNull();
		expect(row.updated_at).toBe(CREATED_AT);
	});

	it("still counts hits while the site is read-only", async () => {
		await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, '{}')`.execute(ctx.db);

		await repo.recordHit(id);
		await repo.recordHit(id);

		const row = await readRedirect();
		expect(row.hits).toBe(2);
		expect(row.updated_at).toBe(CREATED_AT);
	});
});
