import type { Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
	// Without planner statistics, two equality terms favor this over the enabled-only index.
	await db.schema
		.createIndex("idx_redirects_source_enabled")
		.ifNotExists()
		.on("_emdash_redirects")
		.columns(["source", "enabled"])
		.execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await db.schema.dropIndex("idx_redirects_source_enabled").ifExists().execute();
}
