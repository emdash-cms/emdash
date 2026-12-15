/**
 * Shared pieces of the visual builder API routes: the target schema, the actor
 * a request acts as, and the mapping from store errors to responses.
 */

import { PermissionError } from "@emdash-cms/auth";
import { LayoutRejected } from "@emdash-cms/visual-builder/document";
import { z } from "zod";

import { apiError, handleError } from "../api/error.js";
import { LayoutStoreError, type LayoutStoreErrorCode, type LayoutTarget } from "./store.js";

/** A header, a footer, or one entry of a collection that holds page layouts. */
export const layoutTargetSchema: z.ZodType<LayoutTarget> = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("header") }),
	z.object({ kind: z.literal("footer") }),
	z.object({ kind: z.literal("page"), collection: z.string().min(1), id: z.string().min(1) }),
]);

export const localeSchema = z.string().min(1).max(35);

/** The `_rev` token of a page entry, sent back with the next write. */
export const revSchema = z.string().min(1).max(200).optional();

const STORE_ERROR_STATUS: Record<LayoutStoreErrorCode, number> = {
	INVALID_TARGET: 400,
	NOT_FOUND: 404,
	NOTHING_TO_PUBLISH: 409,
	CONFLICT: 409,
	CONTENT_ERROR: 400,
};

export function layoutErrorResponse(error: unknown, fallbackMessage: string, fallbackCode: string) {
	if (error instanceof PermissionError) {
		return error.code === "unauthorized"
			? apiError("UNAUTHORIZED", error.message, 401)
			: apiError("FORBIDDEN", error.message, 403);
	}
	if (error instanceof LayoutRejected) {
		return apiError("INVALID_LAYOUT", error.message, 400, { reason: error.code });
	}
	if (error instanceof LayoutStoreError) {
		return apiError(error.code, error.message, STORE_ERROR_STATUS[error.code]);
	}
	return handleError(error, fallbackMessage, fallbackCode);
}
