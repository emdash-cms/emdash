import { type CompiledQuery, type DatabaseConnection, type Kysely, sql } from "kysely";
import { type Migration, type MigrationProvider, Migrator } from "kysely/migration";

import { READ_ONLY_BYPASS_OPTION, READ_ONLY_BYPASS_TIME_FORMAT } from "../../read-only.js";
import { isPostgres } from "../dialect-helpers.js";
import {
	busyLockHeldSince,
	MIGRATION_LOCK_TABLE,
	migrationLockHeldMessage,
} from "../migration-lock.js";
import { MIGRATION_LOCK_BUSY_MESSAGE } from "../pg-migration-lock.js";
import type { Database } from "../types.js";
// Import migrations statically for bundling
import * as m001 from "./001_initial.js";
import * as m002 from "./002_media_status.js";
import * as m003 from "./003_schema_registry.js";
import * as m004 from "./004_plugins.js";
import * as m005 from "./005_menus.js";
import * as m006 from "./006_taxonomy_defs.js";
import * as m007 from "./007_widgets.js";
import * as m008 from "./008_auth.js";
import * as m009 from "./009_user_disabled.js";
import * as m011 from "./011_sections.js";
import * as m012 from "./012_search.js";
import * as m013 from "./013_scheduled_publishing.js";
import * as m014 from "./014_draft_revisions.js";
import * as m015 from "./015_indexes.js";
import * as m016 from "./016_api_tokens.js";
import * as m017 from "./017_authorization_codes.js";
import * as m018 from "./018_seo.js";
import * as m019 from "./019_i18n.js";
import * as m020 from "./020_collection_url_pattern.js";
import * as m021 from "./021_remove_section_categories.js";
import * as m022 from "./022_marketplace_plugin_state.js";
import * as m023 from "./023_plugin_metadata.js";
import * as m024 from "./024_media_placeholders.js";
import * as m025 from "./025_oauth_clients.js";
import * as m026 from "./026_cron_tasks.js";
import * as m027 from "./027_comments.js";
import * as m028 from "./028_drop_author_url.js";
import * as m029 from "./029_redirects.js";
import * as m030 from "./030_widen_scheduled_index.js";
import * as m031 from "./031_bylines.js";
import * as m032 from "./032_rate_limits.js";
import * as m033 from "./033_optimize_content_indexes.js";
import * as m034 from "./034_published_at_index.js";
import * as m035 from "./035_bounded_404_log.js";
import * as m036 from "./036_i18n_menus_and_taxonomies.js";
import * as m037 from "./037_credential_algorithm.js";
import * as m038 from "./038_registry_plugin_state.js";
import * as m039 from "./039_fix_fts5_triggers.js";
import * as m040 from "./040_byline_i18n.js";
import * as m041 from "./041_content_locale_list_index.js";
import * as m042 from "./042_byline_fields.js";
import * as m043 from "./043_content_references.js";
import * as m044 from "./044_comment_reactions.js";
import * as m045 from "./045_taxonomy_parent_group.js";
import * as m046 from "./046_media_usage_index.js";
import * as m047 from "./047_restore_taxonomy_parent_index.js";
import * as m048 from "./048_restore_content_taxonomies_term_index.js";
import * as m049 from "./049_taxonomies_name_locale_index.js";
import * as m050 from "./050_media_usage_index_status.js";
import * as m051 from "./051_content_taxonomies_denorm.js";
import * as m052 from "./052_media_usage_read_index.js";
import * as m053 from "./053_plugin_mcp_tools.js";
import * as m054 from "./054_media_upload_attempts.js";
import * as m055 from "./055_content_translation_group_locale_index.js";
import * as m056 from "./056_taxonomy_term_sort_order.js";
import * as m057 from "./057_collection_hidden.js";
import * as m058 from "./058_collection_sort_order.js";
import * as m059 from "./059_revision_prune_queue.js";
import * as m060 from "./060_collection_admin_config.js";
import * as m061 from "./061_media_usage_cleanup.js";
import * as m062 from "./062_media_usage_cleanup_fence.js";
import * as m063 from "./063_media_usage_incremental_work.js";
import * as m064 from "./064_fts_plain_text.js";
import * as m065 from "./065_media_usage_collection_deletion.js";
import * as m066 from "./066_media_usage_reconciliation.js";
import * as m067 from "./067_indexed_content_fields.js";
import * as m068 from "./068_content_taxonomy_entry_groups.js";
import * as m069 from "./069_collection_title_date_fields.js";
import * as m070 from "./070_collection_routable.js";
import * as m071 from "./071_restore_content_bylines_table.js";
import * as m072 from "./072_media_folders.js";
import * as m073 from "./073_media_focal_point.js";
import * as m074 from "./074_content_deleted_scheduled_index.js";
import * as m075 from "./075_entry_edit_locks.js";
import * as m076 from "./076_collection_nav_group.js";
import * as m077 from "./077_plugin_storage_revisions.js";
import * as m078 from "./078_menu_item_translation_groups.js";
import * as m079 from "./079_datetime_normalization.js";
import * as m080 from "./080_content_translation_locale_unique.js";
import * as m081 from "./081_redirect_write_guards.js";
import * as m082 from "./082_taxonomy_translation_locale_unique.js";
import * as m083 from "./083_block_types.js";
import * as m084 from "./084_site_transfer.js";
import * as m085 from "./085_taxonomy_def_groups.js";
import * as m086 from "./086_relations_structural.js";
import * as m087 from "./087_reference_field_relations.js";
import * as m088 from "./088_cron_oneshot_utc.js";
import * as m089 from "./089_auto_seed_completion.js";
import * as m090 from "./090_redirect_enable_loop_guard.js";
import * as m091 from "./091_redirect_artifacts.js";
import * as m092 from "./092_plugin_kv_options.js";
import * as m093 from "./093_menu_item_orphans.js";
import * as m094 from "./094_media_usage_file_url_reindex.js";
import * as m095 from "./095_plugin_storage_unique_scope.js";
import * as m096 from "./096_revision_kind_and_editors.js";
import * as m097 from "./097_room_storage.js";
import * as m098 from "./098_user_last_login.js";
import * as m099 from "./099_editorial_comments.js";
import * as m100 from "./100_options_prefix_index.js";
import * as m101 from "./101_verify_setup_owner_email.js";
import * as m102 from "./102_comments_content_order_index.js";
import * as m103 from "./103_read_only_guard.js";
import { CONTENT_SIZED_MIGRATIONS } from "./content-sized.js";

