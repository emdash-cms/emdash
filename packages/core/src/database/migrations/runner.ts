import { type Kysely } from "kysely";
import { type Migration, type MigrationProvider, Migrator } from "kysely/migration";

import { busyLockHeldSince, MIGRATION_LOCK_TABLE } from "../migration-lock.js";
import { MIGRATION_LOCK_BUSY_MESSAGE } from "../pg-migration-lock.js";
import type { Database } from "../types.js";
// Import migrations statically for bundling
import { down as m001Down, up as m001Up } from "./001_initial.js";
import { down as m002Down, up as m002Up } from "./002_media_status.js";
import { down as m003Down, up as m003Up } from "./003_schema_registry.js";
import { down as m004Down, up as m004Up } from "./004_plugins.js";
import { down as m005Down, up as m005Up } from "./005_menus.js";
import { down as m006Down, up as m006Up } from "./006_taxonomy_defs.js";
import { down as m007Down, up as m007Up } from "./007_widgets.js";
import { down as m008Down, up as m008Up } from "./008_auth.js";
import { down as m009Down, up as m009Up } from "./009_user_disabled.js";
import { down as m011Down, up as m011Up } from "./011_sections.js";
import { down as m012Down, up as m012Up } from "./012_search.js";
import { down as m013Down, up as m013Up } from "./013_scheduled_publishing.js";
import { down as m014Down, up as m014Up } from "./014_draft_revisions.js";
import { down as m015Down, up as m015Up } from "./015_indexes.js";
import { down as m016Down, up as m016Up } from "./016_api_tokens.js";
import { down as m017Down, up as m017Up } from "./017_authorization_codes.js";
import { down as m018Down, up as m018Up } from "./018_seo.js";
import { down as m019Down, up as m019Up } from "./019_i18n.js";
import { down as m020Down, up as m020Up } from "./020_collection_url_pattern.js";
import { down as m021Down, up as m021Up } from "./021_remove_section_categories.js";
import { down as m022Down, up as m022Up } from "./022_marketplace_plugin_state.js";
import { down as m023Down, up as m023Up } from "./023_plugin_metadata.js";
import { down as m024Down, up as m024Up } from "./024_media_placeholders.js";
import { down as m025Down, up as m025Up } from "./025_oauth_clients.js";
import { down as m026Down, up as m026Up } from "./026_cron_tasks.js";
import { down as m027Down, up as m027Up } from "./027_comments.js";
import { down as m028Down, up as m028Up } from "./028_drop_author_url.js";
import { down as m029Down, up as m029Up } from "./029_redirects.js";
import { down as m030Down, up as m030Up } from "./030_widen_scheduled_index.js";
import { down as m031Down, up as m031Up } from "./031_bylines.js";
import { down as m032Down, up as m032Up } from "./032_rate_limits.js";
import { down as m033Down, up as m033Up } from "./033_optimize_content_indexes.js";
import { down as m034Down, up as m034Up } from "./034_published_at_index.js";
import { down as m035Down, up as m035Up } from "./035_bounded_404_log.js";
import { down as m036Down, up as m036Up } from "./036_i18n_menus_and_taxonomies.js";
import { down as m037Down, up as m037Up } from "./037_credential_algorithm.js";
import { down as m038Down, up as m038Up } from "./038_registry_plugin_state.js";
import { down as m039Down, up as m039Up } from "./039_fix_fts5_triggers.js";
import { down as m040Down, up as m040Up } from "./040_byline_i18n.js";
import { down as m041Down, up as m041Up } from "./041_content_locale_list_index.js";
import { down as m042Down, up as m042Up } from "./042_byline_fields.js";
import { down as m043Down, up as m043Up } from "./043_content_references.js";
import { down as m044Down, up as m044Up } from "./044_comment_reactions.js";
import { down as m045Down, up as m045Up } from "./045_taxonomy_parent_group.js";
import { down as m046Down, up as m046Up } from "./046_media_usage_index.js";
import { down as m047Down, up as m047Up } from "./047_restore_taxonomy_parent_index.js";
import { down as m048Down, up as m048Up } from "./048_restore_content_taxonomies_term_index.js";
import { down as m049Down, up as m049Up } from "./049_taxonomies_name_locale_index.js";
import { down as m050Down, up as m050Up } from "./050_media_usage_index_status.js";
import { down as m051Down, up as m051Up } from "./051_content_taxonomies_denorm.js";
import { down as m052Down, up as m052Up } from "./052_media_usage_read_index.js";
import { down as m053Down, up as m053Up } from "./053_plugin_mcp_tools.js";
import { down as m054Down, up as m054Up } from "./054_media_upload_attempts.js";
import { down as m055Down, up as m055Up } from "./055_content_translation_group_locale_index.js";
import { down as m056Down, up as m056Up } from "./056_taxonomy_term_sort_order.js";
import { down as m057Down, up as m057Up } from "./057_collection_hidden.js";
import { down as m058Down, up as m058Up } from "./058_collection_sort_order.js";
import { down as m059Down, up as m059Up } from "./059_revision_prune_queue.js";
import { down as m060Down, up as m060Up } from "./060_collection_admin_config.js";
import { down as m061Down, up as m061Up } from "./061_media_usage_cleanup.js";
import { down as m062Down, up as m062Up } from "./062_media_usage_cleanup_fence.js";
import { down as m063Down, up as m063Up } from "./063_media_usage_incremental_work.js";
import { down as m064Down, up as m064Up } from "./064_fts_plain_text.js";
import { down as m065Down, up as m065Up } from "./065_media_usage_collection_deletion.js";
import { down as m066Down, up as m066Up } from "./066_media_usage_reconciliation.js";
import { down as m067Down, up as m067Up } from "./067_indexed_content_fields.js";
import { down as m068Down, up as m068Up } from "./068_content_taxonomy_entry_groups.js";
import { down as m069Down, up as m069Up } from "./069_collection_title_date_fields.js";
import { down as m070Down, up as m070Up } from "./070_collection_routable.js";
import { down as m071Down, up as m071Up } from "./071_restore_content_bylines_table.js";
import { down as m072Down, up as m072Up } from "./072_media_folders.js";
import { down as m073Down, up as m073Up } from "./073_media_focal_point.js";
import { down as m074Down, up as m074Up } from "./074_content_deleted_scheduled_index.js";
import { down as m075Down, up as m075Up } from "./075_entry_edit_locks.js";
import { down as m076Down, up as m076Up } from "./076_collection_nav_group.js";
import { down as m077Down, up as m077Up } from "./077_plugin_storage_revisions.js";
import { down as m078Down, up as m078Up } from "./078_menu_item_translation_groups.js";
import { down as m079Down, up as m079Up } from "./079_datetime_normalization.js";
import { down as m080Down, up as m080Up } from "./080_content_translation_locale_unique.js";
import { down as m081Down, up as m081Up } from "./081_redirect_write_guards.js";
import { down as m082Down, up as m082Up } from "./082_taxonomy_translation_locale_unique.js";
import { down as m083Down, up as m083Up } from "./083_block_types.js";
import { down as m084Down, up as m084Up } from "./084_site_transfer.js";
import { down as m085Down, up as m085Up } from "./085_taxonomy_def_groups.js";
import { down as m086Down, up as m086Up } from "./086_relations_structural.js";
import { down as m087Down, up as m087Up } from "./087_reference_field_relations.js";
import { down as m088Down, up as m088Up } from "./088_cron_oneshot_utc.js";
import { down as m089Down, up as m089Up } from "./089_auto_seed_completion.js";
import { down as m090Down, up as m090Up } from "./090_redirect_enable_loop_guard.js";
import { down as m091Down, up as m091Up } from "./091_redirect_artifacts.js";
import { down as m092Down, up as m092Up } from "./092_plugin_kv_options.js";
import { down as m093Down, up as m093Up } from "./093_menu_item_orphans.js";
import { down as m094Down, up as m094Up } from "./094_media_usage_file_url_reindex.js";
import { down as m095Down, up as m095Up } from "./095_plugin_storage_unique_scope.js";
import { down as m096Down, up as m096Up } from "./096_revision_kind_and_editors.js";
import { down as m097Down, up as m097Up } from "./097_room_storage.js";
import { down as m098Down, up as m098Up } from "./098_user_last_login.js";
import { down as m099Down, up as m099Up } from "./099_editorial_comments.js";
import { down as m100Down, up as m100Up } from "./100_options_prefix_index.js";
import { down as m101Down, up as m101Up } from "./101_verify_setup_owner_email.js";
import { down as m102Down, up as m102Up } from "./102_comments_content_order_index.js";
import { CONTENT_SIZED_MIGRATIONS } from "./content-sized.js";
import {
	ConcurrentMigrationTimeoutError,
	deepErrorMessage,
	escapeRegExp,
	type ExactMigrationStatus,
	getAppliedMigrationCount,
	getExactMigrationStatus,
	isLatestMigrationApplied,
	isMigrationCountCurrent,
	MIGRATION_COUNT,
	MIGRATION_NAMES,
	MIGRATION_RACE_WAIT_MS,
	MIGRATION_TABLE,
	MigrationFailedError,
	MigrationLockHeldError,
	type MigrationName,
	type MigrationOptions,
	MigrationRowLimitError,
	type MigrationStatus,
} from "./status.js";

