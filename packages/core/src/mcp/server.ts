/**
 * EmDash MCP Server
 *
 * Exposes content, schema, media, search, taxonomy, and menu operations
 * as MCP tools over the Streamable HTTP transport.
 *
 * Tools use the EmDashHandlers interface (same as locals.emdash) so
 * they work with the pre-bound handlers that the middleware provides.
 * The handlers instance is passed per-request via authInfo on the transport.
 */

import type { Permission, RoleLevel } from "@emdash-cms/auth";
import { canActOnOwn, hasPermission, Permissions, Role } from "@emdash-cms/auth";
import { blockText, locateQuote } from "@emdash-cms/internal-utils/editorial-anchors";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { APIContext } from "astro";
import { z } from "zod";

import {
	bylineCreateBody,
	bylineUpdateBody,
	CONTENT_TYPE_RE,
	contentBylineInputSchema,
	contentSeoInput,
	createBlockTypeBody,
	createCollectionBody,
	createFieldBody,
	createTaxonomyDefBody,
	fieldReorderBody,
	updateCollectionBody,
	updateBlockTypeBody,
	updateFieldBody,
	updateTaxonomyDefBody,
} from "#api/schemas.js";

import { after } from "../after.js";
import { entryEditAccess, toPublishedListView, toPublishedView } from "../api/authorize.js";
import {
	handleEditorialCommentCreate,
	handleEditorialMentionable,
	handleEditorialThreadCreate,
	handleEditorialThreadList,
	handleEditorialThreadUpdate,
} from "../api/handlers/editorial-comments.js";
import { claimEntryLockForWrite } from "../api/handlers/entry-lock.js";
import {
	EDITORIAL_COMMENT_MAX_LENGTH,
	EDITORIAL_CONTEXT_MAX_LENGTH,
	EDITORIAL_QUOTE_MAX_LENGTH,
	editorialAnchorSchema,
} from "../api/schemas/editorial-comments.js";
import type { MediaUsageRepairRequest } from "../api/schemas/media-usage.js";
import type { EmDashHandlers } from "../astro/types.js";
import { hasScope } from "../auth/api-tokens.js";
import { menuTag, siteSettingsTag, taxonomyTag } from "../cache/chrome-tags.js";
import { invalidateRouteCache } from "../cache/route-cache.js";
import { convertDataForRead, convertDataForWrite } from "../client/portable-text.js";
import type { FieldSchema } from "../client/portable-text.js";
import type { EditorialAnchor } from "../database/repositories/editorial-threads.js";
import { decodeCursor, InvalidCursorError } from "../database/repositories/types.js";
import {
	queueEditorialCommentNotifications,
	type EditorialCommentCreated,
} from "../editorial/notifications.js";
import { resolveConfiguredLocale } from "../i18n/config.js";
import { isRouteCachedMedia, mediaCacheTag } from "../media/image-endpoint.js";
import type { RouteCallerInput } from "../plugins/routes.js";
import {
	TRANSFER_SCOPES,
	type TransferApprovalAction,
	type TransferScope,
} from "../transfer/auth.js";
import { readSiteWriteFence, recordSiteWrite } from "../transfer/fence.js";
import { toSha256Digest } from "../transfer/format/digest.js";
import { siteImportDecisionsInputSchema } from "../transfer/format/plan.js";
import { decodeBase64, encodeBase64 } from "../utils/base64.js";
import { pluginToolName } from "./plugin-tool-name.js";
import {
	analyzeImport,
	exportStatus,
	hasOperationGrant,
	importReceipt,
	importStatus,
	resumeImport,
	startExport,
	startImport,
	transferCapabilities,
	type TransferContext,
} from "./transfer.js";

const COLLECTION_SLUG_PATTERN = /^[a-z][a-z0-9_]*$/;
/** http(s) scheme matcher used by `settings_update` URL validation. */
const HTTP_SCHEME_PATTERN = /^https?:\/\//i;
/**
 * Shared wording for the `_rev` parameter on write tools. Agents only see the
 * tool schema, so the retry protocol is stated here.
 */
const REV_PARAM_DESCRIPTION =
	"Revision token proving you have read the current item. Call content_get " +
	"first and pass back the _rev it returns. If this call fails with CONFLICT " +
	"the item changed in the meantime: call content_get again and retry with " +
	"the new token.";

/**
 * Replaces Zod's "expected string, received undefined" for a caller that never
 * read the schema, so the message says where the token comes from.
 */
const REV_MISSING_ERROR =
	"_rev is required: call content_get for this item and pass back the _rev it returns.";

/**
 * Shared wording for the `overrideLock` parameter on write tools. Agents only
 * see the tool schema, and re-reading never clears ENTRY_LOCKED, so when to
 * override is stated here.
 */
const SLUG_LOCALE_PARAM_DESCRIPTION =
	"Locale to scope slug lookup (e.g. 'fr'). Required when the slug exists in more " +
	"than one locale. IDs are globally unique.";

const OVERRIDE_LOCK_PARAM_DESCRIPTION =
	"Write even though someone else has this item open in the admin. Without it, " +
	"the call fails with ENTRY_LOCKED and the error names who is editing; calling " +
	"content_get again does not clear it. Tell the user who holds the item, and " +
	"set this only if they ask you to write anyway.";

const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const TRANSFER_OPERATION_ID_PATTERN = /^[0-9A-Za-z_-]{1,64}$/;

const transferOperationIdSchema = z
	.string()
	.regex(TRANSFER_OPERATION_ID_PATTERN, "Invalid operation id")
	.describe("Transfer operation id");

const transferApprovalIdSchema = z
	.string()
	.min(1)
	.max(64)
	.describe("Approval id from an earlier TRANSFER_APPROVAL_REQUIRED error, once approved");

/**
 * The site transfer tools. Like the transfer REST API they are exempt from
 * the site write fence, so an import started over MCP can be driven to
 * completion over MCP.
 */
const TRANSFER_TOOL_NAMES: ReadonlySet<string> = new Set([
	"site_transfer_capabilities",
	"site_export_start",
	"site_export_status",
	"site_import_analyze",
	"site_import_start",
	"site_import_status",
	"site_import_resume",
	"site_import_receipt",
]);

const APPROVAL_FLOW_DESCRIPTION =
	"If the token lacks the scope, the first call fails with TRANSFER_APPROVAL_REQUIRED and " +
	"details.approvalId; an admin must approve that request in the EmDash admin " +
	"(Settings → Transfer). Then repeat the call with the same arguments plus approvalId. " +
	"Approvals are single-use, bound to this user, this token, and these exact arguments, " +
	"and expire 15 minutes after they are requested or approved.";

const TAXONOMY_CURSOR_VERSION = 2;
const MAX_TAXONOMY_CURSOR_LENGTH = 2048;
const contentDateTimeInputSchema = z.iso
	.datetime({ offset: true, message: "must be an ISO 8601 datetime" })
	.or(
		z.iso.datetime({
			offset: true,
			precision: -1,
			message: "must be an ISO 8601 datetime",
		}),
	);

// ---------------------------------------------------------------------------
// Shared schemas — kept in sync with `api/schemas/settings.ts` (which the
// REST handler validates against). Defined inline to match the rest of the
// MCP tool registrations rather than reaching across into the REST layer.
// ---------------------------------------------------------------------------

const settingsMediaReferenceSchema = z.object({
	mediaId: z.string().describe("Media item ID (use media_create or media_list)"),
	alt: z.string().optional().describe("Alt text for the media reference"),
});

const settingsSocialSchema = z.object({
	twitter: z.string().optional(),
	github: z.string().optional(),
	facebook: z.string().optional(),
	instagram: z.string().optional(),
	linkedin: z.string().optional(),
	youtube: z.string().optional(),
});

const settingsSeoSchema = z.object({
	titleSeparator: z
		.string()
		.max(10)
		.optional()
		.describe("Separator between page title and site title (e.g. ' | ')"),
	defaultOgImage: settingsMediaReferenceSchema
		.nullable()
		.optional()
		.describe("Default Open Graph image when content has none; null removes it"),
	robotsTxt: z
		.string()
		.max(5000)
		.optional()
		.describe(
			"Custom robots.txt body. Leave unset for the EmDash default. Changes are rejected " +
				"when the site serves its own src/pages/robots.txt.",
		),
	disallowAiTraining: z
		.boolean()
		.optional()
		.describe(
			"Add robots.txt rules asking AI crawlers not to use the site for training. " +
				"Changes are rejected when the site serves its own src/pages/robots.txt.",
		),
	googleVerification: z
		.string()
		.max(100)
		.optional()
		.describe("Google Search Console verification token"),
	bingVerification: z
		.string()
		.max(100)
		.optional()
		.describe("Bing Webmaster Tools verification token"),
});

const mediaUsageRepairToolSchema = z
	.object({
		scope: z.enum(["collection", "all"]).describe("Repair one collection or all collections"),
		collection: z
			.string()
			.min(1)
			.max(63)
			.regex(COLLECTION_SLUG_PATTERN, "Invalid collection slug")
			.optional()
			.describe("Collection slug; required only when scope is collection"),
	})
	.strict()
	.superRefine((input, ctx) => {
		if (input.scope === "collection" && input.collection === undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["collection"],
				message: "Collection is required when scope is collection",
			});
		}
		if (input.scope === "all" && input.collection !== undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["collection"],
				message: "Collection must be omitted when scope is all",
			});
		}
	});

const schemaUpdateCollectionToolSchema = z.object({
	...updateCollectionBody.shape,
	slug: z
		.string()
		.min(1)
		.max(63)
		.regex(COLLECTION_SLUG_PATTERN, "Invalid collection slug")
		.describe("Collection slug to update; the slug itself cannot be changed"),
	label: updateCollectionBody.shape.label.describe("New plural display name"),
	labelSingular: updateCollectionBody.shape.labelSingular.describe("New singular display name"),
	description: updateCollectionBody.shape.description.describe("New collection description"),
	icon: updateCollectionBody.shape.icon.describe("New admin UI icon name"),
	admin: updateCollectionBody.shape.admin.describe(
		"Admin list columns and quick-create settings; replaces the current admin configuration",
	),
	hidden: updateCollectionBody.shape.hidden.describe("Hide the collection from the admin sidebar"),
	sortOrder: updateCollectionBody.shape.sortOrder.describe(
		"Collection order in the admin sidebar; pass null to restore alphabetical ordering",
	),
	supports: updateCollectionBody.shape.supports.describe(
		"Complete feature list to enable; omit to preserve the current list",
	),
	urlPattern: updateCollectionBody.shape.urlPattern.describe(
		"New public URL pattern such as /blog/{slug}, with at most one placeholder per path segment; pass null to clear it",
	),
	routable: updateCollectionBody.shape.routable.describe(
		"Whether entries require a slug before they can be published",
	),
	hasSeo: updateCollectionBody.shape.hasSeo.describe(
		"Whether the collection supports SEO metadata",
	),
	group: updateCollectionBody.shape.group.describe(
		"Admin sidebar folder shared with other collections of the same group; pass null to move the collection back inline",
	),
	commentsEnabled: updateCollectionBody.shape.commentsEnabled.describe(
		"Whether comments are enabled for this collection",
	),
	commentsModeration: updateCollectionBody.shape.commentsModeration.describe(
		"Comment moderation policy",
	),
	commentsClosedAfterDays: updateCollectionBody.shape.commentsClosedAfterDays.describe(
		"Close comments after this many days; 0 keeps them open",
	),
	commentsAutoApproveUsers: updateCollectionBody.shape.commentsAutoApproveUsers.describe(
		"Whether comments from authenticated users are automatically approved",
	),
	editLocking: updateCollectionBody.shape.editLocking.describe(
		"Whether opening an entry takes an edit lock that refuses other editors' writes",
	),
	titleField: updateCollectionBody.shape.titleField.describe(
		"Field slug to use as the Title column in admin lists; pass null to fall back to the default",
	),
	dateField: updateCollectionBody.shape.dateField.describe(
		"Datetime field slug or system timestamp (publishedAt, createdAt, updatedAt) to use as the Date column and default sort in admin lists; pass null to fall back to last-updated",
	),
	editorLayout: updateCollectionBody.shape.editorLayout.describe(
		"Where each field shows in the content editor: { header?: string[], page?: (string | { id, label, fields })[], panel?: (string | { id, label, fields })[], body?: string | false }. " +
			"header holds field slugs and the header parts terms, terms:<taxonomy> (the taxonomy's name from taxonomy_list, such as terms:tag), bylines, publishedAt and readingTime, which no other key accepts. " +
			"page and panel (the settings panel) hold field slugs and groups; a group's id uses lowercase letters, digits and underscores. " +
			"body is the slug of the main Portable Text field when it isn't named content or body, or false for none; readingTime needs a body. " +
			"Each key sent replaces that key, a key set to null returns to its default, and null removes the whole setting. " +
			"Listing a field in page or panel takes it out of the default header; when header is set, send both keys to move a field.",
	),
});

const EDITOR_LAYOUT_GUIDANCE =
	"Editor layout: list in header what the entry's own page shows above the body, in the same order, using field slugs and the header parts terms, terms:<taxonomy>, bylines, publishedAt and readingTime. " +
	"Keep the body and the rest of that page's content on the page. " +
	"Put what that page doesn't show (such as flags, IDs, internal notes and fields used only in listings) in the settings panel, and group related fields. " +
	"The settings panel always has the entry's terms, bylines and publication date, so leave out of header the ones that page doesn't show above the body. " +
	"When you change the template, update the layout in the same change. " +
	"Then read resolvedEditorLayout in the response: it lists where everything shows, and its notShown lists each header part that doesn't show, with the reason. " +
	"A site on an older version ignores the setting and returns no resolvedEditorLayout.";

const schemaCreateFieldToolSchema = z.object({
	...createFieldBody.shape,
	collection: z.string().describe("Collection slug to add the field to"),
	slug: createFieldBody.shape.slug.describe(
		"Field identifier (lowercase letters, numbers, underscores)",
	),
	label: createFieldBody.shape.label.describe("Display name for the field"),
	type: createFieldBody.shape.type.describe("Data type for this field"),
	required: createFieldBody.shape.required.describe(
		"Whether the field is required (default false)",
	),
	unique: createFieldBody.shape.unique.describe("Whether values must be unique (default false)"),
	defaultValue: createFieldBody.shape.defaultValue.describe("Default value for new items"),
	validation: createFieldBody.shape.validation.describe(
		"Validation constraints; for repeater fields, define subFields here",
	),
	widget: createFieldBody.shape.widget.describe("Admin editor widget name"),
	options: createFieldBody.shape.options.describe(
		"Widget configuration; reference fields can use collection for the target collection slug",
	),
	sortOrder: createFieldBody.shape.sortOrder.describe("Field order in the content editor"),
	searchable: createFieldBody.shape.searchable.describe(
		"Include in full-text search index (default false)",
	),
	indexed: createFieldBody.shape.indexed.describe("Create a physical index for structured sorting"),
	translatable: createFieldBody.shape.translatable.describe(
		"Whether this field is translatable (default true). " +
			"Non-translatable fields are synced across all locales in a translation group.",
	),
});