const MIGRATIONS: Readonly<Record<string, Migration>> = Object.freeze({
	"001_initial": m001,
	"002_media_status": m002,
	"003_schema_registry": m003,
	"004_plugins": m004,
	"005_menus": m005,
	"006_taxonomy_defs": m006,
	"007_widgets": m007,
	"008_auth": m008,
	"009_user_disabled": m009,
	"011_sections": m011,
	"012_search": m012,
	"013_scheduled_publishing": m013,
	"014_draft_revisions": m014,
	"015_indexes": m015,
	"016_api_tokens": m016,
	"017_authorization_codes": m017,
	"018_seo": m018,
	"019_i18n": m019,
	"020_collection_url_pattern": m020,
	"021_remove_section_categories": m021,
	"022_marketplace_plugin_state": m022,
	"023_plugin_metadata": m023,
	"024_media_placeholders": m024,
	"025_oauth_clients": m025,
	"026_cron_tasks": m026,
	"027_comments": m027,
	"028_drop_author_url": m028,
	"029_redirects": m029,
	"030_widen_scheduled_index": m030,
	"031_bylines": m031,
	"032_rate_limits": m032,
	"033_optimize_content_indexes": m033,
	"034_published_at_index": m034,
	"035_bounded_404_log": m035,
	"036_i18n_menus_and_taxonomies": m036,
	"037_credential_algorithm": m037,
	"038_registry_plugin_state": m038,
	"039_fix_fts5_triggers": m039,
	"040_byline_i18n": m040,
	"041_content_locale_list_index": m041,
	"042_byline_fields": m042,
	"043_content_references": m043,
	"044_comment_reactions": m044,
	"045_taxonomy_parent_group": m045,
	"046_media_usage_index": m046,
	"047_restore_taxonomy_parent_index": m047,
	"048_restore_content_taxonomies_term_index": m048,
	"049_taxonomies_name_locale_index": m049,
	"050_media_usage_index_status": m050,
	"051_content_taxonomies_denorm": m051,
	"052_media_usage_read_index": m052,
	"053_plugin_mcp_tools": m053,
	"054_media_upload_attempts": m054,
	"055_content_translation_group_locale_index": m055,
	"056_taxonomy_term_sort_order": m056,
	"057_collection_hidden": m057,
	"058_collection_sort_order": m058,
	"059_revision_prune_queue": m059,
	"060_collection_admin_config": m060,
	"061_media_usage_cleanup": m061,
	"062_media_usage_cleanup_fence": m062,
	"063_media_usage_incremental_work": m063,
	"064_fts_plain_text": m064,
	"065_media_usage_collection_deletion": m065,
	"066_media_usage_reconciliation": m066,
	"067_indexed_content_fields": m067,
	"068_content_taxonomy_entry_groups": m068,
	"069_collection_title_date_fields": m069,
	"070_collection_routable": m070,
	"071_restore_content_bylines_table": m071,
	"072_media_folders": m072,
	"073_media_focal_point": m073,
	"074_content_deleted_scheduled_index": m074,
	"075_entry_edit_locks": m075,
	"076_collection_nav_group": m076,
	"077_plugin_storage_revisions": m077,
	"078_menu_item_translation_groups": m078,
	"079_datetime_normalization": m079,
	"080_content_translation_locale_unique": m080,
	"081_redirect_write_guards": m081,
	"082_taxonomy_translation_locale_unique": m082,
	"083_block_types": m083,
	"084_site_transfer": m084,
	"085_taxonomy_def_groups": m085,
	"086_relations_structural": m086,
	"087_reference_field_relations": m087,
	"088_cron_oneshot_utc": m088,
	"089_auto_seed_completion": m089,
	"090_redirect_enable_loop_guard": m090,
	"091_redirect_artifacts": m091,
	"092_plugin_kv_options": m092,
	"093_menu_item_orphans": m093,
	"094_media_usage_file_url_reindex": m094,
	"095_plugin_storage_unique_scope": m095,
	"096_revision_kind_and_editors": m096,
	"097_room_storage": m097,
	"098_user_last_login": m098,
	"099_editorial_comments": m099,
	"100_options_prefix_index": m100,
	"101_verify_setup_owner_email": m101,
	"102_comments_content_order_index": m102,
	"103_read_only_guard": m103,
});

