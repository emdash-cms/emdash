import { type Kysely, sql } from "kysely";

import { migrationLockHeldMessage } from "../migration-lock.js";
import type { Database } from "../types.js";

/** Registered migration names in execution order. Must match the `MIGRATIONS` map in `runner.ts`. */
const REGISTERED_MIGRATION_NAMES = [
	"001_initial",
	"002_media_status",
	"003_schema_registry",
	"004_plugins",
	"005_menus",
	"006_taxonomy_defs",
	"007_widgets",
	"008_auth",
	"009_user_disabled",
	"011_sections",
	"012_search",
	"013_scheduled_publishing",
	"014_draft_revisions",
	"015_indexes",
	"016_api_tokens",
	"017_authorization_codes",
	"018_seo",
	"019_i18n",
	"020_collection_url_pattern",
	"021_remove_section_categories",
	"022_marketplace_plugin_state",
	"023_plugin_metadata",
	"024_media_placeholders",
	"025_oauth_clients",
	"026_cron_tasks",
	"027_comments",
	"028_drop_author_url",
	"029_redirects",
	"030_widen_scheduled_index",
	"031_bylines",
	"032_rate_limits",
	"033_optimize_content_indexes",
	"034_published_at_index",
	"035_bounded_404_log",
	"036_i18n_menus_and_taxonomies",
	"037_credential_algorithm",
	"038_registry_plugin_state",
	"039_fix_fts5_triggers",
	"040_byline_i18n",
	"041_content_locale_list_index",
	"042_byline_fields",
	"043_content_references",
	"044_comment_reactions",
	"045_taxonomy_parent_group",
	"046_media_usage_index",
	"047_restore_taxonomy_parent_index",
	"048_restore_content_taxonomies_term_index",
	"049_taxonomies_name_locale_index",
	"050_media_usage_index_status",
	"051_content_taxonomies_denorm",
	"052_media_usage_read_index",
	"053_plugin_mcp_tools",
	"054_media_upload_attempts",
	"055_content_translation_group_locale_index",
	"056_taxonomy_term_sort_order",
	"057_collection_hidden",
	"058_collection_sort_order",
	"059_revision_prune_queue",
	"060_collection_admin_config",
	"061_media_usage_cleanup",
	"062_media_usage_cleanup_fence",
	"063_media_usage_incremental_work",
	"064_fts_plain_text",
	"065_media_usage_collection_deletion",
	"066_media_usage_reconciliation",
	"067_indexed_content_fields",
	"068_content_taxonomy_entry_groups",
	"069_collection_title_date_fields",
	"070_collection_routable",
	"071_restore_content_bylines_table",
	"072_media_folders",
	"073_media_focal_point",
	"074_content_deleted_scheduled_index",
	"075_entry_edit_locks",
	"076_collection_nav_group",
	"077_plugin_storage_revisions",
	"078_menu_item_translation_groups",
	"079_datetime_normalization",
	"080_content_translation_locale_unique",
	"081_redirect_write_guards",
	"082_taxonomy_translation_locale_unique",
	"083_block_types",
	"084_site_transfer",
	"085_taxonomy_def_groups",
	"086_relations_structural",
	"087_reference_field_relations",
	"088_cron_oneshot_utc",
	"089_auto_seed_completion",
	"090_redirect_enable_loop_guard",
	"091_redirect_artifacts",
	"092_plugin_kv_options",
	"093_menu_item_orphans",
	"094_media_usage_file_url_reindex",
	"095_plugin_storage_unique_scope",
	"096_revision_kind_and_editors",
	"097_room_storage",
	"098_user_last_login",
	"099_editorial_comments",
	"100_options_prefix_index",
	"101_verify_setup_owner_email",
	"102_comments_content_order_index",
] as const;

export type MigrationName = (typeof REGISTERED_MIGRATION_NAMES)[number];

/** Ordered names of every statically registered migration. */
export const MIGRATION_NAMES: readonly string[] = Object.freeze([...REGISTERED_MIGRATION_NAMES]);

const LATEST_MIGRATION = MIGRATION_NAMES.at(-1)!;

/** Total number of registered migrations. Exported for use in tests. */
export const MIGRATION_COUNT = MIGRATION_NAMES.length;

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
 * Thrown when another instance held the migration lock for the full wait window.
 * Treated as retryable by `getDatabase` in `emdash-runtime.ts` so initialization
 * recovers once the holder completes instead of entering failure backoff.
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

export const MIGRATION_TABLE = "_emdash_migrations";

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
}

/** Pattern for escaping special regex characters. Matches the shared helper in `database/repositories/content.ts`. */
const REGEX_ESCAPE_PATTERN = /[.*+?^${}()|[\]\\]/g;

/** Escape special regex characters so a string can be embedded literally in `new RegExp()`. */
export function escapeRegExp(value: string): string {
	return value.replace(REGEX_ESCAPE_PATTERN, "\\$&");
}

/**
 * Wait window for a concurrent migrator to finish before giving up.
 * `DB_INIT_DEADLINE_MS` in `emdash-runtime.ts` must exceed this value.
 */
export const MIGRATION_RACE_WAIT_MS = 10_000;

/**
 * Pattern used to detect "table does not exist" errors across the dialects
 * EmDash supports. The phrasing differs by driver:
 *
 *   - SQLite:         `no such table: _emdash_migrations`
 *   - D1:             `D1_ERROR: no such table: _emdash_migrations: SQLITE_ERROR`
 *   - PostgreSQL:     `relation "_emdash_migrations" does not exist`
 *                     (also occasionally `table "_emdash_migrations" does not exist`)
 *
 * Built from `MIGRATION_TABLE` so a rename cannot drift.
 */
const MIGRATION_TABLE_MISSING_PATTERN = new RegExp(
	`(?:no such table:\\s*(?:[a-z][a-z0-9_]*\\.)?${escapeRegExp(MIGRATION_TABLE)}\\b` +
		`|(?:relation|table)\\s+"?(?:[a-z][a-z0-9_]*\\.)?${escapeRegExp(MIGRATION_TABLE)}"?\\s+does(?:n't| not) exist\\b)`,
	"i",
);

/** Extract the deepest error message available from a thrown value. */
export function deepErrorMessage(error: unknown): string {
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
 * Read the count of applied migrations.
 *
 * Returns `null` only when the migration table does not exist yet (which is
 * the normal state on a fresh database before the first migration runs).
 * Any other error is rethrown so callers do not silently mask connection
 * failures, permission errors, or other unexpected driver problems behind a
 * 10s wait and a bogus "we're done" verdict.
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
	const knownNames = new Set<string>(MIGRATION_NAMES);
	const unknownApplied = [...appliedNames].filter((name) => !knownNames.has(name)).toSorted();

	return { knownApplied, pending, unknownApplied };
}
