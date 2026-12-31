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
	/** Error class and driver code (such as `SqliteError SQLITE_BUSY` or `D1_ERROR`), never the message. */
	cause: string | null;
}

const CAUSE_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;
const MESSAGE_CODE_PREFIX = /^([A-Z][A-Z0-9_]{2,40}):/;

/**
 * Identify what kind of error a step hit without storing its message, which can contain content
 * or SQL. Looks one level into `error.cause` when the error itself names nothing.
 */
export function mediaUsageErrorCause(error: unknown, depth = 0): string | null {
	if (!(error instanceof Error)) return null;
	const parts: string[] = [];
	const add = (value: unknown) => {
		const token = typeof value === "number" ? String(value) : value;
		if (typeof token === "string" && CAUSE_TOKEN.test(token) && !parts.includes(token)) {
			parts.push(token);
		}
	};
	if (error.name.toLowerCase() !== "error") add(error.name);
	if ("code" in error) add(error.code);
	add(MESSAGE_CODE_PREFIX.exec(error.message)?.[1]);
	if (parts.length > 0) return parts.join(" ");
	return depth === 0 ? mediaUsageErrorCause(error.cause, 1) : null;
}

/**
 * Store that a maintenance step failed, so anyone opening the settings page later sees it. The
 * returned ID is also logged with the error.
 */
export async function recordMediaUsageStepFailure(
	db: Kysely<Database>,
	code: string,
	error: unknown,
): Promise<string> {
	const errorId = ulid();
	try {
		await new OptionsRepository(db).set<MediaUsageStepFailure>(MEDIA_USAGE_STEP_FAILURE_OPTION, {
			code,
			occurredAt: new Date().toISOString(),
			errorId,
			cause: mediaUsageErrorCause(error),
		});
	} catch (recordError) {
		console.error(`[media-usage] Failed to record step failure ${errorId}:`, recordError);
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
	const { code, occurredAt, errorId, cause } = stored as Partial<
		Record<keyof MediaUsageStepFailure, unknown>
	>;
	if (typeof code !== "string" || typeof occurredAt !== "string" || typeof errorId !== "string") {
		return null;
	}
	return { code, occurredAt, errorId, cause: typeof cause === "string" ? cause : null };
}
