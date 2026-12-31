import type { Kysely } from "kysely";

/**
 * Share links for drafts. Each row is one `_preview` link: the entry it opens,
 * who made it, and when it expires or was turned off. The token in the URL is
 * derived from the row id and the preview secret, so no secret is stored here.
 *
 * `created_by` has no foreign key: deleting the user must leave the row, so
 * the link reads as turned off rather than as a missing row, which a link
 * under two minutes old is trusted to be.
 *
 * Every statement is guarded so `up()` can restart after any of them.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
	await db.schema
		.createTable("_emdash_preview_links")
		.ifNotExists()
		.addColumn("id", "text", (col) => col.primaryKey())
		.addColumn("collection", "text", (col) => col.notNull())
		.addColumn("entry_id", "text", (col) => col.notNull())
		.addColumn("label", "text")
		.addColumn("created_by", "text", (col) => col.notNull())
		.addColumn("created_at", "text", (col) => col.notNull())
		.addColumn("expires_at", "text", (col) => col.notNull())
		.addColumn("revoked_at", "text")
		.addColumn("revoked_by", "text")
		.addColumn("last_viewed_at", "text")
		.addColumn("view_count", "integer", (col) => col.notNull().defaultTo(0))
		.execute();

	await db.schema
		.createIndex("idx__emdash_preview_links_entry")
		.ifNotExists()
		.on("_emdash_preview_links")
		.columns(["collection", "entry_id"])
		.execute();

	await db.schema
		.createIndex("idx__emdash_preview_links_created_by")
		.ifNotExists()
		.on("_emdash_preview_links")
		.column("created_by")
		.execute();

	await db.schema
		.createIndex("idx__emdash_preview_links_expires_at")
		.ifNotExists()
		.on("_emdash_preview_links")
		.column("expires_at")
		.execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await db.schema.dropTable("_emdash_preview_links").ifExists().execute();
}
