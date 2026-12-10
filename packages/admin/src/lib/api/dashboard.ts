/**
 * Dashboard stats API
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath, withQuery } from "../../api-path.js";
import { API_BASE_PATH, apiFetch, parseApiResponse, throwResponseError } from "./client.js";

export interface CollectionStats {
	slug: string;
	label: string;
	total: number;
	published: number;
	draft: number;
	scheduled: number;
	overdueScheduled?: number;
}

export interface RecentItem {
	id: string;
	collection: string;
	collectionLabel: string;
	title: string;
	slug: string | null;
	status: string;
	updatedAt: string;
	authorId: string | null;
}

export interface DashboardStats {
	collections: CollectionStats[];
	/** Absent when the user lacks `media:read`. */
	mediaCount?: number;
	/** Absent when the user lacks `users:read`. */
	userCount?: number;
	recentItems: RecentItem[];
	schedulerHealth?: {
		status: "healthy" | "stale" | "unknown";
		lastCompletedAt: string | null;
	};
	policyRejectedScheduled?: number;
	policyRejections?: Array<{
		collection: string;
		id: string;
		/** Absent when the publish itself was refused rather than a plugin. */
		pluginId?: string;
		/** The refused publish's error code, when there was one. */
		code?: string;
		reason: string;
		rejectedAt: string;
		_rev: string;
	}>;
}

/**
 * Fetch dashboard statistics
 */
export async function fetchDashboardStats(): Promise<DashboardStats> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/dashboard`);
	return parseApiResponse<DashboardStats>(response, i18n._(msg`Failed to fetch dashboard stats`));
}

export async function dismissScheduledPolicyRejection(
	collection: string,
	id: string,
	revision: string,
): Promise<void> {
	const response = await apiFetch(
		withQuery(apiPath`${API_BASE_PATH}/admin/scheduled-policy-rejections/${collection}/${id}`, {
			rev: revision,
		}),
		{ method: "DELETE" },
	);
	if (!response.ok) {
		await throwResponseError(
			response,
			i18n._(msg`Failed to dismiss scheduled publication rejection`),
		);
	}
}