/** Ordered names from the statically registered migration set. */
export const MIGRATION_NAMES: readonly string[] = Object.freeze(Object.keys(MIGRATIONS));
const LATEST_MIGRATION = MIGRATION_NAMES.at(-1)!;

/** Total number of registered migrations. Exported for use in tests. */
export const MIGRATION_COUNT = MIGRATION_NAMES.length;

/**
 * Migration provider that uses statically imported migrations.
 * This approach works well with bundlers and avoids filesystem access.
 */
class StaticMigrationProvider implements MigrationProvider {
	constructor(private readonly migrations: Readonly<Record<string, Migration>> = MIGRATIONS) {}

	async getMigrations(): Promise<Record<string, Migration>> {
		return { ...this.migrations };
	}
}

export interface MigrationStatus {
	applied: string[];
	pending: string[];
}

export interface ExactMigrationStatus {
	knownApplied: string[];
	pending: string[];
	unknownApplied: string[];
}

/**
 * Thrown when another instance held the migration lock for the whole wait
 * window. This is NOT a migration failure — the holder may simply be slow
 * (e.g. many pending migrations over a remote Postgres connection) — so
 * callers with failure-backoff logic (`getDatabase` in emdash-runtime.ts)
 * exempt it: the next request waits again instead of backing off, and init
 * recovers as soon as the holder finishes.
 */
export class ConcurrentMigrationTimeoutError extends Error {
	constructor(waitMs: number) {
		super(
			`Timed out waiting for another instance's migrations: the migration lock was still held after ${waitMs}ms. ` +
				"It may still be applying migrations, or its migration may be failing repeatedly.",
		);
		this.name = "ConcurrentMigrationTimeoutError";
	}
}

/**
 * Thrown without waiting when the migration lock is older than
 * MIGRATION_LOCK_WAIT_MAX_AGE_MS. Callers with failure backoff apply it: the
 * holder has most likely stopped, and only a person can release its lock.
 */
export class MigrationLockHeldError extends Error {
	readonly heldSince: number;

	constructor(heldSince: number) {
		super(migrationLockHeldMessage(heldSince));
		this.name = "MigrationLockHeldError";
		this.heldSince = heldSince;
	}
}

