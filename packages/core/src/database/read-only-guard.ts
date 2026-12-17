/**
 * Read-only mode guard triggers.
 *
 * Each guarded table gets triggers that refuse writes while the
 * `emdash:read_only` option row exists, so the mode applies to every writer,
 * including work already under way when it turned on.
 *
 * - SQLite, libSQL and D1: three row-level `BEFORE` triggers per table. They
 *   skip while the migration runner's `emdash:read_only_bypass` row holds an
 *   expiry in the future.
 * - PostgreSQL: a statement-level trigger per table (including TRUNCATE),
 *   backed by one plpgsql function. `options` and `_plugin_storage` add a
 *   row-level trigger that checks the row. Both functions skip inside the
 *   migration runner's transaction, which holds the migration advisory lock.
 *
 * Trigger bodies avoid `CASE … END;`: the D1 HTTP API that `emdash migrate`
 * uses ends the statement at an inner `END;`. Exempt names are compared with
 * `=` and `substr()` because `_` and `%` are wildcards in `LIKE`.
 *
 * Migration 103 installs a frozen copy of these triggers. Changing the SQL
 * here changes only tables created afterwards; existing tables need a
 * migration that replaces their triggers.
 */

import { sql, type Kysely, type RawBuilder } from "kysely";

import { READ_ONLY_BYPASS_OPTION, READ_ONLY_OPTION } from "../read-only.js";
import { classifyTable } from "../transfer/format/columns.js";
import { isPostgres, listTableColumns } from "./dialect-helpers.js";
import { KYSELY_PG_MIGRATION_LOCK_ID } from "./pg-migration-lock.js";
import { validateIdentifier } from "./validate.js";

export const READ_ONLY_GUARD_MESSAGE = "EMDASH_SITE_READ_ONLY";

/** Implementation-defined class `RO`, which PostgreSQL itself never raises. */
export const READ_ONLY_GUARD_SQLSTATE = "RO001";

/** Exact `options.name` values the options triggers skip. */
export const READ_ONLY_EXEMPT_OPTION_NAMES: readonly string[] = Object.freeze([
	READ_ONLY_OPTION,
	READ_ONLY_BYPASS_OPTION,
	"emdash:backups_last_run",
	"emdash:site_id",
	"system:scheduler:last_completed_at",
	"emdash:preview_secret",
	"emdash:ip_salt",
	"emdash:core_update_check",
	"_redirect_loop_ids",
]);

/** `options.name` prefixes the options triggers skip. */
export const READ_ONLY_EXEMPT_OPTION_PREFIXES: readonly string[] = Object.freeze([
	"emdash:exclusive_hook:",
]);

/** `_plugin_storage.plugin_id` prefix the triggers skip: auth providers' sign-in state. */
export const READ_ONLY_EXEMPT_PLUGIN_ID_PREFIX = "auth:";

/** `_emdash_redirects` columns a visitor's hit writes; the update trigger names every other column. */
export const REDIRECT_HIT_COLUMNS: readonly string[] = Object.freeze(["hits", "last_hit_at"]);

/** Which triggers a guarded table gets. */
export type ReadOnlyGuardKind = "table" | "options" | "pluginStorage" | "redirects";

const NARROW_GUARD_KINDS: ReadonlyMap<string, ReadOnlyGuardKind> = new Map([
	["options", "options"],
	["_plugin_storage", "pluginStorage"],
	["_emdash_redirects", "redirects"],
]);

/**
 * The triggers `table` gets, or null when it is not guarded. Guarded tables
 * are the portable and `ec_*` content tables of the transfer classification,
 * plus `_plugin_storage`.
 */
export function readOnlyGuardKind(table: string): ReadOnlyGuardKind | null {
	const narrow = NARROW_GUARD_KINDS.get(table);
	if (narrow) return narrow;
	const tableClass = classifyTable(table);
	return tableClass === "portable" || tableClass === "content" ? "table" : null;
}

const SQLITE_OPERATIONS = ["insert", "update", "delete"] as const;
type SqliteOperation = (typeof SQLITE_OPERATIONS)[number];

const POSTGRES_STATEMENT_TRIGGER = "emdash_read_only_guard";
const POSTGRES_ROW_TRIGGER = "emdash_read_only_guard_row";

