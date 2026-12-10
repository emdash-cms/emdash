import { sql, type Kysely } from "kysely";

import {
	backfillContentBylineMetadata,
	installContentBylineMetadataTriggers,
} from "../content-byline-metadata.js";
import { columnExists, listTablesLike } from "../dialect-helpers.js";
import type { Database } from "../types.js";

const TABLE = "_emdash_content_bylines";
const columns = [
	"content_status",
	"content_deleted_at",
	"content_locale",
	"content_published_at",
	"content_created_at",
] as const;

export async function up(db: Kysely<unknown>): Promise<void> {
	for (const column of columns) {
		if (!(await columnExists(db, TABLE, column))) {
			await sql`ALTER TABLE ${sql.ref(TABLE)} ADD COLUMN ${sql.ref(column)} TEXT`.execute(db);
		}
	}

	const collections = await (db as Kysely<Database>)
		.selectFrom("_emdash_collections")
		.select("slug")
		.execute();
	const tables = new Set(await listTablesLike(db, "ec_%"));
	for (const { slug } of collections) {
		if (!tables.has(`ec_${slug}`)) continue;
		if (await installContentBylineMetadataTriggers(db as Kysely<Database>, slug)) {
			await backfillContentBylineMetadata(db as Kysely<Database>, slug);
		}
	}
	await sql`CREATE INDEX IF NOT EXISTS idx_content_bylines_pub ON ${sql.ref(TABLE)} (byline_id, collection_slug, content_deleted_at, content_status, content_published_at DESC, content_id DESC)`.execute(
		db,
	);
	await sql`CREATE INDEX IF NOT EXISTS idx_content_bylines_crt ON ${sql.ref(TABLE)} (byline_id, collection_slug, content_deleted_at, content_status, content_created_at DESC, content_id DESC)`.execute(
		db,
	);
	await sql`CREATE INDEX IF NOT EXISTS idx_content_bylines_loc_pub ON ${sql.ref(TABLE)} (byline_id, collection_slug, content_deleted_at, content_status, content_locale, content_published_at DESC, content_id DESC)`.execute(
		db,
	);
	await sql`CREATE INDEX IF NOT EXISTS idx_content_bylines_loc_crt ON ${sql.ref(TABLE)} (byline_id, collection_slug, content_deleted_at, content_status, content_locale, content_created_at DESC, content_id DESC)`.execute(
		db,
	);
}

export async function down(_db: Kysely<unknown>): Promise<void> {
	// no-op
}
