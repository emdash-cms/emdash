import { sql, type ExpressionBuilder, type Kysely, type RawBuilder } from "kysely";
import { ulid } from "ulidx";

import { isPostgres } from "../../database/dialect-helpers.js";
import { withTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/types.js";
import { readSiteWriteFence } from "../../transfer/fence.js";
import {
	MEDIA_USAGE_ACTIVATION_RUNTIME_GENERATION,
	MediaUsageActivationVersionMismatchError,
} from "./activation.js";
import {
	dropMediaUsageCaptureTriggersOnTable,
	findTablesWithMediaUsageCaptureTriggers,
} from "./capture-triggers.js";

const ACTIVATION_KEY = "incremental_capture";

export const MEDIA_USAGE_DEACTIVATION_LIMITS = Object.freeze({
	leaseDurationSeconds: 60,
	tablesPerStep: 5,
	rowsPerDelete: 500,
	deletesPerStep: 20,
});

export type MediaUsageDeactivationBusyReason =
	| "activating"
	| "collection_cleanup"
	| "collection_cleanup_failed"
	| "transfer_import";

export type MediaUsageDeactivationStart =
	| { outcome: "deactivating" }
	| { outcome: "inactive" }
	| { outcome: "busy"; reason: MediaUsageDeactivationBusyReason };

export type MediaUsageDeactivationStep = "progress" | "finished" | "blocked" | "inactive";

/** Deletion phases that still change the collection's registry or content table. */
const STRUCTURAL_DELETION_PHASES = ["fence", "registry", "table"] as const;
/** Deletion phases that only remove usage records, which turning off removes anyway. */
const RECORD_DELETION_PHASES = ["work", "sources", "status", "finalize"] as const;

/**
 * Start turning media usage tracking off. Content keeps saving throughout: each table's capture
 * triggers are dropped before any collection stops capturing, then the usage records are removed
 * in bounded steps and the site returns to the state it had before tracking was turned on.
 */
export async function beginMediaUsageDeactivation(
	db: Kysely<Database>,
): Promise<MediaUsageDeactivationStart> {
	const activation = await findActivationState(db);
	if (activation.state === "expanded") return { outcome: "inactive" };
	if (activation.state === "deactivating") return { outcome: "deactivating" };
	if (activation.state === "activating") return { outcome: "busy", reason: "activating" };

	const fence = await readSiteWriteFence(db, { mediaUsage: false });
	if (fence.error?.code === "TRANSFER_IMPORT_IN_PROGRESS") {
		return { outcome: "busy", reason: "transfer_import" };
	}
	const now = timestampOffset(db, 0);
	const result = await db
		.updateTable("_emdash_media_usage_activation")
		.set({
			state: "deactivating",
			lease_token: null,
			lease_expires_at: null,
			last_error_code: null,
			updated_at: now,
		})
		.where("task_key", "=", ACTIVATION_KEY)
		.where("runtime_generation", "=", MEDIA_USAGE_ACTIVATION_RUNTIME_GENERATION)
		.where("state", "=", "active")
		// A deletion still changing a collection's table relies on the capture triggers it finds,
		// and one holding a lease is mid-batch; let them finish first.
		.where((eb) => eb.not(eb.exists(blockingCollectionDeletions(eb))))
		.executeTakeFirst();
	if (Number(result.numUpdatedRows ?? 0) === 1) return { outcome: "deactivating" };

	const current = await findActivationState(db);
	if (current.state === "deactivating") return { outcome: "deactivating" };
	if (current.state === "expanded") return { outcome: "inactive" };
	if (current.state === "activating") return { outcome: "busy", reason: "activating" };
	const blocking = await db
		.selectFrom("_emdash_media_usage_collection_deletions")
		.select("state")
		.where((eb) =>
			eb.or([eb("phase", "in", STRUCTURAL_DELETION_PHASES), eb("state", "=", "leased")]),
		)
		.limit(100)
		.execute();
	const stuck = blocking.length > 0 && blocking.every((deletion) => deletion.state === "failed");
	return { outcome: "busy", reason: stuck ? "collection_cleanup_failed" : "collection_cleanup" };
}

function blockingCollectionDeletions(
	eb: ExpressionBuilder<Database, "_emdash_media_usage_activation">,
) {
	return eb
		.selectFrom("_emdash_media_usage_collection_deletions")
		.select("collection_id")
		.where((deletion) =>
			deletion.or([
				deletion("phase", "in", STRUCTURAL_DELETION_PHASES),
				deletion("state", "=", "leased"),
			]),
		);
}

/** Advance turning tracking off by one bounded step. */
export async function continueMediaUsageDeactivation(
	db: Kysely<Database>,
): Promise<MediaUsageDeactivationStep> {
	const leaseToken = ulid();
	const claimed = await db
		.updateTable("_emdash_media_usage_activation")
		.set({
			lease_token: leaseToken,
			lease_expires_at: timestampOffset(db, MEDIA_USAGE_DEACTIVATION_LIMITS.leaseDurationSeconds),
			updated_at: timestampOffset(db, 0),
		})
		.where("task_key", "=", ACTIVATION_KEY)
		.where("runtime_generation", "=", MEDIA_USAGE_ACTIVATION_RUNTIME_GENERATION)
		.where("state", "=", "deactivating")
		.where((eb) => eb.or([eb("lease_token", "is", null), timestampIsDue(db, "lease_expires_at")]))
		.executeTakeFirst();
	if (Number(claimed.numUpdatedRows ?? 0) !== 1) {
		return (await findActivationState(db)).state === "deactivating" ? "blocked" : "inactive";
	}

	try {
		const tables = await findTablesWithMediaUsageCaptureTriggers(
			db,
			MEDIA_USAGE_DEACTIVATION_LIMITS.tablesPerStep,
		);
		if (tables.length > 0) {
			for (const table of tables) await dropTriggers(db, table);
			await releaseLease(db, leaseToken);
			return "progress";
		}

		// No capture trigger is left, so no write depends on a collection capturing any more.
		await db
			.updateTable("_emdash_media_usage_index_status")
			.set({
				capture_state: null,
				status: "never",
				started_at: null,
				completed_at: null,
				cursor: null,
				indexed_source_count: 0,
				failed_source_count: 0,
				last_error_code: null,
				reconciliation_required: 0,
				last_incremental_success_at: null,
				updated_at: timestampOffset(db, 0),
			})
			.where("adapter_id", "=", "content-media")
			.where("scope_type", "=", "collection")
			.where((eb) => eb.or([eb("capture_state", "is not", null), eb("status", "<>", "never")]))
			.execute();

		let deletes = 0;
		for (const purge of PURGES) {
			while (deletes < MEDIA_USAGE_DEACTIVATION_LIMITS.deletesPerStep) {
				const removed = await purge(db, MEDIA_USAGE_DEACTIVATION_LIMITS.rowsPerDelete);
				if (removed === 0) break;
				deletes++;
			}
			if (deletes >= MEDIA_USAGE_DEACTIVATION_LIMITS.deletesPerStep) {
				await releaseLease(db, leaseToken);
				return "progress";
			}
		}

		// A collection created while turning off began may have installed triggers since.
		if ((await findTablesWithMediaUsageCaptureTriggers(db, 1)).length > 0) {
			await releaseLease(db, leaseToken);
			return "progress";
		}

		const finished = await db
			.updateTable("_emdash_media_usage_activation")
			.set({
				state: "expanded",
				collection_cursor: null,
				drain_confirmed_at: null,
				lease_token: null,
				lease_expires_at: null,
				attempt_count: 0,
				last_attempted_at: null,
				last_error_code: null,
				activated_at: null,
				updated_at: timestampOffset(db, 0),
			})
			.where("task_key", "=", ACTIVATION_KEY)
			.where("state", "=", "deactivating")
			.where("lease_token", "=", leaseToken)
			.executeTakeFirst();
		if (Number(finished.numUpdatedRows ?? 0) !== 1) {
			throw new Error("Media usage deactivation lost its lease");
		}
		return "finished";
	} catch (error) {
		await releaseLease(db, leaseToken).catch(() => undefined);
		throw error;
	}
}

async function dropTriggers(db: Kysely<Database>, tableName: string): Promise<void> {
	await withTransaction(db, async (trx) => {
		// While DROP TRIGGER waits for the table's lock, later queries on the table wait behind it.
		if (isPostgres(trx)) await sql`SET LOCAL lock_timeout = '1s'`.execute(trx);
		await dropMediaUsageCaptureTriggersOnTable(trx, tableName);
	});
}

type Purge = (db: Kysely<Database>, limit: number) => Promise<number>;

/**
 * Tracking data in deletion order: queues first, then occurrences before their sources, then what
 * is left of deleted collections' cleanup. Site setting records are kept; they don't depend on
 * tracking being on.
 */
const PURGES: readonly Purge[] = [
	(db, limit) =>
		deleted(
			sql`
			DELETE FROM _emdash_media_usage_work
			WHERE (collection_id, content_id) IN (
				SELECT collection_id, content_id FROM _emdash_media_usage_work LIMIT ${limit}
			)
		`.execute(db),
		),
	(db, limit) =>
		deleted(
			sql`
			DELETE FROM _emdash_media_usage_reconciliations
			WHERE collection_id IN (
				SELECT collection_id FROM _emdash_media_usage_reconciliations LIMIT ${limit}
			)
		`.execute(db),
		),
	(db, limit) =>
		deleted(
			sql`
			DELETE FROM _emdash_media_usage_generation_writes
			WHERE lease_token IN (
				SELECT lease_token FROM _emdash_media_usage_generation_writes
				WHERE source_key >= 'content:' AND source_key < 'content;'
				LIMIT ${limit}
			)
		`.execute(db),
		),
	(db, limit) =>
		deleted(
			sql`
			DELETE FROM _emdash_media_usage
			WHERE id IN (
				SELECT occurrence.id
				FROM _emdash_media_usage AS occurrence
				INNER JOIN _emdash_media_usage_sources AS source
					ON source.source_key = occurrence.source_key
				WHERE source.source_type = 'content'
				LIMIT ${limit}
			)
		`.execute(db),
		),
	(db, limit) =>
		deleted(
			sql`
			DELETE FROM _emdash_media_usage_sources
			WHERE source_key IN (
				SELECT source_key FROM _emdash_media_usage_sources
				WHERE source_type = 'content'
				LIMIT ${limit}
			)
		`.execute(db),
		),
	(db) =>
		deleted(
			sql`
			DELETE FROM _emdash_media_usage_index_status
			WHERE adapter_id = 'content-media'
				AND scope_type = 'collection'
				AND EXISTS (
					SELECT 1 FROM _emdash_media_usage_collection_deletions AS deletion
					WHERE deletion.collection_id = _emdash_media_usage_index_status.collection_id
						AND deletion.collection_slug = _emdash_media_usage_index_status.scope_key
						AND deletion.phase IN (${sql.join(RECORD_DELETION_PHASES)})
				)
		`.execute(db),
		),
	(db, limit) =>
		deleted(
			sql`
			DELETE FROM _emdash_media_usage_collection_deletions
			WHERE collection_id IN (
				SELECT collection_id FROM _emdash_media_usage_collection_deletions
				WHERE phase IN (${sql.join(RECORD_DELETION_PHASES)})
				LIMIT ${limit}
			)
		`.execute(db),
		),
];

async function deleted(result: Promise<{ numAffectedRows?: bigint }>): Promise<number> {
	return Number((await result).numAffectedRows ?? 0);
}

async function releaseLease(db: Kysely<Database>, leaseToken: string): Promise<void> {
	await db
		.updateTable("_emdash_media_usage_activation")
		.set({ lease_token: null, lease_expires_at: null })
		.where("task_key", "=", ACTIVATION_KEY)
		.where("lease_token", "=", leaseToken)
		.execute();
}

async function findActivationState(db: Kysely<Database>): Promise<{ state: string }> {
	const row = await db
		.selectFrom("_emdash_media_usage_activation")
		.select(["state", "runtime_generation"])
		.where("task_key", "=", ACTIVATION_KEY)
		.executeTakeFirstOrThrow();
	if (row.runtime_generation !== MEDIA_USAGE_ACTIVATION_RUNTIME_GENERATION) {
		throw new MediaUsageActivationVersionMismatchError(
			"Media usage activation runtime generation mismatch",
		);
	}
	return { state: row.state };
}

function timestampOffset(db: Kysely<Database>, offsetSeconds: number): RawBuilder<string> {
	if (isPostgres(db)) {
		return sql<string>`to_char(
			(clock_timestamp() AT TIME ZONE 'UTC') + (${offsetSeconds} * INTERVAL '1 second'),
			'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
		)`;
	}
	return sql<string>`strftime(
		'%Y-%m-%dT%H:%M:%fZ',
		'now',
		${`${offsetSeconds >= 0 ? "+" : ""}${offsetSeconds} seconds`}
	)`;
}

function timestampIsDue(db: Kysely<Database>, column: "lease_expires_at"): RawBuilder<boolean> {
	return isPostgres(db)
		? sql<boolean>`${sql.ref(column)} <= to_char(
			statement_timestamp() AT TIME ZONE 'UTC',
			'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
		)`
		: sql<boolean>`${sql.ref(column)} <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
}
