/**
 * Unified site write fence: transfer imports, read-only mode and media-usage
 * activation.
 *
 * One query reads every source, so a fenced write path pays a single round
 * trip. A transfer import fences writes while it executes and, after a
 * failure or cancellation once writing started, until it is abandoned.
 * Read-only mode fences writes while its `options` row exists. The same query
 * reports whether an export is running, so a fenced write can bump the
 * export's write epoch without an extra query when none is.
 */

import { sql, type Kysely } from "kysely";

import { apiError } from "../api/error.js";
import { findMediaUsageActivationWriteFenceError } from "../api/media-usage-write-fence.js";
import { isReadOnlyGuardError } from "../database/read-only-guard.js";
import type { Database } from "../database/types.js";
import {
	parseReadOnlyState,
	READ_ONLY_OPTION,
	SITE_READ_ONLY_CODE,
	SITE_READ_ONLY_MESSAGE,
	type ReadOnlyState,
} from "../read-only.js";
import { isMissingTableError } from "../utils/db-errors.js";

export type SiteWriteFenceCode =
	| "MEDIA_USAGE_ACTIVATION_IN_PROGRESS"
	| "MEDIA_USAGE_ACTIVATION_CHECK_FAILED"
	| "TRANSFER_IMPORT_IN_PROGRESS"
	| "TRANSFER_FENCE_CHECK_FAILED"
	| "SITE_READ_ONLY";

export interface SiteWriteFenceError {
	code: SiteWriteFenceCode;
	message: string;
	status: 503;
	/** The fencing import, when the fence is a transfer import. */
	operationId?: string;
	/**
	 * The administrator's message and start time, when the fence is read-only
	 * mode. Kept out of `message`, which any caller may see.
	 */
	readOnly?: { message: string | null; enabledAt: string | null };
}

export class SiteWriteBlockedError extends Error {
	readonly code: SiteWriteFenceCode;
	readonly status: 503;
	readonly operationId: string | undefined;

	constructor(error: SiteWriteFenceError, options?: { cause?: unknown }) {
		super(error.message, options);
		this.name = error.code;
		this.code = error.code;
		this.status = error.status;
		this.operationId = error.operationId;
	}
}

const READ_ONLY: SiteWriteFenceError = {
	code: SITE_READ_ONLY_CODE,
	message: SITE_READ_ONLY_MESSAGE,
	status: 503,
};

export function readOnlyGuardBlockedError(error: unknown): SiteWriteBlockedError | null {
	if (error instanceof SiteWriteBlockedError || !isReadOnlyGuardError(error)) return null;
	return new SiteWriteBlockedError(READ_ONLY, { cause: error });
}

/** Which fences apply to a write. Each applies unless it is turned off. */
export interface SiteWriteFenceScope {
	mediaUsage?: boolean;
	transfer?: boolean;
	readOnly?: boolean;
}

export interface SiteWriteFenceStatus {
	error: SiteWriteFenceError | null;
	/** Whether an export was running when the fence was read. */
	exportRunning: boolean;
	/** Read-only mode when the fence was read, whatever the scope. */
	readOnly: ReadOnlyState | null;
}

const CHECK_FAILED: SiteWriteFenceError = {
	code: "TRANSFER_FENCE_CHECK_FAILED",
	message: "Unable to verify whether site writes are allowed",
	status: 503,
};

function readOnlyFenceError(state: ReadOnlyState): SiteWriteFenceError {
	return { ...READ_ONLY, readOnly: { message: state.message, enabledAt: state.enabledAt } };
}

/** Read every fence source and the running-export flag with one query. */
export async function readSiteWriteFence(
	db: Kysely<Database>,
	scope: SiteWriteFenceScope = {},
): Promise<SiteWriteFenceStatus> {
	const mediaUsage = scope.mediaUsage !== false;
	const transfer = scope.transfer !== false;
	const readOnlyApplies = scope.readOnly !== false;
	let row:
		| {
				media_state: string | null;
				import_id: string | null;
				export_id: string | null;
				read_only: string | null;
		  }
		| undefined;
	try {
		const result = await sql<{
			media_state: string | null;
			import_id: string | null;
			export_id: string | null;
			read_only: string | null;
		}>`
			SELECT
				(
					SELECT state FROM _emdash_media_usage_activation
					WHERE task_key = 'incremental_capture'
				) AS media_state,
				(
					SELECT id FROM _emdash_transfer_operations
					WHERE kind = 'import'
						AND (
							state IN ('running', 'verifying')
							OR (state IN ('failed', 'cancelled') AND mutation_started_at IS NOT NULL)
						)
					LIMIT 1
				) AS import_id,
				(
					SELECT id FROM _emdash_transfer_operations
					WHERE kind = 'export' AND state = 'running'
					LIMIT 1
				) AS export_id,
				(SELECT value FROM options WHERE name = ${READ_ONLY_OPTION}) AS read_only
		`.execute(db);
		row = result.rows[0];
	} catch (error) {
		if (isMissingTableError(error)) {
			return readFenceWithoutTransferTables(db, mediaUsage, readOnlyApplies);
		}
		console.error("[transfer] Failed to check the site write fence:", error);
		return { error: CHECK_FAILED, exportRunning: false, readOnly: null };
	}

	const exportRunning = Boolean(row?.export_id);
	const readOnly = parseReadOnlyState(row?.read_only);
	if (transfer && row?.import_id) {
		return {
			error: {
				code: "TRANSFER_IMPORT_IN_PROGRESS",
				message: "A site import is in progress or incomplete; writes are disabled",
				status: 503,
				operationId: row.import_id,
			},
			exportRunning,
			readOnly,
		};
	}
	if (readOnlyApplies && readOnly) {
		return { error: readOnlyFenceError(readOnly), exportRunning, readOnly };
	}
	if (mediaUsage && row?.media_state === "activating") {
		return {
			error: {
				code: "MEDIA_USAGE_ACTIVATION_IN_PROGRESS",
				message: "Media usage activation is in progress",
				status: 503,
			},
			exportRunning,
			readOnly,
		};
	}
	return { error: null, exportRunning, readOnly };
}

