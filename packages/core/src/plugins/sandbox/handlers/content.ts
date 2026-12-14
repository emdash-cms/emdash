import { sql } from "kysely";

import { resolveContentCreateLocale } from "../../../i18n/config.js";
import { createContentAccess } from "../../content-access.js";
import type { ContentActionCallbacks } from "../../context.js";
import type { ContentItem, ContentListOptions } from "../../types.js";
import { codedError, invocationIdOf } from "./input.js";
import type { PluginOperationContext, PluginOperationHandlers } from "./types.js";

const SYSTEM_COLUMNS = new Set([
	"id",
	"slug",
	"status",
	"author_id",
	"primary_byline_id",
	"created_at",
	"updated_at",
	"published_at",
	"scheduled_at",
	"deleted_at",
	"version",
	"live_revision_id",
	"draft_revision_id",
	"locale",
	"translation_group",
]);

function nullableString(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

/** A content table row in the shape the bridges return for it. */
function rowToContentItem(collection: string, row: Record<string, unknown>) {
	const data: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(row)) {
		if (SYSTEM_COLUMNS.has(key)) continue;
		if (typeof value === "string" && (value.startsWith("{") || value.startsWith("["))) {
			try {
				data[key] = JSON.parse(value);
			} catch {
				data[key] = value;
			}
		} else if (value !== null) {
			data[key] = value;
		}
	}
	return {
		id: typeof row.id === "string" ? row.id : String(row.id),
		type: collection,
		slug: nullableString(row.slug),
		status: typeof row.status === "string" ? row.status : "draft",
		data,
		createdAt: typeof row.created_at === "string" ? row.created_at : new Date().toISOString(),
		updatedAt: typeof row.updated_at === "string" ? row.updated_at : new Date().toISOString(),
		locale: typeof row.locale === "string" ? row.locale : "en",
		publishedAt: nullableString(row.published_at),
		scheduledAt: nullableString(row.scheduled_at),
		authorId: nullableString(row.author_id),
		translationGroup: nullableString(row.translation_group),
		liveRevisionId: nullableString(row.live_revision_id),
		draftRevisionId: nullableString(row.draft_revision_id),
		version: typeof row.version === "number" ? row.version : Number(row.version) || 1,
	};
}

/** An updated entry in the shape content updates return. */
function updatedItemReply(collection: string, item: ContentItem) {
	const fields = item as ContentItem & {
		authorId?: string | null;
		translationGroup?: string | null;
		liveRevisionId?: string | null;
		draftRevisionId?: string | null;
		version?: number;
	};
	return {
		id: item.id,
		type: collection,
		slug: item.slug ?? null,
		status: item.status,
		data: item.data,
		createdAt: item.createdAt,
		updatedAt: item.updatedAt,
		locale: item.locale ?? "en",
		publishedAt: item.publishedAt ?? null,
		scheduledAt: item.scheduledAt ?? null,
		authorId: fields.authorId ?? null,
		translationGroup: fields.translationGroup ?? null,
		liveRevisionId: fields.liveRevisionId ?? null,
		draftRevisionId: fields.draftRevisionId ?? null,
		version: fields.version ?? 1,
	};
}

function contentAccess({ plugin, host }: PluginOperationContext) {
	return createContentAccess(host.db, {
		site: plugin.siteInfo,
		basePath: plugin.basePath,
		revisions: plugin.capabilities.includes("content:revisions:read"),
	});
}

async function guardedContentWrite<T>(
	{ host }: PluginOperationContext,
	write: () => Promise<T>,
): Promise<T> {
	const recordWrite = await host.beforeContentWrite?.();
	const result = await write();
	if (typeof recordWrite === "function") await recordWrite();
	return result;
}

function requireContentActions({ host }: PluginOperationContext): ContentActionCallbacks {
	const actions = host.contentActions();
	if (!actions) throw new Error("Content actions are not configured");
	return actions;
}

function requireContentCreate(context: PluginOperationContext) {
	const create = context.host.contentCreate();
	if (!create) throw new Error("Content creation is not configured");
	return create;
}

function requireContentUpdate(context: PluginOperationContext) {
	const update = requireContentActions(context).update;
	if (!update) throw new Error("Content actions are not configured");
	return update;
}

function requireContentDelete(context: PluginOperationContext) {
	const remove = requireContentActions(context).delete;
	if (!remove) throw new Error("Content actions are not configured");
	return remove;
}