/**
 * Thrown when the migrator reports an error while applying pending migrations.
 * Callers with failure backoff apply it. Errors from the applied-migration
 * count check before the migrator runs are not wrapped and stay retryable.
 */
export class MigrationFailedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MigrationFailedError";
	}
}

/**
 * Thrown before the migration lock is taken when the pending content-sized
 * migrations process more rows than the caller's `contentRowLimit`. Nothing
 * has been applied; `emdash migrate` applies them outside a request.
 */
export class MigrationRowLimitError extends Error {
	readonly migrations: string[];
	readonly rowLimit: number;

	constructor(migrations: readonly string[], rowLimit: number) {
		super(
			`Pending migration ${migrations.join(", ")} processes more than ${rowLimit} content rows, ` +
				"too many to apply while serving a request. Apply it with `emdash migrate`: " +
				"https://docs.emdashcms.com/deployment/core-migrations/#apply-large-content-migrations-from-the-cli",
		);
		this.name = "MigrationRowLimitError";
		this.migrations = [...migrations];
		this.rowLimit = rowLimit;
	}
}

/** Custom migration table name */
const MIGRATION_TABLE = "_emdash_migrations";

export interface MigrationOptions {
	migrationTableSchema?: string;
	/**
	 * Override how long to wait for a concurrent migrator to finish before
	 * giving up. Defaults to MIGRATION_RACE_WAIT_MS; tests shorten it so the
	 * give-up path doesn't take 10 seconds per case.
	 */
	raceWaitMs?: number;
	/**
	 * Refuse with MigrationRowLimitError, before taking the migration lock, when
	 * the pending content-sized migrations process more rows than this.
	 */
	contentRowLimit?: number;
	/**
	 * An applied-migration count the caller already read from this database
	 * (`getAppliedMigrationCount`). The fast path uses it instead of reading
	 * its own. Leave it undefined to use the indexed latest-migration check.
	 */
	appliedCount?: number | null;
	/**
	 * Whether this build's latest migration is already recorded. This is the
	 * preferred fast-path value for callers that have already performed the
	 * indexed existence check. Leave it undefined for runMigrations to check.
	 */
	latestMigrationApplied?: boolean | null;
	/**
	 * The migrations to apply instead of the registered set, which they must
	 * extend. Tests use it to add migrations after the last registered one.
	 */
	migrations?: Readonly<Record<string, Migration>>;
	/** Override the read-only bypass expiry and refresh interval; tests shorten them. */
	readOnlyBypass?: { ttlSeconds: number; refreshMs: number };
}

export function createMigrator(db: Kysely<Database>, options?: MigrationOptions): Migrator {
	return new Migrator({
		db,
		provider: new StaticMigrationProvider(options?.migrations),
		migrationTableName: MIGRATION_TABLE,
		migrationLockTableName: MIGRATION_LOCK_TABLE,
		migrationTableSchema: options?.migrationTableSchema,
	});
}

/**
 * Get migration status
 */
export async function getMigrationStatus(
	db: Kysely<Database>,
	options?: MigrationOptions,
): Promise<MigrationStatus> {
	const migrator = createMigrator(db, options);

	const migrations = await migrator.getMigrations();

	const applied: string[] = [];
	const pending: string[] = [];

	for (const migration of migrations) {
		if (migration.executedAt) {
			applied.push(migration.name);
		} else {
			pending.push(migration.name);
		}
	}

	return { applied, pending };
}

/** Pattern for escaping special regex characters. Matches the shared helper in `database/repositories/content.ts`. */
const REGEX_ESCAPE_PATTERN = /[.*+?^${}()|[\]\\]/g;

/** Escape special regex characters so a string can be embedded literally in `new RegExp()`. */
function escapeRegExp(value: string): string {
	return value.replace(REGEX_ESCAPE_PATTERN, "\\$&");
}

/**
 * Pattern used to detect the concurrent-migration race. The Kysely
 * `SqliteAdapter.acquireMigrationLock` is a no-op, so two processes migrating
 * the same SQLite database (or the same D1 database, when one of them runs a
 * build whose D1 adapter takes no lock) can both attempt
 * `INSERT INTO _emdash_migrations` for the same migration name. The losing
 * insert fails with a UNIQUE constraint error, which is benign: the other
 * process is applying the same schema.
 *
 * We match on the table name (not the full error text) because different
 * SQLite drivers phrase the message differently
 * (`UNIQUE constraint failed: _emdash_migrations.name` for file-backed SQLite,
 * `D1_ERROR: UNIQUE constraint failed: _emdash_migrations.name: SQLITE_CONSTRAINT`
 * for D1, etc.). The pattern is built from `MIGRATION_TABLE` so a rename
 * cannot silently disable race detection.
 */
