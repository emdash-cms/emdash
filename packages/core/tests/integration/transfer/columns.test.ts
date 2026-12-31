import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { listTableColumns, listTablesLike } from "../../../src/database/dialect-helpers.js";
import { readOnlyGuardKind } from "../../../src/database/read-only-guard.js";
import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { TransferError } from "../../../src/transfer/errors.js";
import {
	assertColumnCoverage,
	classifyTable,
	getColumnSpecs,
	listUnclassifiedColumns,
	PORTABLE_TABLES,
} from "../../../src/transfer/format/columns.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectName,
	type DialectTestContext,
} from "../../utils/test-db.js";
import { createMemoryStorage } from "../../utils/transfer/memory-storage.js";
import { buildOriginSite } from "../../utils/transfer/origin-site.js";

const SQLITE_TRIGGER_EVENT = /\bBEFORE\s+(INSERT|UPDATE|DELETE)(?:\s+OF\s+([\s\S]+?))?\s+ON\s/i;

/** Every read-only guard trigger, as `{ table: { trigger: shape } }`. */
async function listGuardTriggers(
	db: Kysely<Database>,
	dialect: DialectName,
): Promise<Record<string, Record<string, string>>> {
	const triggers: Record<string, Record<string, string>> = {};
	const add = (table: string, name: string, shape: string) => {
		triggers[table] = { ...triggers[table], [name]: shape };
	};
	if (dialect === "postgres") {
		const result = await sql<{
			table_name: string;
			name: string;
			type: number;
			columns: string[] | null;
		}>`
			SELECT
				relation.relname AS table_name,
				trigger.tgname AS name,
				trigger.tgtype AS type,
				(
					SELECT array_agg(attribute.attname::text ORDER BY attribute.attname)
					FROM pg_attribute AS attribute
					WHERE attribute.attrelid = trigger.tgrelid AND attribute.attnum = ANY (trigger.tgattr)
				) AS columns
			FROM pg_trigger AS trigger
			INNER JOIN pg_class AS relation ON relation.oid = trigger.tgrelid
			INNER JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
			WHERE namespace.nspname = current_schema()
				AND NOT trigger.tgisinternal
				AND left(trigger.tgname, 17) = 'emdash_read_only_'
		`.execute(db);
		for (const row of result.rows) {
			const of = row.columns ? ` of ${row.columns.join(",")}` : "";
			add(row.table_name, row.name, `type ${row.type}${of}`);
		}
		return triggers;
	}
	const result = await sql<{ table_name: string; name: string; definition: string }>`
		SELECT tbl_name AS table_name, name, sql AS definition
		FROM sqlite_master
		WHERE type = 'trigger' AND substr(name, 1, 17) = 'emdash_read_only_'
	`.execute(db);
	for (const row of result.rows) {
		const match = SQLITE_TRIGGER_EVENT.exec(row.definition);
		const event = match?.[1]?.toLowerCase() ?? "unknown";
		const columns = match?.[2]
			?.split(",")
			.map((column) => column.trim().replaceAll('"', ""))
			.toSorted();
		add(row.table_name, row.name, `before ${event}${columns ? ` of ${columns.join(",")}` : ""}`);
	}
	return triggers;
}

/** The triggers each guarded table must have, in the shape {@link listGuardTriggers} reports. */
async function expectedGuardTriggers(
	db: Kysely<Database>,
	dialect: DialectName,
	tables: readonly string[],
): Promise<Record<string, Record<string, string>>> {
	const expected: Record<string, Record<string, string>> = {};
	for (const table of tables) {
		const kind = readOnlyGuardKind(table);
		if (!kind) continue;
		const updateOf =
			kind === "redirects"
				? ` of ${(await listTableColumns(db, table))
						.map((column) => column.name)
						.filter((column) => column !== "hits" && column !== "last_hit_at")
						.toSorted()
						.join(",")}`
				: "";
		if (dialect === "postgres") {
			// tgtype bits: 1 row, 2 before, 4 insert, 8 delete, 16 update, 32 truncate.
			expected[table] =
				kind === "options" || kind === "pluginStorage"
					? { emdash_read_only_guard: "type 34", emdash_read_only_guard_row: "type 31" }
					: { emdash_read_only_guard: `type 62${updateOf}` };
		} else {
			expected[table] = {
				[`emdash_read_only_${table}_insert`]: "before insert",
				[`emdash_read_only_${table}_update`]: `before update${updateOf}`,
				[`emdash_read_only_${table}_delete`]: "before delete",
			};
		}
	}
	return expected;
}

