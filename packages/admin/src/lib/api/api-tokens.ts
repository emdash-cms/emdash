/**
 * API token management client functions
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse, throwResponseError } from "./client.js";

// =============================================================================
// Types
// =============================================================================

/** API token info returned from the server */
export interface ApiTokenInfo {
	id: string;
	name: string;
	prefix: string;
	scopes: string[];
	userId: string;
	expiresAt: string | null;
	lastUsedAt: string | null;
	createdAt: string;
}

/** Result from creating a new token */
export interface ApiTokenCreateResult {
	/** Raw token — shown once, never stored */
	token: string;
	/** Token metadata */
	info: ApiTokenInfo;
}

/** Input for creating a new token */
export interface CreateApiTokenInput {
	name: string;
	scopes: string[];
	expiresAt?: string;
}

/**
 * Scope strings for personal API tokens (wire + UI iteration order).
 * Human-readable copy lives in `ApiTokenSettings` (`SCOPE_UI` + Lingui).
 */
export const API_TOKEN_SCOPES = {
	ContentRead: "content:read",
	ContentWrite: "content:write",
	MediaRead: "media:read",
	MediaWrite: "media:write",
	SchemaRead: "schema:read",
	SchemaWrite: "schema:write",
	TaxonomiesManage: "taxonomies:manage",
	MenusManage: "menus:manage",
	SettingsRead: "settings:read",
	SettingsManage: "settings:manage",
	McpTools: "mcp:tools",
	TransferExport: "transfer:export",
	TransferAnalyze: "transfer:analyze",
	TransferExecute: "transfer:execute",
	Admin: "admin",
} as const;

export type ApiTokenScopeValue = (typeof API_TOKEN_SCOPES)[keyof typeof API_TOKEN_SCOPES];

// =============================================================================
// API Functions
// =============================================================================

/**
 * Fetch all API tokens for the current user
 */
export async function fetchApiTokens(): Promise<ApiTokenInfo[]> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/admin/api-tokens`);
	const result = await parseApiResponse<{ items: ApiTokenInfo[] }>(
		response,
		i18n._(msg`Failed to fetch API tokens`),
	);
	return result.items;
}

/**
 * Create a new API token
 */
export async function createApiToken(input: CreateApiTokenInput): Promise<ApiTokenCreateResult> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/admin/api-tokens`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});

	return parseApiResponse<ApiTokenCreateResult>(response, i18n._(msg`Failed to create API token`));
}

/**
 * Revoke (delete) an API token
 */
export async function revokeApiToken(id: string): Promise<void> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/admin/api-tokens/${id}`, {
		method: "DELETE",
	});

	if (!response.ok) await throwResponseError(response, i18n._(msg`Failed to revoke API token`));
}
