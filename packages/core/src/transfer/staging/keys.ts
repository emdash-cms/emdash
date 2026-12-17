/**
 * Storage layout for staged packages.
 *
 * ```
 * transfers/imports/<operationId>-<secret>/<package path>
 * transfers/exports/<operationId>-<secret>/<package path>
 * transfers/<kind>/<operationId>-<secret>/_plan.json
 * ```
 *
 * `secret` is the operation's 128-bit `staging_secret`, so a staged object's
 * key cannot be guessed from an operation id. The public media route must
 * refuse every key under `transfers/` ({@link isTransferStorageKey}).
 */

import { isRefusedStorageKey, TRANSFER_STORAGE_PREFIX } from "../../storage/key-guard.js";
import { TransferError } from "../errors.js";
import { isPackagePath } from "../format/paths.js";
import type { TransferOperationKind } from "../ops/states.js";

/** Staged files that are not part of the package itself. */
export const STAGING_AUX_FILES = Object.freeze({
	plan: "_plan.json",
});

export type StagingAuxFile = keyof typeof STAGING_AUX_FILES;

const OPERATION_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const SECRET_PATTERN = /^[0-9a-f]{32}$/;

export function stagingPrefix(
	kind: TransferOperationKind,
	operationId: string,
	stagingSecret: string,
): string {
	if (!OPERATION_ID_PATTERN.test(operationId) || !SECRET_PATTERN.test(stagingSecret)) {
		throw new TransferError("TRANSFER_STORAGE_ERROR", "Invalid staging location");
	}
	return `${TRANSFER_STORAGE_PREFIX}${kind}s/${operationId}-${stagingSecret}/`;
}

/** Storage key of a package file under `prefix`. Rejects anything but a package path. */
export function stagingKey(prefix: string, path: string): string {
	if (!isPackagePath(path)) {
		throw new TransferError("TRANSFER_PATH_INVALID", "Invalid package path", { detail: { path } });
	}
	return `${prefix}${path}`;
}

export function stagingAuxKey(prefix: string, file: StagingAuxFile): string {
	return `${prefix}${STAGING_AUX_FILES[file]}`;
}

/**
 * Whether a storage key is (or may resolve to) transfer staging. Also true
 * for keys that are not plain relative storage keys.
 */
export function isTransferStorageKey(key: string): boolean {
	return isRefusedStorageKey(key, [TRANSFER_STORAGE_PREFIX]);
}
