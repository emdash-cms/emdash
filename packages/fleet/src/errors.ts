export type FleetUsageErrorCode =
	| "SELECTION_REQUIRED"
	| "SELECTION_CONFLICT"
	| "SITE_UNKNOWN"
	| "GROUP_UNKNOWN"
	| "ENV_FILE_NOT_FOUND"
	| "ENV_FILE_UNREADABLE"
	| "ENV_FILE_TRACKED"
	| "ENV_FILE_UNCHECKED"
	| "OPTION_INVALID"
	| "PROVIDER_REQUIRED"
	| "CREDENTIAL_MISSING"
	| "CREDENTIAL_UNSENDABLE"
	| "LAYOUT_UNSUPPORTED"
	| "BUILD_MISSING"
	| "PROVIDER_VERSION_MISMATCH"
	| "EMDASH_VERSION_MISMATCH"
	| "ADMIN_REQUIRED"
	| "ENCRYPTION_KEY_INVALID"
	| "ENCRYPTION_KEY_MISSING"
	| "LIMIT_REACHED"
	| "SITE_NOT_OWNED"
	| "SITE_REMOVED"
	| "ABANDON_REFUSED"
	| "REPOSITORY_HOST_MISSING"
	| "COMMIT_AUTHOR_MISSING"
	| "GIT_MISSING"
	| "REPOSITORY_SHARED"
	| "REPOSITORY_REQUIRED"
	| "REPOSITORY_NOT_FOUND"
	| "REPOSITORY_NOT_OWNED"
	| "REPOSITORY_EXISTS"
	| "REPOSITORY_NOT_PRIVATE"
	| "REPOSITORY_MISMATCH"
	| "TEMPLATE_REQUIRED"
	| "TEMPORARY_DIRECTORY_SHARED"
	| "WAVE_SIZE_INVALID"
	| "ORDER_FILE_UNREADABLE"
	| "ORDER_FILE_INVALID"
	| "EXPORT_TOKEN_MISSING"
	| "EXPORT_TOKEN_REFUSED"
	| "EXPORT_EXISTS"
	| "REMOVE_REFUSED"
	| "RESTORE_REFUSED";

/**
 * A command stopped before it changed anything: a wrong selection or option,
 * an env file it won't read, a missing provider, credential or build, a limit
 * reached, a site or repository that isn't this fleet's to change, or a
 * request to a site that can't be sent.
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
