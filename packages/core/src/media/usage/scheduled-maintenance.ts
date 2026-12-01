import { sql, type Kysely } from "kysely";

import type { Database } from "../../database/types.js";
import { readSiteWriteFence, recordSiteWrite } from "../../transfer/fence.js";
import { isMissingTableError } from "../../utils/db-errors.js";
import {
	hasMediaUsageMaintenanceStepBudget,
	runMediaUsageMaintenanceStep,
} from "./maintenance-engine.js";
import {
	clearMediaUsageStepFailure,
	MEDIA_USAGE_STEP_FAILURE_OPTION,
	recordMediaUsageStepFailure,
} from "./step-failure.js";

export const MEDIA_USAGE_SCHEDULED_LIMITS = Object.freeze({
	/** Wall-clock time one scheduled run may spend advancing media usage. */
	budgetMs: 10_000,
});

/**
 * Advance media usage from the site's scheduled run, so setup, indexing and cleanup continue
 * without the settings page open. Call it after the run's other work has finished: each step
 * budgets against the queries the run has already made, which share D1's per-invocation limit.
 * Never throws; a failure is stored for the settings page.
 */
export async function runScheduledMediaUsageMaintenance(db: Kysely<Database>): Promise<void> {
	try {
		if (!(await hasDueMediaUsageMaintenance(db))) return;
		const fence = await readSiteWriteFence(db, { mediaUsage: false });
		if (fence.error) return;
		const deadline = Date.now() + MEDIA_USAGE_SCHEDULED_LIMITS.budgetMs;
		let advanced = false;
		let settled = false;
		while (Date.now() < deadline && hasMediaUsageMaintenanceStepBudget()) {
			const step = await runMediaUsageMaintenanceStep(db);
			if (step.state !== "progress") {
				settled = step.state === "idle";
				break;
			}
			advanced = true;
		}
		// Only a step that ran shows an earlier failure is resolved; keep it on the settings page.
		if (advanced || settled) await clearMediaUsageStepFailure(db);
		if (advanced && fence.exportRunning) await recordSiteWrite(db);
	} catch (error) {
		if (isMissingTableError(error)) return;
		const errorId = await recordMediaUsageStepFailure(db, "MEDIA_USAGE_SCHEDULED_STEP_FAILED");
		console.error(`[media-usage] Scheduled maintenance failed (error ${errorId}):`, error);
	}
}

/**
 * Whether setup, indexing or cleanup has anything left to do, or a stored failure may be resolved,
 * in one query.
 */
async function hasDueMediaUsageMaintenance(db: Kysely<Database>): Promise<boolean> {
	const result = await sql<{ due: number | boolean }>`
		SELECT CASE WHEN
			EXISTS (
				SELECT 1 FROM _emdash_media_usage_activation
				WHERE task_key = 'incremental_capture'
					AND (
						state = 'deactivating'
						OR (
							state = 'activating'
							AND drain_confirmed_at IS NOT NULL
							AND last_error_code IS NULL
						)
					)
			)
			OR (
				EXISTS (
					SELECT 1 FROM _emdash_media_usage_activation
					WHERE task_key = 'incremental_capture' AND state = 'active'
				)
				AND (
					EXISTS (SELECT 1 FROM _emdash_media_usage_work WHERE state <> 'failed')
					OR EXISTS (
						SELECT 1 FROM _emdash_media_usage_index_status
						WHERE adapter_id = 'content-media'
							AND scope_type = 'collection'
							AND reconciliation_required = 1
					)
					OR EXISTS (
						SELECT 1 FROM _emdash_media_usage_collection_deletions
						WHERE state IN ('pending', 'retry', 'leased')
					)
					OR EXISTS (SELECT 1 FROM options WHERE name = ${MEDIA_USAGE_STEP_FAILURE_OPTION})
				)
			)
		THEN 1 ELSE 0 END AS due
	`.execute(db);
	return Number(result.rows[0]?.due ?? 0) === 1;
}
