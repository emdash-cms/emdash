/**
 * API types for EmDash REST endpoints
 */

import type { ContentItem } from "../database/repositories/types.js";
import type { ResolvedEditorLayout } from "../schema/editor-layout.js";

/**
 * List response with cursor pagination
 */
export interface ListResponse<T> {
	items: T[];
	nextCursor?: string;
	/**
	 * Total number of rows matching the filters, ignoring pagination. Used
	 * by the admin to render a stable pagination denominator. Optional so
	 * callers that don't surface a row count don't pay for the extra query.
	 */
	total?: number;
}

/**
 * Content API responses
 */
export interface ContentListResponse extends ListResponse<ContentItem> {}

export interface ContentResponse {
	item: ContentItem;
	/** Opaque revision token for optimistic concurrency */
	_rev?: string;
}

/**
 * Manifest API response
 */
export interface ManifestResponse {
	version: string;
	hash: string;
	collections: ManifestCollectionMap;
	plugins: Record<
		string,
		{
			adminPages?: Array<{ path: string; component: string }>;
			widgets?: string[];
		}
	>;
}

export type ManifestCollectionMap = Record<string, ManifestCollectionDescriptor>;

export interface ManifestCollectionDescriptor {
	label: string;
	labelSingular: string;
	description?: string;
	supports: string[];
	hasSeo: boolean;
	urlPattern?: string;
	routable?: boolean;
	titleField?: string;
	/** Field slug or system timestamp (`publishedAt`, `createdAt`, or `updatedAt`) for the admin list Date column. */
	dateField?: string;
	hidden?: boolean;
	/** Phosphor icon name for the admin sidebar entry */
	icon?: string;
	/** Admin sidebar folder shared with other collections of the same group */
	group?: string;
	/** `false` omits the dashboard's "new entry" quick action */
	quickCreate?: boolean;
	listColumns?: string[];
	fields: Record<string, ManifestFieldDescriptor>;
	/** Where each field shows in the editor. Present for collections stored in the database. */
	resolvedEditorLayout?: ResolvedEditorLayout;
}

export interface ManifestFieldDescriptor extends FieldDescriptor {
	id?: string;
	/** Schema type. Absent for unsupported types and for descriptors derived from Zod schemas. */
	type?: FieldType;
	widget?: string;
	validation?: Record<string, unknown>;
	unsupportedType?: { type: string; path: string };
	blockTypes?: BlockType[];
	blockTypeFingerprint?: string;
	/** Value a new entry starts with in the admin editor. */
	defaultValue?: unknown;
	/** Set on `integer` fields, which share the `number` kind. */
	integer?: boolean;
}

export interface FieldDescriptor {
	kind: string;
	label?: string;
	required?: boolean;
	translatable?: boolean;
	/**
	 * For `select` / `multiSelect`: the list of enum choices.
	 * For `json` fields driven by a plugin `widget`: arbitrary widget config.
	 */
	options?: Array<{ value: string; label: string }> | Record<string, unknown>;
}

/**
 * Discriminated union for handler results.
 *
 * Handlers return `ApiResult<T>` -- either `{ success: true, data: T }` or
 * `{ success: false, error: { code, message } }`. The `success` literal
 * enables TypeScript narrowing on `.data`.
 *
 * The generic `E` parameter defaults to `ErrorCode` but can be narrowed to
 * `OAuthErrorCode` for OAuth token-endpoint handlers.
 *
 * Use `unwrapResult()` from `error.ts` to convert to an HTTP Response.
 */
export type ApiResult<T, E extends string = string> =
	| { success: true; data: T }
	| {
			success: false;
			error: { code: E; message: string; details?: Record<string, unknown> };
			/** The HTTP status, where the error code alone doesn't decide it. */
			status?: number;
	  };

/**
 * API request context
 */
export interface ApiContext {
	userId?: string;
	userRole?: string;
}
import type { BlockType } from "../schema/block-types.js";
import type { FieldType } from "../schema/types.js";