const MIGRATION_RACE_PATTERN = new RegExp(
	`UNIQUE constraint failed: ${escapeRegExp(MIGRATION_TABLE)}\\.name`,
	"i",
);

/**
 * How long to wait for a concurrent migrator to finish before giving up.
 * Exported because the db init lock's reclaim deadline must comfortably
 * exceed it (see DB_INIT_DEADLINE_MS in emdash-runtime.ts) — a healthy
 * init can legitimately block this long inside waitForConcurrentMigrator.
 */
export const MIGRATION_RACE_WAIT_MS = 10_000;
/** Polling interval while waiting for a concurrent migrator. */
const MIGRATION_RACE_POLL_MS = 100;

/** Migrations after this one run with the read-only bypass on SQLite, libSQL and D1. */
const READ_ONLY_GUARD_MIGRATION = "103_read_only_guard";
const READ_ONLY_BYPASS_TTL_SECONDS = 15 * 60;
const READ_ONLY_BYPASS_REFRESH_MS = 5 * 60_000;

/**
 * A migration lock older than this is not waited on. Its holder has most
 * likely stopped, and polling a lock that only a person can release would add
 * a 10-second stall and a hundred queries to every runtime init until then.
 */
const MIGRATION_LOCK_WAIT_MAX_AGE_MS = 60_000;

/**
 * Pattern used to detect "table does not exist" errors across the dialects
 * EmDash supports. The phrasing differs by driver:
 *
 *   - SQLite:         `no such table: _emdash_migrations`
 *   - D1:             `D1_ERROR: no such table: _emdash_migrations: SQLITE_ERROR`
 *   - PostgreSQL:     `relation "_emdash_migrations" does not exist`
 *                     (also occasionally `table "_emdash_migrations" does not exist`)
 *
 * We deliberately match on the migration table name (rather than using the
 * generic `isMissingTableError` helper) so an unexpected missing-table error
 * naming a different table — implausible today since
 * `getAppliedMigrationCount` only references `MIGRATION_TABLE`, but cheap
 * insurance against future edits — is not silently swallowed. The pattern is
 * built from `MIGRATION_TABLE` so a rename cannot drift.
 */
const MIGRATION_TABLE_MISSING_PATTERN = new RegExp(
	`(?:no such table:\\s*(?:[a-z][a-z0-9_]*\\.)?${escapeRegExp(MIGRATION_TABLE)}\\b` +
		`|(?:relation|table)\\s+"?(?:[a-z][a-z0-9_]*\\.)?${escapeRegExp(MIGRATION_TABLE)}"?\\s+does(?:n't| not) exist\\b)`,
	"i",
);

/**
 * Read the count of applied migrations.
 *
 * Returns `null` only when the migration table does not exist yet (which is
 * the normal state on a fresh database before the first migration runs).
 * Any other error is rethrown so callers — particularly
 * `waitForConcurrentMigrator` — don't silently mask connection failures,
 * permission errors, or other unexpected driver problems behind a 10s wait
 * and a bogus "we're done" verdict.
 */
export async function getAppliedMigrationCount(db: Kysely<Database>): Promise<number | null> {
	try {
		const result = await sql<{ count: number }>`
			SELECT COUNT(*) as count FROM ${sql.ref(MIGRATION_TABLE)}
		`.execute(db);
		return Number(result.rows[0]?.count ?? 0);
	} catch (error) {
		if (MIGRATION_TABLE_MISSING_PATTERN.test(deepErrorMessage(error))) {
			return null;
		}
		throw error;
	}
}

/**
 * Check whether the newest migration known to this build is recorded.
 *
 * The migration name is the table's primary key, so this remains a single-row
 * lookup as the migration history grows. A missing table means a fresh
 * database and is handled by the migrator; other database errors are not
 * hidden.
 */
