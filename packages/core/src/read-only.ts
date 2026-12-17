/**
 * Read-only mode state.
 *
 * The mode is one `options` row: present means on, absent means off. Guard
 * triggers (`database/read-only-guard.ts`) refuse writes to guarded tables
 * while the row exists, and the site write fence reads the same row.
 */

export const READ_ONLY_OPTION = "emdash:read_only";

/**
 * SQLite, libSQL and D1 only: written by the migration runner while it applies
 * pending migrations. The guard triggers skip while its `$.until` is in the future.
 */
export const READ_ONLY_BYPASS_OPTION = "emdash:read_only_bypass";

/** SQLite `strftime()` format of the bypass expiry; the guard triggers compare it as text. */
export const READ_ONLY_BYPASS_TIME_FORMAT = "%Y-%m-%dT%H:%M:%fZ";

export const SITE_READ_ONLY_CODE = "SITE_READ_ONLY";

/** The only message a refused write reports; the administrator's message travels separately. */
export const SITE_READ_ONLY_MESSAGE = "This site is read-only";

/** A handler's result for a write that a read-only guard trigger refused. */
export const SITE_READ_ONLY_FAILURE = {
	success: false,
	error: { code: SITE_READ_ONLY_CODE, message: SITE_READ_ONLY_MESSAGE },
} as const;

/** Present = on. Fields are null when the stored value is malformed; a malformed row still counts as on. */
export interface ReadOnlyState {
	message: string | null;
	enabledAt: string | null;
	enabledBy: string | null;
	/** PostgreSQL only: first xid not yet assigned when the row became visible. */
	settleXid: string | null;
}

const XID_PATTERN = /^\d+$/;

/**
 * Decode the `emdash:read_only` value: the JSON text of `options.value`, or a
 * value already decoded from it. null only when the row is absent. Never throws.
 */
export function parseReadOnlyState(value: unknown): ReadOnlyState | null {
	if (value === null || value === undefined) return null;
	let decoded: unknown = value;
	if (typeof value === "string") {
		try {
			decoded = JSON.parse(value);
		} catch {
			decoded = null;
		}
	}
	const fields: Record<string, unknown> =
		typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)
			? { ...decoded }
			: {};
	return {
		message: stringOrNull(fields.message),
		enabledAt: stringOrNull(fields.enabledAt),
		enabledBy: stringOrNull(fields.enabledBy),
		settleXid: xidOrNull(fields.settleXid),
	};
}

function stringOrNull(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function xidOrNull(value: unknown): string | null {
	if (typeof value === "string" && XID_PATTERN.test(value)) return value;
	if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
	return null;
}
