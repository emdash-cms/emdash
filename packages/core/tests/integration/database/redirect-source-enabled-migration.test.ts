import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import * as migration102 from "../../../src/database/migrations/102_redirects_source_enabled.js";
import { createMigrator } from "../../../src/database/migrations/runner.js";
import { RedirectRepository } from "../../../src/database/repositories/redirect.js";
import {
	createForDialect,
	describeEachDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("redirect source and enabled index migration", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await createForDialect(dialect);
		const { error } = await createMigrator(ctx.db, {
			migrationTableSchema: ctx.pgCtx?.schemaName,
		}).migrateTo("101_verify_setup_owner_email");
		if (error) throw error;

		await sql`
			INSERT INTO _emdash_redirects
				(id, source, destination, is_pattern, enabled)
			VALUES
				('enabled-exact', '/exact', '/destination', 0, 1),
				('disabled-exact', '/disabled', '/destination-disabled', 0, 0),
				('enabled-pattern', '/pattern/:slug', '/destination-pattern', 1, 1)
		`.execute(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("adds the index without changing redirect data and can restart", async () => {
		const before = await sql<{
			id: string;
			source: string;
			destination: string;
			enabled: number;
			is_pattern: number;
		}>`
			SELECT id, source, destination, enabled, is_pattern
			FROM _emdash_redirects
			ORDER BY id
		`.execute(ctx.db);

		await migration102.up(ctx.db);
		await migration102.up(ctx.db);
		const indexes =
			dialect === "sqlite"
				? await sql<{ name: string }>`
					SELECT name FROM sqlite_master
					WHERE type = 'index' AND tbl_name = '_emdash_redirects'
				`.execute(ctx.db)
				: await sql<{ name: string }>`
					SELECT indexname AS name FROM pg_indexes
					WHERE schemaname = current_schema() AND tablename = '_emdash_redirects'
				`.execute(ctx.db);
		expect(indexes.rows.map((index) => index.name)).toContain("idx_redirects_source_enabled");

		expect(
			(
				await sql`
					SELECT id, source, destination, enabled, is_pattern
					FROM _emdash_redirects
					ORDER BY id
				`.execute(ctx.db)
			).rows,
		).toEqual(before.rows);

		const repository = new RedirectRepository(ctx.db);
		await expect(repository.findExactMatch("/exact")).resolves.toMatchObject({
			id: "enabled-exact",
			source: "/exact",
			destination: "/destination",
			enabled: true,
			isPattern: false,
		});
		await expect(repository.findExactMatch("/disabled")).resolves.toBeNull();
		await expect(repository.findExactMatch("/pattern/:slug")).resolves.toBeNull();

		await migration102.down(ctx.db);
		await migration102.down(ctx.db);
		await migration102.up(ctx.db);

		await expect(repository.findExactMatch("/exact")).resolves.toMatchObject({
			id: "enabled-exact",
		});
		await expect(repository.findExactMatch("/disabled")).resolves.toBeNull();
		await expect(repository.findExactMatch("/pattern/:slug")).resolves.toBeNull();
	});
});