describeEachDialect("transfer column classification", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function buildSiteWithSearch(): Promise<void> {
		await buildOriginSite(ctx.db, createMemoryStorage());
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({ slug: "products", label: "Products", supports: ["search"] });
		await registry.createField("products", {
			slug: "name",
			label: "Name",
			type: "string",
			searchable: true,
		});
		if (dialect === "sqlite") {
			const { FTSManager } = await import("../../../src/search/fts-manager.js");
			await new FTSManager(ctx.db).enableSearch("products");
		}
	}

	it("classifies every table and every portable column after all migrations", async () => {
		await buildSiteWithSearch();

		const tables = await listTablesLike(ctx.db, "%");
		const unclassified = tables.filter((table) => classifyTable(table) === "unclassified");
		expect(unclassified).toEqual([]);

		for (const spec of PORTABLE_TABLES) {
			expect(tables, spec.table).toContain(spec.table);
			await assertColumnCoverage(ctx.db, spec.table);
		}
		const contentTables = tables.filter((table) => classifyTable(table) === "content");
		expect(contentTables.toSorted()).toEqual(["ec_pages", "ec_posts", "ec_products"]);
		for (const table of contentTables) await assertColumnCoverage(ctx.db, table);
	});

	it("guards exactly the guarded tables after all migrations", async () => {
		await buildSiteWithSearch();
		const tables = await listTablesLike(ctx.db, "%");

		const triggers = await listGuardTriggers(ctx.db, dialect);
		expect(triggers).toEqual(await expectedGuardTriggers(ctx.db, dialect, tables));

		for (const guarded of [
			"options",
			"_plugin_storage",
			"_emdash_redirects",
			"media",
			"ec_products",
		]) {
			expect(triggers, guarded).toHaveProperty([guarded]);
		}
		const unguarded = tables.filter(
			(table) =>
				["_plugin_state", "_plugin_indexes", "users", "audit_logs", "_emdash_cron_tasks"].includes(
					table,
				) ||
				table.startsWith("_emdash_transfer_") ||
				table.startsWith("_emdash_fts_"),
		);
		expect(unguarded.length).toBeGreaterThan(5);
		for (const table of unguarded) expect(triggers, table).not.toHaveProperty([table]);
	});

	it("classifies ec_* field columns from the collection's registered fields", async () => {
		await buildOriginSite(ctx.db, createMemoryStorage());
		const specs = await getColumnSpecs(ctx.db, "ec_posts");
		expect(specs.rating).toEqual({ class: "field", property: "rating", codec: "real" });
		expect(specs.content).toEqual({ class: "field", property: "content", codec: "nativeJson" });
		expect(specs.title).toEqual({ class: "field", property: "title", codec: "text" });
		expect(specs.author_id).toEqual({
			class: "principal",
			property: "authorPrincipal",
			codec: "text",
		});
	});

	it("fails coverage when a migration adds a column nobody classified", async () => {
		await sql`ALTER TABLE _emdash_menus ADD COLUMN surprise text`.execute(ctx.db);
		expect(await listUnclassifiedColumns(ctx.db, "_emdash_menus")).toEqual(["surprise"]);
		await expect(assertColumnCoverage(ctx.db, "_emdash_menus")).rejects.toMatchObject({
			code: "TRANSFER_SCHEMA_UNCLASSIFIED",
		});
	});

	it("fails coverage for a content column that is not a registered field", async () => {
		await buildOriginSite(ctx.db, createMemoryStorage());
		await sql`ALTER TABLE ec_posts ADD COLUMN orphan_column text`.execute(ctx.db);
		await expect(assertColumnCoverage(ctx.db, "ec_posts")).rejects.toBeInstanceOf(TransferError);
	});

	it("refuses to classify a table that is not portable", async () => {
		await expect(getColumnSpecs(ctx.db, "users")).rejects.toMatchObject({
			code: "TRANSFER_SCHEMA_UNCLASSIFIED",
		});
		expect(classifyTable("some_new_table")).toBe("unclassified");
		expect(classifyTable("_emdash_transfer_operations")).toBe("nonPortable");
	});
});
