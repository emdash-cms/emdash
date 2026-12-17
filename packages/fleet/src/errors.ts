export type FleetUsageErrorCode =
	| "SELECTION_REQUIRED"
	| "SELECTION_CONFLICT"
	| "SITE_UNKNOWN"
	| "GROUP_UNKNOWN"
	| "ENV_FILE_NOT_FOUND"
	| "ENV_FILE_UNREADABLE"
	| "ENV_FILE_TRACKED"
	| "ENV_FILE_UNCHECKED";

/** A command stopped before it did anything: a wrong selection or an env file it won't read. */
export class FleetUsageError extends Error {
	override readonly name = "FleetUsageError";

	constructor(
		readonly code: FleetUsageErrorCode,
		message: string,
		options?: { cause?: unknown },
	) {
		super(message, options);
	}
}