function resolveLocale(locale: string | undefined, context: PluginOperationContext): string {
	try {
		return resolveContentCreateLocale(locale, context.plugin.i18nConfig ?? null);
	} catch (error) {
		throw codedError("VALIDATION_ERROR", error instanceof Error ? error.message : "Invalid locale");
	}
}

/** Read inside the guarded write, so a blocked write reports the site write fence instead. */
function originHookOf(value: unknown) {
	if (value === undefined) return undefined;
	if (typeof value !== "string") {
		throw new Error("Parameter originHook must be a string when provided");
	}
	return value === "content:beforeSave" || value === "content:afterSave" ? value : undefined;
}

type EntryTransition = { collection: string; id: string; revision: string; invocationId?: string };

function contentAction(
	{ collection, id, invocationId }: { collection: string; id: string; invocationId?: string },
	context: PluginOperationContext,
	run: (
		actions: ContentActionCallbacks,
		collection: string,
		id: string,
		invocationId: string | undefined,
	) => Promise<unknown>,
) {
	return run(
		requireContentActions(context),
		collection,
		id,
		invocationIdOf({ invocationId }, context.plugin),
	);
}

function transition(
	action: "publish" | "unpublish" | "unschedule" | "restore",
): (input: EntryTransition, context: PluginOperationContext) => Promise<unknown> {
	return (input, context) =>
		contentAction(input, context, (actions, collection, id, invocationId) =>
			actions[action](
				context.plugin.pluginId,
				collection,
				id,
				{ _rev: input.revision },
				invocationId,
			),
		);
}

export const contentHandlers = {
	"content/get": async ({ collection, id }, context) => {
		try {
			return await contentAccess(context).get(collection, id);
		} catch {
			const { rows } = await sql<Record<string, unknown>>`
				SELECT * FROM ${sql.ref(`ec_${collection}`)}
				WHERE id = ${id} AND deleted_at IS NULL
				LIMIT 1
			`.execute(context.host.db);
			const row = rows[0];
			return row ? rowToContentItem(collection, row) : null;
		}
	},
	"content/list": ({ collection, where, limit, cursor, orderBy }, context) => {
		const options: ContentListOptions = {
			limit,
			cursor,
			orderBy,
			where: where
				? {
						status: where.status,
						locale: where.locale,
						fieldFilters: where.fieldFilters,
					}
				: undefined,
		};
		return contentAccess(context).list(collection, options);
	},
	"content/translations": ({ collection, id }, context) =>
		contentAccess(context).getTranslations!(collection, id),
	"content/publicUrl": ({ collection, id }, context) =>
		contentAccess(context).getPublicUrl!(collection, id),
	"content/listRevisions": ({ collection, id, options }, context) =>
		contentAccess(context).listRevisions!(collection, id, options),
	"content/getRevision": ({ collection, id, revisionId }, context) =>
		contentAccess(context).getRevision!(collection, id, revisionId),
	"content/create": ({ collection, data, options, originHook }, context) => {
		const locale = resolveLocale(options?.locale, context);
		return guardedContentWrite(context, () =>
			requireContentCreate(context)(context.plugin.pluginId, collection, data, {
				locale,
				translationOf: options?.translationOf,
				originHook: originHookOf(originHook),
				sandboxOrigin: true,
			}),
		);
	},
	"content/update": async ({ collection, id, data }, context) => {
		const item = await guardedContentWrite(context, () =>
			requireContentUpdate(context)(context.plugin.pluginId, collection, id, data),
		);
		return updatedItemReply(collection, item);
	},
	"content/delete": ({ collection, id }, context) =>
		guardedContentWrite(context, () =>
			requireContentDelete(context)(context.plugin.pluginId, collection, id),
		),
	"content/getVersioned": (input, context) =>
		contentAction(input, context, (actions, collection, id) =>
			actions.getVersioned(context.plugin.pluginId, collection, id),
		),
	"content/publish": transition("publish"),
	"content/unpublish": transition("unpublish"),
	"content/schedule": (input, context) =>
		contentAction(input, context, (actions, collection, id, invocationId) =>
			actions.schedule(
				context.plugin.pluginId,
				collection,
				id,
				{ scheduledAt: input.scheduledAt, _rev: input.revision },
				invocationId,
			),
		),
	"content/unschedule": transition("unschedule"),
	"content/getTrashedVersioned": (input, context) =>
		contentAction(input, context, (actions, collection, id) =>
			actions.getTrashedVersioned(context.plugin.pluginId, collection, id),
		),
	"content/restore": transition("restore"),
} satisfies Partial<PluginOperationHandlers>;