export async function isLatestMigrationApplied(
	db: Kysely<Database>,
	options?: Pick<MigrationOptions, "migrationTableSchema">,
): Promise<boolean | null> {
	const table = options?.migrationTableSchema
		? sql`${sql.ref(options.migrationTableSchema)}.${sql.ref(MIGRATION_TABLE)}`
		: sql.ref(MIGRATION_TABLE);
	try {
		const result = await sql<{ ok: number }>`
			SELECT 1 AS ok FROM ${table} WHERE name = ${LATEST_MIGRATION} LIMIT 1
		`.execute(db);
		return result.rows.length > 0;
	} catch (error) {
		if (MIGRATION_TABLE_MISSING_PATTERN.test(deepErrorMessage(error))) {
			return null;
		}
		throw error;
	}
}

/**
 * Whether an applied-migration count (from `getAppliedMigrationCount`) covers
 * every migration this build knows about. `>=` rather than `===` so a
 * database with extra rows from a newer build (e.g. mid-deploy old isolate,
 * or downgrade) still counts as current, instead of falling through to the
 * migrator's race-recovery path unnecessarily.
 */
export function isMigrationCountCurrent(count: number | null | undefined): boolean {
	return count != null && count >= MIGRATION_COUNT;
}

/**
 * Wait for a concurrent migrator to finish applying all migrations.
 *
 * Resolves to `true` once the migration table contains at least
 * `MIGRATION_COUNT` rows (i.e. every migration this build knows about has
 * been recorded), `false` if the deadline elapses first. We use `>=` rather
 * than `===` so that an old isolate observing a database that has already
 * been migrated by a newer build still treats the wait as settled instead
 * of timing out.
 */
async function waitForConcurrentMigrator(
	db: Kysely<Database>,
	waitMs: number = MIGRATION_RACE_WAIT_MS,
): Promise<boolean> {
	const deadline = Date.now() + waitMs;
	while (Date.now() < deadline) {
		const count = await getAppliedMigrationCount(db);
		if (count !== null && count >= MIGRATION_COUNT) {
			return true;
		}
		await new Promise((resolve) => setTimeout(resolve, MIGRATION_RACE_POLL_MS));
	}
	const finalCount = await getAppliedMigrationCount(db);
	return finalCount !== null && finalCount >= MIGRATION_COUNT;
}

/** Extract the deepest error message available from a thrown value. */
function deepErrorMessage(error: unknown): string {
	if (error instanceof Error) {
		const own = error.message ?? "";
		if (error.cause) {
			const causeMsg = deepErrorMessage(error.cause);
			return own ? `${own}: ${causeMsg}` : causeMsg;
		}
		return own;
	}
	if (typeof error === "string") return error;
	try {
		return JSON.stringify(error);
	} catch {
		return String(error);
	}
}

/**
 * Read exact migration status without invoking Kysely's migration
 * introspection. Registered names retain execution order; unknown database
 * records are sorted so reports remain stable across dialects.
 */
export async function getExactMigrationStatus(
	db: Kysely<Database>,
	options?: MigrationOptions,
): Promise<ExactMigrationStatus> {
	const table = options?.migrationTableSchema
		? sql`${sql.ref(options.migrationTableSchema)}.${sql.ref(MIGRATION_TABLE)}`
		: sql.ref(MIGRATION_TABLE);

	let rows: readonly { name: string }[];
	try {
		const result = await sql<{ name: string }>`SELECT name FROM ${table}`.execute(db);
		rows = result.rows;
	} catch (error) {
		if (MIGRATION_TABLE_MISSING_PATTERN.test(deepErrorMessage(error))) {
			return {
				knownApplied: [],
				pending: [...MIGRATION_NAMES],
				unknownApplied: [],
			};
		}
		throw error;
	}

	const appliedNames = new Set(rows.map((row) => row.name));
	const knownApplied = MIGRATION_NAMES.filter((name) => appliedNames.has(name));
	const pending = MIGRATION_NAMES.filter((name) => !appliedNames.has(name));
	const knownNames = new Set(MIGRATION_NAMES);
	const unknownApplied = [...appliedNames].filter((name) => !knownNames.has(name)).toSorted();

	return { knownApplied, pending, unknownApplied };
}

async function assertWithinContentRowLimit(
	db: Kysely<Database>,
	rowLimit: number,
	options: MigrationOptions | undefined,
): Promise<void> {
	const { pending } = await getExactMigrationStatus(db, options);
	const sized = pending.filter((name) => CONTENT_SIZED_MIGRATIONS.has(name));
	let rows = 0;
	for (const name of sized) {
		const migration = CONTENT_SIZED_MIGRATIONS.get(name);
		if (!migration) continue;
		// oxlint-disable-next-line no-await-in-loop -- each count is capped by what the previous ones left
		rows += await migration.countRows(db, rowLimit + 1 - rows);
		if (rows > rowLimit) throw new MigrationRowLimitError(sized, rowLimit);
	}
}

