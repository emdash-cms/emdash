export type FleetUsageErrorCode =
	| "SELECTION_REQUIRED"
	| "SELECTION_CONFLICT"
	| "SITE_UNKNOWN"
	| "GROUP_UNKNOWN"
	| "ENV_FILE_NOT_FOUND"
	| "ENV_FILE_UNREADABLE"
	| "ENV_FILE_TRACKED"
	| "ENV_FILE_UNCHECKED"
	| "PROVIDER_REQUIRED"
	| "CREDENTIAL_MISSING"
	| "CREDENTIAL_UNSENDABLE";

/**
 * A command stopped before it changed anything: a wrong selection, an env
 * file it won't read, or a missing provider or credential.
 */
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
