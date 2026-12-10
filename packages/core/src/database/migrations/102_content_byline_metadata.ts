import { sql, type Kysely } from "kysely";

import { columnExists, isPostgres, listTableColumns, listTablesLike } from "../dialect-helpers.js";
import type { Database } from "../types.js";
import { validateIdentifier } from "../validate.js";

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

// Keep upgrade SQL local so runtime changes cannot alter this migration.
const BACKFILL_BATCH_SIZE = 50;

async function triggerNames(slug: string) {
	validateIdentifier(slug, "collection slug");
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(slug));
	const hash = Array.from(new Uint8Array(digest).slice(0, 16), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
	return {
		insert: `emdash_cbm_${hash}_i`,
		update: `emdash_cbm_${hash}_u`,
		delete: `emdash_cbm_${hash}_d`,
		function: `emdash_cbm_${hash}_f`,
	};
}

/** Content-owned triggers disappear with the table, including drops by older application versions. */
async function installContentBylineMetadataTriggers(
	db: Kysely<Database>,
	slug: string,
): Promise<boolean> {
	const n = await triggerNames(slug);
	const table = `ec_${slug}`;
	const columns = new Set((await listTableColumns(db, table)).map((column) => column.name));
	// Discovered tables need not have the standard content schema yet.
	if (
		!["id", "status", "deleted_at", "locale", "published_at", "created_at"].every((column) =>
			columns.has(column),
		)
	)
		return false;

	if (isPostgres(db)) {
		// The embedded slug is validated before it enters this DDL literal.
		await sql`CREATE OR REPLACE FUNCTION ${sql.ref(n.function)}() RETURNS trigger LANGUAGE plpgsql AS ${sql.lit(`
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM ${METADATA} WHERE collection_slug = '${slug}' AND content_id = OLD.id;
    RETURN OLD;
  END IF;
  INSERT INTO ${METADATA} (collection_slug, content_id, status, deleted_at, locale, published_at, created_at)
    VALUES ('${slug}', NEW.id, NEW.status, NEW.deleted_at, NEW.locale, NEW.published_at, NEW.created_at)
    ON CONFLICT (collection_slug, content_id) DO UPDATE SET status=EXCLUDED.status, deleted_at=EXCLUDED.deleted_at, locale=EXCLUDED.locale, published_at=EXCLUDED.published_at, created_at=EXCLUDED.created_at;
  UPDATE _emdash_content_bylines SET content_status=NEW.status, content_deleted_at=NEW.deleted_at, content_locale=NEW.locale, content_published_at=NEW.published_at, content_created_at=NEW.created_at
    WHERE collection_slug='${slug}' AND content_id=NEW.id;
  RETURN NEW;
END;
`)}`.execute(db);
		for (const [name, event] of [
			[n.insert, sql`INSERT`],
			[n.update, sql`UPDATE OF status, deleted_at, locale, published_at, created_at`],
			[n.delete, sql`DELETE`],
		] as const) {
			await sql`DROP TRIGGER IF EXISTS ${sql.ref(name)} ON ${sql.ref(table)}`.execute(db);
			await sql`CREATE TRIGGER ${sql.ref(name)} AFTER ${event} ON ${sql.ref(table)} FOR EACH ROW EXECUTE FUNCTION ${sql.ref(n.function)}()`.execute(
				db,
			);
		}
		return true;
	}

	const literal = sql.lit(slug);
	for (const [name, event] of [
		[n.insert, sql`INSERT`],
		[n.update, sql`UPDATE OF status, deleted_at, locale, published_at, created_at`],
	] as const) {
		await sql`
			CREATE TRIGGER IF NOT EXISTS ${sql.ref(name)} AFTER ${event} ON ${sql.ref(table)}
			BEGIN
				INSERT INTO _emdash_content_byline_metadata
					(collection_slug, content_id, status, deleted_at, locale, published_at, created_at)
				VALUES (${literal}, NEW.id, NEW.status, NEW.deleted_at, NEW.locale, NEW.published_at, NEW.created_at)
				ON CONFLICT (collection_slug, content_id) DO UPDATE SET
					status=excluded.status, deleted_at=excluded.deleted_at, locale=excluded.locale,
					published_at=excluded.published_at, created_at=excluded.created_at;
				UPDATE _emdash_content_bylines
				SET content_status=NEW.status, content_deleted_at=NEW.deleted_at,
					content_locale=NEW.locale, content_published_at=NEW.published_at, content_created_at=NEW.created_at
				WHERE collection_slug=${literal} AND content_id=NEW.id;
			END
		`.execute(db);
	}
	await sql`
		CREATE TRIGGER IF NOT EXISTS ${sql.ref(n.delete)} AFTER DELETE ON ${sql.ref(table)}
		BEGIN
			DELETE FROM _emdash_content_byline_metadata WHERE collection_slug=${literal} AND content_id=OLD.id;
		END
	`.execute(db);
	return true;
}

