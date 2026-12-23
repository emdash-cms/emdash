import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse } from "./client.js";

interface Info {
	enabled: boolean;
	reason: "disabled" | "missing" | "staging" | "invalid" | "paused" | null;
	status?: number;
	submittedAt?: number;
	retryAt?: number;
}

export async function fetchIndexNow() {
	return parseApiResponse<Info>(
		await apiFetch(apiPath`${API_BASE_PATH}/indexnow`),
		i18n._(msg`Failed to read IndexNow status`),
	);
}

export async function updateIndexNow(
	input:
		| { action: "enable" | "rotate" | "disable" }
		| { action: "submit"; collection: string; id: string },
) {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/indexnow`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});
	return parseApiResponse<unknown>(response, i18n._(msg`Failed to update IndexNow`));
}
