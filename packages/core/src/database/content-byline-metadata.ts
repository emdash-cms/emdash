import { sql, type Kysely } from "kysely";

import { SQL_BATCH_SIZE } from "../utils/chunks.js";
import { isPostgres, listTableColumns, tableExists } from "./dialect-helpers.js";
import type { Database } from "./types.js";
import { validateIdentifier } from "./validate.js";

const SHARED = "_emdash_content_bylines";

async function names(slug: string) {
	validateIdentifier(slug, "collection slug");
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(slug));
	const hash = Array.from(new Uint8Array(digest).slice(0, 16), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
	return {
		content: `emdash_cbm_${hash}_c`,
		credit: `emdash_cbm_${hash}_b`,
		function: `emdash_cbm_${hash}_f`,
	};
}

/**
 * Keep indexed metadata atomic with content and credit writes, including imports
 * and writers from an older application version during a rolling deploy.
 * Content insert triggers also repair credits imported before their content.
 */
export async function installContentBylineMetadataTriggers(
	db: Kysely<Database>,
	slug: string,
): Promise<boolean> {
	const n = await names(slug);
	const table = `ec_${slug}`;
	const columns = new Set((await listTableColumns(db, table)).map((column) => column.name));
	// Discovered tables need not have the standard content schema yet.
	if (
		!["id", "status", "deleted_at", "locale", "published_at", "created_at"].every((column) =>
			columns.has(column),
		)
	) {
		return false;
	}
	const literal = sql.lit(slug);
	if (isPostgres(db)) {
		// The function body is a DDL literal; both embedded identifiers are validated above.
		await sql`CREATE OR REPLACE FUNCTION ${sql.ref(n.function)}() RETURNS trigger LANGUAGE plpgsql AS ${sql.lit(`
BEGIN
  IF TG_TABLE_NAME = '${table}' THEN
    UPDATE _emdash_content_bylines
    SET content_status = NEW.status, content_deleted_at = NEW.deleted_at,
        content_locale = NEW.locale, content_published_at = NEW.published_at,
        content_created_at = NEW.created_at
    WHERE collection_slug = '${slug}' AND content_id = NEW.id;
  ELSE
    UPDATE _emdash_content_bylines
    SET (content_status, content_deleted_at, content_locale, content_published_at, content_created_at) = (
      SELECT status, deleted_at, locale, published_at, created_at FROM ${table} WHERE id = NEW.content_id
    )
    WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
`)}`.execute(db);
		await sql`DROP TRIGGER IF EXISTS ${sql.ref(n.content)} ON ${sql.ref(table)}`.execute(db);
		await sql`DROP TRIGGER IF EXISTS ${sql.ref(n.credit)} ON ${sql.ref(SHARED)}`.execute(db);
		await sql`
			CREATE TRIGGER ${sql.ref(n.content)}
			AFTER INSERT OR UPDATE OF status, deleted_at, locale, published_at, created_at ON ${sql.ref(table)}
			FOR EACH ROW EXECUTE FUNCTION ${sql.ref(n.function)}()
		`.execute(db);
		await sql`
			CREATE TRIGGER ${sql.ref(n.credit)}
			AFTER INSERT OR UPDATE OF collection_slug, content_id ON ${sql.ref(SHARED)}
			FOR EACH ROW WHEN (NEW.collection_slug = ${literal})
			EXECUTE FUNCTION ${sql.ref(n.function)}()
		`.execute(db);
		return true;
	}

	// SQLite permits only one event per trigger. Metadata-only UPDATEs do not
	// fire the credit triggers, even with recursive_triggers enabled.
	for (const operation of ["insert", "update"] as const) {
		const contentEvent =
			operation === "insert"
				? sql`INSERT`
				: sql`UPDATE OF status, deleted_at, locale, published_at, created_at`;
		const creditEvent =
			operation === "insert" ? sql`INSERT` : sql`UPDATE OF collection_slug, content_id`;
		await sql`
			CREATE TRIGGER IF NOT EXISTS ${sql.ref(`${n.content}_${operation}`)}
			AFTER ${contentEvent} ON ${sql.ref(table)}
			BEGIN
				UPDATE _emdash_content_bylines
				SET content_status = NEW.status, content_deleted_at = NEW.deleted_at,
					content_locale = NEW.locale, content_published_at = NEW.published_at,
					content_created_at = NEW.created_at
				WHERE collection_slug = ${literal} AND content_id = NEW.id;
			END
		`.execute(db);
		await sql`
			CREATE TRIGGER IF NOT EXISTS ${sql.ref(`${n.credit}_${operation}`)}
			AFTER ${creditEvent} ON _emdash_content_bylines
			WHEN NEW.collection_slug = ${literal}
			BEGIN
				UPDATE _emdash_content_bylines
				SET (content_status, content_deleted_at, content_locale, content_published_at, content_created_at) = (
					SELECT status, deleted_at, locale, published_at, created_at
					FROM ${sql.ref(table)} WHERE id = NEW.content_id
				)
				WHERE id = NEW.id;
			END
		`.execute(db);
	}
	return true;
}

export async function removeContentBylineMetadataTriggers(
	db: Kysely<Database>,
	slug: string,
): Promise<void> {
	const n = await names(slug);
	if (isPostgres(db)) {
		await sql`DROP TRIGGER IF EXISTS ${sql.ref(n.credit)} ON ${sql.ref(SHARED)}`.execute(db);
		const table = `ec_${slug}`;
		if (await tableExists(db, table)) {
			await sql`DROP TRIGGER IF EXISTS ${sql.ref(n.content)} ON ${sql.ref(table)}`.execute(db);
		}
		await sql`DROP FUNCTION IF EXISTS ${sql.ref(n.function)}()`.execute(db);
	} else {
		for (const operation of ["insert", "update"]) {
			await sql`DROP TRIGGER IF EXISTS ${sql.ref(`${n.credit}_${operation}`)}`.execute(db);
			await sql`DROP TRIGGER IF EXISTS ${sql.ref(`${n.content}_${operation}`)}`.execute(db);
		}
	}
}

export async function backfillContentBylineMetadata(
	db: Kysely<Database>,
	slug: string,
): Promise<void> {
	validateIdentifier(slug, "collection slug");
	let after: { content_id: string; byline_id: string } | undefined;
	for (;;) {
		const batch = await sql<{ id: string; content_id: string; byline_id: string }>`
			SELECT id, content_id, byline_id FROM _emdash_content_bylines
			WHERE collection_slug = ${slug}
				${after ? sql`AND (content_id, byline_id) > (${after.content_id}, ${after.byline_id})` : sql``}
			ORDER BY content_id, byline_id LIMIT ${SQL_BATCH_SIZE}
		`.execute(db);
		if (batch.rows.length === 0) return;
		await sql`
			UPDATE _emdash_content_bylines
			SET (content_status, content_deleted_at, content_locale, content_published_at, content_created_at) = (
				SELECT status, deleted_at, locale, published_at, created_at
				FROM ${sql.ref(`ec_${slug}`)} c WHERE c.id = _emdash_content_bylines.content_id
			)
			WHERE id IN (${sql.join(batch.rows.map((row) => row.id))})
		`.execute(db);
		after = batch.rows.at(-1)!;
	}
}
