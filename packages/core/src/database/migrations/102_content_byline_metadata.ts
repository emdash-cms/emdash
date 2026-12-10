import { sql, type Kysely } from "kysely";

import {
	backfillContentBylineMetadata,
	installContentBylineMetadataTriggers,
	installGlobalContentBylineMetadataTriggers,
} from "../content-byline-metadata.js";
import { columnExists, listTablesLike } from "../dialect-helpers.js";
import type { Database } from "../types.js";

const CREDIT = "_emdash_content_bylines";
const METADATA = "_emdash_content_byline_metadata";
const CREDIT_COLUMNS = [
	"content_status",
	"content_deleted_at",
	"content_locale",
	"content_published_at",
	"content_created_at",
] as const;

export async function up(db: Kysely<unknown>): Promise<void> {
	await db.schema
		.createTable(METADATA)
		.ifNotExists()
		.addColumn("collection_slug", "text", (column) => column.notNull())
		.addColumn("content_id", "text", (column) => column.notNull())
		.addColumn("status", "text")
		.addColumn("deleted_at", "text")
		.addColumn("locale", "text")
		.addColumn("published_at", "text")
		.addColumn("created_at", "text")
		.addPrimaryKeyConstraint("pk_content_byline_metadata", ["collection_slug", "content_id"])
		.execute();
	for (const column of CREDIT_COLUMNS) {
		if (!(await columnExists(db, CREDIT, column)))
			await sql`ALTER TABLE ${sql.ref(CREDIT)} ADD COLUMN ${sql.ref(column)} TEXT`.execute(db);
	}
	await installGlobalContentBylineMetadataTriggers(db as Kysely<Database>);
	const registered = await (db as Kysely<Database>)
		.selectFrom("_emdash_collections")
		.select("slug")
		.execute();
	const tables = new Set(await listTablesLike(db, "ec_%"));
	for (const { slug } of registered) {
		if (
			!tables.has(`ec_${slug}`) ||
			!(await installContentBylineMetadataTriggers(db as Kysely<Database>, slug))
		)
			continue;
		await backfillContentBylineMetadata(db as Kysely<Database>, slug);
	}
	await sql`CREATE INDEX IF NOT EXISTS idx_content_bylines_pub ON ${sql.ref(CREDIT)} (byline_id, collection_slug, content_deleted_at, content_status, content_published_at DESC, content_id DESC)`.execute(
		db,
	);
	await sql`CREATE INDEX IF NOT EXISTS idx_content_bylines_crt ON ${sql.ref(CREDIT)} (byline_id, collection_slug, content_deleted_at, content_status, content_created_at DESC, content_id DESC)`.execute(
		db,
	);
	await sql`CREATE INDEX IF NOT EXISTS idx_content_bylines_loc_pub ON ${sql.ref(CREDIT)} (byline_id, collection_slug, content_deleted_at, content_status, content_locale, content_published_at DESC, content_id DESC)`.execute(
		db,
	);
	await sql`CREATE INDEX IF NOT EXISTS idx_content_bylines_loc_crt ON ${sql.ref(CREDIT)} (byline_id, collection_slug, content_deleted_at, content_status, content_locale, content_created_at DESC, content_id DESC)`.execute(
		db,
	);
}

export async function down(_db: Kysely<unknown>): Promise<void> {}