/** Timestamp format of the bypass expiry; the triggers compare it as text. */
const BYPASS_TIME_FORMAT = "%Y-%m-%dT%H:%M:%fZ";

/**
 * Install the guard triggers on `table`. Idempotent and restartable after any
 * statement. On PostgreSQL it first creates the guard functions when they are
 * missing, as on a database whose migrations stop before the guard migration.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- accepts any Kysely instance
export async function installReadOnlyGuard(db: Kysely<any>, table: string): Promise<void> {
	const kind = readOnlyGuardKind(table);
	if (!kind) throw new Error(`Table ${table} is not guarded in read-only mode`);
	validateIdentifier(`emdash_read_only_${table}`, "read-only guarded table");
	const update = kind === "redirects" ? await redirectUpdateEvent(db, table) : sql`UPDATE`;
	if (isPostgres(db)) {
		const functions = await sql<{ installed: boolean }>`
			SELECT to_regproc('emdash_read_only_guard') IS NOT NULL
				AND to_regproc('emdash_read_only_guard_row') IS NOT NULL AS installed
		`.execute(db);
		if (!functions.rows[0]?.installed) await installReadOnlyGuardFunctions(db);
		await installPostgresGuard(db, table, kind, update);
	} else {
		await installSqliteGuard(db, table, kind, update);
	}
}

/** PostgreSQL: create or replace both guard functions. No-op elsewhere. */
export async function installReadOnlyGuardFunctions(db: Kysely<unknown>): Promise<void> {
	if (!isPostgres(db)) return;
	await sql`
		CREATE OR REPLACE FUNCTION emdash_read_only_guard()
		RETURNS trigger
		LANGUAGE plpgsql
		AS $$
		BEGIN
			PERFORM pg_current_xact_id();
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
			PERFORM pg_current_xact_id();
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

/**
 * SQLite: upsert the migration bypass row with an expiry `ttlSeconds` ahead of
 * the database's clock.
 */
export function readOnlyBypassUpsert(ttlSeconds: number): RawBuilder<unknown> {
	return sql`
		INSERT INTO options (name, value)
		VALUES (
			${READ_ONLY_BYPASS_OPTION},
			json_object('until', strftime(${BYPASS_TIME_FORMAT}, 'now', ${`+${ttlSeconds} seconds`}))
		)
		ON CONFLICT (name) DO UPDATE SET value = excluded.value
	`;
}

/** True for the guard's error on any dialect, walking `cause`. D1 prefixes its own text. */
export function isReadOnlyGuardError(error: unknown): boolean {
	const seen = new Set<unknown>();
	let current: unknown = error;
	while (current !== null && current !== undefined && !seen.has(current)) {
		seen.add(current);
		if (typeof current === "string") return current.includes(READ_ONLY_GUARD_MESSAGE);
		if (typeof current !== "object") return false;
		if (Reflect.get(current, "code") === READ_ONLY_GUARD_SQLSTATE) return true;
		const message: unknown = Reflect.get(current, "message");
		if (typeof message === "string" && message.includes(READ_ONLY_GUARD_MESSAGE)) return true;
		current = Reflect.get(current, "cause");
	}
	return false;
}

async function redirectUpdateEvent(
	db: Kysely<unknown>,
	table: string,
): Promise<RawBuilder<unknown>> {
	const columns = (await listTableColumns(db, table))
		.map((column) => column.name)
		.filter((column) => !REDIRECT_HIT_COLUMNS.includes(column));
	if (columns.length === 0) throw new Error(`Table ${table} has no columns to guard`);
	for (const column of columns) validateIdentifier(column, "redirect column");
	return sql`UPDATE OF ${sql.join(columns.map((column) => sql.ref(column)))}`;
}

async function installSqliteGuard(
	db: Kysely<unknown>,
	table: string,
	kind: ReadOnlyGuardKind,
	update: RawBuilder<unknown>,
): Promise<void> {
	for (const operation of SQLITE_OPERATIONS) {
		const name = `emdash_read_only_${table}_${operation}`;
		validateIdentifier(name, "read-only guard trigger");
		const event =
			operation === "insert" ? sql`INSERT` : operation === "delete" ? sql`DELETE` : update;
		const when = sqliteExemption(kind, operation);
		await sql`
			CREATE TRIGGER IF NOT EXISTS ${sql.ref(name)}
			BEFORE ${event} ON ${sql.ref(table)}
			${when ? sql`WHEN NOT (${when})` : sql``}
			BEGIN
				SELECT RAISE(ABORT, ${sql.lit(READ_ONLY_GUARD_MESSAGE)})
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

/** The rows a narrow trigger skips; an update is skipped only when both rows are exempt. */
function sqliteExemption(
	kind: ReadOnlyGuardKind,
	operation: SqliteOperation,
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

async function installPostgresGuard(
	db: Kysely<unknown>,
	table: string,
	kind: ReadOnlyGuardKind,
	update: RawBuilder<unknown>,
): Promise<void> {
	const checksRows = kind === "options" || kind === "pluginStorage";
	if (checksRows) {
		await sql`DROP TRIGGER IF EXISTS ${sql.ref(POSTGRES_ROW_TRIGGER)} ON ${sql.ref(table)}`.execute(
			db,
		);
		await sql`
			CREATE TRIGGER ${sql.ref(POSTGRES_ROW_TRIGGER)}
			BEFORE INSERT OR UPDATE OR DELETE ON ${sql.ref(table)}
			FOR EACH ROW EXECUTE FUNCTION emdash_read_only_guard_row()
		`.execute(db);
	}
	const events = checksRows ? sql`TRUNCATE` : sql`INSERT OR ${update} OR DELETE OR TRUNCATE`;
	await sql`DROP TRIGGER IF EXISTS ${sql.ref(POSTGRES_STATEMENT_TRIGGER)} ON ${sql.ref(table)}`.execute(
		db,
	);
	await sql`
		CREATE TRIGGER ${sql.ref(POSTGRES_STATEMENT_TRIGGER)}
		BEFORE ${events} ON ${sql.ref(table)}
		FOR EACH STATEMENT EXECUTE FUNCTION emdash_read_only_guard()
	`.execute(db);
}

/**
 * plpgsql that raises the guard error while the mode is on, unless this
 * backend holds the migration advisory lock. `pg_locks` reports a bigint
 * advisory key as its high and low 32 bits with `objsubid = 1`.
 */
function postgresRefuseWhileReadOnly(): RawBuilder<unknown> {
	const lockHigh = Number(KYSELY_PG_MIGRATION_LOCK_ID >> 32n);
	const lockLow = Number(KYSELY_PG_MIGRATION_LOCK_ID & 0xffffffffn);
	return sql`
		IF EXISTS (SELECT 1 FROM options WHERE name = ${sql.lit(READ_ONLY_OPTION)}) THEN
			IF NOT EXISTS (
				SELECT 1 FROM pg_locks
				WHERE locktype = 'advisory' AND granted AND pid = pg_backend_pid()
					AND classid = ${sql.lit(lockHigh)}
					AND objid = ${sql.lit(lockLow)}
					AND objsubid = 1
			) THEN
				RAISE EXCEPTION ${sql.lit(READ_ONLY_GUARD_MESSAGE)}
					USING ERRCODE = ${sql.lit(READ_ONLY_GUARD_SQLSTATE)};
			END IF;
		END IF;
	`;
}

function exemptOptionName(
	name: RawBuilder<unknown>,
	falseValue: RawBuilder<unknown>,
): RawBuilder<unknown> {
	const names = sql.join(READ_ONLY_EXEMPT_OPTION_NAMES.map((exempt) => sql.lit(exempt)));
	const prefixes = READ_ONLY_EXEMPT_OPTION_PREFIXES.map(
		(prefix) => sql`substr(${name}, 1, ${sql.lit(prefix.length)}) = ${sql.lit(prefix)}`,
	);
	return sql`COALESCE(${name} IN (${names}) OR ${sql.join(prefixes, sql` OR `)}, ${falseValue})`;
}

function exemptPluginId(
	pluginId: RawBuilder<unknown>,
	falseValue: RawBuilder<unknown>,
): RawBuilder<unknown> {
	const prefix = READ_ONLY_EXEMPT_PLUGIN_ID_PREFIX;
	return sql`COALESCE(substr(${pluginId}, 1, ${sql.lit(prefix.length)}) = ${sql.lit(prefix)}, ${falseValue})`;
}
