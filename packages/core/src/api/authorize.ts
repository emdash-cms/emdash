/**
 * Authorization helpers for API routes
 *
 * Thin wrappers around @emdash-cms/auth RBAC that return HTTP responses.
 * Auth middleware handles authentication; these handle authorization.
 */

import type { Actor, Permission, PermissionResource } from "@emdash-cms/auth";
import { hasPermission, canActOnOwn, hasScope, Permissions } from "@emdash-cms/auth";

import { isRecord } from "../plugin-utils.js";
import { apiError } from "./error.js";

type UserLike = Actor;

/**
 * A content item as a caller without `content:read_drafts` may see it: the
 * published values, without the fields that change when a draft is saved or
 * discarded. Single-entry responses must also drop `_rev`, which encodes
 * `version`.
 */
export function toPublishedView<
	T extends { data?: unknown; liveData?: unknown; draftRevisionId?: unknown; version?: unknown },
>(item: T) {
	const { liveData, draftRevisionId: _draftRevisionId, version: _version, ...published } = item;
	return { ...published, data: liveData ?? item.data };
}

/** {@link toPublishedView} for every item of a content list response. */
export function toPublishedListView(data: unknown): unknown {
	if (!isRecord(data) || !Array.isArray(data.items)) return data;
	return {
		...data,
		items: data.items.map((item: unknown) => (isRecord(item) ? toPublishedView(item) : item)),
	};
}

export function canReadMediaUsageCount(
	user: UserLike | null | undefined,
	tokenScopes: string[] | undefined,
): boolean {
	return (
		hasPermission(user, "content:read_drafts") && (!tokenScopes || hasScope(tokenScopes, "admin"))
	);
}

/**
 * Whether a response may carry account email addresses. They are account
 * data, so the caller needs `users:read`, and a token needs the `admin` scope
 * that `/admin/users` requires.
 */
export function canReadUserEmails(
	user: UserLike | null | undefined,
	tokenScopes: string[] | undefined,
): boolean {
	return hasPermission(user, "users:read") && (!tokenScopes || hasScope(tokenScopes, "admin"));
}

/**
 * Check if user has a permission. Returns a 401/403 Response if not, or null if authorized.
 *
 * Usage:
 * ```ts
 * const denied = requirePerm(user, "schema:manage");
 * if (denied) return denied;
 * ```
 */
export function requirePerm(
	user: UserLike | null | undefined,
	permission: Permission,
	resource?: PermissionResource,
): Response | null {
	if (!user) {
		return apiError("UNAUTHORIZED", "Authentication required", 401);
	}
	if (!hasPermission(user, permission, resource)) {
		return apiError("FORBIDDEN", "Insufficient permissions", 403);
	}
	return null;
}

/**
 * Check if user can act on a resource, considering ownership.
 * Returns a 401/403 Response if not, or null if authorized.
 *
 * Usage:
 * ```ts
 * const denied = requireOwnerPerm(user, item.authorId, "content:edit_own", "content:edit_any");
 * if (denied) return denied;
 * ```
 */
export function requireOwnerPerm(
	user: UserLike | null | undefined,
	ownerId: string,
	ownPermission: Permission,
	anyPermission: Permission,
	resource?: PermissionResource,
): Response | null {
	if (!user) {
		return apiError("UNAUTHORIZED", "Authentication required", 401);
	}
	if (!canActOnOwn(user, ownerId, ownPermission, anyPermission, resource)) {
		return apiError("FORBIDDEN", "Insufficient permissions", 403);
	}
	return null;
}

/**
 * How `user` may edit an entry: `"full"` through `content:edit_own` or
 * `content:edit_any`, `"draft"` through `content:edit_own_drafts` only, or
 * `null` when they can't edit it.
 *
 * A `"draft"` grant holds only while the entry is still a draft, so the caller
 * must make its write fail if the entry changes after this check, for example
 * by conditioning the update on the `_rev` it checked.
 */
export function entryEditAccess(
	user: UserLike | null | undefined,
	entry: { authorId: string; status: unknown },
	resource?: PermissionResource,
): "full" | "draft" | null {
	if (canActOnOwn(user, entry.authorId, "content:edit_own", "content:edit_any", resource)) {
		return "full";
	}
	if (
		entry.status === "draft" &&
		canActOnOwn(user, entry.authorId, "content:edit_own_drafts", "content:edit_any", resource)
	) {
		return "draft";
	}
	return null;
}

/**
 * Check if user can edit an entry, including an owner editing their own draft
 * through `content:edit_own_drafts`. Returns a 401/403 Response if not, or null
 * if authorized. See {@link entryEditAccess} for what a draft-only grant requires
 * of the caller.
 */
export function requireEntryEditPerm(
	user: UserLike | null | undefined,
	entry: { authorId: string; status: unknown },
	resource?: PermissionResource,
): Response | null {
	if (!user) {
		return apiError("UNAUTHORIZED", "Authentication required", 401);
	}
	if (!entryEditAccess(user, entry, resource)) {
		return apiError("FORBIDDEN", "Insufficient permissions", 403);
	}
	return null;
}

/**
 * Like {@link requirePerm}, but authorized when the user has any of
 * `permissions`.
 */
export function requireAnyPerm(
	user: UserLike | null | undefined,
	permissions: readonly Permission[],
	resource?: PermissionResource,
): Response | null {
	if (!user) {
		return apiError("UNAUTHORIZED", "Authentication required", 401);
	}
	if (!permissions.some((permission) => hasPermission(user, permission, resource))) {
		return apiError("FORBIDDEN", "Insufficient permissions", 403);
	}
	return null;
}

const EDITORIAL_PERMISSIONS = [
	"content:read_drafts",
	"editorial:comment",
] as const satisfies readonly Permission[];

/** The lowest role that holds every permission editorial threads need. */
export function editorialMinRole(): number {
	return Math.max(...EDITORIAL_PERMISSIONS.map((permission) => Permissions[permission]));
}

/**
 * Editorial threads discuss unpublished content, so every editorial route needs
 * `content:read_drafts` as well as `editorial:comment`.
 */
export function requireEditorialPerm(user: UserLike | null | undefined): Response | null {
	for (const permission of EDITORIAL_PERMISSIONS) {
		const denied = requirePerm(user, permission);
		if (denied) return denied;
	}
	return null;
}
