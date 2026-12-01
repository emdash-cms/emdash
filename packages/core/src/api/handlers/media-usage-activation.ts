import type { Kysely } from "kysely";

import type { Database } from "../../database/types.js";
import {
	activateMediaUsageCapture,
	beginMediaUsageActivation,
	getMediaUsageActivationStatus,
	MediaUsageActivationVersionMismatchError,
} from "../../media/usage/activation.js";
import { beginMediaUsageDeactivation } from "../../media/usage/deactivation.js";
import {
	clearMediaUsageStepFailure,
	recordMediaUsageStepFailure,
} from "../../media/usage/step-failure.js";
import { ErrorCode } from "../errors.js";
import type {
	MediaUsageActivationAdvanceRequest,
	MediaUsageActivationAdvanceResponse,
	MediaUsageActivationStatus,
} from "../schemas/media-usage.js";
import type { ApiResult } from "../types.js";

export async function handleMediaUsageActivationStatus(
	db: Kysely<Database>,
): Promise<ApiResult<MediaUsageActivationStatus>> {
	try {
		return { success: true, data: await getMediaUsageActivationStatus(db) };
	} catch (error) {
		if (error instanceof MediaUsageActivationVersionMismatchError) {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_ACTIVATION_VERSION_MISMATCH,
					message: "Media usage activation version is incompatible with this runtime",
				},
			};
		}
		console.error("[media-usage:activation] status read failed:", error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_ACTIVATION_READ_ERROR,
				message: "Failed to read media usage activation status",
			},
		};
	}
}

export async function handleMediaUsageActivationAdvance(
	db: Kysely<Database>,
	input: MediaUsageActivationAdvanceRequest,
): Promise<ApiResult<MediaUsageActivationAdvanceResponse>> {
	try {
		const before = await getMediaUsageActivationStatus(db);
		if (before.state === "deactivating") {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_ACTIVATION_CONFLICT,
					message: "Media usage tracking is being turned off",
				},
			};
		}
		const result =
			input.writersDrained === true
				? await activateMediaUsageCapture(db, { writersDrained: true })
				: await beginMediaUsageActivation(db);
		if (result.outcome === "lease_active") {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_ACTIVATION_BUSY,
					message: "Media usage activation is already in progress",
					details: { leaseExpiresAt: result.leaseExpiresAt },
				},
			};
		}
		if (result.outcome === "conflict") {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_ACTIVATION_CONFLICT,
					message: "Media usage activation ownership changed",
				},
			};
		}

		const activation = await getMediaUsageActivationStatus(db);
		if (activation.state === "expanded" || activation.state === "deactivating") {
			throw new Error("Media usage activation did not advance");
		}
		// A new start resolves any earlier failure.
		await clearMediaUsageStepFailure(db);
		return {
			success: true,
			data: {
				outcome: activation.state,
				processedCollections: result.processedCollections,
				activation,
			},
		};
	} catch (error) {
		if (error instanceof MediaUsageActivationVersionMismatchError) {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_ACTIVATION_VERSION_MISMATCH,
					message: "Media usage activation version is incompatible with this runtime",
				},
			};
		}
		const errorId = await recordMediaUsageStepFailure(
			db,
			ErrorCode.MEDIA_USAGE_ACTIVATION_ADVANCE_ERROR,
		);
		console.error(`[media-usage:activation] advance failed (error ${errorId}):`, error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_ACTIVATION_ADVANCE_ERROR,
				message: "Failed to advance media usage activation",
				details: { errorId },
			},
		};
	}
}

const DEACTIVATION_BUSY_MESSAGES = {
	activating: "Media usage tracking is still being set up",
	collection_cleanup: "A deleted collection is still being cleaned up",
	collection_cleanup_failed: "Cleanup after deleting a collection failed; retry it first",
	transfer_import: "A site import is in progress",
} as const;

/** Start turning media usage tracking off; the maintenance step finishes it. */
export async function handleMediaUsageDeactivation(
	db: Kysely<Database>,
): Promise<ApiResult<MediaUsageActivationStatus>> {
	try {
		const result = await beginMediaUsageDeactivation(db);
		if (result.outcome === "busy") {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_DEACTIVATION_BUSY,
					message: DEACTIVATION_BUSY_MESSAGES[result.reason],
					details: { reason: result.reason },
				},
			};
		}
		await clearMediaUsageStepFailure(db);
		return { success: true, data: await getMediaUsageActivationStatus(db) };
	} catch (error) {
		if (error instanceof MediaUsageActivationVersionMismatchError) {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_ACTIVATION_VERSION_MISMATCH,
					message: "Media Usage activation version does not match this runtime",
				},
			};
		}
		console.error("[media-usage] Turning tracking off failed:", error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_DEACTIVATION_ERROR,
				message: "Failed to turn media usage tracking off",
			},
		};
	}
}