const schemaUpdateFieldToolSchema = z.object({
	collection: z
		.string()
		.min(1)
		.max(63)
		.regex(COLLECTION_SLUG_PATTERN, "Invalid collection slug")
		.describe("Collection slug containing the field"),
	fieldSlug: z
		.string()
		.min(1)
		.max(63)
		.regex(COLLECTION_SLUG_PATTERN, "Invalid field slug")
		.describe("Field slug to update; the slug itself cannot be changed"),
	label: updateFieldBody.shape.label.describe("New display name"),
	type: updateFieldBody.shape.type.describe(
		"New field type; only string, text, and slug aliases can be changed in place",
	),
	required: updateFieldBody.shape.required.describe(
		"Whether the field is required; changing this requires a manual content migration",
	),
	unique: updateFieldBody.shape.unique.describe(
		"Whether field values must be unique; changing this requires a manual content migration",
	),
	defaultValue: updateFieldBody.shape.defaultValue.describe("Default value for new content"),
	validation: updateFieldBody.shape.validation.describe(
		"Validation constraints; pass null to clear existing constraints",
	),
	widget: updateFieldBody.shape.widget.describe("Admin editor widget name"),
	options: updateFieldBody.shape.options.describe("Widget configuration"),
	sortOrder: updateFieldBody.shape.sortOrder.describe("Field order in the content editor"),
	searchable: updateFieldBody.shape.searchable.describe(
		"Whether full-text search indexes the field",
	),
	translatable: updateFieldBody.shape.translatable.describe(
		"Whether values vary by locale; changing to false requires a manual content migration",
	),
	indexed: updateFieldBody.shape.indexed.describe(
		"Create or remove a physical index for structured sorting",
	),
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type HandlerResult = {
	success: boolean;
	data?: unknown;
	error?: unknown;
};

type SuccessEnvelope = {
	content: Array<{ type: "text"; text: string }>;
	structuredContent?: Record<string, unknown>;
	_meta?: Record<string, unknown>;
};

type ErrorEnvelope = {
	content: Array<{ type: "text"; text: string }>;
	isError: true;
	_meta: { code: string; details?: Record<string, unknown> };
};

type TaxonomyListCursor = { id: string };

function encodeTaxonomyCursor(term: { id: string }): string {
	const cursor = encodeBase64(
		JSON.stringify({
			v: TAXONOMY_CURSOR_VERSION,
			id: term.id,
		}),
	);
	if (cursor.length > MAX_TAXONOMY_CURSOR_LENGTH) {
		throw new InvalidCursorError(cursor);
	}
	return cursor;
}

function decodeTaxonomyCursor(cursor: string): TaxonomyListCursor {
	if (!cursor || cursor.length > MAX_TAXONOMY_CURSOR_LENGTH) {
		throw new InvalidCursorError(cursor);
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(decodeBase64(cursor));
	} catch {
		throw new InvalidCursorError(cursor);
	}

	if (parsed === null || typeof parsed !== "object") {
		throw new InvalidCursorError(cursor);
	}

	const candidate = parsed as Record<string, unknown>;
	if ("v" in candidate) {
		const { v, id } = candidate;
		if (
			v !== TAXONOMY_CURSOR_VERSION ||
			typeof id !== "string" ||
			id.length === 0 ||
			id.includes("\0")
		) {
			throw new InvalidCursorError(cursor);
		}
		return { id };
	}

	const legacy = decodeCursor(cursor);
	if (legacy.orderValue.includes("\0") || legacy.id.length === 0 || legacy.id.includes("\0")) {
		throw new InvalidCursorError(cursor);
	}
	return { id: legacy.id };
}

/**
 * Return a successful tool response with the data as pretty-printed JSON.
 */
function respondData(data: unknown): SuccessEnvelope {
	return {
		content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
	};
}

/**
 * Return a structured error tool response.
 *
 * The error code is emitted both in the human-readable message (as a stable
 * `[CODE]` prefix that callers can match on) and in `_meta.code` so MCP-aware
 * clients can read it programmatically once the SDK supports forwarding meta.
 */
function respondError(
	code: string,
	message: string,
	details?: Record<string, unknown>,
): ErrorEnvelope {
	const text = `[${code}] ${message}`;
	const meta: { code: string; details?: Record<string, unknown> } = { code };
	if (details !== undefined) meta.details = details;
	return {
		content: [{ type: "text", text }],
		isError: true,
		_meta: meta,
	};
}

/**
 * Auth/permission errors thrown from `requireScope` / `requireRole` /
 * `requireOwnership` / `requireDraftAccess`. Carries a stable string `code`
 * field so `respondHandlerError` can surface it through `_meta.code` and
 * the message prefix.
 *
 * Distinct from `McpError` (which the SDK catches at JSON-RPC level — the
 * code there is numeric, not a stable EmDash error code).
 */
class EmDashAuthError extends Error {
	override readonly name = "EmDashAuthError";
	constructor(
		message: string,
		readonly code: string,
	) {
		super(message);
	}
}

/**
 * Map an unknown thrown error to a structured error envelope.
 *
 * Recognises (in priority order):
 *  - `EmDashAuthError` — `code` is a stable EmDash auth code
 *    (`UNAUTHORIZED`, `INSUFFICIENT_SCOPE`, `INSUFFICIENT_PERMISSIONS`).
 *  - `Error` objects with an `apiError: { code, details? }` annotation
 *    (handlers throw these for NOT_FOUND / CONFLICT inside transactions;
 *    see `api/handlers/content.ts:538`).
 *  - `SchemaError` (and any error with a string `code` field) — the code
 *    is forwarded verbatim. `details` is forwarded too if present.
 *  - Plain `Error` instances — message preserved, code falls back to
 *    `fallbackCode` (or `INTERNAL_ERROR`).
 *  - Strings — used directly as the message.
 *  - Anything else — coerced via `String()`.
 *
 * The original message is always preserved so tests and humans can see the
 * specific failure cause. Numeric `code` values (e.g. on `McpError`) are
 * ignored — the field is reserved for stable string codes.
 */
function respondHandlerError(error: unknown, fallbackCode = "INTERNAL_ERROR"): ErrorEnvelope {
	let code = fallbackCode;
	let message: string;
	let details: Record<string, unknown> | undefined;

	if (error instanceof EmDashAuthError) {
		message = error.message || fallbackCode;
		code = error.code;
	} else if (error instanceof Error) {
		message = error.message || fallbackCode;
		const apiError = (error as { apiError?: { code?: string; details?: unknown } }).apiError;
		if (apiError && typeof apiError.code === "string" && apiError.code) {
			code = apiError.code;
			if (apiError.details && typeof apiError.details === "object") {
				details = apiError.details as Record<string, unknown>;
			}
		} else {
			// Errors that carry their own `code` (SchemaError, custom errors).
			// Skip numeric codes (McpError, Node fs errors) — `_meta.code` is
			// reserved for stable string codes.
			const rawCode = (error as { code?: unknown }).code;
			if (typeof rawCode === "string" && rawCode) {
				code = rawCode;
			}
			const rawDetails = (error as { details?: unknown }).details;
			if (rawDetails && typeof rawDetails === "object") {
				details = rawDetails as Record<string, unknown>;
			}
		}
	} else if (typeof error === "string") {
		message = error;
	} else {
		message = String(error);
	}

	return respondError(code, message, details);
}

/**
 * Unwrap an ApiResult<T> into MCP tool result format.
 *
 * On success returns the data as JSON. On failure propagates the structured
 * `{ code, message, details }` from the handler so the caller sees both a
 * machine-readable code (in `_meta.code` and as a `[CODE]` message prefix)
 * and the original human-readable message.
 */
function unwrap(result: HandlerResult): SuccessEnvelope | ErrorEnvelope {
	if (result.success && result.data !== undefined) {
		return respondData(result.data);
	}
	const err =
		result.error && typeof result.error === "object"
			? (result.error as { code?: unknown; message?: unknown; details?: unknown })
			: undefined;
	if (!err) return respondError("INTERNAL_ERROR", "Unknown error");
	const code = typeof err.code === "string" && err.code ? err.code : "INTERNAL_ERROR";
	const message = typeof err.message === "string" && err.message ? err.message : "Unknown error";
	const details =
		err.details && typeof err.details === "object"
			? (err.details as Record<string, unknown>)
			: undefined;
	return respondError(code, message, details);
}

/**
 * Return a JSON text block (success path for tools that don't go through
 * the ApiResult-returning handler layer, e.g. schema/menu/taxonomy).
 */
function jsonResult(data: unknown): SuccessEnvelope {
	return respondData(data);
}

// ---------------------------------------------------------------------------
// Context extraction
//
// The route handler passes the runtime and authenticated user in authInfo.extra.
// ---------------------------------------------------------------------------

interface EmDashExtra {
	emdash: EmDashHandlers;
	user: RouteCallerInput;
	userId: string;
	/** The authenticated user's RBAC role level. */
	userRole: RoleLevel;
	/** Token scopes — undefined for session auth (all access allowed). */
	tokenScopes?: string[];
	/** Id of the API or OAuth token the caller authenticated with. */
	tokenId?: string;
	/** The route cache of the MCP request, used to invalidate the same tags the REST routes do. */
	cache?: APIContext["cache"];
}

function isPublished(t: unknown): boolean {
	return (
		typeof t === "object" &&
		t !== null &&
		"status" in t &&
		(t as Record<string, unknown>).status === "published"
	);
}

function isEntry(t: unknown, idOrSlug: string): boolean {
	return (
		typeof t === "object" &&
		t !== null &&
		(("id" in t && t.id === idOrSlug) || ("slug" in t && t.slug === idOrSlug))
	);
}

function getExtra(extra: { authInfo?: { extra?: Record<string, unknown> } }): EmDashExtra {
	const payload = extra.authInfo?.extra as EmDashExtra | undefined;
	if (!payload?.emdash) {
		throw new Error("EmDash not available — server misconfigured");
	}
	return payload;
}

function getEmDash(extra: { authInfo?: { extra?: Record<string, unknown> } }): EmDashHandlers {
	return getExtra(extra).emdash;
}

/**
 * Unwrap a write result, first invalidating `tags` in the route cache when the
 * write succeeded. Pass `changedEarlier` when an earlier step of the same tool
 * already changed live content, so a failure in a later step still invalidates.
 */
async function unwrapAndInvalidate(
	extra: { authInfo?: { extra?: Record<string, unknown> } },
	result: HandlerResult,
	tags: string[],
	changedEarlier = false,
): Promise<SuccessEnvelope | ErrorEnvelope> {
	if (result.success || changedEarlier) {
		await invalidateRouteCache(getExtra(extra).cache, tags);
	}
	return unwrap(result);
}

async function getCollectionFields(
	ec: EmDashHandlers,
	collection: string,
): Promise<FieldSchema[] | null> {
	try {
		const { SchemaRegistry } = await import("../schema/index.js");
		const { expandCollectionBlockFields } = await import("../schema/block-values.js");
		const col = await new SchemaRegistry(ec.db).getCollectionWithFields(collection);
		return col ? (await expandCollectionBlockFields(ec.db, col)).fields : null;
	} catch {
		return null;
	}
}

/**
 * Convert markdown strings to Portable Text for `portableText` fields on write.
 * Non-string values pass through, so callers may still send Portable Text. If
 * the schema can't be loaded, data is returned unchanged for the handler to
 * validate.
 */
async function convertWriteData(
	ec: EmDashHandlers,
	collection: string,
	data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const fields = await getCollectionFields(ec, collection);
	if (!fields) return data;
	return convertDataForWrite(data, fields);
}

/**
 * Convert `portableText` field values on each item's `data` to markdown,
 * mutating in place. Inverse of {@link convertWriteData}, gated on the read
 * tools' `markdown` argument.
 */
async function applyReadMarkdown(
	ec: EmDashHandlers,
	collection: string,
	items: Array<{ data?: unknown }>,
): Promise<void> {
	const fields = await getCollectionFields(ec, collection);
	if (!fields) return;
	for (const item of items) {
		if (item.data && typeof item.data === "object") {
			item.data = convertDataForRead(
				// eslint-disable-next-line typescript/no-unsafe-type-assertion -- narrowed by typeof check above
				item.data as Record<string, unknown>,
				fields,
				false,
			);
		}
	}
}

async function invalidateBylines(): Promise<void> {
	const { invalidateBylineCache } = await import("../bylines/index.js");
	invalidateBylineCache();
}

/**
 * Enforce a scope requirement on the current request.
 *
 * When tokenScopes is undefined (session auth), all operations are allowed
 * since session users have full access based on their role. When scopes are
 * present (token auth), the required scope must be included.
 */
function requireScope(
	extra: { authInfo?: { extra?: Record<string, unknown> } },
	scope: string,
): void {
	const payload = getExtra(extra);
	if (payload.tokenScopes && !hasScope(payload.tokenScopes, scope)) {
		throw new EmDashAuthError(`Insufficient scope: requires ${scope}`, "INSUFFICIENT_SCOPE");
	}
}

/**
 * Defense-in-depth: enforce a minimum RBAC role on the current request.
 *
 * This is checked in addition to scope requirements. Even if a token has
 * the right scopes (e.g. due to a bug in scope clamping), the user's
 * actual role must still meet the minimum.
 */
function requireRole(
	extra: { authInfo?: { extra?: Record<string, unknown> } },
	minRole: RoleLevel,
): void {
	const payload = getExtra(extra);
	if (payload.userRole < minRole) {
		throw new EmDashAuthError(
			"Insufficient permissions for this operation",
			"INSUFFICIENT_PERMISSIONS",
		);
	}
}

type TransferScopeRequirement = TransferScope | "transfer:*";

/**
 * Whether the caller's token holds `scope` (`transfer:*`: any transfer
 * scope). A caller without token scopes holds none.
 */
function transferScopeHeld(
	extra: { authInfo?: { extra?: Record<string, unknown> } },
	scope: TransferScopeRequirement,
): boolean {
	const { tokenScopes } = getExtra(extra);
	if (!tokenScopes) return false;
	if (scope === "transfer:*") return TRANSFER_SCOPES.some((held) => hasScope(tokenScopes, held));
	return hasScope(tokenScopes, scope);
}

function insufficientTransferScope(scope: TransferScopeRequirement): EmDashAuthError {
	const required = scope === "transfer:*" ? TRANSFER_SCOPES.join(" or ") : scope;
	return new EmDashAuthError(`Insufficient scope: requires ${required}`, "INSUFFICIENT_SCOPE");
}

function requireTransferScope(
	extra: { authInfo?: { extra?: Record<string, unknown> } },
	scope: TransferScopeRequirement,
): void {
	if (!transferScopeHeld(extra, scope)) throw insufficientTransferScope(scope);
}

/**
 * Require `scope`, or a grant this user consumed with this token to start
 * `operationId`.
 */
async function requireTransferAccess(
	extra: { authInfo?: { extra?: Record<string, unknown> } },
	scope: TransferScopeRequirement,
	action: TransferApprovalAction,
	operationId: string,
): Promise<void> {
	if (transferScopeHeld(extra, scope)) return;
	const { emdash, userId, tokenId } = getExtra(extra);
	if (await hasOperationGrant(emdash.db, { userId, tokenId }, action, operationId)) return;
	throw insufficientTransferScope(scope);
}

function transferContext(extra: {
	authInfo?: { extra?: Record<string, unknown> };
}): TransferContext {
	const { emdash } = getExtra(extra);
	return { db: emdash.db, storage: emdash.storage, maxUploadSize: emdash.config.maxUploadSize };
}

function transferDigest(value: string) {
	return toSha256Digest(value.slice("sha256:".length));
}

/**
 * Whether the current user may read non-published content (drafts, scheduled,
 * trashed, revisions, compare). SUBSCRIBER may hold content:read for
 * member-only published content but must not see drafts.
 */
function canReadDrafts(extra: { authInfo?: { extra?: Record<string, unknown> } }): boolean {
	const payload = getExtra(extra);
	return hasPermission({ role: payload.userRole }, "content:read_drafts");
}

/**
 * Throw if the current user cannot read non-published content. Used by
 * editor-only views (revisions, compare, trash, preview-url).
 */
function requireDraftAccess(extra: { authInfo?: { extra?: Record<string, unknown> } }): void {
	if (!canReadDrafts(extra)) {
		throw new EmDashAuthError(
			"Insufficient permissions for this operation",
			"INSUFFICIENT_PERMISSIONS",
		);
	}
}

/**
 * Enforce ownership-based permission checks, mirroring the REST API's
 * requireOwnerPerm() pattern.
 *
 * If the user is the owner, checks ownPermission. Otherwise checks
 * anyPermission (which requires EDITOR+ role).
 */
function requireOwnership(
	extra: { authInfo?: { extra?: Record<string, unknown> } },
	ownerId: string,
	ownPermission: Permission,
	anyPermission: Permission,
): void {
	const payload = getExtra(extra);
	const user = { id: payload.userId, role: payload.userRole };
	if (!canActOnOwn(user, ownerId, ownPermission, anyPermission)) {
		throw new EmDashAuthError(
			"Insufficient permissions for this operation",
			"INSUFFICIENT_PERMISSIONS",
		);
	}
}

/**
 * Extract the author ID from a content handler response.
 *
 * Content handlers return `{ item: { id, authorId, ... }, _rev? }`.
 * This helper navigates that shape safely. Returns "" when authorId is
 * missing or non-string (e.g. seed-imported content with no author);
 * `canActOnOwn` then decides based on the caller's permissions —
 * an actor with `*:edit_any` succeeds, an actor with only `*:edit_own`
 * is denied with a clean permission error.
 */
function extractContentAuthorId(data: unknown): string {
	if (!data || typeof data !== "object") return "";
	const obj = data as Record<string, unknown>;
	const item =
		obj.item && typeof obj.item === "object" ? (obj.item as Record<string, unknown>) : obj;
	return typeof item?.authorId === "string" ? item.authorId : "";
}

/**
 * Extract the resolved ID from a content handler response.
 * Handles slug -> ID resolution performed by the handler.
 */
function extractContentId(data: unknown): string | undefined {
	if (!data || typeof data !== "object") return undefined;
	const obj = data as Record<string, unknown>;
	const item =
		obj.item && typeof obj.item === "object" ? (obj.item as Record<string, unknown>) : obj;
	return typeof item?.id === "string" ? item.id : undefined;
}

/**
 * Refuses a write while another user holds the entry's edit lock. Resolves to
 * `null` when the write may proceed, and extends the caller's own lease if they
 * hold it.
 */
async function refuseLockedEntry(
	extra: { authInfo?: { extra?: Record<string, unknown> } },
	collection: string,
	entryId: string,
	overrideLock: boolean | undefined,
): Promise<ErrorEnvelope | null> {
	const { emdash, userId } = getExtra(extra);
	const refusal = await claimEntryLockForWrite(emdash.db, collection, entryId, userId, {
		override: overrideLock,
	});
	return refusal ? respondError(refusal.code, refusal.message, { ...refusal.details }) : null;
}

/** Extract the status from a content handler response. */
function extractContentStatus(data: unknown): unknown {
	if (!data || typeof data !== "object") return undefined;
	const obj = data as Record<string, unknown>;
	const item =
		obj.item && typeof obj.item === "object" ? (obj.item as Record<string, unknown>) : obj;
	return item?.status;
}

/** Extract the `_rev` token from a content handler response. */
function extractContentRev(data: unknown): string | undefined {
	if (!data || typeof data !== "object") return undefined;
	const rev = (data as Record<string, unknown>)._rev;
	return typeof rev === "string" ? rev : undefined;
}

/**
 * The publish or unpublish `content_update` chains after saving fields. When it conflicts, the
 * fields stay saved, so the error says so and names the `_rev` they saved.
 */
function afterSavedFields(
	result: HandlerResult,
	savedRev: string | undefined,
	step: "publish" | "unpublish",
): HandlerResult {
	const error = result.error as { code?: unknown; message?: unknown } | undefined;
	if (result.success || savedRev === undefined || error?.code !== "CONFLICT") return result;
	const reason = typeof error.message === "string" ? `: ${error.message}` : "";
	return {
		success: false,
		error: {
			code: "CONFLICT",
			message: `The fields were saved, but the ${step} conflicted${reason}`,
			details: { _rev: savedRev },
		},
	};
}

// ---------------------------------------------------------------------------
// Server factory
// ---------------------------------------------------------------------------

export interface PluginMcpRegistration {
	pluginId: string;
	name: string;
	description: string;
	route: string;
	permission: string;
	destructive: boolean;
	inputSchema: z.ZodType;
	outputSchema?: z.ZodType;
}

export function createMcpServer(
	pluginTools: PluginMcpRegistration[] = [],
	request?: Request,
): McpServer {
	const server = new McpServer(
		{ name: "emdash", version: "0.1.0" },
		{ capabilities: { logging: {} } },
	);

	// Wrap every tool registration's callback so EmDashAuthError throws
	// (from requireScope / requireRole / requireOwnership / requireDraftAccess)
	// surface as structured `_meta.code`-bearing tool error envelopes
	// instead of the SDK's text-only fallback in createToolError().
	//
	// The wrapper also applies the site write fence. Every MCP request is a
	// POST, so the fence middleware leaves the endpoint to this per-tool
	// check: every tool is fenced unless it is annotated `readOnlyHint: true`
	// or is a transfer tool. A tool annotated read-only must never write.
	//
	// Type-erased on purpose — the SDK's overloads are too narrow for a
	// generic wrapper, but the runtime contract (callback returns the tool
	// result envelope) holds for every registered tool.
	const originalRegisterTool = server.registerTool.bind(server);
	(server as { registerTool: typeof server.registerTool }).registerTool = ((
		name: string,
		config: { annotations?: { readOnlyHint?: boolean } },
		callback: (...callbackArgs: unknown[]) => Promise<SuccessEnvelope | ErrorEnvelope>,
	) => {
		const fenced = config.annotations?.readOnlyHint !== true && !TRANSFER_TOOL_NAMES.has(name);
		const wrapped = async (
			...callbackArgs: unknown[]
		): Promise<SuccessEnvelope | ErrorEnvelope> => {
			try {
				if (!fenced) return await callback(...callbackArgs);
				// The SDK passes the request extra as the last callback argument.
				const extra = callbackArgs.at(-1) as { authInfo?: { extra?: Record<string, unknown> } };
				const { db } = getEmDash(extra);
				const fence = await readSiteWriteFence(db);
				if (fence.error) return respondError(fence.error.code, fence.error.message);
				const result = await callback(...callbackArgs);
				// Recorded after the write so an export whose fence was captured
				// while this tool ran still sees it.
				if (fence.exportRunning && !("isError" in result && result.isError)) {
					await recordSiteWrite(db);
				}
				return result;
			} catch (error) {
				return respondHandlerError(error, "INTERNAL_ERROR");
			}
		};
		return (
			originalRegisterTool as unknown as (n: string, c: unknown, cb: typeof wrapped) => unknown
		)(name, config, wrapped);
	}) as typeof server.registerTool;

	const registeredPluginNames = new Set<string>();
	for (const tool of pluginTools) {
		if (!Object.hasOwn(Permissions, tool.permission)) continue;
		const name = pluginToolName(tool.pluginId, tool.name);
		if (registeredPluginNames.has(name)) {
			console.warn(
				`[emdash] Skipping duplicate MCP tool name ${name} from ${tool.pluginId}/${tool.name}`,
			);
			continue;
		}
		registeredPluginNames.add(name);
		server.registerTool(
			name,
			{
				description: tool.description,
				inputSchema: tool.inputSchema,
				outputSchema: tool.outputSchema,
				annotations: { destructiveHint: tool.destructive },
			},
			async (input, extra) => {
				const payload = getExtra(extra);
				const requiredScope = `mcp:tools:${tool.pluginId}`;
				if (payload.tokenScopes && !hasScope(payload.tokenScopes, requiredScope)) {
					if (request) {
						await payload.emdash.handlePluginMcpDenied(
							tool.pluginId,
							tool.name,
							tool.route,
							payload.userId,
							request,
							`Missing scope: ${requiredScope}`,
						);
					}
					throw new EmDashAuthError(
						`Insufficient scope: requires ${requiredScope}`,
						"INSUFFICIENT_SCOPE",
					);
				}
				if (!hasPermission({ role: payload.userRole }, tool.permission as Permission)) {
					if (request) {
						await payload.emdash.handlePluginMcpDenied(
							tool.pluginId,
							tool.name,
							tool.route,
							payload.userId,
							request,
							`Missing permission: ${tool.permission}`,
						);
					}
					throw new EmDashAuthError(
						`Insufficient permission: requires ${tool.permission}`,
						"INSUFFICIENT_PERMISSIONS",
					);
				}
				if (!request) return respondError("INTERNAL_ERROR", "Missing MCP request context");
				const routeCache = payload.cache;
				const result = await payload.emdash.handlePluginMcpTool(
					tool.pluginId,
					tool.name,
					tool.route,
					input,
					payload.userId,
					request,
					payload.user,
					routeCache?.enabled ? (tags) => routeCache.invalidate({ tags }) : undefined,
				);
				if (!result.success) return unwrap(result);
				if (tool.outputSchema) {
					if (!result.data || typeof result.data !== "object" || Array.isArray(result.data)) {
						return respondError(
							"INVALID_PLUGIN_OUTPUT",
							"Plugin tool output must be an object when outputSchema is declared",
						);
					}
					return {
						content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
						structuredContent: result.data as Record<string, unknown>,
					};
				}
				return respondData(result.data);
			},
		);
	}

	// =====================================================================
	// Content tools
	// =====================================================================

	server.registerTool(
		"content_list",
		{
			title: "List Content",
			description:
				"List content items in a collection with optional filtering and pagination. " +
				"Returns items sorted by the specified field. Use the nextCursor value from " +
				"the response to fetch the next page. Status can be 'draft', 'published', " +
				"or 'scheduled'. If no status is given, all non-trashed items are returned.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug (e.g. 'posts', 'pages')"),
				status: z
					.enum(["draft", "published", "scheduled"])
					.optional()
					.describe("Filter by content status"),
				limit: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.describe("Max items to return (default 50, max 100)"),
				cursor: z
					.string()
					.min(1)
					.max(2048)
					.optional()
					.describe("Pagination cursor from a previous response"),
				orderBy: z
					.string()
					.optional()
					.describe(
						"Field to sort by: 'createdAt' (default), 'updatedAt', 'publishedAt', 'scheduledAt', " +
							"'slug', 'status', 'locale', or a field slug that is indexed or set as the " +
							"collection's titleField or dateField",
					),
				order: z.enum(["asc", "desc"]).optional().describe("Sort direction (default 'desc')"),
				locale: z
					.string()
					.optional()
					.describe("Filter by locale (e.g. 'en', 'fr'). Only relevant when i18n is enabled."),
				markdown: z
					.boolean()
					.optional()
					.describe(
						"Return rich text (portableText) fields as Markdown strings instead of Portable Text arrays (default false).",
					),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			// Subscribers must only see published content; force the status
			// filter regardless of caller-supplied value.
			const readDrafts = canReadDrafts(extra);
			const status = readDrafts ? args.status : "published";
			const listed = await ec.handleContentList(args.collection, {
				status,
				limit: args.limit,
				cursor: args.cursor,
				orderBy: args.orderBy,
				order: args.order,
				locale: args.locale,
			});
			// A published entry can still carry a pending draft.
			const result =
				listed.success && !readDrafts
					? { ...listed, data: toPublishedListView(listed.data) }
					: listed;
			if (result.success && args.markdown) {
				const payload = result.data;
				if (
					payload &&
					typeof payload === "object" &&
					"items" in payload &&
					Array.isArray(payload.items)
				) {
					await applyReadMarkdown(ec, args.collection, payload.items);
				}
			}
			return unwrap(result);
		},
	);

	server.registerTool(
		"content_get",
		{
			title: "Get Content",
			description:
				"Get a single content item by its ID or slug. Returns the full content data " +
				"including all field values, metadata, and a _rev token (omitted for callers " +
				"without content:read_drafts). content_update, " +
				"content_publish, content_unpublish and content_discard_draft require that " +
				"token, so read the item here before calling them.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug (e.g. 'posts', 'pages')"),
				id: z.string().describe("Content item ID (ULID) or slug"),
				locale: z
					.string()
					.optional()
					.describe(
						"Locale to scope slug lookup (e.g. 'fr'). Only affects slug resolution; IDs are globally unique.",
					),
				markdown: z
					.boolean()
					.optional()
					.describe(
						"Return rich text (portableText) fields as Markdown strings instead of Portable Text arrays (default false).",
					),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			const result = await ec.handleContentGet(args.collection, args.id, args.locale);
			if (!result.success) return unwrap(result);
			const readDrafts = canReadDrafts(extra);
			// Not-found, not forbidden, so subscribers can't enumerate draft IDs.
			if (!readDrafts && result.data.item.status !== "published") {
				return unwrap({
					success: false,
					error: { code: "NOT_FOUND", message: `Content item not found: ${args.id}` },
				});
			}
			// handleContentGet overlays the draft revision onto item.data and
			// moves the published values to item.liveData.
			const { _rev: _unusedRev, ...published } = result.data;
			const data = readDrafts
				? result.data
				: { ...published, item: toPublishedView(result.data.item) };
			if (args.markdown) {
				await applyReadMarkdown(ec, args.collection, [data.item]);
			}
			return unwrap({ success: true, data });
		},
	);

	server.registerTool(
		"content_create",
		{
			title: "Create Content",
			description:
				"Create a new content item in a collection. The 'data' object should " +
				"contain field values matching the collection's schema (use " +
				"schema_get_collection to check). For rich text (portableText) fields, " +
				"pass a Markdown string — converted to Portable Text automatically; prefer " +
				"this. Pass a Portable Text JSON array only for complex content Markdown " +
				"can't express (custom blocks, embeds). A slug is auto-generated if not " +
				"provided. Items are created as 'draft' by default — use content_publish " +
				"or pass status='published' to make them live. `seo` and `publishedAt` " +
				"can be set in the same call; `publishedAt` requires content:publish_any.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug (e.g. 'posts', 'pages')"),
				data: z
					.record(z.string(), z.unknown())
					.describe("Field values as key-value pairs matching the collection schema"),
				slug: z.string().optional().describe("URL slug (auto-generated from title if omitted)"),
				status: z
					.enum(["draft", "published"])
					.optional()
					.describe("Initial status (default 'draft'). Requires publish permission."),
				locale: z
					.string()
					.optional()
					.describe("Locale for this content (e.g. 'fr'). Defaults to default locale."),
				translationOf: z
					.string()
					.optional()
					.describe(
						"ID of the content item this is a translation of. Links items in the same translation group.",
					),
				migrateBlocks: z
					.boolean()
					.optional()
					.describe("Allow retained blocks to migrate to their type's active version"),
				replaceBlocks: z
					.boolean()
					.optional()
					.describe("Treat an entirely keyless blocks array as an explicit replacement"),
				bylines: z
					.array(contentBylineInputSchema)
					.optional()
					.describe(
						"Bylines to credit. Each entry references an existing byline by id (see byline_list / byline_create) with an optional roleLabel. The first entry becomes the primary byline.",
					),
				taxonomies: z
					.record(z.string(), z.array(z.string()))
					.optional()
					.describe(
						"Taxonomy term assignments as { taxonomyName: [termSlug, ...] }. Term slugs are resolved in the entry's locale. Call taxonomy_list to see available taxonomies and taxonomy_list_terms to look up slugs. Missing keys leave that taxonomy unchanged.",
					),
				// Reuse the REST schema so `canonical` is gated through `httpUrl`,
				// rejecting javascript:/data: URIs that would become stored XSS.
				seo: contentSeoInput
					.optional()
					.describe(
						"Per-content SEO metadata. Only valid for collections with SEO enabled (see schema_get_collection.hasSeo).",
					),
				publishedAt: contentDateTimeInputSchema
					.nullish()
					.describe(
						"Override the publication timestamp (ISO 8601). Requires content:publish_any permission. Useful for content migrations.",
					),
			}),
			annotations: { destructiveHint: false },
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.CONTRIBUTOR);
			const { emdash, userId, userRole } = getExtra(extra);
			const actor = { id: userId, role: userRole, source: "mcp" as const };

			// Writing publishedAt directly (including clearing to null) overwrites
			// historical record — gate behind publish_any, mirroring the REST POST
			// route and the MCP content_update tool.
			if (args.publishedAt !== undefined) {
				const user = { id: userId, role: userRole };
				if (!hasPermission(user, "content:publish_any")) {
					throw new EmDashAuthError(
						"Setting publishedAt requires content:publish_any permission",
						"INSUFFICIENT_PERMISSIONS",
					);
				}
			}

			// Creating a translation requires edit permission on the source item
			if (args.translationOf) {
				const source = await emdash.handleContentGetById(args.collection, args.translationOf);
				if (!source.success) return unwrap(source);
				requireOwnership(
					extra,
					extractContentAuthorId(source.data),
					"content:edit_own",
					"content:edit_any",
				);
			}

			const data = await convertWriteData(emdash, args.collection, args.data);

			// Publishing requires publish permission — create as draft then publish
			if (args.status === "published") {
				const user = { id: userId, role: userRole };
				if (!hasPermission(user, "content:publish_own")) {
					throw new EmDashAuthError(
						"Insufficient permissions: publishing requires content:publish_own",
						"INSUFFICIENT_PERMISSIONS",
					);
				}
				const result = await emdash.handleContentCreate(args.collection, {
					data,
					slug: args.slug,
					authorId: userId,
					locale: args.locale,
					translationOf: args.translationOf,
					bylines: args.bylines,
					taxonomies: args.taxonomies,
					migrateBlocks: args.migrateBlocks,
					replaceBlocks: args.replaceBlocks,
					seo: args.seo,
					publishedAt: args.publishedAt,
					actor,
				});
				if (!result.success) return unwrap(result);
				const itemId = extractContentId(result.data);
				if (itemId) {
					return unwrapAndInvalidate(
						extra,
						await emdash.handleContentPublish(args.collection, itemId, {
							publishedAt: args.publishedAt ?? undefined,
							actor: { ...actor, source: "mcp" },
							origin: { source: "mcp" },
						}),
						[args.collection, itemId],
						true,
					);
				}
				return unwrap(result);
			}

			return unwrap(
				await emdash.handleContentCreate(args.collection, {
					data,
					slug: args.slug,
					authorId: userId,
					locale: args.locale,
					translationOf: args.translationOf,
					bylines: args.bylines,
					taxonomies: args.taxonomies,
					migrateBlocks: args.migrateBlocks,
					replaceBlocks: args.replaceBlocks,
					seo: args.seo,
					publishedAt: args.publishedAt,
					actor,
				}),
			);
		},
	);

	server.registerTool(
		"content_update",
		{
			title: "Update Content",
			description:
				"Update an existing content item. Only include fields you want to change " +
				"in the 'data' object — unspecified fields are left unchanged. Rich text " +
				"(portableText) fields accept a Markdown string (recommended, converted " +
				"automatically); use a Portable Text JSON array only for complex content " +
				"Markdown can't express (custom blocks, embeds). Requires the _rev " +
				"token from content_get, so read the item before updating it: the " +
				"update fails if the item changed since that read. When status is not " +
				"set, a change to a published item is staged as a draft, so the " +
				"response shows the new values while the live version keeps the old " +
				"ones until content_publish. " +
				"`seo` and `bylines` are persisted alongside the field updates in a " +
				"single transaction. `publishedAt` requires the content:publish_any " +
				"permission and is useful for migrations or correcting historical dates.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z
					.string()
					.optional()
					.describe(
						"Locale to scope slug lookup (e.g. 'fr'). Only affects slug resolution; IDs are globally unique.",
					),
				data: z
					.record(z.string(), z.unknown())
					.optional()
					.describe("Field values to update (only include changed fields)"),
				slug: z.string().optional().describe("New URL slug"),
				status: z
					.enum(["draft", "published"])
					.optional()
					.describe(
						"New status. Setting to 'published' requires publish permission. Setting to 'draft' unpublishes the item and also requires publish permission.",
					),
				// Reuse the REST schema rather than redefining inline. The REST schema's
				// `canonical` field is gated through `httpUrl` (validates the URL parses
				// AND has an http(s) scheme) which rejects javascript:/data: URIs that
				// would otherwise become stored XSS in the rendered <link rel="canonical">.
				// Inlining a looser shape here would let MCP callers bypass that.
				seo: contentSeoInput
					.optional()
					.describe(
						"Per-content SEO metadata. Only valid for collections with SEO enabled (see schema_get_collection.hasSeo). Fields not included are left unchanged; pass null to clear.",
					),
				bylines: z
					.array(contentBylineInputSchema)
					.optional()
					.describe(
						"Replace the byline list for this item. The first entry becomes the primary byline. Pass an empty array to clear all bylines.",
					),
				taxonomies: z
					.record(z.string(), z.array(z.string()))
					.optional()
					.describe(
						"Replace taxonomy term assignments as { taxonomyName: [termSlug, ...] }. Term slugs are resolved in the entry's locale. Only named taxonomies are touched; other taxonomies are left unchanged. Pass an empty array to clear a taxonomy.",
					),
				publishedAt: contentDateTimeInputSchema
					.nullish()
					.describe(
						"Override the publication timestamp (ISO 8601). Requires content:publish_any permission. Pass null to clear. Useful for content migrations.",
					),
				migrateBlocks: z
					.boolean()
					.optional()
					.describe("Allow existing blocks to migrate to their type's active version"),
				replaceBlocks: z
					.boolean()
					.optional()
					.describe("Treat an entirely keyless blocks array as an explicit replacement"),
				_rev: z.string({ error: REV_MISSING_ERROR }).describe(REV_PARAM_DESCRIPTION),
				overrideLock: z.boolean().optional().describe(OVERRIDE_LOCK_PARAM_DESCRIPTION),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.CONTRIBUTOR);
			const { emdash, userId, userRole } = getExtra(extra);
			const actor = { id: userId, role: userRole, source: "mcp" as const };

			// Fetch item to check ownership
			const existing = await emdash.handleContentGetForWrite(args.collection, args.id, args.locale);
			if (!existing.success) {
				return unwrap(existing);
			}
			const ownerId = extractContentAuthorId(existing.data);
			if (
				!entryEditAccess(
					{ id: userId, role: userRole },
					{ authorId: ownerId, status: extractContentStatus(existing.data) },
				)
			) {
				throw new EmDashAuthError(
					"Insufficient permissions for this operation",
					"INSUFFICIENT_PERMISSIONS",
				);
			}

			const data = args.data
				? await convertWriteData(emdash, args.collection, args.data)
				: args.data;

			// Writing publishedAt directly (incl. clearing to null) overwrites
			// historical record — gate behind publish_any, mirroring the REST PUT
			// route. Status-driven publishes are gated separately below.
			if (args.publishedAt !== undefined) {
				const user = { id: userId, role: userRole };
				if (!hasPermission(user, "content:publish_any")) {
					throw new EmDashAuthError(
						"Setting publishedAt requires content:publish_any permission",
						"INSUFFICIENT_PERMISSIONS",
					);
				}
			}

			const resolvedId = extractContentId(existing.data) ?? args.id;

			if (args.status !== undefined) {
				requireOwnership(extra, ownerId, "content:publish_own", "content:publish_any");
			}

			const locked = await refuseLockedEntry(extra, args.collection, resolvedId, args.overrideLock);
			if (locked) return locked;

			// Status transitions route through dedicated handlers for proper revision management
			if (args.status === "published") {
				let rev: string | undefined = args._rev;
				let savedRev: string | undefined;
				let liveChanged = false;
				if (
					args.data ||
					args.slug ||
					args.seo !== undefined ||
					args.bylines !== undefined ||
					args.taxonomies !== undefined ||
					args.publishedAt !== undefined
				) {
					const updateResult = await emdash.handleContentUpdate(args.collection, resolvedId, {
						data,
						slug: args.slug,
						actor,
						locale: args.locale,
						seo: args.seo,
						bylines: args.bylines,
						taxonomies: args.taxonomies,
						publishedAt: args.publishedAt,
						migrateBlocks: args.migrateBlocks,
						replaceBlocks: args.replaceBlocks,
						_rev: args._rev,
					});
					if (!updateResult.success) return unwrap(updateResult);
					liveChanged = updateResult.liveContentChanged !== false;
					savedRev = extractContentRev(updateResult.data);
					rev = savedRev;
				}
				return unwrapAndInvalidate(
					extra,
					afterSavedFields(
						await emdash.handleContentPublish(args.collection, resolvedId, {
							_rev: rev,
							actor: { ...actor, source: "mcp" },
							origin: { source: "mcp" },
						}),
						savedRev,
						"publish",
					),
					[args.collection, resolvedId],
					liveChanged,
				);
			}

			if (args.status === "draft") {
				let rev: string | undefined = args._rev;
				let savedRev: string | undefined;
				let liveChanged = false;
				if (
					args.data ||
					args.slug ||
					args.seo !== undefined ||
					args.bylines !== undefined ||
					args.taxonomies !== undefined ||
					args.publishedAt !== undefined
				) {
					const updateResult = await emdash.handleContentUpdate(args.collection, resolvedId, {
						data,
						slug: args.slug,
						actor,
						locale: args.locale,
						seo: args.seo,
						bylines: args.bylines,
						taxonomies: args.taxonomies,
						publishedAt: args.publishedAt,
						migrateBlocks: args.migrateBlocks,
						replaceBlocks: args.replaceBlocks,
						_rev: args._rev,
					});
					if (!updateResult.success) return unwrap(updateResult);
					liveChanged = updateResult.liveContentChanged !== false;
					savedRev = extractContentRev(updateResult.data);
					rev = savedRev;
				}
				return unwrapAndInvalidate(
					extra,
					afterSavedFields(
						await emdash.handleContentUnpublish(args.collection, resolvedId, {
							_rev: rev,
							actor: { ...actor, source: "mcp" },
							origin: { source: "mcp" },
						}),
						savedRev,
						"unpublish",
					),
					[args.collection, resolvedId],
					liveChanged,
				);
			}

			const result = await emdash.handleContentUpdate(args.collection, resolvedId, {
				data,
				slug: args.slug,
				actor,
				locale: args.locale,
				seo: args.seo,
				bylines: args.bylines,
				taxonomies: args.taxonomies,
				publishedAt: args.publishedAt,
				migrateBlocks: args.migrateBlocks,
				replaceBlocks: args.replaceBlocks,
				_rev: args._rev,
			});
			if (result.liveContentChanged === false) return unwrap(result);
			return unwrapAndInvalidate(extra, result, [args.collection, resolvedId]);
		},
	);

	server.registerTool(
		"content_delete",
		{
			title: "Delete Content (Trash)",
			description:
				"Soft-delete a content item by moving it to the trash. The item can be " +
				"restored later with content_restore, or permanently deleted with " +
				"content_permanent_delete.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z.string().optional().describe(SLUG_LOCALE_PARAM_DESCRIPTION),
				overrideLock: z.boolean().optional().describe(OVERRIDE_LOCK_PARAM_DESCRIPTION),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.AUTHOR);
			const { emdash: ec, userId, userRole } = getExtra(extra);

			// Fetch item to check ownership
			const existing = await ec.handleContentGetForWrite(args.collection, args.id, args.locale);
			if (!existing.success) {
				return unwrap(existing);
			}
			requireOwnership(
				extra,
				extractContentAuthorId(existing.data),
				"content:delete_own",
				"content:delete_any",
			);

			const resolvedId = extractContentId(existing.data) ?? args.id;
			const locked = await refuseLockedEntry(extra, args.collection, resolvedId, args.overrideLock);
			if (locked) return locked;
			return unwrapAndInvalidate(
				extra,
				await ec.handleContentDelete(args.collection, resolvedId, {
					actor: { id: userId, role: userRole, source: "mcp" },
				}),
				[args.collection, resolvedId],
			);
		},
	);

	server.registerTool(
		"content_restore",
		{
			title: "Restore Content",
			description:
				"Restore a soft-deleted content item from the trash. It comes back as a draft " +
				"with no schedule, even if it was published or scheduled before it was trashed.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z.string().optional().describe(SLUG_LOCALE_PARAM_DESCRIPTION),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.AUTHOR);
			const { emdash: ec, userId, userRole } = getExtra(extra);

			// Fetch trashed item to check ownership
			const existing = await ec.handleContentGetForWrite(args.collection, args.id, args.locale, {
				includeTrashed: true,
			});
			if (!existing.success) {
				return unwrap(existing);
			}
			requireOwnership(
				extra,
				extractContentAuthorId(existing.data),
				"content:edit_own",
				"content:edit_any",
			);

			const resolvedId = extractContentId(existing.data) ?? args.id;
			return unwrapAndInvalidate(
				extra,
				await ec.handleContentRestore(args.collection, resolvedId, {
					actor: { id: userId, role: userRole, source: "mcp" },
				}),
				[args.collection, resolvedId],
			);
		},
	);

	server.registerTool(
		"content_permanent_delete",
		{
			title: "Permanently Delete Content",
			description:
				"Permanently and irreversibly delete a trashed content item. The item " +
				"must be in the trash first (use content_delete). This cannot be undone.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z.string().optional().describe(SLUG_LOCALE_PARAM_DESCRIPTION),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.ADMIN);
			const { emdash: ec, userId, userRole } = getExtra(extra);
			const existing = await ec.handleContentGetForWrite(args.collection, args.id, args.locale, {
				includeTrashed: true,
			});
			if (!existing.success) return unwrap(existing);
			const resolvedId = extractContentId(existing.data) ?? args.id;
			return unwrapAndInvalidate(
				extra,
				await ec.handleContentPermanentDelete(args.collection, resolvedId, {
					id: userId,
					role: userRole,
					source: "mcp",
				}),
				[args.collection, resolvedId],
			);
		},
	);

	server.registerTool(
		"content_publish",
		{
			title: "Publish Content",
			description:
				"Publish a content item, making it live on the site. Creates a published " +
				"revision from the current draft. Further edits create a new draft without " +
				"affecting the live version until re-published. Pass `publishedAt` to " +
				"backdate (e.g. when migrating content from another CMS) — this requires " +
				"the content:publish_any permission. Without `publishedAt`, the existing " +
				"`published_at` is preserved on re-publish (idempotent) and falls back to " +
				"the current time on first publish.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z.string().optional().describe(SLUG_LOCALE_PARAM_DESCRIPTION),
				_rev: z.string({ error: REV_MISSING_ERROR }).describe(REV_PARAM_DESCRIPTION),
				publishedAt: contentDateTimeInputSchema
					.optional()
					.describe(
						"Override publication timestamp (ISO 8601). Requires content:publish_any permission. Useful when importing content with original publish dates.",
					),
				overrideLock: z.boolean().optional().describe(OVERRIDE_LOCK_PARAM_DESCRIPTION),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.AUTHOR);
			const { emdash, userId, userRole } = getExtra(extra);

			// Fetch item to check ownership
			const existing = await emdash.handleContentGetForWrite(args.collection, args.id, args.locale);
			if (!existing.success) {
				return unwrap(existing);
			}
			const ownerId = extractContentAuthorId(existing.data);
			requireOwnership(extra, ownerId, "content:publish_own", "content:publish_any");

			// Backdating overwrites historical record — gate behind publish_any
			// regardless of ownership (mirrors the REST PUT route's publishedAt gate).
			if (args.publishedAt !== undefined) {
				const user = { id: userId, role: userRole };
				if (!hasPermission(user, "content:publish_any")) {
					throw new EmDashAuthError(
						"Setting publishedAt requires content:publish_any permission",
						"INSUFFICIENT_PERMISSIONS",
					);
				}
			}

			const resolvedId = extractContentId(existing.data) ?? args.id;
			const locked = await refuseLockedEntry(extra, args.collection, resolvedId, args.overrideLock);
			if (locked) return locked;
			return unwrapAndInvalidate(
				extra,
				await emdash.handleContentPublish(args.collection, resolvedId, {
					publishedAt: args.publishedAt,
					_rev: args._rev,
					actor: { id: userId, role: userRole, source: "mcp" },
					origin: { source: "mcp" },
				}),
				[args.collection, resolvedId],
			);
		},
	);

	server.registerTool(
		"content_unpublish",
		{
			title: "Unpublish Content",
			description:
				"Unpublish a content item, reverting it to draft status. It will no " +
				"longer be visible on the live site, but its content and publication date are preserved. " +
				"Any pending schedule is cancelled.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z.string().optional().describe(SLUG_LOCALE_PARAM_DESCRIPTION),
				_rev: z.string({ error: REV_MISSING_ERROR }).describe(REV_PARAM_DESCRIPTION),
				overrideLock: z.boolean().optional().describe(OVERRIDE_LOCK_PARAM_DESCRIPTION),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.AUTHOR);
			const { emdash: ec, userId, userRole } = getExtra(extra);

			// Fetch item to check ownership
			const existing = await ec.handleContentGetForWrite(args.collection, args.id, args.locale);
			if (!existing.success) {
				return unwrap(existing);
			}
			requireOwnership(
				extra,
				extractContentAuthorId(existing.data),
				"content:publish_own",
				"content:publish_any",
			);

			const resolvedId = extractContentId(existing.data) ?? args.id;
			const locked = await refuseLockedEntry(extra, args.collection, resolvedId, args.overrideLock);
			if (locked) return locked;
			return unwrapAndInvalidate(
				extra,
				await ec.handleContentUnpublish(args.collection, resolvedId, {
					_rev: args._rev,
					actor: { id: userId, role: userRole, source: "mcp" },
					origin: { source: "mcp" },
				}),
				[args.collection, resolvedId],
			);
		},
	);

	server.registerTool(
		"content_schedule",
		{
			title: "Schedule Content",
			description:
				"Schedule a content item for future publication. It will be automatically " +
				"published at the specified date/time. The scheduledAt value must be an " +
				"ISO 8601 datetime string in the future (e.g. '2025-06-01T09:00:00Z').",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z.string().optional().describe(SLUG_LOCALE_PARAM_DESCRIPTION),
				_rev: z.string({ error: REV_MISSING_ERROR }).describe(REV_PARAM_DESCRIPTION),
				scheduledAt: contentDateTimeInputSchema.describe(
					"ISO 8601 datetime for publication (e.g. '2025-06-01T09:00:00Z')",
				),
				overrideLock: z.boolean().optional().describe(OVERRIDE_LOCK_PARAM_DESCRIPTION),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.AUTHOR);
			const { emdash: ec, userId, userRole } = getExtra(extra);

			// Fetch item to check ownership
			const existing = await ec.handleContentGetForWrite(args.collection, args.id, args.locale);
			if (!existing.success) {
				return unwrap(existing);
			}
			requireOwnership(
				extra,
				extractContentAuthorId(existing.data),
				"content:publish_own",
				"content:publish_any",
			);

			const resolvedId = extractContentId(existing.data) ?? args.id;
			const locked = await refuseLockedEntry(extra, args.collection, resolvedId, args.overrideLock);
			if (locked) return locked;
			return unwrapAndInvalidate(
				extra,
				await ec.handleContentSchedule(args.collection, resolvedId, args.scheduledAt, {
					_rev: args._rev,
					actor: { id: userId, role: userRole, source: "mcp" },
					origin: { source: "mcp" },
				}),
				[args.collection, resolvedId],
			);
		},
	);

	server.registerTool(
		"content_unschedule",
		{
			title: "Cancel Scheduled Publication",
			description:
				"Cancel a previously scheduled publication. Scheduled drafts return to draft status; " +
				"published items stay published. The scheduledAt timestamp is cleared. Idempotent — " +
				"calling on an item that isn't scheduled is a no-op.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z.string().optional().describe(SLUG_LOCALE_PARAM_DESCRIPTION),
				overrideLock: z.boolean().optional().describe(OVERRIDE_LOCK_PARAM_DESCRIPTION),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.AUTHOR);
			const { emdash: ec, userId, userRole } = getExtra(extra);

			const existing = await ec.handleContentGetForWrite(args.collection, args.id, args.locale);
			if (!existing.success) {
				return unwrap(existing);
			}
			requireOwnership(
				extra,
				extractContentAuthorId(existing.data),
				"content:publish_own",
				"content:publish_any",
			);

			const resolvedId = extractContentId(existing.data) ?? args.id;
			const locked = await refuseLockedEntry(extra, args.collection, resolvedId, args.overrideLock);
			if (locked) return locked;
			return unwrapAndInvalidate(
				extra,
				await ec.handleContentUnschedule(args.collection, resolvedId, {
					actor: { id: userId, role: userRole, source: "mcp" },
				}),
				[args.collection, resolvedId],
			);
		},
	);

	server.registerTool(
		"content_compare",
		{
			title: "Compare Live vs Draft",
			description:
				"Compare the published (live) version of a content item with its current " +
				"draft. Returns both versions and a flag indicating whether there are " +
				"changes. Useful for reviewing unpublished edits before publishing.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			requireDraftAccess(extra);
			const ec = getEmDash(extra);
			return unwrap(await ec.handleContentCompare(args.collection, args.id));
		},
	);

	server.registerTool(
		"content_discard_draft",
		{
			title: "Discard Draft",
			description:
				"Discard the current draft revision. Published content reverts to its live " +
				"version; an item without a pending draft is unchanged.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z.string().optional().describe(SLUG_LOCALE_PARAM_DESCRIPTION),
				_rev: z.string({ error: REV_MISSING_ERROR }).describe(REV_PARAM_DESCRIPTION),
				overrideLock: z.boolean().optional().describe(OVERRIDE_LOCK_PARAM_DESCRIPTION),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.AUTHOR);
			const { emdash: ec, userId, userRole } = getExtra(extra);

			// Fetch item to check ownership
			const existing = await ec.handleContentGetForWrite(args.collection, args.id, args.locale);
			if (!existing.success) {
				return unwrap(existing);
			}
			requireOwnership(
				extra,
				extractContentAuthorId(existing.data),
				"content:edit_own",
				"content:edit_any",
			);

			const resolvedId = extractContentId(existing.data) ?? args.id;
			const locked = await refuseLockedEntry(extra, args.collection, resolvedId, args.overrideLock);
			if (locked) return locked;
			return unwrapAndInvalidate(
				extra,
				await ec.handleContentDiscardDraft(args.collection, resolvedId, {
					_rev: args._rev,
					actor: { id: userId, role: userRole, source: "mcp" },
				}),
				[args.collection, resolvedId],
			);
		},
	);

	server.registerTool(
		"content_list_trashed",
		{
			title: "List Trashed Content",
			description:
				"List soft-deleted content items in a collection's trash. These items " +
				"can be restored with content_restore or permanently deleted with " +
				"content_permanent_delete.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				limit: z.number().int().min(1).max(100).optional().describe("Max items (default 50)"),
				cursor: z.string().min(1).max(2048).optional().describe("Pagination cursor"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			requireDraftAccess(extra);
			const ec = getEmDash(extra);
			return unwrap(
				await ec.handleContentListTrashed(args.collection, {
					limit: args.limit,
					cursor: args.cursor,
				}),
			);
		},
	);

	server.registerTool(
		"content_duplicate",
		{
			title: "Duplicate Content",
			description:
				"Create a copy of an existing content item. The duplicate is created " +
				"as a draft with '(Copy)' appended to the title and an auto-generated slug.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug to duplicate"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.CONTRIBUTOR);
			const { emdash, userId } = getExtra(extra);
			const existing = await emdash.handleContentGetForWrite(args.collection, args.id);
			if (!existing.success) return unwrap(existing);
			requireOwnership(
				extra,
				extractContentAuthorId(existing.data),
				"content:edit_own",
				"content:edit_any",
			);
			const resolvedId = extractContentId(existing.data) ?? args.id;
			return unwrap(await emdash.handleContentDuplicate(args.collection, resolvedId, userId));
		},
	);

	server.registerTool(
		"content_translations",
		{
			title: "Get Content Translations",
			description:
				"Get all locale variants of a content item. Returns the translation group " +
				"and a summary of each locale version (id, locale, slug, status). Only " +
				"relevant when i18n is enabled on the site.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			const result = await ec.handleContentTranslations(args.collection, args.id);
			// Filter out non-published translations for users without draft
			// access so a subscriber can't enumerate locales that aren't yet live.
			// The requested entry is one of the translations; if it isn't
			// published, report it as not found so its id or slug can't be probed.
			if (result.success && !canReadDrafts(extra)) {
				const data =
					result.data && typeof result.data === "object"
						? // eslint-disable-next-line typescript/no-unsafe-type-assertion -- handler returns unknown data; narrowed by typeof check
							(result.data as Record<string, unknown>)
						: undefined;
				const translations = Array.isArray(data?.translations) ? data.translations : [];
				const filtered = translations.filter(isPublished);
				if (!filtered.some((t) => isEntry(t, args.id))) {
					return unwrap({
						success: false,
						error: { code: "NOT_FOUND", message: `Content item not found: ${args.id}` },
					});
				}
				return unwrap({
					success: true,
					data: { ...data, translations: filtered },
				});
			}
			return unwrap(result);
		},
	);

	// =====================================================================
	// Byline tools
	// =====================================================================

	server.registerTool(
		"byline_list",
		{
			title: "List Bylines",
			description:
				"List bylines (author/contributor credits) with optional filtering and " +
				"pagination. Bylines are standalone records referenced by content items; " +
				"use the returned id with content_create/content_update or byline_get. Use " +
				"the nextCursor value from the response to fetch the next page.",
			inputSchema: z.object({
				search: z.string().optional().describe("Filter by display name or slug substring"),
				isGuest: z.boolean().optional().describe("Filter by guest (true) or linked-user (false)"),
				userId: z.string().optional().describe("Filter to the byline linked to a CMS user ID"),
				locale: z.string().optional().describe("Filter by locale (omit for all)"),
				limit: z.number().int().min(1).max(100).optional().describe("Max items (default 50)"),
				cursor: z.string().min(1).max(2048).optional().describe("Pagination cursor"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { BylineRepository } = await import("../database/repositories/byline.js");
				const repo = new BylineRepository(ec.db);
				return jsonResult(
					await repo.findMany({
						search: args.search,
						isGuest: args.isGuest,
						userId: args.userId,
						locale: args.locale,
						limit: args.limit,
						cursor: args.cursor,
					}),
				);
			} catch (error) {
				return respondHandlerError(error, "BYLINE_LIST_ERROR");
			}
		},
	);

	server.registerTool(
		"byline_get",
		{
			title: "Get Byline",
			description:
				"Get a single byline by its ID, including bio, avatar, website, linked " +
				"user, and any custom fields.",
			inputSchema: z.object({
				id: z.string().describe("Byline ID"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { BylineRepository } = await import("../database/repositories/byline.js");
				const byline = await new BylineRepository(ec.db).findById(args.id);
				if (!byline) return respondError("NOT_FOUND", `Byline '${args.id}' not found`);
				return jsonResult(byline);
			} catch (error) {
				return respondHandlerError(error, "BYLINE_GET_ERROR");
			}
		},
	);

	server.registerTool(
		"byline_create",
		{
			title: "Create Byline",
			description:
				"Create a new byline (author/contributor credit). The slug must be unique " +
				"and contain only lowercase letters, digits, and hyphens. Link the byline " +
				"to a CMS user via userId, or leave it as a standalone guest credit. A " +
				"translation created with translationOf keeps the source's userId unless " +
				"you pass one; pass null to leave it unlinked. The returned id can then be " +
				"passed to content_create/content_update bylines.",
			inputSchema: z.object({ ...bylineCreateBody.shape }),
			annotations: { destructiveHint: false },
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleBylineCreate } = await import("../api/handlers/bylines.js");
				const result = await handleBylineCreate(ec.db, args);
				if (result.success) {
					await invalidateBylines();
					const byline = result.data;
					after(() => ec.hooks.runBylineAfterSave(byline, true));
				}
				return unwrap(result);
			} catch (error) {
				return respondHandlerError(error, "BYLINE_CREATE_ERROR");
			}
		},
	);

	server.registerTool(
		"byline_update",
		{
			title: "Update Byline",
			description:
				"Update an existing byline. Any field can be omitted to leave it " +
				"unchanged. Renaming the slug must not collide with another byline.",
			inputSchema: z.object({
				id: z.string().describe("Byline ID to update"),
				...bylineUpdateBody.shape,
			}),
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleBylineUpdate } = await import("../api/handlers/bylines.js");
				const { id, ...input } = args;
				const result = await handleBylineUpdate(ec.db, id, input);
				if (result.success) {
					await invalidateBylines();
					const byline = result.data;
					after(() => ec.hooks.runBylineAfterSave(byline, false));
				}
				return unwrap(result);
			} catch (error) {
				return respondHandlerError(error, "BYLINE_UPDATE_ERROR");
			}
		},
	);

	server.registerTool(
		"byline_delete",
		{
			title: "Delete Byline",
			description:
				"Permanently delete a byline. Any content crediting this byline loses the " +
				"association, and it is cleared as a primary byline where set.",
			inputSchema: z.object({
				id: z.string().describe("Byline ID to delete"),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { BylineRepository } = await import("../database/repositories/byline.js");
				const repo = new BylineRepository(ec.db);
				const existing = ec.hooks.hasHooks("byline:afterDelete")
					? await repo.findById(args.id)
					: null;
				const deleted = await repo.delete(args.id);
				if (!deleted) return respondError("NOT_FOUND", `Byline '${args.id}' not found`);
				await invalidateBylines();
				if (existing) after(() => ec.hooks.runBylineAfterDelete(existing));
				return jsonResult({ deleted: args.id });
			} catch (error) {
				return respondHandlerError(error, "BYLINE_DELETE_ERROR");
			}
		},
	);

	server.registerTool(
		"byline_translations",
		{
			title: "List Byline Translations",
			description:
				"Return every locale variant of a byline, identified via its shared translation_group.",
			inputSchema: z.object({
				id: z.string().describe("Byline id (or translation_group)"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { handleBylineTranslations } = await import("../api/handlers/bylines.js");
				return unwrap(await handleBylineTranslations(ec.db, args.id));
			} catch (error) {
				return respondHandlerError(error, "BYLINE_TRANSLATIONS_ERROR");
			}
		},
	);

	// =====================================================================
	// Schema tools
	// =====================================================================

	server.registerTool(
		"schema_list_collections",
		{
			title: "List Collections",
			description:
				"List all content collections defined in the CMS. Each collection " +
				"represents a content type (e.g. posts, pages, products) with its own " +
				"schema and database table. Returns slug, label, supported features, " +
				"and timestamps.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true },
		},
		async (_args, extra) => {
			requireScope(extra, "schema:read");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { SchemaRegistry } = await import("../schema/index.js");
				const registry = new SchemaRegistry(ec.db);
				const items = await registry.listCollections();
				return jsonResult({ items });
			} catch (error) {
				return respondHandlerError(error, "SCHEMA_LIST_ERROR");
			}
		},
	);

	server.registerTool(
		"schema_get_collection",
		{
			title: "Get Collection Schema",
			description:
				"Get detailed info about a collection including all field definitions. " +
				"Fields describe the data model: name, type (string, text, number, " +
				"boolean, datetime, portableText, image, reference, json, select, " +
				"multiSelect, slug, blocks), constraints, and validation rules. Blocks fields " +
				"include every allowed and retired block type version. Use this to " +
				"understand what data content_create and content_update expect. " +
				"resolvedEditorLayout says where each field shows in the content editor, " +
				"and its notShown says why a header part doesn't show; " +
				"editorLayout is the stored setting, present only when set.",
			inputSchema: z.object({
				slug: z
					.string()
					.describe(
						"Collection slug (e.g. 'posts'). Use schema_list_collections to see available slugs.",
					),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "schema:read");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { SchemaRegistry, expandCollectionBlockFields } = await import("../schema/index.js");
				const { withResolvedEditorLayout } = await import("../api/handlers/schema.js");
				const registry = new SchemaRegistry(ec.db);
				const collection = await registry.getCollectionWithFields(args.slug);
				if (!collection) {
					return respondError("NOT_FOUND", `Collection '${args.slug}' not found`);
				}
				const expanded = await expandCollectionBlockFields(ec.db, collection);
				return jsonResult(await withResolvedEditorLayout(ec.db, expanded, expanded.fields));
			} catch (error) {
				return respondHandlerError(error, "SCHEMA_GET_ERROR");
			}
		},
	);

	server.registerTool(
		"schema_list_block_types",
		{
			title: "List Block Types",
			description: "List every database-owned block type and all retained versions.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true },
		},
		async (_args, extra) => {
			requireScope(extra, "schema:read");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			const { handleBlockTypeList } = await import("../api/handlers/block-types.js");
			return unwrap(await handleBlockTypeList(ec.db));
		},
	);

	server.registerTool(
		"schema_get_block_type",
		{
			title: "Get Block Type",
			description: "Get one block type, including active, inactive, and historical versions.",
			inputSchema: z.object({ slug: z.string().describe("Block type slug") }),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "schema:read");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			const { handleBlockTypeGet } = await import("../api/handlers/block-types.js");
			return unwrap(await handleBlockTypeGet(ec.db, args.slug));
		},
	);

	server.registerTool(
		"schema_create_block_type",
		{
			title: "Create Block Type",
			description: "Create a block type with active version 1.",
			inputSchema: z.object(createBlockTypeBody.shape),
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			const { handleBlockTypeCreate } = await import("../api/handlers/block-types.js");
			return unwrap(await handleBlockTypeCreate(ec.db, args));
		},
	);

	server.registerTool(
		"schema_update_block_type",
		{
			title: "Update Block Type",
			description:
				"Update presentation or compatible fields in place. Set breaking to create an inactive retained version.",
			inputSchema: z.object({ slug: z.string(), ...updateBlockTypeBody.shape }),
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			const { slug, ...input } = args;
			const { handleBlockTypeUpdate } = await import("../api/handlers/block-types.js");
			return unwrap(await handleBlockTypeUpdate(ec.db, slug, input));
		},
	);

	server.registerTool(
		"schema_activate_block_type_version",
		{
			title: "Activate Block Type Version",
			description: "Make a retained version the active version used by newly created blocks.",
			inputSchema: z.object({
				slug: z.string(),
				version: z.number().int().positive(),
				expectedFingerprint: z.string().min(1),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			const { handleBlockTypeVersionActivate } = await import("../api/handlers/block-types.js");
			return unwrap(
				await handleBlockTypeVersionActivate(
					ec.db,
					args.slug,
					args.version,
					args.expectedFingerprint,
				),
			);
		},
	);

	server.registerTool(
		"schema_create_collection",
		{
			title: "Create Collection",
			description:
				"Create a new content collection (content type). This creates a database " +
				"table and schema definition. The slug must be lowercase alphanumeric " +
				"with underscores, starting with a letter. Supports: 'drafts' (draft/" +
				"publish workflow), 'revisions' (version history), 'preview' (live " +
				"preview), 'no-scheduling' (disables timed publishing, which is otherwise allowed), " +
				"'search' (full-text indexing), " +
				"and 'seo' (SEO metadata).",
			inputSchema: z.object({
				slug: z
					.string()
					.regex(COLLECTION_SLUG_PATTERN)
					.describe("Unique identifier (lowercase letters, numbers, underscores)"),
				label: z.string().describe("Display name (plural, e.g. 'Blog Posts')"),
				labelSingular: z.string().optional().describe("Singular display name (e.g. 'Blog Post')"),
				description: z.string().optional().describe("Description of this collection"),
				icon: createCollectionBody.shape.icon.describe("Icon name for the admin UI"),
				supports: createCollectionBody.shape.supports.describe(
					"Collection capabilities and opt-outs (default: ['drafts', 'revisions']); scheduling is allowed unless 'no-scheduling' is present",
				),
				routable: createCollectionBody.shape.routable.describe(
					"Require a slug before publishing (default: true)",
				),
				editLocking: createCollectionBody.shape.editLocking.describe(
					"Take an edit lock when an entry is opened (default: true)",
				),
				group: createCollectionBody.shape.group.describe(
					"Admin sidebar folder shared with other collections of the same group",
				),
				editorLayout: createCollectionBody.shape.editorLayout,
				resolvedEditorLayout: createCollectionBody.shape.resolvedEditorLayout,
			}),
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			try {
				const { handleSchemaCollectionCreate } = await import("../api/handlers/schema.js");
				const result = await handleSchemaCollectionCreate(ec.db, args);
				if (!result.success) return unwrap(result);
				ec.invalidateUrlPatternCache();
				return jsonResult(result.data.item);
			} catch (error) {
				return respondHandlerError(error, "SCHEMA_CREATE_ERROR");
			}
		},
	);

	server.registerTool(
		"schema_delete_collection",
		{
			title: "Delete Collection",
			description:
				"Delete a collection and its database table. This is irreversible and " +
				"deletes all content in the collection. Use with extreme caution.",
			inputSchema: z.object({
				slug: z.string().describe("Collection slug to delete"),
				force: z
					.boolean()
					.optional()
					.describe("Force deletion even if the collection has content (default false)"),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			try {
				const { SchemaRegistry } = await import("../schema/index.js");
				const registry = new SchemaRegistry(ec.db);
				await registry.deleteCollection(args.slug, { force: args.force });
				ec.invalidateUrlPatternCache();
				return jsonResult({ deleted: args.slug });
			} catch (error) {
				return respondHandlerError(error, "SCHEMA_DELETE_ERROR");
			}
		},
	);

	server.registerTool(
		"schema_update_collection",
		{
			title: "Update Collection",
			description:
				"Update an existing collection without deleting its table, fields, or content. " +
				"Only provided settings change; omitted settings keep their current values. " +
				"The collection slug cannot be changed. The response includes resolvedEditorLayout. " +
				EDITOR_LAYOUT_GUIDANCE,
			inputSchema: schemaUpdateCollectionToolSchema,
			annotations: { destructiveHint: false },
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			const { slug, ...input } = args;
			try {
				const { handleSchemaCollectionUpdate } = await import("../api/handlers/schema.js");
				const result = await handleSchemaCollectionUpdate(ec.db, slug, input);
				if (result.success) ec.invalidateUrlPatternCache();
				return unwrap(result);
			} catch (error) {
				return respondHandlerError(error, "SCHEMA_UPDATE_ERROR");
			}
		},
	);

	server.registerTool(
		"schema_create_field",
		{
			title: "Add Field to Collection",
			description:
				"Add a new field to a collection's schema. This adds a column to the " +
				"database table. Field types: string (short text), text (long text), " +
				"url (web address), number (decimal), integer, boolean, datetime, select (single choice), " +
				"multiSelect (multiple), portableText (rich text), image, file, " +
				"reference (link to another collection), json, slug (URL-safe id), repeater, or blocks. " +
				"For select/multiSelect, provide choices in validation.options array.",
			inputSchema: schemaCreateFieldToolSchema,
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			try {
				const { handleSchemaFieldCreate } = await import("../api/handlers/schema.js");
				const { collection, ...input } = args;
				// Older MCP clients supplied the reference target in widget options.
				if (
					input.type === "reference" &&
					!input.validation?.relation &&
					!input.validation?.targetCollection &&
					typeof input.options?.collection === "string"
				) {
					input.validation = { ...input.validation, targetCollection: input.options.collection };
				}
				const result = await handleSchemaFieldCreate(ec.db, collection, input);
				return result.success ? jsonResult(result.data.item) : unwrap(result);
			} catch (error) {
				return respondHandlerError(error, "FIELD_CREATE_ERROR");
			}
		},
	);

	server.registerTool(
		"schema_delete_field",
		{
			title: "Remove Field from Collection",
			description:
				"Remove a field from a collection. This drops the column from the " +
				"database table and deletes all data in that field. Irreversible.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				fieldSlug: z.string().describe("Field slug to remove"),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			try {
				const { SchemaRegistry } = await import("../schema/index.js");
				const registry = new SchemaRegistry(ec.db);
				await registry.deleteField(args.collection, args.fieldSlug);
				return jsonResult({ deleted: args.fieldSlug, collection: args.collection });
			} catch (error) {
				return respondHandlerError(error, "FIELD_DELETE_ERROR");
			}
		},
	);

	server.registerTool(
		"schema_update_field",
		{
			title: "Update Field",
			description:
				"Update an existing field without deleting its column or stored values. Only " +
				"provided settings change; omitted settings keep their current values. Changes " +
				"that require a content or column migration are rejected with migration guidance.",
			inputSchema: schemaUpdateFieldToolSchema,
			annotations: { destructiveHint: false },
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			const { collection, fieldSlug, ...input } = args;
			try {
				const { handleSchemaFieldUpdate } = await import("../api/handlers/schema.js");
				return unwrap(await handleSchemaFieldUpdate(ec.db, collection, fieldSlug, input));
			} catch (error) {
				return respondHandlerError(error, "SCHEMA_FIELD_UPDATE_ERROR");
			}
		},
	);

	server.registerTool(
		"schema_reorder_fields",
		{
			title: "Reorder Fields",
			description:
				"Set a collection's field order using ordered field slugs. The content editor follows it " +
				"for fields the collection's editorLayout doesn't place; to arrange the editor, set " +
				"editorLayout with schema_update_collection.",
			inputSchema: z.object({
				...fieldReorderBody.shape,
				collection: z.string().describe("Collection slug"),
				fieldSlugs: fieldReorderBody.shape.fieldSlugs.describe("Field slugs in the desired order"),
			}),
			annotations: { destructiveHint: false },
		},
		async (args, extra) => {
			requireScope(extra, "schema:write");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			try {
				const { handleSchemaFieldReorder } = await import("../api/handlers/schema.js");
				return unwrap(await handleSchemaFieldReorder(ec.db, args.collection, args.fieldSlugs));
			} catch (error) {
				return respondHandlerError(error, "SCHEMA_FIELD_REORDER_ERROR");
			}
		},
	);

	// =====================================================================
	// Media tools
	// =====================================================================

	server.registerTool(
		"media_list",
		{
			title: "List Media",
			description:
				"List uploaded media files (images, documents, etc.) with optional MIME " +
				"type filtering and pagination. Returns file metadata including filename, " +
				"URL, dimensions, and alt text.",
			inputSchema: z.object({
				mimeType: z
					.string()
					.optional()
					.describe("Filter by MIME type prefix (e.g. 'image/', 'application/pdf')"),
				limit: z.number().int().min(1).max(100).optional().describe("Max items (default 50)"),
				cursor: z.string().min(1).max(2048).optional().describe("Pagination cursor"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "media:read");
			const ec = getEmDash(extra);
			return unwrap(
				await ec.handleMediaList({
					mimeType: args.mimeType,
					limit: args.limit,
					cursor: args.cursor,
				}),
			);
		},
	);

	server.registerTool(
		"media_create",
		{
			title: "Confirm Signed Media Upload",
			description:
				"Confirm a file after uploading it with a signed URL obtained from " +
				"POST /_emdash/api/media/upload-url. `storageKey` must be the key returned " +
				"for the same user. Confirmation checks that the stored file exists and " +
				"matches the size fixed when the URL was issued, then makes it available " +
				"through media_list / media_get. The confirmed item is stored under a new " +
				"key, so reference the storageKey and url of the returned item, not the " +
				"key passed in. To upload through MCP, use media_upload instead.",
			inputSchema: z.object({
				storageKey: z.string().describe("Storage key returned by the signed upload URL request"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "media:write");
			requireRole(extra, Role.AUTHOR);
			const { emdash, userId, userRole } = getExtra(extra);
			return unwrap(
				await emdash.handleMediaRegisterUpload(
					{
						storageKey: args.storageKey,
						authorId: userId,
					},
					{ id: userId, role: userRole, source: "mcp" },
				),
			);
		},
	);

	server.registerTool(
		"media_upload",
		{
			title: "Upload Media",
			description:
				"Upload a media file from base64-encoded data and " +
				"register it in the media library. Returns the media item with id, " +
				"storageKey, and url — ready to reference from content fields (e.g. " +
				"featured_image) via content_create / content_update. Uploads are " +
				"deduplicated by content hash: re-uploading identical bytes returns " +
				"the existing item with deduplicated: true. Subject to the global " +
				"upload MIME allowlist and the configured maximum upload size.",
			inputSchema: z.object({
				filename: z.string().min(1).describe("Filename including extension (e.g. 'cover.png')"),
				base64: z.string().describe("Base64-encoded file contents."),
				contentType: z
					.string()
					.regex(CONTENT_TYPE_RE, "Invalid content type")
					.describe("MIME type (e.g. 'image/png')."),
				alt: z.string().optional().describe("Alt text for accessibility"),
				caption: z
					.string()
					.optional()
					.describe("Caption stored on the media record, such as the credit"),
			}),
			annotations: { destructiveHint: false },
		},
		async (args, extra) => {
			requireScope(extra, "media:write");
			requireRole(extra, Role.CONTRIBUTOR);
			const { emdash, userId, userRole } = getExtra(extra);
			if (!emdash.storage) {
				return respondError("NO_STORAGE", "Storage not configured");
			}
			try {
				return unwrap(
					await emdash.handleMediaUpload(
						{
							filename: args.filename,
							base64: args.base64,
							contentType: args.contentType,
							alt: args.alt,
							caption: args.caption,
							authorId: userId,
							maxUploadSize: emdash.config.maxUploadSize,
						},
						{ id: userId, role: userRole, source: "mcp" },
					),
				);
			} catch (error) {
				return respondHandlerError(error, "UPLOAD_ERROR");
			}
		},
	);

	server.registerTool(
		"media_get",
		{
			title: "Get Media Item",
			description:
				"Get details of a single media file by its ID. Returns metadata " +
				"including filename, MIME type, size, dimensions, alt text, and URL.",
			inputSchema: z.object({
				id: z.string().describe("Media item ID"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "media:read");
			const ec = getEmDash(extra);
			return unwrap(await ec.handleMediaGet(args.id));
		},
	);

	server.registerTool(
		"media_update",
		{
			title: "Update Media Metadata",
			description:
				"Update the metadata of an uploaded media file. You can change the " +
				"alt text, caption, and dimensions. The file itself cannot be changed.",
			inputSchema: z.object({
				id: z.string().describe("Media item ID"),
				alt: z.string().optional().describe("Alt text for accessibility"),
				caption: z.string().optional().describe("Caption text"),
				width: z.number().int().optional().describe("Image width in pixels"),
				height: z.number().int().optional().describe("Image height in pixels"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "media:write");
			requireRole(extra, Role.AUTHOR);
			const ec = getEmDash(extra);

			// Fetch media item for ownership check
			const existing = await ec.handleMediaGet(args.id);
			if (!existing.success) {
				return unwrap(existing);
			}
			const authorId = existing.data.item.authorId ?? "";
			requireOwnership(extra, authorId, "media:edit_own", "media:edit_any");

			return unwrap(
				await ec.handleMediaUpdate(args.id, {
					alt: args.alt,
					caption: args.caption,
					width: args.width,
					height: args.height,
				}),
			);
		},
	);

	server.registerTool(
		"media_delete",
		{
			title: "Delete Media",
			description:
				"Permanently delete an uploaded media file. Removes the database record " +
				"and the file from storage. Content referencing this media will have " +
				"broken references. Cannot be undone.",
			inputSchema: z.object({
				id: z.string().describe("Media item ID"),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "media:write");
			requireRole(extra, Role.AUTHOR);
			const ec = getEmDash(extra);

			// Fetch media item for ownership check
			const existing = await ec.handleMediaGet(args.id);
			if (!existing.success) {
				return unwrap(existing);
			}
			const authorId = existing.data.item.authorId ?? "";
			requireOwnership(extra, authorId, "media:delete_own", "media:delete_any");

			const result = await ec.handleMediaDelete(args.id);
			if (
				result.success &&
				result.data?.storageDeleted &&
				isRouteCachedMedia(result.data.storageKey, result.data.mimeType)
			) {
				await invalidateRouteCache(getExtra(extra).cache, [mediaCacheTag(result.data.storageKey)]);
			}
			return unwrap(result);
		},
	);

	server.registerTool(
		"media_usage_repair",
		{
			title: "Repair Media Usage Index",
			description:
				"Repair content media usage indexes for one collection or every collection. " +
				"Returns complete, partial, failed, or stale status; inspect the structured result.",
			inputSchema: mediaUsageRepairToolSchema,
		},
		async (args, extra) => {
			requireScope(extra, "admin");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);

			let input: MediaUsageRepairRequest;
			if (args.scope === "collection") {
				if (args.collection === undefined) {
					return respondError(
						"VALIDATION_ERROR",
						"Collection is required when scope is collection",
					);
				}
				input = { scope: "collection", collection: args.collection };
			} else {
				input = { scope: "all" };
			}

			try {
				const { handleMediaUsageRepair } = await import("../api/handlers/media-usage.js");
				return unwrap(await handleMediaUsageRepair(ec.db, input));
			} catch (error) {
				return respondHandlerError(error, "MEDIA_USAGE_REPAIR_ERROR");
			}
		},
	);

	// =====================================================================
	// Search tool
	// =====================================================================

	server.registerTool(
		"search",
		{
			title: "Search Content",
			description:
				"Full-text search across content collections. Searches indexed fields " +
				"for matching content. Collections must have 'search' in their supports " +
				"list and fields must be marked as searchable. Returns collection, item " +
				"ID, title, excerpt, and relevance score.",
			inputSchema: z.object({
				query: z.string().describe("Search query text"),
				collections: z
					.array(z.string())
					.optional()
					.describe("Limit search to specific collection slugs (all if omitted)"),
				locale: z
					.string()
					.optional()
					.describe("Filter results by locale (omit to search all locales)"),
				limit: z.number().int().min(1).max(50).optional().describe("Max results (default 20)"),
				cursor: z
					.string()
					.min(1)
					.max(2048)
					.optional()
					.describe("Pagination cursor from a previous response"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { searchWithDb } = await import("../search/index.js");
				await ec.ensureSearchHealthy?.();
				const results = await searchWithDb(ec.db, args.query, {
					collections: args.collections,
					locale: args.locale,
					limit: args.limit,
					cursor: args.cursor,
				});
				return jsonResult(results);
			} catch (error) {
				return respondHandlerError(error, "SEARCH_ERROR");
			}
		},
	);

	// =====================================================================
	// Taxonomy tools
	// =====================================================================

	server.registerTool(
		"taxonomy_list",
		{
			title: "List Taxonomies",
			description:
				"List all taxonomy definitions (e.g. categories, tags). Taxonomies are " +
				"classification systems applied to content. Each has a name, label, and " +
				"can be hierarchical (categories) or flat (tags). Optionally filter by " +
				"locale.",
			inputSchema: z.object({
				locale: z.string().optional().describe("Filter by locale (omit for all)"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { handleTaxonomyList } = await import("../api/handlers/taxonomies.js");
				return unwrap(await handleTaxonomyList(ec.db, { locale: args.locale }));
			} catch (error) {
				return respondHandlerError(error, "TAXONOMY_LIST_ERROR");
			}
		},
	);

	server.registerTool(
		"taxonomy_get",
		{
			title: "Get Taxonomy Definition",
			description:
				"Get a single taxonomy definition by name. Taxonomy definitions describe " +
				"a classification system (e.g. categories or tags), which collections " +
				"it applies to, and whether it is hierarchical. Pass `locale` to resolve " +
				"a specific translation; otherwise the lowest matching locale is returned.",
			inputSchema: z.object({
				name: z.string().describe("Taxonomy name (e.g. 'category', 'tag')"),
				locale: z.string().optional().describe("Locale to resolve the definition for"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { handleTaxonomyGet } = await import("../api/handlers/taxonomies.js");
				return unwrap(await handleTaxonomyGet(ec.db, args.name, { locale: args.locale }));
			} catch (error) {
				return respondHandlerError(error, "TAXONOMY_GET_ERROR");
			}
		},
	);

	server.registerTool(
		"taxonomy_create",
		{
			title: "Create Taxonomy Definition",
			description:
				"Create a taxonomy definition in one locale. `label` and `labelSingular` " +
				"belong to that locale; `hierarchical` and `collections` belong to the " +
				"taxonomy and are the same in every locale. `collections` names which " +
				"content types the taxonomy applies to. A definition for a name that " +
				"already exists in another locale joins that taxonomy and takes its " +
				"`hierarchical` and `collections`; passing different values is an error " +
				"(change them with taxonomy_update).",
			inputSchema: z.object({
				name: createTaxonomyDefBody.shape.name.describe(
					"Taxonomy name (lowercase letters, numbers, underscores)",
				),
				label: createTaxonomyDefBody.shape.label.describe("Display name"),
				labelSingular: createTaxonomyDefBody.shape.labelSingular.describe(
					"Singular form of the display name",
				),
				hierarchical: createTaxonomyDefBody.shape.hierarchical.describe(
					"Whether the taxonomy supports parent/child terms, in every locale (defaults to false; must match when the taxonomy exists in another locale)",
				),
				collections: createTaxonomyDefBody.shape.collections.describe(
					"Collection slugs this taxonomy applies to, in every locale (defaults to []; must match when the taxonomy exists in another locale)",
				),
				locale: z.string().optional().describe("Locale for this definition (e.g. 'fr-fr')"),
				translationOf: z
					.string()
					.optional()
					.describe("Existing taxonomy definition id to create this locale variant from"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "taxonomies:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleTaxonomyCreate } = await import("../api/handlers/taxonomies.js");
				return unwrapAndInvalidate(
					extra,
					await handleTaxonomyCreate(ec.db, {
						name: args.name,
						label: args.label,
						labelSingular: args.labelSingular,
						hierarchical: args.hierarchical,
						collections: args.collections,
						locale: args.locale,
						translationOf: args.translationOf,
					}),
					[taxonomyTag(args.name)],
				);
			} catch (error) {
				return respondHandlerError(error, "TAXONOMY_CREATE_ERROR");
			}
		},
	);

	server.registerTool(
		"taxonomy_update",
		{
			title: "Update Taxonomy Definition",
			description:
				"Update an existing taxonomy definition. The taxonomy `name` cannot be " +
				"changed. Pass `locale` to update a specific translation's `label` and " +
				"`labelSingular`; otherwise the lowest matching locale is updated. " +
				"`hierarchical` and `collections` change for every locale. Any field " +
				"may be omitted to leave it unchanged.",
			inputSchema: z.object({
				name: z.string().describe("Taxonomy name to update"),
				label: updateTaxonomyDefBody.shape.label.describe("New display name"),
				labelSingular: updateTaxonomyDefBody.shape.labelSingular.describe(
					"New singular display name; pass null to clear",
				),
				hierarchical: updateTaxonomyDefBody.shape.hierarchical.describe(
					"Whether the taxonomy supports parent/child terms, in every locale",
				),
				collections: updateTaxonomyDefBody.shape.collections.describe(
					"Every collection slug this taxonomy applies to, in every locale; replaces the current list",
				),
				locale: z.string().optional().describe("Locale of the definition to update"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "taxonomies:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleTaxonomyUpdate } = await import("../api/handlers/taxonomies.js");
				return unwrapAndInvalidate(
					extra,
					await handleTaxonomyUpdate(ec.db, args.name, {
						label: args.label,
						labelSingular: args.labelSingular,
						hierarchical: args.hierarchical,
						collections: args.collections,
						locale: args.locale,
					}),
					[taxonomyTag(args.name)],
				);
			} catch (error) {
				return respondHandlerError(error, "TAXONOMY_UPDATE_ERROR");
			}
		},
	);

	server.registerTool(
		"taxonomy_delete",
		{
			title: "Delete Taxonomy Definition",
			description:
				"Delete a taxonomy definition and all of its terms in every locale, " +
				"along with any content assignments those terms hold. This cannot be undone.",
			inputSchema: z.object({
				name: z.string().describe("Taxonomy name to delete"),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "taxonomies:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleTaxonomyDelete } = await import("../api/handlers/taxonomies.js");
				return unwrapAndInvalidate(extra, await handleTaxonomyDelete(ec.db, args.name), [
					taxonomyTag(args.name),
				]);
			} catch (error) {
				return respondHandlerError(error, "TAXONOMY_DELETE_ERROR");
			}
		},
	);

	server.registerTool(
		"taxonomy_list_terms",
		{
			title: "List Taxonomy Terms",
			description:
				"List terms in a taxonomy with pagination. Terms are individual entries " +
				"(e.g. specific categories or tags). Hierarchical taxonomies can have " +
				"parent-child relationships.",
			inputSchema: z.object({
				taxonomy: z.string().describe("Taxonomy name (e.g. 'category', 'tag')"),
				limit: z.number().int().min(1).max(100).optional().describe("Max items (default 50)"),
				cursor: z
					.string()
					.min(1)
					.max(MAX_TAXONOMY_CURSOR_LENGTH)
					.optional()
					.describe("Pagination cursor"),
				locale: z.string().optional().describe("Filter by locale (omit for all)"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { handleTaxonomyList } = await import("../api/handlers/taxonomies.js");
				const listResult = await handleTaxonomyList(ec.db, { locale: args.locale });
				if (!listResult.success) return unwrap(listResult);

				const taxonomies = (listResult.data as { taxonomies: Array<{ name: string; id?: string }> })
					.taxonomies;
				const taxonomy = taxonomies.find((t: { name: string }) => t.name === args.taxonomy);
				if (!taxonomy) return respondError("NOT_FOUND", `Taxonomy '${args.taxonomy}' not found`);

				const { TaxonomyRepository } = await import("../database/repositories/taxonomy.js");
				const repo = new TaxonomyRepository(ec.db);
				const limit = Math.max(1, Math.min(args.limit ?? 50, 100));
				let cursor: TaxonomyListCursor | undefined;
				if (args.cursor) {
					try {
						cursor = decodeTaxonomyCursor(args.cursor);
					} catch (error) {
						if (error instanceof InvalidCursorError) {
							return respondError("INVALID_CURSOR", error.message);
						}
						throw error;
					}
				}

				let pageCursor: { sortOrder: number; label: string; id: string } | undefined;
				if (cursor) {
					const cursorTerm = await repo.findById(cursor.id);
					if (
						!cursorTerm ||
						cursorTerm.name !== args.taxonomy ||
						(args.locale !== undefined &&
							resolveConfiguredLocale(cursorTerm.locale) !== resolveConfiguredLocale(args.locale))
					) {
						return respondError("INVALID_CURSOR", "Pagination cursor no longer identifies a term");
					}
					pageCursor = {
						sortOrder: cursorTerm.sortOrder,
						label: cursorTerm.label,
						id: cursorTerm.id,
					};
				}

				const page = await repo.findPageByName(args.taxonomy, {
					locale: args.locale,
					limit,
					...(pageCursor ? { cursor: pageCursor } : {}),
				});
				const last = page.items.at(-1);
				const nextCursor = page.hasMore && last ? encodeTaxonomyCursor(last) : undefined;

				return jsonResult({
					items: page.items.map((t) => ({
						id: t.id,
						name: t.name,
						slug: t.slug,
						label: t.label,
						parentId: t.parentId,
						description: typeof t.data?.description === "string" ? t.data.description : undefined,
						locale: t.locale,
						translationGroup: t.translationGroup,
					})),
					nextCursor,
				});
			} catch (error) {
				return respondHandlerError(error, "TAXONOMY_LIST_TERMS_ERROR");
			}
		},
	);

	server.registerTool(
		"taxonomy_create_term",
		{
			title: "Create Taxonomy Term",
			description:
				"Create a new term in a taxonomy. For hierarchical taxonomies like " +
				"categories, you can specify a parentId to create a child term. The " +
				"parent must exist and belong to the same taxonomy. The parent's " +
				"ancestor chain must not exceed 100 levels — attempts to attach a " +
				"new term beneath a chain of 100+ existing ancestors are rejected.",
			inputSchema: z.object({
				taxonomy: z.string().describe("Taxonomy name (e.g. 'category', 'tag')"),
				slug: z
					.string()
					.min(1)
					.optional()
					.describe("URL identifier for the term; omit to derive it from the label"),
				label: z.string().describe("Display name"),
				parentId: z.string().optional().describe("Parent term ID for hierarchical taxonomies"),
				description: z.string().optional().describe("Description of the term"),
				locale: z.string().optional().describe("Locale for the new term (e.g. 'es')"),
				translationOf: z
					.string()
					.optional()
					.describe(
						"Term id to join as a translation (same translation_group). The new term takes that term's parent and position; a different parentId moves the term in every locale",
					),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "taxonomies:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleTermCreate } = await import("../api/handlers/taxonomies.js");
				return unwrapAndInvalidate(
					extra,
					await handleTermCreate(ec.db, args.taxonomy, {
						slug: args.slug,
						label: args.label,
						parentId: args.parentId,
						description: args.description,
						locale: args.locale,
						translationOf: args.translationOf,
					}),
					[taxonomyTag(args.taxonomy)],
				);
			} catch (error) {
				return respondHandlerError(error, "TAXONOMY_TERM_CREATE_ERROR");
			}
		},
	);

	server.registerTool(
		"taxonomy_update_term",
		{
			title: "Update Taxonomy Term",
			description:
				"Update an existing term in a taxonomy. Any field can be omitted to leave " +
				"it unchanged. Renaming a term's slug must not collide with another term in " +
				"the same taxonomy. Set parentId to null to detach from a parent. The new " +
				"parent must exist, belong to the same taxonomy, and not introduce a cycle " +
				"(a term cannot be its own ancestor). The new parent's ancestor chain must " +
				"not exceed 100 levels — reparenting under a chain of 100+ ancestors is " +
				"rejected. Translations of a term can share a slug: pass `locale` to " +
				"update a specific translation; otherwise the lowest matching locale is " +
				"updated.",
			inputSchema: z.object({
				taxonomy: z.string().describe("Taxonomy name (e.g. 'category', 'tag')"),
				termSlug: z.string().describe("Current slug of the term to update"),
				slug: z.string().optional().describe("New slug (must be unique in the taxonomy)"),
				label: z.string().optional().describe("New display name"),
				parentId: z.string().nullable().optional().describe("New parent term ID; null to detach"),
				description: z.string().optional().describe("New description"),
				locale: z.string().optional().describe("Locale of the term to update (e.g. 'fr')"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "taxonomies:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleTermUpdate } = await import("../api/handlers/taxonomies.js");
				return unwrapAndInvalidate(
					extra,
					await handleTermUpdate(
						ec.db,
						args.taxonomy,
						args.termSlug,
						{
							slug: args.slug,
							label: args.label,
							parentId: args.parentId,
							description: args.description,
						},
						{ locale: args.locale },
					),
					[taxonomyTag(args.taxonomy)],
				);
			} catch (error) {
				return respondHandlerError(error, "TAXONOMY_TERM_UPDATE_ERROR");
			}
		},
	);

	server.registerTool(
		"taxonomy_delete_term",
		{
			title: "Delete Taxonomy Term",
			description:
				"Permanently delete a term from a taxonomy. Any content tagged with this " +
				"term loses the association. Cannot delete a term that has children — " +
				"delete children first. Translations of a term can share a slug: pass " +
				"`locale` to delete a specific translation; otherwise the lowest matching " +
				"locale is deleted.",
			inputSchema: z.object({
				taxonomy: z.string().describe("Taxonomy name"),
				termSlug: z.string().describe("Slug of the term to delete"),
				locale: z.string().optional().describe("Locale of the term to delete (e.g. 'fr')"),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "taxonomies:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleTermDelete } = await import("../api/handlers/taxonomies.js");
				return unwrapAndInvalidate(
					extra,
					await handleTermDelete(ec.db, args.taxonomy, args.termSlug, { locale: args.locale }),
					[taxonomyTag(args.taxonomy)],
				);
			} catch (error) {
				return respondHandlerError(error, "TAXONOMY_TERM_DELETE_ERROR");
			}
		},
	);

	server.registerTool(
		"taxonomy_term_translations",
		{
			title: "List Term Translations",
			description:
				"Return every locale variant of a taxonomy term, identified via its shared translation_group.",
			inputSchema: z.object({
				id: z.string().describe("Term id (or translation_group)"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { handleTermTranslations } = await import("../api/handlers/taxonomies.js");
				return unwrap(await handleTermTranslations(ec.db, args.id));
			} catch (error) {
				return respondHandlerError(error, "TERM_TRANSLATIONS_ERROR");
			}
		},
	);

	// =====================================================================
	// Menu tools
	// =====================================================================

	server.registerTool(
		"menu_list",
		{
			title: "List Menus",
			description:
				"List navigation menus. Menus are per-locale: filter by `locale` to " +
				"get just one locale's worth, or omit to list every row (one per " +
				"locale per menu name).",
			inputSchema: z.object({
				locale: z.string().optional().describe("Filter by locale (omit for all)"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { handleMenuList } = await import("../api/handlers/menus.js");
				return unwrap(
					await handleMenuList(ec.db, {
						locale: args.locale,
						includeDrafts: canReadDrafts(extra),
					}),
				);
			} catch (error) {
				return respondHandlerError(error, "MENU_LIST_ERROR");
			}
		},
	);

	server.registerTool(
		"menu_get",
		{
			title: "Get Menu with Items",
			description:
				"Get a menu by name, including its items. When multiple locales exist, " +
				"pass `locale` to pick the right one.",
			inputSchema: z.object({
				name: z.string().describe("Menu name (e.g. 'main', 'footer')"),
				locale: z.string().optional().describe("Locale to resolve the menu for"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { handleMenuGet } = await import("../api/handlers/menus.js");
				return unwrap(
					await handleMenuGet(ec.db, args.name, {
						locale: args.locale,
						includeDrafts: canReadDrafts(extra),
					}),
				);
			} catch (error) {
				return respondHandlerError(error, "MENU_GET_ERROR");
			}
		},
	);

	server.registerTool(
		"menu_translations",
		{
			title: "List Menu Translations",
			description:
				"Return every locale variant of a menu, identified via the shared translation_group.",
			inputSchema: z.object({
				id: z.string().describe("Menu id (or translation_group)"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const ec = getEmDash(extra);
			try {
				const { handleMenuTranslations } = await import("../api/handlers/menus.js");
				return unwrap(await handleMenuTranslations(ec.db, args.id));
			} catch (error) {
				return respondHandlerError(error, "MENU_TRANSLATIONS_ERROR");
			}
		},
	);

	server.registerTool(
		"menu_create",
		{
			title: "Create Menu",
			description:
				"Create a new navigation menu. The `name` is the stable identifier used " +
				"by site templates (e.g. 'main', 'footer'); `label` is the human-readable " +
				"name shown in the admin. Menus are per-locale, so pass `locale` when " +
				"the same menu name exists in multiple translations. Add items afterwards " +
				"with menu_set_items. If `translationOf` is set, `locale` must also be set.",
			// `locale`-when-`translationOf` is enforced inside handleMenuCreate
			// so REST/SDK callers get the same guard. The description above
			// documents the rule; the handler returns VALIDATION_ERROR.
			inputSchema: z.object({
				name: z
					.string()
					.regex(COLLECTION_SLUG_PATTERN)
					.describe("Stable identifier (lowercase letters, numbers, underscores)"),
				label: z.string().describe("Display name for the admin"),
				locale: z.string().optional().describe("Locale for this menu (e.g. 'fr-fr')"),
				translationOf: z
					.string()
					.optional()
					.describe("Existing menu id to create this locale variant from"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "menus:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleMenuCreate } = await import("../api/handlers/menus.js");
				return unwrapAndInvalidate(
					extra,
					await handleMenuCreate(ec.db, {
						name: args.name,
						label: args.label,
						locale: args.locale,
						translationOf: args.translationOf,
					}),
					[menuTag(args.name)],
				);
			} catch (error) {
				return respondHandlerError(error, "MENU_CREATE_ERROR");
			}
		},
	);

	server.registerTool(
		"menu_update",
		{
			title: "Update Menu",
			description:
				"Update a menu's label. The `name` (stable identifier) cannot be changed. " +
				"On multi-locale installs, pass `locale` so the correct translation is updated.",
			inputSchema: z.object({
				name: z.string().describe("Menu name to update"),
				label: z.string().describe("New display label"),
				locale: z.string().optional().describe("Locale of the menu to update"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "menus:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleMenuUpdate } = await import("../api/handlers/menus.js");
				return unwrapAndInvalidate(
					extra,
					await handleMenuUpdate(ec.db, args.name, { label: args.label, locale: args.locale }),
					[menuTag(args.name)],
				);
			} catch (error) {
				return respondHandlerError(error, "MENU_UPDATE_ERROR");
			}
		},
	);

	server.registerTool(
		"menu_delete",
		{
			title: "Delete Menu",
			description:
				"Delete a menu. Items are also removed. Cannot be undone. On multi-locale " +
				"installs, pass `locale` so only the intended translation is removed.",
			inputSchema: z.object({
				name: z.string().describe("Menu name to delete"),
				locale: z.string().optional().describe("Locale of the menu to delete"),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "menus:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleMenuDelete } = await import("../api/handlers/menus.js");
				return unwrapAndInvalidate(
					extra,
					await handleMenuDelete(ec.db, args.name, { locale: args.locale }),
					[menuTag(args.name)],
				);
			} catch (error) {
				return respondHandlerError(error, "MENU_DELETE_ERROR");
			}
		},
	);

	server.registerTool(
		"menu_set_items",
		{
			title: "Set Menu Items",
			description:
				"Replace the entire item list of a menu in one call. This is atomic: the " +
				"existing items are deleted and the new list is inserted in the order " +
				"provided. Use this rather than per-item add/remove tools so the resulting " +
				"order and parent links are unambiguous. On multi-locale installs, pass " +
				"`locale` so only the intended translation is rewritten.",
			inputSchema: z.object({
				name: z.string().describe("Menu name to update"),
				locale: z.string().optional().describe("Locale of the menu to rewrite"),
				items: z
					.array(
						z.object({
							label: z.string().describe("Item display text"),
							type: z
								.enum(["custom", "page", "post", "taxonomy", "collection"])
								.describe("Item kind"),
							customUrl: z
								.string()
								.optional()
								.describe("URL for type='custom' items (ignored otherwise)"),
							referenceCollection: z
								.string()
								.optional()
								.describe("Target collection slug for content references"),
							referenceId: z.string().optional().describe("Target content/term ID for references"),
							titleAttr: z.string().optional().describe("HTML title attribute"),
							target: z.string().optional().describe("HTML target attribute, e.g. '_blank'"),
							cssClasses: z.string().optional().describe("Space-separated CSS classes"),
							/**
							 * Items are positioned by array index, but parents may be referenced
							 * by their array index — items with `parentIndex` set are nested under
							 * the item at that position. Items without `parentIndex` are top-level.
							 */
							parentIndex: z
								.number()
								.int()
								.nonnegative()
								.optional()
								.describe(
									"Array index of the parent item (must be earlier in the list). Omit for top-level items.",
								),
						}),
					)
					.describe("Ordered list of menu items"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "menus:manage");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleMenuSetItems } = await import("../api/handlers/menus.js");
				return unwrapAndInvalidate(
					extra,
					await handleMenuSetItems(ec.db, args.name, args.items, { locale: args.locale }),
					[menuTag(args.name)],
				);
			} catch (error) {
				return respondHandlerError(error, "MENU_SET_ITEMS_ERROR");
			}
		},
	);

	// =====================================================================
	// Revision tools
	// =====================================================================

	server.registerTool(
		"revision_list",
		{
			title: "List Revisions",
			description:
				"List revision history for a content item. Revisions are snapshots " +
				"created on publish or update. Returns newest-first. Requires the " +
				"collection to support 'revisions'.",
			inputSchema: z.object({
				collection: z.string().describe("Collection slug"),
				id: z.string().describe("Content item ID or slug"),
				locale: z
					.string()
					.optional()
					.describe(
						"Locale to scope slug lookup (e.g. 'fr'). Only affects slug resolution; IDs are globally unique.",
					),
				limit: z.number().int().min(1).max(50).optional().describe("Max revisions (default 20)"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			requireDraftAccess(extra);
			const ec = getEmDash(extra);
			return unwrap(
				await ec.handleRevisionList(args.collection, args.id, {
					limit: args.limit,
					locale: args.locale,
				}),
			);
		},
	);

	server.registerTool(
		"revision_restore",
		{
			title: "Restore Revision",
			description:
				"Restore a content item to a previous revision. Replaces the current " +
				"draft with the specified revision's data. Not automatically published — " +
				"use content_publish afterward if needed.",
			inputSchema: z.object({
				revisionId: z.string().describe("Revision ID to restore"),
				overrideLock: z.boolean().optional().describe(OVERRIDE_LOCK_PARAM_DESCRIPTION),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			requireRole(extra, Role.AUTHOR);
			const { emdash, userId, userRole } = getExtra(extra);

			// Fetch the revision to discover the parent content entry
			const revision = await emdash.handleRevisionGet(args.revisionId);
			if (!revision.success) {
				return unwrap(revision);
			}
			const revItem = revision.data?.item;
			if (!revItem?.collection || !revItem?.entryId) {
				return respondError(
					"VALIDATION_ERROR",
					"Revision is missing collection or entry reference",
				);
			}

			// Fetch the content entry to check ownership
			const existing = await emdash.handleContentGetById(revItem.collection, revItem.entryId);
			if (!existing.success) {
				return unwrap(existing);
			}
			requireOwnership(
				extra,
				extractContentAuthorId(existing.data),
				"content:edit_own",
				"content:edit_any",
			);

			const locked = await refuseLockedEntry(
				extra,
				revItem.collection,
				revItem.entryId,
				args.overrideLock,
			);
			if (locked) return locked;

			return unwrap(await emdash.handleRevisionRestore(args.revisionId, userId, userRole));
		},
	);

	// =====================================================================
	// Settings tools
	// =====================================================================

	server.registerTool(
		"settings_get",
		{
			title: "Get Site Settings",
			description:
				"Get all site-wide settings (title, tagline, logo, favicon, URL, " +
				"date/time formatting, social links, SEO defaults, and staging status). Media references " +
				"(logo, favicon, defaultOgImage) include resolved URLs. Unset values " +
				"are omitted from the response.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true },
		},
		async (_args, extra) => {
			requireScope(extra, "settings:read");
			requireRole(extra, Role.EDITOR);
			const ec = getEmDash(extra);
			try {
				const { handleSettingsGet } = await import("../api/handlers/settings.js");
				return unwrap(await handleSettingsGet(ec.db, ec.storage));
			} catch (error) {
				return respondHandlerError(error, "SETTINGS_READ_ERROR");
			}
		},
	);

	server.registerTool(
		"settings_update",
		{
			title: "Update Site Settings",
			description:
				"Update one or more site-wide settings. This is a partial update: only " +
				"the fields provided are changed; omitted fields are left as-is, including " +
				"fields inside `seo` and `social`. Send an empty string to clear a text " +
				"field. Returns " +
				"the full settings object after the update. To set a media reference " +
				"(logo, favicon, seo.defaultOgImage), pass an object with `mediaId` " +
				"(and optional `alt`) — the media item must already exist (use " +
				"media_create first), or pass null to remove it.",
			inputSchema: z.object({
				title: z.string().optional().describe("Site title"),
				tagline: z.string().optional().describe("Site tagline / short description"),
				logo: settingsMediaReferenceSchema
					.nullable()
					.optional()
					.describe("Logo media reference ({ mediaId, alt? }); null removes it"),
				favicon: settingsMediaReferenceSchema
					.nullable()
					.optional()
					.describe("Favicon media reference ({ mediaId, alt? }); null removes it"),
				url: z
					.union([
						z.url().refine((u) => HTTP_SCHEME_PATTERN.test(u), "URL must use http or https"),
						z.literal(""),
					])
					.optional()
					.describe("Canonical site URL (http or https). Empty string clears it."),
				staging: z
					.boolean()
					.optional()
					.describe(
						"true asks search engines not to index the site (noindex); false makes it live",
					),
				postsPerPage: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.describe("Default page size for content listings"),
				dateFormat: z.string().optional().describe("Date format token string"),
				timezone: z.string().optional().describe("IANA timezone identifier"),
				social: settingsSocialSchema.optional().describe("Social handles / URLs"),
				seo: settingsSeoSchema.optional().describe("Site-wide SEO defaults"),
			}),
		},
		async (args, extra) => {
			requireScope(extra, "settings:manage");
			requireRole(extra, Role.ADMIN);
			const ec = getEmDash(extra);
			try {
				const seo = args.seo;
				if (
					ec.config.robotsTxtOverridden &&
					seo &&
					(Boolean(seo.robotsTxt) || seo.disallowAiTraining === true)
				) {
					const { getSiteSettingWithDb } = await import("../settings/index.js");
					const stored = await getSiteSettingWithDb("seo", ec.db);
					const changesRobotsTxt = Boolean(seo.robotsTxt) && seo.robotsTxt !== stored?.robotsTxt;
					const enablesAiRule =
						seo.disallowAiTraining === true && stored?.disallowAiTraining !== true;
					if (changesRobotsTxt || enablesAiRule) {
						return respondError(
							"ROBOTS_TXT_OVERRIDDEN",
							"This site serves its own src/pages/robots.txt, so seo.robotsTxt and " +
								"seo.disallowAiTraining would have no effect. Edit that file instead.",
						);
					}
				}
				const { handleSettingsUpdate } = await import("../api/handlers/settings.js");
				return unwrapAndInvalidate(extra, await handleSettingsUpdate(ec.db, ec.storage, args), [
					siteSettingsTag(),
				]);
			} catch (error) {
				return respondHandlerError(error, "SETTINGS_UPDATE_ERROR");
			}
		},
	);

	// =====================================================================
	// Editorial comment tools
	// =====================================================================

	const editorialEntryShape = {
		collection: z.string().describe("Collection slug (e.g. 'posts', 'pages')"),
		id: z.string().describe("Content item ID (ULID) or slug"),
		locale: z
			.string()
			.optional()
			.describe("Locale to scope slug lookup (e.g. 'fr'). Only affects slug resolution."),
	};
	const editorialBody = z
		.string()
		.trim()
		.min(1)
		.max(EDITORIAL_COMMENT_MAX_LENGTH)
		.describe(
			"Plain text. Mention a user with <@USER_ID>; editorial_mentionable_list finds their IDs.",
		);

	/** Threads discuss unpublished content, so every editorial tool needs draft access too. */
	function editorialActor(extra: { authInfo?: { extra?: Record<string, unknown> } }) {
		const { userId, userRole } = getExtra(extra);
		const actor = { id: userId, role: userRole };
		if (
			!hasPermission(actor, "content:read_drafts") ||
			!hasPermission(actor, "editorial:comment")
		) {
			throw new EmDashAuthError(
				"Insufficient permissions for this operation",
				"INSUFFICIENT_PERMISSIONS",
			);
		}
		return actor;
	}

	function editorialNotifier(extra: { authInfo?: { extra?: Record<string, unknown> } }) {
		if (!request) return undefined;
		const ec = getEmDash(extra);
		return (created: EditorialCommentCreated) =>
			queueEditorialCommentNotifications(
				{ db: ec.db, email: ec.email, request, config: ec.config },
				created,
			);
	}

	server.registerTool(
		"editorial_thread_list",
		{
			title: "List Editorial Threads",
			description:
				"List the editorial comment threads staff left on a content item, oldest first, " +
				"each with all of its comments. Threads are private review notes, separate from " +
				"public comments. Open threads by default. Each thread's `anchor` says what it " +
				"points at: the whole entry, a field, a Portable Text block, or a quoted range " +
				"of text. Comment bodies mention users as <@USER_ID>; `mentions` lists their names. " +
				"When there are more threads, pass the response's `nextCursor` as `cursor` to get them.",
			inputSchema: z.object({
				...editorialEntryShape,
				status: z
					.enum(["open", "resolved", "all"])
					.optional()
					.describe("Which threads to list (default 'open')"),
				limit: z.number().int().min(1).max(100).optional().describe("Max threads (default 50)"),
				cursor: z
					.string()
					.min(1)
					.max(2048)
					.optional()
					.describe("Pagination cursor from a previous response"),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			const actor = editorialActor(extra);
			return unwrap(
				await handleEditorialThreadList(
					getEmDash(extra).db,
					actor,
					{ collection: args.collection, id: args.id, locale: args.locale },
					{ status: args.status ?? "open", limit: args.limit ?? 50, cursor: args.cursor },
				),
			);
		},
	);

	server.registerTool(
		"editorial_mentionable_list",
		{
			title: "List People to Mention",
			description:
				"Find users who can be mentioned in an entry's editorial comments, matched by display " +
				"name, up to 10, without email addresses. Mention one in a comment body as " +
				"<@USER_ID> with the `id` returned here; `@Name` text mentions nobody.",
			inputSchema: z.object({
				...editorialEntryShape,
				query: z
					.string()
					.max(100)
					.optional()
					.describe("Text to match against display names. Omit to list the first users by name."),
			}),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:read");
			editorialActor(extra);
			return unwrap(
				await handleEditorialMentionable(
					getEmDash(extra).db,
					{ collection: args.collection, id: args.id, locale: args.locale },
					args.query ?? "",
				),
			);
		},
	);

	server.registerTool(
		"editorial_thread_create",
		{
			title: "Start Editorial Thread",
			description:
				"Start an editorial comment thread on a content item. Without `field`, the thread " +
				"is about the whole entry. With `field` alone, it is about that field. With " +
				"`field` and `quote`, it points at that exact text in a rich text (portableText) " +
				"field of the current draft; the quote must appear once, so pass `prefix` or " +
				"`suffix` (text just before or after it) when it appears more than once.",
			inputSchema: z.object({
				...editorialEntryShape,
				body: editorialBody,
				field: z.string().optional().describe("Field slug the thread is about"),
				quote: z
					.string()
					.min(1)
					.max(EDITORIAL_QUOTE_MAX_LENGTH)
					.optional()
					.describe("Exact text in a rich text field to comment on. Requires `field`."),
				prefix: z
					.string()
					.max(EDITORIAL_CONTEXT_MAX_LENGTH)
					.optional()
					.describe("Text just before the quote, to tell repeated quotes apart"),
				suffix: z
					.string()
					.max(EDITORIAL_CONTEXT_MAX_LENGTH)
					.optional()
					.describe("Text just after the quote, to tell repeated quotes apart"),
			}),
			annotations: { destructiveHint: false },
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			const actor = editorialActor(extra);
			const ec = getEmDash(extra);
			const ref = { collection: args.collection, id: args.id, locale: args.locale };

			if (args.quote === undefined && (args.prefix !== undefined || args.suffix !== undefined)) {
				return respondError("VALIDATION_ERROR", "`prefix` and `suffix` need a `quote`");
			}

			let anchor: EditorialAnchor = { type: "entry" };
			let rev: string | undefined;
			if (args.quote !== undefined) {
				if (!args.field) {
					return respondError("VALIDATION_ERROR", "`quote` needs the `field` it appears in");
				}
				const current = await ec.handleContentGet(args.collection, args.id, args.locale);
				if (!current.success || !current.data) return unwrap(current);
				const field = (await getCollectionFields(ec, args.collection))?.find(
					(candidate) => candidate.slug === args.field,
				);
				if (!field) {
					return respondError("VALIDATION_ERROR", `Unknown field '${args.field}'`);
				}
				if (field.type !== "portableText") {
					return respondError(
						"VALIDATION_ERROR",
						`'${args.field}' isn't a rich text field, so it has no text to quote. ` +
							"Omit `quote` to comment on the whole field.",
					);
				}
				const data = current.data.item.data;
				const fieldValue =
					data && typeof data === "object" ? Reflect.get(data, args.field) : undefined;
				const located = locateQuote(fieldValue, args.field, args.quote, {
					prefix: args.prefix,
					suffix: args.suffix,
				});
				if (located.status === "missing") {
					const { quote } = args;
					const inKeylessBlock =
						Array.isArray(fieldValue) &&
						fieldValue.some(
							(block: unknown) =>
								!(
									block &&
									typeof block === "object" &&
									typeof Reflect.get(block, "_key") === "string"
								) && blockText(block)?.includes(quote),
						);
					return respondError(
						"VALIDATION_ERROR",
						inKeylessBlock
							? `The quote is in a block of '${args.field}' that has no \`_key\`, so a comment can't be anchored to it. ` +
									"Give the field's blocks `_key`s with content_update, or omit `quote` to comment on the whole field."
							: `The quote doesn't appear in a text block of '${args.field}'`,
					);
				}
				if (located.status === "ambiguous") {
					return respondError(
						"VALIDATION_ERROR",
						"The quote appears more than once. Add a `prefix` or `suffix` to say which.",
					);
				}
				const checked = editorialAnchorSchema.safeParse(located.anchor);
				if (!checked.success) {
					return respondError(
						"VALIDATION_ERROR",
						"The quoted text's block has a `_key` too long to anchor a comment to",
					);
				}
				anchor = located.anchor;
				rev = extractContentRev(current.data);
			} else if (args.field) {
				anchor = { type: "field", field: args.field };
			}

			return unwrap(
				await handleEditorialThreadCreate(
					ec.db,
					actor,
					ref,
					{ _rev: rev, anchor, body: args.body },
					editorialNotifier(extra),
				),
			);
		},
	);

	server.registerTool(
		"editorial_comment_create",
		{
			title: "Reply to Editorial Thread",
			description:
				"Reply to an editorial comment thread on a content item. Replying to a resolved " +
				"thread reopens it. Returns the thread with all of its comments.",
			inputSchema: z.object({
				...editorialEntryShape,
				threadId: z.string().min(1).describe("Thread ID from editorial_thread_list"),
				body: editorialBody,
			}),
			annotations: { destructiveHint: false },
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			const actor = editorialActor(extra);
			return unwrap(
				await handleEditorialCommentCreate(
					getEmDash(extra).db,
					actor,
					{ collection: args.collection, id: args.id, locale: args.locale },
					args.threadId,
					{ body: args.body },
					editorialNotifier(extra),
				),
			);
		},
	);

	server.registerTool(
		"editorial_thread_resolve",
		{
			title: "Resolve Editorial Thread",
			description:
				"Resolve an editorial comment thread, or reopen it with status 'open'. Editors can " +
				"resolve any thread. Other users can resolve threads they started, and Authors " +
				"can resolve threads on entries they own. Replying to a resolved thread reopens it.",
			inputSchema: z.object({
				...editorialEntryShape,
				threadId: z.string().min(1).describe("Thread ID from editorial_thread_list"),
				status: z
					.enum(["resolved", "open"])
					.optional()
					.describe("'resolved' (default) or 'open' to reopen"),
			}),
			annotations: { destructiveHint: false, idempotentHint: true },
		},
		async (args, extra) => {
			requireScope(extra, "content:write");
			const actor = editorialActor(extra);
			return unwrap(
				await handleEditorialThreadUpdate(
					getEmDash(extra).db,
					actor,
					{ collection: args.collection, id: args.id, locale: args.locale },
					args.threadId,
					{ status: args.status ?? "resolved" },
				),
			);
		},
	);

	// =====================================================================
	// Site transfer tools
	// =====================================================================

	server.registerTool(
		"site_transfer_capabilities",
		{
			title: "Get Site Transfer Capabilities",
			description:
				"Site package format versions, features, and limits this site supports, and whether " +
				"it can receive an import (its portable content is empty) with the reasons it cannot. " +
				"Requires any transfer scope (transfer:export, transfer:analyze, or transfer:execute).",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true },
		},
		async (_args, extra) => {
			requireRole(extra, Role.ADMIN);
			requireTransferScope(extra, "transfer:*");
			return unwrap(await transferCapabilities(transferContext(extra)));
		},
	);

	server.registerTool(
		"site_export_start",
		{
			title: "Start Site Export",
			description:
				"Start exporting the whole site as a portable site package (schema, content, media, " +
				"settings; never users, credentials, or secrets). Returns the operation id and " +
				"status only; drive it with site_export_status. The package itself is downloaded " +
				"outside MCP, from the admin or the CLI. Requires the transfer:export scope. " +
				APPROVAL_FLOW_DESCRIPTION,
			inputSchema: z.object({
				comments: z.boolean().optional().describe("Include comments and reactions (default true)"),
				approvalId: transferApprovalIdSchema.optional(),
			}),
		},
		async (args, extra) => {
			requireRole(extra, Role.ADMIN);
			const scoped = transferScopeHeld(extra, "transfer:export");
			const { userId, tokenId } = getExtra(extra);
			return unwrap(
				await startExport(transferContext(extra), { userId, tokenId }, { ...args, scoped }),
			);
		},
	);

	server.registerTool(
		"site_export_status",
		{
			title: "Get Site Export Status",
			description:
				"Report an export's state, stage, and progress, and once it is complete its package " +
				"digest and record and media totals. By default each call also runs one bounded " +
				"export step, so call it repeatedly until nextRequestInMs is null; pass advance: " +
				"false to only read. Requires the transfer:export scope, or the approval that " +
				"started this export (same token).",
			inputSchema: z.object({
				operationId: transferOperationIdSchema,
				advance: z
					.boolean()
					.optional()
					.describe("Run one bounded export step before reporting (default true)"),
			}),
		},
		async (args, extra) => {
			requireRole(extra, Role.ADMIN);
			await requireTransferAccess(extra, "transfer:export", "export", args.operationId);
			return unwrap(
				await exportStatus(transferContext(extra), {
					operationId: args.operationId,
					advance: args.advance ?? true,
				}),
			);
		},
	);

	server.registerTool(
		"site_import_analyze",
		{
			title: "Analyze Site Import",
			description:
				"Validate an uploaded site package against this site and produce an import plan. " +
				"The package must already be uploaded over HTTP, from the admin or the CLI; MCP " +
				"never carries package bytes. Each call runs one bounded analysis step: repeat until " +
				"nextRequestInMs is null, then read plan (counts, principals with suggested user " +
				"mappings, warnings, blockers, packageDigest, planDigest). Pass decisions to map " +
				"principals or keep this site's title and tagline; that produces a new planDigest. " +
				"Principal emails are never returned. Writes no site content. Requires the " +
				"transfer:analyze scope.",
			inputSchema: z.object({
				operationId: transferOperationIdSchema,
				decisions: siteImportDecisionsInputSchema
					.optional()
					.describe(
						"principalMappings (principal id to target user id, or null to drop the " +
							"reference) and siteTitle / siteTagline ('package' or 'target'). Omitted " +
							"values keep the plan defaults.",
					),
			}),
		},
		async (args, extra) => {
			requireRole(extra, Role.ADMIN);
			requireTransferScope(extra, "transfer:analyze");
			return unwrap(await analyzeImport(transferContext(extra), args));
		},
	);

	server.registerTool(
		"site_import_start",
		{
			title: "Start Site Import",
			description:
				"Start importing an analyzed package into this site. packageDigest and planDigest " +
				"must be the values from the latest site_import_analyze plan, which must have no " +
				"blockers. Returns the operation id and status; drive it with site_import_resume. " +
				"The site refuses ordinary content writes until the import completes or an admin " +
				"abandons it. Requires the transfer:execute scope. " +
				APPROVAL_FLOW_DESCRIPTION,
			inputSchema: z.object({
				operationId: transferOperationIdSchema,
				packageDigest: z
					.string()
					.regex(SHA256_DIGEST_PATTERN, "Expected sha256:<64 hex>")
					.describe("Package digest from the plan"),
				planDigest: z
					.string()
					.regex(SHA256_DIGEST_PATTERN, "Expected sha256:<64 hex>")
					.describe("Plan digest from the latest analysis"),
				approvalId: transferApprovalIdSchema.optional(),
			}),
			annotations: { destructiveHint: true },
		},
		async (args, extra) => {
			requireRole(extra, Role.ADMIN);
			const scoped = transferScopeHeld(extra, "transfer:execute");
			const { userId, tokenId } = getExtra(extra);
			return unwrap(
				await startImport(
					transferContext(extra),
					{ userId, tokenId },
					{
						operationId: args.operationId,
						packageDigest: transferDigest(args.packageDigest),
						planDigest: transferDigest(args.planDigest),
						approvalId: args.approvalId,
						scoped,
					},
				),
			);
		},
	);

	server.registerTool(
		"site_import_status",
		{
			title: "Get Site Import Status",
			description:
				"Report an import's state, stage, progress, digests, and uploaded file counts. Does " +
				"not advance the import. Requires any transfer scope, or the approval that started " +
				"this import (same token).",
			inputSchema: z.object({ operationId: transferOperationIdSchema }),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireRole(extra, Role.ADMIN);
			await requireTransferAccess(extra, "transfer:*", "import", args.operationId);
			return unwrap(await importStatus(transferContext(extra), args.operationId));
		},
	);

	server.registerTool(
		"site_import_resume",
		{
			title: "Resume Site Import",
			description:
				"Run one bounded step of a started import and report its status. Call repeatedly " +
				"until nextRequestInMs is null; safe to repeat after a disconnect. Requires the " +
				"transfer:execute scope, or the approval that started this import (same token).",
			inputSchema: z.object({ operationId: transferOperationIdSchema }),
		},
		async (args, extra) => {
			requireRole(extra, Role.ADMIN);
			await requireTransferAccess(extra, "transfer:execute", "import", args.operationId);
			const { userId, tokenId } = getExtra(extra);
			return unwrap(
				await resumeImport(transferContext(extra), { userId, tokenId }, args.operationId),
			);
		},
	);

	server.registerTool(
		"site_import_receipt",
		{
			title: "Get Site Import Receipt",
			description:
				"Return the verified receipt of a completed import: package and plan digests, " +
				"origin and target site ids, logical digest, record counts, warnings, and the " +
				"receipt's own digest. Requires any transfer scope, or the approval that started " +
				"this import (same token).",
			inputSchema: z.object({ operationId: transferOperationIdSchema }),
			annotations: { readOnlyHint: true },
		},
		async (args, extra) => {
			requireRole(extra, Role.ADMIN);
			await requireTransferAccess(extra, "transfer:*", "import", args.operationId);
			return unwrap(await importReceipt(transferContext(extra), args.operationId));
		},
	);

	return server;
}