/**
 * The fence on a database whose migrations have not yet created the transfer
 * or media-usage tables. Neither an import nor an export can run there.
 */
async function readFenceWithoutTransferTables(
	db: Kysely<Database>,
	mediaUsage: boolean,
	readOnlyApplies: boolean,
): Promise<SiteWriteFenceStatus> {
	let readOnly: ReadOnlyState | null;
	try {
		const row = await db
			.selectFrom("options")
			.select("value")
			.where("name", "=", READ_ONLY_OPTION)
			.executeTakeFirst();
		readOnly = parseReadOnlyState(row?.value);
	} catch (error) {
		if (!isMissingTableError(error)) {
			console.error("[transfer] Failed to check the site write fence:", error);
			return { error: CHECK_FAILED, exportRunning: false, readOnly: null };
		}
		readOnly = null;
	}
	if (readOnlyApplies && readOnly) {
		return { error: readOnlyFenceError(readOnly), exportRunning: false, readOnly };
	}
	return {
		error: mediaUsage ? await findMediaUsageActivationWriteFenceError(db) : null,
		exportRunning: false,
		readOnly,
	};
}

export async function findSiteWriteFenceError(
	db: Kysely<Database>,
): Promise<SiteWriteFenceError | null> {
	return (await readSiteWriteFence(db)).error;
}

/**
 * Tell running exports that a fenced write happened, so their consistency
 * fence restarts them. Failures are logged, not thrown: the write itself is
 * allowed either way.
 */
export async function recordSiteWrite(db: Kysely<Database>): Promise<void> {
	try {
		await bumpRunningExportWriteEpochs(db);
	} catch (error) {
		console.error("[transfer] Failed to record a write for running exports:", error);
	}
}

/** Increments the write epoch of every running export; returns how many there were. */
export async function bumpRunningExportWriteEpochs(db: Kysely<Database>): Promise<number> {
	const result = await db
		.updateTable("_emdash_transfer_operations")
		.set({ write_epoch: sql<number>`write_epoch + 1` })
		.where("kind", "=", "export")
		.where("state", "=", "running")
		.executeTakeFirst();
	return Number(result.numUpdatedRows ?? 0n);
}

/** Records a completed write for running exports; a no-op when none was running. */
export type RecordSiteWrite = () => Promise<void>;

const NOTHING_TO_RECORD: RecordSiteWrite = async () => {};

/**
 * Throw {@link SiteWriteBlockedError} when a fence blocks writes. Call it
 * immediately before the write, and call the returned function once the
 * write has succeeded: recording it afterwards means an export whose fence
 * was captured while the write ran still sees it.
 */
export async function assertSiteWriteAllowed(db: Kysely<Database>): Promise<RecordSiteWrite> {
	const status = await readSiteWriteFence(db);
	if (status.error) throw new SiteWriteBlockedError(status.error);
	return status.exportRunning ? () => recordSiteWrite(db) : NOTHING_TO_RECORD;
}

/** A fence error as an API response; only signed-in callers get the administrator's message. */
export function siteWriteFenceResponse(error: SiteWriteFenceError, signedIn: boolean): Response {
	const details = signedIn && error.readOnly ? { ...error.readOnly } : undefined;
	return apiError(error.code, error.message, error.status, details);
}

/**
 * The fence as an API error response, or null when writes are allowed.
 * Call it after authorization, because a read-only refusal carries the
 * administrator's message. Records nothing: for the plugin lifecycle routes
 * that call it, the fence middleware records a successful response's write.
 */
export async function checkSiteWriteFence(
	db: Kysely<Database>,
	scope: SiteWriteFenceScope = {},
): Promise<Response | null> {
	const status = await readSiteWriteFence(db, scope);
	if (status.error) return siteWriteFenceResponse(status.error, true);
	return null;
}

/**
 * Whether read-only mode is on, from its `options` row. The migration runner's
 * bypass row doesn't count: it lets only the guard triggers through.
 */
export async function isSiteReadOnly(db: Kysely<Database>): Promise<boolean> {
	try {
		const row = await db
			.selectFrom("options")
			.select("name")
			.where("name", "=", READ_ONLY_OPTION)
			.executeTakeFirst();
		return row !== undefined;
	} catch (error) {
		if (isMissingTableError(error)) return false;
		throw error;
	}
}

export function siteReadOnlyRefusal(): SiteWriteBlockedError {
	return new SiteWriteBlockedError({
		code: SITE_READ_ONLY_CODE,
		message: SITE_READ_ONLY_MESSAGE,
		status: 503,
	});
}
