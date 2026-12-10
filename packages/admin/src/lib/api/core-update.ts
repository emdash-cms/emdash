/**
 * Core update status API
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse } from "./client.js";

export interface CoreUpdateStatus {
	/** The running EmDash version ("dev" in uncompiled dev runs). */
	current: string;
	/**
	 * Newest stable release that has been public for the minimum release
	 * age, or null when no check has completed yet.
	 */
	latest: string | null;
	updateAvailable: boolean;
	/** ISO timestamp of the last registry check, if any. */
	checkedAt: string | null;
}

/**
 * Fetch the cached core update status. The server defers the actual
 * registry check, so this is always a fast local read.
 */
export async function fetchCoreUpdateStatus(): Promise<CoreUpdateStatus> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/admin/core-update`);
	return parseApiResponse<CoreUpdateStatus>(response, i18n._(msg`Failed to fetch update status`));
}
