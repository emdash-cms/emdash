/**
 * Entry edit lock API
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath, withQuery, type ApiPath } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse, ApiResponseError } from "./client.js";

export interface EntryLockHolder {
	userId: string;
	/** `null` when the holder's account has no display name set. */
	userName: string | null;
	acquiredAt: string;
	expiresAt: string;
}

export interface EntryLockStatus {
	/** Whether the collection takes edit locks at all. */
	enabled: boolean;
	holder: EntryLockHolder | null;
	heldByCaller: boolean;
	/** The entry's co-editing room is open, so the room is reported as the holder. */
	room: boolean;
}

function lockUrl(
	collection: string,
	id: string,
	query: { locale?: string; token?: string },
): ApiPath {
	const path = apiPath`${API_BASE_PATH}/content/${collection}/${id}/lock`;
	const params = new URLSearchParams();
	if (query.locale) params.set("locale", query.locale);
	if (query.token) params.set("token", query.token);
	return withQuery(path, params);
}

export async function acquireEntryLock(
	collection: string,
	id: string,
	options: { locale?: string; takeover?: boolean; token?: string } = {},
): Promise<EntryLockStatus> {
	const response = await apiFetch(lockUrl(collection, id, { locale: options.locale }), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			takeover: options.takeover ?? false,
			...(options.token ? { token: options.token } : {}),
		}),
	});
	return parseApiResponse<EntryLockStatus>(response, i18n._(msg`Failed to lock the entry`));
}

/**
 * `keepalive` lets the request outlive the page, for a release sent while the
 * tab is closing; its answer is never read.
 */
export async function releaseEntryLock(
	collection: string,
	id: string,
	options: { locale?: string; token?: string; keepalive?: boolean } = {},
): Promise<void> {
	const response = await apiFetch(
		lockUrl(collection, id, { locale: options.locale, token: options.token }),
		{ method: "DELETE", keepalive: options.keepalive === true },
	);
	if (options.keepalive) return;
	await parseApiResponse<{ released: boolean }>(
		response,
		i18n._(msg`Failed to release the entry lock`),
	);
}

/**
 * Reads the holder out of a refused write. Returns `null` for every other
 * failure, so callers can keep their existing error handling for those.
 */
export function entryLockRefusal(error: unknown): EntryLockHolder | null {
	if (!(error instanceof ApiResponseError) || error.code !== "ENTRY_LOCKED") return null;
	const details = error.details;
	if (!details || typeof details.userId !== "string") return null;
	return {
		userId: details.userId,
		userName: typeof details.userName === "string" ? details.userName : null,
		acquiredAt: typeof details.acquiredAt === "string" ? details.acquiredAt : "",
		expiresAt: typeof details.expiresAt === "string" ? details.expiresAt : "",
	};
}
