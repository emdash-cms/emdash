import type { Kysely } from "kysely";
import { ulid } from "ulidx";

import { OptionsRepository } from "../../database/repositories/options.js";
import type { Database } from "../../database/types.js";

export const MEDIA_USAGE_STEP_FAILURE_OPTION = "emdash:media_usage_step_failure";

export interface MediaUsageStepFailure {
	code: string;
	occurredAt: string;
	/** Logged with the error, so the server logs can be searched for it. */
	errorId: string;
}

/**
 * Store that a maintenance step failed, so anyone opening the settings page later sees it. The
 * returned ID is also logged with the error.
 */
export async function recordMediaUsageStepFailure(
	db: Kysely<Database>,
	code: string,
): Promise<string> {
	const errorId = ulid();
	try {
		await new OptionsRepository(db).set<MediaUsageStepFailure>(MEDIA_USAGE_STEP_FAILURE_OPTION, {
			code,
			occurredAt: new Date().toISOString(),
			errorId,
		});
	} catch (error) {
		console.error(`[media-usage] Failed to record step failure ${errorId}:`, error);
	}
	return errorId;
}

/** Clear the stored failure once a later step succeeds. A failure to clear it is only logged. */
export async function clearMediaUsageStepFailure(db: Kysely<Database>): Promise<void> {
	try {
		await new OptionsRepository(db).delete(MEDIA_USAGE_STEP_FAILURE_OPTION);
	} catch (error) {
		console.error("[media-usage] Failed to clear the stored step failure:", error);
	}
}

export async function readMediaUsageStepFailure(
	db: Kysely<Database>,
): Promise<MediaUsageStepFailure | null> {
	const stored = await new OptionsRepository(db).get(MEDIA_USAGE_STEP_FAILURE_OPTION);
	if (typeof stored !== "object" || stored === null) return null;
	const { code, occurredAt, errorId } = stored as Partial<
		Record<keyof MediaUsageStepFailure, unknown>
	>;
	if (typeof code !== "string" || typeof occurredAt !== "string" || typeof errorId !== "string") {
		return null;
	}
	return { code, occurredAt, errorId };
}
