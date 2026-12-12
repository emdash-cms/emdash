import type { Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
	await db.schema
		.createIndex("idx_comments_content_order")
		.ifNotExists()
		.on("_emdash_comments")
		.columns(["collection", "content_id", "status", "created_at", "id"])
		.execute();

	await db.schema.dropIndex("idx_comments_content").ifExists().execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await db.schema
		.createIndex("idx_comments_content")
		.ifNotExists()
		.on("_emdash_comments")
		.columns(["collection", "content_id", "status"])
		.execute();

	await db.schema.dropIndex("idx_comments_content_order").ifExists().execute();
}