/**
 * Run all pending migrations.
 *
 * Includes a fast-path: if this build's latest migration is recorded, the
 * ordered migration prefix has been applied and we can skip the Kysely
 * Migrator entirely. This avoids the expensive `pragma_table_info`
 * introspection that Kysely runs for every table in the database (twice!)
 * just to check if the migration tables exist. On D1 with ~57 tables,
 * that's ~116 queries saved per init.
 *
 * Concurrent-migration safety: the Kysely Migrator's `acquireMigrationLock`
 * is a no-op for SQLite, so two callers running this concurrently against the
 * same database will both try to apply pending migrations. (D1 and Postgres
 * take a lock, and the loser gets the busy error handled below.) SQLite
 * serializes the writes, but the loser still surfaces a
 * `UNIQUE constraint failed: _emdash_migrations.name` error. We treat that
 * specific error as benign: another caller is already applying the same
 * schema. We wait for the concurrent migrator to finish, then return
 * success. This matches the user-observable expectation that running
 * migrations twice in a row is a no-op.
 */
export async function runMigrations(
	db: Kysely<Database>,
	options?: MigrationOptions,
): Promise<{ applied: string[] }> {
	// Fast path: check if this build's latest migration is applied.
	// A single indexed lookup avoids walking the migration table, or none when
	// the caller already performed either check.
	if (!options?.migrationTableSchema && !options?.migrations) {
		const latestApplied =
			options?.latestMigrationApplied !== undefined
				? options.latestMigrationApplied
				: options?.appliedCount !== undefined
					? isMigrationCountCurrent(options.appliedCount)
					: await isLatestMigrationApplied(db);
		if (latestApplied === true) {
			return { applied: [] };
		}
	}

	if (options?.contentRowLimit !== undefined) {
		await assertWithinContentRowLimit(db, options.contentRowLimit, options);
	}

	const bypass = isPostgres(db) ? null : new ReadOnlyBypass(options?.readOnlyBypass);
	const migrations = options?.migrations ?? MIGRATIONS;
	const migrator = createMigrator(db, {
		...options,
		migrations: bypass ? bypass.wrap(migrations) : migrations,
	});

	let outcome: Awaited<ReturnType<Migrator["migrateToLatest"]>>;
	try {
		outcome = await migrator.migrateToLatest();
	} finally {
		await bypass?.clear(db);
	}
	const { error, results } = outcome;

	const applied = results?.filter((r) => r.status === "Success").map((r) => r.migrationName) ?? [];

	if (error) {
		// Walk error.cause to get the underlying driver message — Kysely
		// often wraps with an empty top-level message.
		const msg = deepErrorMessage(error);
		const failedMigration = results?.find((r) => r.status === "Error");

		// Concurrent-migration race: another caller is applying (or just
		// applied) the same migration. SQLite surfaces it as the bookkeeping
		// UNIQUE violation (its migration lock is a no-op); D1 and Postgres
		// surface it as their lock reporting busy (see migration-lock.ts and
		// pg-migration-lock.ts). Either way: wait for the concurrent migrator
		// to finish, then verify the schema is fully migrated and treat as
		// success.
		const lockBusy = msg.includes(MIGRATION_LOCK_BUSY_MESSAGE);
		const heldSince = lockBusy ? busyLockHeldSince(error) : undefined;
		if (heldSince !== undefined && Date.now() - heldSince > MIGRATION_LOCK_WAIT_MAX_AGE_MS) {
			throw new MigrationLockHeldError(heldSince);
		}
		if (MIGRATION_RACE_PATTERN.test(msg) || lockBusy) {
			const settled = await waitForConcurrentMigrator(db, options?.raceWaitMs);
			if (settled) {
				return { applied };
			}
			if (lockBusy) {
				// The lock holder didn't finish within the wait window —
				// either it's slow or its migration is failing. Surface a
				// distinct error type instead of the raw sentinel message so
				// callers can tell "still in progress" from "failed".
				throw new ConcurrentMigrationTimeoutError(options?.raceWaitMs ?? MIGRATION_RACE_WAIT_MS);
			}
		}

		const failedSuffix = failedMigration ? ` (migration: ${failedMigration.migrationName})` : "";
		throw new MigrationFailedError(`Migration failed: ${msg || "unknown error"}${failedSuffix}`);
	}

	return { applied };
}

