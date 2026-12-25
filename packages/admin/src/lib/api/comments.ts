/**
 * Comment moderation API client
 */

import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { apiPath, withQuery } from "../../api-path.js";
import {
	API_BASE_PATH,
	apiFetch,
	parseApiResponse,
	throwResponseError,
	type FindManyResult,
} from "./client.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CommentStatus = "pending" | "approved" | "spam" | "trash";

export interface AdminComment {
	id: string;
	collection: string;
	contentId: string;
	parentId: string | null;
	authorName: string;
	authorEmail: string;
	authorUserId: string | null;
	body: string;
	status: CommentStatus;
	ipHash: string | null;
	userAgent: string | null;
	moderationMetadata: Record<string, unknown> | null;
	createdAt: string;
	updatedAt: string;
}

export type CommentCounts = Record<CommentStatus, number>;

export type BulkAction = "approve" | "spam" | "trash" | "delete";

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/**
 * Fetch comments for the moderation inbox
 */
export async function fetchComments(options?: {
	status?: CommentStatus;
	collection?: string;
	search?: string;
	limit?: number;
	cursor?: string;
}): Promise<FindManyResult<AdminComment>> {
	const params = new URLSearchParams();
	if (options?.status) params.set("status", options.status);
	if (options?.collection) params.set("collection", options.collection);
	if (options?.search) params.set("search", options.search);
	if (options?.limit) params.set("limit", String(options.limit));
	if (options?.cursor) params.set("cursor", options.cursor);

	const response = await apiFetch(withQuery(apiPath`${API_BASE_PATH}/admin/comments`, params));
	return parseApiResponse<FindManyResult<AdminComment>>(
		response,
		i18n._(msg`Failed to fetch comments`),
	);
}

/**
 * Fetch comment status counts for inbox badges
 */
export async function fetchCommentCounts(): Promise<CommentCounts> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/admin/comments/counts`);
	return parseApiResponse<CommentCounts>(response, i18n._(msg`Failed to fetch comment counts`));
}

/**
 * Fetch a single comment by ID
 */
export async function fetchComment(id: string): Promise<AdminComment> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/admin/comments/${id}`);
	return parseApiResponse<AdminComment>(response, i18n._(msg`Failed to fetch comment`));
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/**
 * Update a comment's status
 */
export async function updateCommentStatus(
	id: string,
	status: CommentStatus,
): Promise<AdminComment> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/admin/comments/${id}/status`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ status }),
	});
	return parseApiResponse<AdminComment>(response, i18n._(msg`Failed to update comment status`));
}

/**
 * Hard delete a comment (ADMIN only)
 */
export async function deleteComment(id: string): Promise<void> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/admin/comments/${id}`, {
		method: "DELETE",
	});
	if (!response.ok) await throwResponseError(response, i18n._(msg`Failed to delete comment`));
}

/**
 * Bulk status change or delete
 */
export async function bulkCommentAction(
	ids: string[],
	action: BulkAction,
): Promise<{ affected: number }> {
	const response = await apiFetch(apiPath`${API_BASE_PATH}/admin/comments/bulk`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ ids, action }),
	});
	return parseApiResponse<{ affected: number }>(
		response,
		i18n._(msg`Failed to perform bulk action`),
	);
}
