import { type Kysely, type RawBuilder, sql } from "kysely";

import { isPostgres, listTableColumns, listTablesLike } from "../dialect-helpers.js";
import { KYSELY_PG_MIGRATION_LOCK_ID } from "../pg-migration-lock.js";
import { validateIdentifier } from "../validate.js";

/**
 * Read-only mode guard triggers on every guarded table that exists now: the
 * portable tables of the transfer classification, the editorial comment
 * tables, every `ec_*` content table and `_plugin_storage`. Tables created
 * later get theirs from `SchemaRegistry` or from the migration that creates
 * them (`database/read-only-guard.ts`).
 */

const READ_ONLY_OPTION = "emdash:read_only";
const READ_ONLY_BYPASS_OPTION = "emdash:read_only_bypass";
const GUARD_MESSAGE = "EMDASH_SITE_READ_ONLY";
const GUARD_SQLSTATE = "RO001";
const BYPASS_TIME_FORMAT = "%Y-%m-%dT%H:%M:%fZ";

const EXEMPT_OPTION_NAMES = [
	READ_ONLY_OPTION,
	READ_ONLY_BYPASS_OPTION,
	"emdash:backups_last_run",
	"emdash:site_id",
	"system:scheduler:last_completed_at",
	"emdash:preview_secret",
	"emdash:ip_salt",
	"emdash:core_update_check",
	"emdash:plugins:generation",
	"_redirect_loop_ids",
];
const EXEMPT_OPTION_PREFIX = "emdash:exclusive_hook:";
const EXEMPT_PLUGIN_ID_PREFIX = "auth:";
const REDIRECT_HIT_COLUMNS = new Set(["hits", "last_hit_at"]);

const GUARDED_TABLES = new Set([
	"_emdash_block_types",
	"_emdash_block_type_versions",
	"_emdash_collections",
	"_emdash_fields",
	"_emdash_taxonomy_defs",
	"_emdash_relations",
	"_emdash_byline_fields",
	"media_folders",
	"media",
	"taxonomies",
	"_emdash_bylines",
	"_emdash_byline_field_values",
	"_emdash_byline_field_group_values",
	"revisions",
	"content_taxonomies",
	"_emdash_content_bylines",
	"_emdash_content_references",
	"_emdash_seo",
	"_emdash_menus",
	"_emdash_menu_items",
	"_emdash_widget_areas",
	"_emdash_widgets",
	"_emdash_sections",
	"_emdash_redirects",
	"_emdash_comments",
	"_emdash_comment_reactions",
	"options",
	"_emdash_editorial_threads",
	"_emdash_editorial_comments",
]);

type GuardKind = "table" | "options" | "pluginStorage" | "redirects";

function guardKind(table: string): GuardKind | null {
	if (table === "options") return "options";
	if (table === "_plugin_storage") return "pluginStorage";
	if (table === "_emdash_redirects") return "redirects";
	return GUARDED_TABLES.has(table) || table.startsWith("ec_") ? "table" : null;
}

export async function up(db: Kysely<unknown>): Promise<void> {
	if (isPostgres(db)) await createPostgresFunctions(db);
	for (const table of await listTablesLike(db, "%")) {
		const kind = guardKind(table);
		if (!kind) continue;
		validateIdentifier(`emdash_read_only_${table}`, "read-only guarded table");
		const update = kind === "redirects" ? await redirectUpdateEvent(db, table) : sql`UPDATE`;
		if (isPostgres(db)) {
			await createPostgresTriggers(db, table, kind, update);
		} else {
			await createSqliteTriggers(db, table, kind, update);
		}
	}
}

export async function down(_db: Kysely<unknown>): Promise<void> {}

async function redirectUpdateEvent(
	db: Kysely<unknown>,
	table: string,
): Promise<RawBuilder<unknown>> {
	const columns = (await listTableColumns(db, table))
		.map((column) => column.name)
		.filter((column) => !REDIRECT_HIT_COLUMNS.has(column));
	for (const column of columns) validateIdentifier(column, "redirect column");
	return sql`UPDATE OF ${sql.join(columns.map((column) => sql.ref(column)))}`;
}

async function createSqliteTriggers(
	db: Kysely<unknown>,
	table: string,
	kind: GuardKind,
	update: RawBuilder<unknown>,
): Promise<void> {
	const operations = [
		{ name: "insert", event: sql`INSERT` },
		{ name: "update", event: update },
		{ name: "delete", event: sql`DELETE` },
	] as const;
	for (const operation of operations) {
		const trigger = `emdash_read_only_${table}_${operation.name}`;
		validateIdentifier(trigger, "read-only guard trigger");
		const exempt = sqliteExemption(kind, operation.name);
		await sql`
			CREATE TRIGGER IF NOT EXISTS ${sql.ref(trigger)}
			BEFORE ${operation.event} ON ${sql.ref(table)}
			${exempt ? sql`WHEN NOT (${exempt})` : sql``}
			BEGIN
				SELECT RAISE(ABORT, ${sql.lit(GUARD_MESSAGE)})
				WHERE EXISTS (SELECT 1 FROM options WHERE name = ${sql.lit(READ_ONLY_OPTION)})
					AND NOT EXISTS (
						SELECT 1 FROM options
						WHERE name = ${sql.lit(READ_ONLY_BYPASS_OPTION)}
							AND json_extract(iif(json_valid(value), value, '{}'), '$.until')
								> strftime(${sql.lit(BYPASS_TIME_FORMAT)}, 'now')
					);
			END
		`.execute(db);
	}
}