/**
 * Lets the migration runner's writes through the read-only guard triggers on
 * SQLite, libSQL and D1, where a trigger can't tell which connection writes.
 *
 * Every migration after the guard-trigger migration first writes the
 * `emdash:read_only_bypass` row, whose expiry the database computes, whether
 * or not the mode is on, so a freeze that starts during the run doesn't
 * strand it. Between two of the migration's statements, never during one,
 * the expiry is refreshed once `refreshMs` has passed. SQLite evaluates
 * `'now'` once per statement, so a statement that starts under the bypass
 * finishes under it. The row carries the run's id, and the run deletes it at
 * the end only while it still holds that id, so it never removes the row of a
 * runner that wrote after it. After a crash the triggers apply again once the
 * expiry passes.
 */
class ReadOnlyBypass {
	readonly #ttlSeconds: number;
	readonly #refreshMs: number;
	readonly #run = crypto.randomUUID();
	#written = false;
	#writtenAt = 0;

	constructor(options?: { ttlSeconds: number; refreshMs: number }) {
		this.#ttlSeconds = options?.ttlSeconds ?? READ_ONLY_BYPASS_TTL_SECONDS;
		this.#refreshMs = options?.refreshMs ?? READ_ONLY_BYPASS_REFRESH_MS;
	}

	wrap(migrations: Readonly<Record<string, Migration>>): Record<string, Migration> {
		return Object.fromEntries(
			Object.entries(migrations).map(([name, migration]) => [
				name,
				name > READ_ONLY_GUARD_MIGRATION
					? { ...migration, up: (db: Kysely<unknown>) => this.#up(db, migration) }
					: migration,
			]),
		);
	}

	async clear(db: Kysely<Database>): Promise<void> {
		if (!this.#written) return;
		try {
			await sql`
				DELETE FROM options
				WHERE name = ${READ_ONLY_BYPASS_OPTION}
					AND json_extract(iif(json_valid(value), value, '{}'), '$.run') = ${this.#run}
			`.execute(db);
		} catch (error) {
			console.error("[migrations] Failed to remove the read-only bypass:", error);
		}
	}

	async #up(db: Kysely<unknown>, migration: Migration): Promise<void> {
		const upsert = this.#upsert();
		await upsert.execute(db);
		this.#written = true;
		this.#writtenAt = Date.now();
		// The migrator holds `db`'s single connection for the whole run, so the
		// refresh goes to that connection directly; another query through `db`
		// would wait for the statement that is finishing.
		const connection = await db.getExecutor().provideConnection(async (held) => held);
		const refresh = upsert.compile(db);
		await migration.up(
			db.withPlugin({
				transformQuery: (args) => args.node,
				transformResult: async (args) => {
					await this.#refreshIfDue(connection, refresh);
					return args.result;
				},
			}),
		);
	}

	async #refreshIfDue(connection: DatabaseConnection, refresh: CompiledQuery): Promise<void> {
		if (Date.now() - this.#writtenAt < this.#refreshMs) return;
		await connection.executeQuery(refresh);
		this.#writtenAt = Date.now();
	}

	#upsert() {
		return sql`
			INSERT INTO options (name, value)
			VALUES (
				${READ_ONLY_BYPASS_OPTION},
				json_object(
					'until',
					strftime(${READ_ONLY_BYPASS_TIME_FORMAT}, 'now', ${`+${this.#ttlSeconds} seconds`}),
					'run',
					${this.#run}
				)
			)
			ON CONFLICT (name) DO UPDATE SET value = excluded.value
		`;
	}
}

/**
 * Rollback the last migration
 */
export async function rollbackMigration(
	db: Kysely<Database>,
	options?: MigrationOptions,
): Promise<{ rolledBack: string | null }> {
	const migrator = createMigrator(db, options);

	const { error, results } = await migrator.migrateDown();

	const rolledBack = results?.[0]?.status === "Success" ? results[0].migrationName : null;

	if (error) {
		const msg = error instanceof Error ? error.message : JSON.stringify(error);
		throw new Error(`Rollback failed: ${msg}`);
	}

	return { rolledBack };
}