export type { ExactMigrationStatus, MigrationStatus };
export {
	ConcurrentMigrationTimeoutError,
	getExactMigrationStatus,
	isLatestMigrationApplied,
	MIGRATION_COUNT,
	MIGRATION_NAMES,
	MigrationLockHeldError,
	MigrationRowLimitError,
};

const MIGRATIONS = Object.freeze({
	"001_initial": { up: m001Up, down: m001Down },
	"002_media_status": { up: m002Up, down: m002Down },
	"003_schema_registry": { up: m003Up, down: m003Down },
	"004_plugins": { up: m004Up, down: m004Down },
	"005_menus": { up: m005Up, down: m005Down },
	"006_taxonomy_defs": { up: m006Up, down: m006Down },
	"007_widgets": { up: m007Up, down: m007Down },
	"008_auth": { up: m008Up, down: m008Down },
	"009_user_disabled": { up: m009Up, down: m009Down },
	"011_sections": { up: m011Up, down: m011Down },
	"012_search": { up: m012Up, down: m012Down },
	"013_scheduled_publishing": { up: m013Up, down: m013Down },
	"014_draft_revisions": { up: m014Up, down: m014Down },
	"015_indexes": { up: m015Up, down: m015Down },
	"016_api_tokens": { up: m016Up, down: m016Down },
	"017_authorization_codes": { up: m017Up, down: m017Down },
	"018_seo": { up: m018Up, down: m018Down },
	"019_i18n": { up: m019Up, down: m019Down },
	"020_collection_url_pattern": { up: m020Up, down: m020Down },
	"021_remove_section_categories": { up: m021Up, down: m021Down },
	"022_marketplace_plugin_state": { up: m022Up, down: m022Down },
	"023_plugin_metadata": { up: m023Up, down: m023Down },
	"024_media_placeholders": { up: m024Up, down: m024Down },
	"025_oauth_clients": { up: m025Up, down: m025Down },
	"026_cron_tasks": { up: m026Up, down: m026Down },
	"027_comments": { up: m027Up, down: m027Down },
	"028_drop_author_url": { up: m028Up, down: m028Down },
	"029_redirects": { up: m029Up, down: m029Down },
	"030_widen_scheduled_index": { up: m030Up, down: m030Down },
	"031_bylines": { up: m031Up, down: m031Down },
	"032_rate_limits": { up: m032Up, down: m032Down },
	"033_optimize_content_indexes": { up: m033Up, down: m033Down },
	"034_published_at_index": { up: m034Up, down: m034Down },
	"035_bounded_404_log": { up: m035Up, down: m035Down },
	"036_i18n_menus_and_taxonomies": { up: m036Up, down: m036Down },
	"037_credential_algorithm": { up: m037Up, down: m037Down },
	"038_registry_plugin_state": { up: m038Up, down: m038Down },
	"039_fix_fts5_triggers": { up: m039Up, down: m039Down },
	"040_byline_i18n": { up: m040Up, down: m040Down },
	"041_content_locale_list_index": { up: m041Up, down: m041Down },
	"042_byline_fields": { up: m042Up, down: m042Down },
	"043_content_references": { up: m043Up, down: m043Down },
	"044_comment_reactions": { up: m044Up, down: m044Down },
	"045_taxonomy_parent_group": { up: m045Up, down: m045Down },
	"046_media_usage_index": { up: m046Up, down: m046Down },
	"047_restore_taxonomy_parent_index": { up: m047Up, down: m047Down },
	"048_restore_content_taxonomies_term_index": { up: m048Up, down: m048Down },
	"049_taxonomies_name_locale_index": { up: m049Up, down: m049Down },
	"050_media_usage_index_status": { up: m050Up, down: m050Down },
	"051_content_taxonomies_denorm": { up: m051Up, down: m051Down },
	"052_media_usage_read_index": { up: m052Up, down: m052Down },
	"053_plugin_mcp_tools": { up: m053Up, down: m053Down },
	"054_media_upload_attempts": { up: m054Up, down: m054Down },
	"055_content_translation_group_locale_index": { up: m055Up, down: m055Down },
	"056_taxonomy_term_sort_order": { up: m056Up, down: m056Down },
	"057_collection_hidden": { up: m057Up, down: m057Down },
	"058_collection_sort_order": { up: m058Up, down: m058Down },
	"059_revision_prune_queue": { up: m059Up, down: m059Down },
	"060_collection_admin_config": { up: m060Up, down: m060Down },
	"061_media_usage_cleanup": { up: m061Up, down: m061Down },
	"062_media_usage_cleanup_fence": { up: m062Up, down: m062Down },
	"063_media_usage_incremental_work": { up: m063Up, down: m063Down },
	"064_fts_plain_text": { up: m064Up, down: m064Down },
	"065_media_usage_collection_deletion": { up: m065Up, down: m065Down },
	"066_media_usage_reconciliation": { up: m066Up, down: m066Down },
	"067_indexed_content_fields": { up: m067Up, down: m067Down },
	"068_content_taxonomy_entry_groups": { up: m068Up, down: m068Down },
	"069_collection_title_date_fields": { up: m069Up, down: m069Down },
	"070_collection_routable": { up: m070Up, down: m070Down },
	"071_restore_content_bylines_table": { up: m071Up, down: m071Down },
	"072_media_folders": { up: m072Up, down: m072Down },
	"073_media_focal_point": { up: m073Up, down: m073Down },
	"074_content_deleted_scheduled_index": { up: m074Up, down: m074Down },
	"075_entry_edit_locks": { up: m075Up, down: m075Down },
	"076_collection_nav_group": { up: m076Up, down: m076Down },
	"077_plugin_storage_revisions": { up: m077Up, down: m077Down },
	"078_menu_item_translation_groups": { up: m078Up, down: m078Down },
	"079_datetime_normalization": { up: m079Up, down: m079Down },
	"080_content_translation_locale_unique": { up: m080Up, down: m080Down },
	"081_redirect_write_guards": { up: m081Up, down: m081Down },
	"082_taxonomy_translation_locale_unique": { up: m082Up, down: m082Down },
	"083_block_types": { up: m083Up, down: m083Down },
	"084_site_transfer": { up: m084Up, down: m084Down },
	"085_taxonomy_def_groups": { up: m085Up, down: m085Down },
	"086_relations_structural": { up: m086Up, down: m086Down },
	"087_reference_field_relations": { up: m087Up, down: m087Down },
	"088_cron_oneshot_utc": { up: m088Up, down: m088Down },
	"089_auto_seed_completion": { up: m089Up, down: m089Down },
	"090_redirect_enable_loop_guard": { up: m090Up, down: m090Down },
	"091_redirect_artifacts": { up: m091Up, down: m091Down },
	"092_plugin_kv_options": { up: m092Up, down: m092Down },
	"093_menu_item_orphans": { up: m093Up, down: m093Down },
	"094_media_usage_file_url_reindex": { up: m094Up, down: m094Down },
	"095_plugin_storage_unique_scope": { up: m095Up, down: m095Down },
	"096_revision_kind_and_editors": { up: m096Up, down: m096Down },
	"097_room_storage": { up: m097Up, down: m097Down },
	"098_user_last_login": { up: m098Up, down: m098Down },
	"099_editorial_comments": { up: m099Up, down: m099Down },
	"100_options_prefix_index": { up: m100Up, down: m100Down },
	"101_verify_setup_owner_email": { up: m101Up, down: m101Down },
	"102_comments_content_order_index": { up: m102Up, down: m102Down },
} satisfies Record<MigrationName, Migration>);

/**
 * Migration provider that uses statically imported migrations.
 * This approach works well with bundlers and avoids filesystem access.
 */
class StaticMigrationProvider implements MigrationProvider {
	async getMigrations(): Promise<Record<string, Migration>> {
		return MIGRATIONS;
	}
}

export function getRegisteredMigrationKeys(): readonly string[] {
	return Object.keys(MIGRATIONS);
}

export function createMigrator(db: Kysely<Database>, options?: MigrationOptions): Migrator {
	return new Migrator({
		db,
		provider: new StaticMigrationProvider(),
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

/** Polling interval while waiting for a concurrent migrator. */
const MIGRATION_RACE_POLL_MS = 100;

/**
 * A migration lock older than this is not waited on. Its holder has most
 * likely stopped, and polling a lock that only a person can release would add
 * a 10-second stall and a hundred queries to every runtime init until then.
 */
const MIGRATION_LOCK_WAIT_MAX_AGE_MS = 60_000;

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
	if (!options?.migrationTableSchema) {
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

	const migrator = createMigrator(db, options);

	const { error, results } = await migrator.migrateToLatest();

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