function sqliteExemption(
	kind: GuardKind,
	operation: "insert" | "update" | "delete",
): RawBuilder<unknown> | null {
	let oldRow: RawBuilder<unknown>;
	let newRow: RawBuilder<unknown>;
	if (kind === "options") {
		oldRow = exemptOptionName(sql`OLD.name`, sql`0`);
		newRow = exemptOptionName(sql`NEW.name`, sql`0`);
	} else if (kind === "pluginStorage") {
		oldRow = exemptPluginId(sql`OLD.plugin_id`, sql`0`);
		newRow = exemptPluginId(sql`NEW.plugin_id`, sql`0`);
	} else {
		return null;
	}
	if (operation === "insert") return newRow;
	if (operation === "delete") return oldRow;
	return sql`${oldRow} AND ${newRow}`;
}

async function createPostgresFunctions(db: Kysely<unknown>): Promise<void> {
	await sql`
		CREATE OR REPLACE FUNCTION emdash_read_only_guard()
		RETURNS trigger
		LANGUAGE plpgsql
		AS $$
		BEGIN
			PERFORM txid_current();
			${postgresRefuseWhileReadOnly()}
			RETURN NULL;
		END;
		$$
	`.execute(db);
	await sql`
		CREATE OR REPLACE FUNCTION emdash_read_only_guard_row()
		RETURNS trigger
		LANGUAGE plpgsql
		AS $$
		DECLARE
			exempt boolean := true;
		BEGIN
			PERFORM txid_current();
			IF TG_TABLE_NAME = 'options' THEN
				IF TG_OP <> 'INSERT' THEN
					exempt := ${exemptOptionName(sql`OLD.name`, sql`false`)};
				END IF;
				IF exempt AND TG_OP <> 'DELETE' THEN
					exempt := ${exemptOptionName(sql`NEW.name`, sql`false`)};
				END IF;
			ELSIF TG_TABLE_NAME = '_plugin_storage' THEN
				IF TG_OP <> 'INSERT' THEN
					exempt := ${exemptPluginId(sql`OLD.plugin_id`, sql`false`)};
				END IF;
				IF exempt AND TG_OP <> 'DELETE' THEN
					exempt := ${exemptPluginId(sql`NEW.plugin_id`, sql`false`)};
				END IF;
			ELSE
				exempt := false;
			END IF;
			IF NOT exempt THEN
				${postgresRefuseWhileReadOnly()}
			END IF;
			IF TG_OP = 'DELETE' THEN
				RETURN OLD;
			END IF;
			RETURN NEW;
		END;
		$$
	`.execute(db);
}

async function createPostgresTriggers(
	db: Kysely<unknown>,
	table: string,
	kind: GuardKind,
	update: RawBuilder<unknown>,
): Promise<void> {
	const checksRows = kind === "options" || kind === "pluginStorage";
	if (checksRows) {
		await sql`DROP TRIGGER IF EXISTS emdash_read_only_guard_row ON ${sql.ref(table)}`.execute(db);
		await sql`
			CREATE TRIGGER emdash_read_only_guard_row
			BEFORE INSERT OR UPDATE OR DELETE ON ${sql.ref(table)}
			FOR EACH ROW EXECUTE FUNCTION emdash_read_only_guard_row()
		`.execute(db);
	}
	const events = checksRows ? sql`TRUNCATE` : sql`INSERT OR ${update} OR DELETE OR TRUNCATE`;
	await sql`DROP TRIGGER IF EXISTS emdash_read_only_guard ON ${sql.ref(table)}`.execute(db);
	await sql`
		CREATE TRIGGER emdash_read_only_guard
		BEFORE ${events} ON ${sql.ref(table)}
		FOR EACH STATEMENT EXECUTE FUNCTION emdash_read_only_guard()
	`.execute(db);
}

function postgresRefuseWhileReadOnly(): RawBuilder<unknown> {
	return sql`
		IF EXISTS (SELECT 1 FROM options WHERE name = ${sql.lit(READ_ONLY_OPTION)}) THEN
			IF NOT EXISTS (
				SELECT 1 FROM pg_locks
				WHERE locktype = 'advisory' AND granted AND pid = pg_backend_pid()
					AND classid = ${sql.lit(Number(KYSELY_PG_MIGRATION_LOCK_ID >> 32n))}
					AND objid = ${sql.lit(Number(KYSELY_PG_MIGRATION_LOCK_ID & 0xffffffffn))}
					AND objsubid = 1
			) THEN
				RAISE EXCEPTION ${sql.lit(GUARD_MESSAGE)} USING ERRCODE = ${sql.lit(GUARD_SQLSTATE)};
			END IF;
		END IF;
	`;
}

function exemptOptionName(
	name: RawBuilder<unknown>,
	falseValue: RawBuilder<unknown>,
): RawBuilder<unknown> {
	const names = sql.join(EXEMPT_OPTION_NAMES.map((exempt) => sql.lit(exempt)));
	return sql`COALESCE(${name} IN (${names}) OR substr(${name}, 1, ${sql.lit(EXEMPT_OPTION_PREFIX.length)}) = ${sql.lit(EXEMPT_OPTION_PREFIX)}, ${falseValue})`;
}

function exemptPluginId(
	pluginId: RawBuilder<unknown>,
	falseValue: RawBuilder<unknown>,
): RawBuilder<unknown> {
	return sql`COALESCE(substr(${pluginId}, 1, ${sql.lit(EXEMPT_PLUGIN_ID_PREFIX.length)}) = ${sql.lit(EXEMPT_PLUGIN_ID_PREFIX)}, ${falseValue})`;
}