/** Shared-table triggers must not depend on the existence of any dynamic content table. */
async function installGlobalContentBylineMetadataTriggers(db: Kysely<Database>): Promise<void> {
	if (isPostgres(db)) {
		await sql`
			CREATE OR REPLACE FUNCTION emdash_content_byline_metadata_sync() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN
				UPDATE _emdash_content_bylines
				SET (content_status, content_deleted_at, content_locale, content_published_at, content_created_at) = (
					SELECT status, deleted_at, locale, published_at, created_at
					FROM _emdash_content_byline_metadata
					WHERE collection_slug=NEW.collection_slug AND content_id=NEW.content_id
						AND EXISTS (
							SELECT 1 FROM pg_trigger
							WHERE tgrelid = to_regclass(format('%I.%I', TG_TABLE_SCHEMA, 'ec_' || NEW.collection_slug))
								AND tgname LIKE 'emdash_cbm_%_i' AND tgenabled <> 'D'
						)
					FOR SHARE
				)
				WHERE id=NEW.id;
				RETURN NEW;
			END;
			$$
		`.execute(db);
		for (const [name, event] of [
			["emdash_content_byline_metadata_insert", sql`INSERT`],
			["emdash_content_byline_metadata_update", sql`UPDATE OF collection_slug, content_id`],
		] as const) {
			await sql`DROP TRIGGER IF EXISTS ${sql.ref(name)} ON _emdash_content_bylines`.execute(db);
			await sql`CREATE TRIGGER ${sql.ref(name)} AFTER ${event} ON _emdash_content_bylines FOR EACH ROW EXECUTE FUNCTION emdash_content_byline_metadata_sync()`.execute(
				db,
			);
		}
		return;
	}
	for (const [name, event] of [
		["emdash_content_byline_metadata_insert", sql`INSERT`],
		["emdash_content_byline_metadata_update", sql`UPDATE OF collection_slug, content_id`],
	] as const) {
		await sql`
			CREATE TRIGGER IF NOT EXISTS ${sql.ref(name)} AFTER ${event} ON _emdash_content_bylines
			BEGIN
				UPDATE _emdash_content_bylines
				SET (content_status, content_deleted_at, content_locale, content_published_at, content_created_at) = (
					SELECT status, deleted_at, locale, published_at, created_at
					FROM _emdash_content_byline_metadata
					WHERE collection_slug=NEW.collection_slug AND content_id=NEW.content_id
						AND EXISTS (
							SELECT 1 FROM sqlite_master WHERE type='trigger'
								AND tbl_name='ec_' || NEW.collection_slug AND name GLOB 'emdash_cbm_*_i'
						)
				)
				WHERE id=NEW.id;
			END
		`.execute(db);
	}
}

/** Refresh all content metadata, then credits, in restartable bounded batches. */
async function backfillContentBylineMetadata(db: Kysely<Database>, slug: string): Promise<void> {
	validateIdentifier(slug, "collection slug");
	let after: string | undefined;
	for (;;) {
		const batch = await sql<{ id: string }>`
			SELECT id FROM ${sql.ref(`ec_${slug}`)}
			${after ? sql`WHERE id > ${after}` : sql``} ORDER BY id LIMIT ${BACKFILL_BATCH_SIZE}
		`.execute(db);
		if (batch.rows.length === 0) break;
		await sql`
			INSERT INTO _emdash_content_byline_metadata
				(collection_slug, content_id, status, deleted_at, locale, published_at, created_at)
			SELECT ${slug}, id, status, deleted_at, locale, published_at, created_at
			FROM ${sql.ref(`ec_${slug}`)} WHERE id IN (${sql.join(batch.rows.map((row) => row.id))})
			ON CONFLICT (collection_slug, content_id) DO UPDATE SET
				status=excluded.status, deleted_at=excluded.deleted_at, locale=excluded.locale,
				published_at=excluded.published_at, created_at=excluded.created_at
		`.execute(db);
		after = batch.rows.at(-1)!.id;
	}
	let creditAfter: { content_id: string; byline_id: string } | undefined;
	for (;;) {
		const batch = await sql<{ id: string; content_id: string; byline_id: string }>`
			SELECT id, content_id, byline_id FROM _emdash_content_bylines WHERE collection_slug=${slug}
				${creditAfter ? sql`AND (content_id, byline_id) > (${creditAfter.content_id}, ${creditAfter.byline_id})` : sql``}
			ORDER BY content_id, byline_id LIMIT ${BACKFILL_BATCH_SIZE}
		`.execute(db);
		if (batch.rows.length === 0) return;
		await sql`
			UPDATE _emdash_content_bylines
			SET (content_status, content_deleted_at, content_locale, content_published_at, content_created_at) = (
				SELECT status, deleted_at, locale, published_at, created_at FROM _emdash_content_byline_metadata m
				WHERE m.collection_slug=_emdash_content_bylines.collection_slug AND m.content_id=_emdash_content_bylines.content_id
			)
			WHERE id IN (${sql.join(batch.rows.map((row) => row.id))})
		`.execute(db);
		creditAfter = batch.rows.at(-1)!;
	}
}
