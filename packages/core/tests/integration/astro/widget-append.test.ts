import { Role } from "@emdash-cms/auth";
import { sql } from "kysely";
import { expect, it, vi } from "vitest";

import { POST } from "../../../src/astro/routes/api/widget-areas/[name]/widgets.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

async function add(db: DialectTestContext["db"], name: string, title: string) {
	const response = await POST({
		params: { name },
		request: new Request("http://localhost/", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ type: "content", title }),
		}),
		locals: { emdash: { db }, user: { id: "admin", role: Role.ADMIN } },
	} as Parameters<typeof POST>[0]);
	expect(response.status).toBe(201);
}

describeEachDialect("Widget creation", (dialect) => {
	it("appends concurrent widgets at distinct positions within their area", async () => {
		const ctx = await setupForDialect(dialect);
		const { db } = ctx;
		try {
			await db
				.insertInto("_emdash_widget_areas")
				.values([
					{ id: "a", name: "sidebar", label: "Sidebar", description: null },
					{ id: "b", name: "footer", label: "Footer", description: null },
				])
				.execute();
			await add(db, "sidebar", "Existing");
			await db
				.updateTable("_emdash_widgets")
				.set({ sort_order: 7 })
				.where("area_id", "=", "a")
				.execute();
			await Promise.all([
				add(db, "sidebar", "One"),
				add(db, "sidebar", "Two"),
				add(db, "sidebar", "Three"),
				add(db, "footer", "Other"),
			]);
			const rows = await db
				.selectFrom("_emdash_widgets")
				.select(["area_id", "sort_order"])
				.orderBy("area_id")
				.orderBy("sort_order")
				.execute();
			expect(rows).toEqual([
				{ area_id: "a", sort_order: 7 },
				{ area_id: "a", sort_order: 8 },
				{ area_id: "a", sort_order: 9 },
				{ area_id: "a", sort_order: 10 },
				{ area_id: "b", sort_order: 0 },
			]);
		} finally {
			await teardownForDialect(ctx);
		}
	});

	it.runIf(dialect === "postgres")(
		"waits for the previous append before choosing a position",
		async () => {
			const ctx = await setupForDialect(dialect);
			const { db } = ctx;
			let second: Promise<PromiseSettledResult<void>[]> | undefined;
			try {
				await db
					.insertInto("_emdash_widget_areas")
					.values({ id: "a", name: "sidebar", label: "Sidebar", description: null })
					.execute();
				await db.transaction().execute(async (trx) => {
					const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx);
					await add(trx, "sidebar", "First");
					second = Promise.allSettled([add(db, "sidebar", "Second")]);
					await vi.waitFor(
						async () => {
							const blocked =
								await sql`select pid from pg_stat_activity where ${rows[0]!.pid}::int = any(pg_blocking_pids(pid))`.execute(
									db,
								);
							expect(blocked.rows.length).toBeGreaterThan(0);
						},
						{ timeout: 3000, interval: 20 },
					);
				});
				expect(await second).toMatchObject([{ status: "fulfilled" }]);
				const rows = await db
					.selectFrom("_emdash_widgets")
					.select(["title", "sort_order"])
					.orderBy("sort_order")
					.execute();
				expect(rows).toEqual([
					{ title: "First", sort_order: 0 },
					{ title: "Second", sort_order: 1 },
				]);
			} finally {
				await second;
				await teardownForDialect(ctx);
			}
		},
	);
});
