import type {
	MediaUsageActivationStatus,
	MediaUsageProgress,
	MediaUsageFailedWork,
	MediaUsageStatus,
} from "../../../lib/api/media-usage-activation.js";

/** Failed entries listed per collection. `truncated` in the report says whether there are more. */
export const DEBUG_REPORT_FAILED_ENTRY_LIMIT = 25;

export interface MediaUsageDebugReportInput {
	generatedAt: string;
	emdash: { version: string | null; commit: string | null; astroVersion: string | null };
	activation: MediaUsageActivationStatus | null;
	progress: MediaUsageProgress | null;
	status: MediaUsageStatus | null;
	/** Why the status couldn't be read, when it couldn't. */
	statusError: string | null;
	/** The last request from this page that failed, with the error ID the server logged. */
	lastRequestError: { code: string; errorId: string | null; occurredAt: string } | null;
	failedEntries: Readonly<Record<string, MediaUsageFailedWork | { error: string }>>;
	userAgent: string | null;
}

/**
 * Everything the settings page knows about media usage tracking, as JSON someone can paste into a
 * bug report. It holds identifiers, states, counts and error codes, never content or media.
 */
export function buildMediaUsageDebugReport(input: MediaUsageDebugReportInput): string {
	return JSON.stringify(
		{
			report: "emdash-media-usage",
			generatedAt: input.generatedAt,
			emdash: input.emdash,
			activation: input.activation,
			progress: input.progress,
			lastFailure: input.status?.lastFailure ?? null,
			lastRequestError: input.lastRequestError,
			statusError: input.statusError,
			collections: input.status?.collections ?? [],
			deletedCollections: input.status?.deletedCollections ?? [],
			failedEntries: input.failedEntries,
			userAgent: input.userAgent,
		},
		null,
		2,
	);
}
