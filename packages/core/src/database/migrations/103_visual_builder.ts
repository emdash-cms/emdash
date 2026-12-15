import type { Kysely } from "kysely";

/**
 * Visual builder site layout: the header and footer documents.
 *
 * Each (kind, locale) pair has one document row that points at its published
 * revision and at its unpublished draft. Revisions are append-only, so a
 * published document stays restorable after a newer one replaces it.
 *
 * Timestamps carry no column default: the store writes ISO 8601 strings.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
	await db.schema
		.createTable("_emdash_layout_revisions")
		.ifNotExists()
		.addColumn("id", "text", (col) => col.primaryKey())
		.addColumn("kind", "text", (col) => col.notNull())
		.addColumn("locale", "text", (col) => col.notNull())
		.addColumn("data", "text", (col) => col.notNull())
		.addColumn("author_id", "text", (col) => col.references("users.id").onDelete("set null"))
		.addColumn("created_at", "text", (col) => col.notNull())
		.execute();

	await db.schema
		.createIndex("idx_layout_revisions_document")
		.ifNotExists()
		.on("_emdash_layout_revisions")
		.columns(["kind", "locale", "id"])
		.execute();
	await db.schema
		.createIndex("idx_layout_revisions_author_id")
		.ifNotExists()
		.on("_emdash_layout_revisions")
		.column("author_id")
		.execute();

	await db.schema
		.createTable("_emdash_layout_documents")
		.ifNotExists()
		.addColumn("kind", "text", (col) => col.notNull())
		.addColumn("locale", "text", (col) => col.notNull())
		.addColumn("live_revision_id", "text", (col) => col.references("_emdash_layout_revisions.id"))
		.addColumn("draft_revision_id", "text", (col) => col.references("_emdash_layout_revisions.id"))
		.addColumn("updated_at", "text", (col) => col.notNull())
		.addPrimaryKeyConstraint("pk_layout_documents", ["kind", "locale"])
		.execute();

	await db.schema
		.createIndex("idx_layout_documents_live")
		.ifNotExists()
		.on("_emdash_layout_documents")
		.column("live_revision_id")
		.execute();
	await db.schema
		.createIndex("idx_layout_documents_draft")
		.ifNotExists()
		.on("_emdash_layout_documents")
		.column("draft_revision_id")
		.execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await db.schema.dropTable("_emdash_layout_documents").ifExists().execute();
	await db.schema.dropTable("_emdash_layout_revisions").ifExists().execute();
}
