import { sql } from "kysely";

import type { ContentFieldFilters } from "../../../content-list-query.js";
import { resolveContentCreateLocale } from "../../../i18n/config.js";
import { createContentAccess } from "../../content-access.js";
import type { ContentActionCallbacks } from "../../context.js";
import type { ContentItem, ContentListOptions } from "../../types.js";
import {
	clampedLimit,
	codedError,
	invocationIdOf,
	isRecord,
	optionalRecord,
	optionalString,
	requireCollection,
	requireOrderBy,
	requireRecord,
	requireRecordArray,
	requireString,
	requireStringArray,
	requireUpdateManyItems,
} from "./args.js";
import type {
	PluginOperationArgs,
	PluginOperationContext,
	PluginOperationHandler,
} from "./types.js";

const MAX_BATCH_SIZE = 100;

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

/**
 * Write batch entries one at a time. Entries written before a failure stay
 * written, so the site write is recorded whenever at least one landed.
 */
async function guardedContentBatch<Writer, Item, Result>(
	{ host }: PluginOperationContext,
	items: readonly Item[],
	resolveWriter: () => Writer,
	writeOne: (writer: Writer, item: Item) => Promise<Result>,
): Promise<Result[]> {
	const recordWrite = await host.beforeContentWrite?.();
	const results: Result[] = [];
	try {
		const writer = resolveWriter();
		for (const item of items) {
			// oxlint-disable-next-line no-await-in-loop -- entries go through the runtime in order
			results.push(await writeOne(writer, item));
		}
	} catch (error) {
		if (results.length > 0 && typeof recordWrite === "function") await recordWrite();
		throw error;
	}
	if (typeof recordWrite === "function") await recordWrite();
	return results;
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

function requireBatchSize(length: number): void {
	if (length > MAX_BATCH_SIZE) {
		throw new Error(`Batch size ${length} exceeds maximum of ${MAX_BATCH_SIZE}`);
	}
}

function originHookOf(args: PluginOperationArgs) {
	const value = optionalString(args, "originHook");
	return value === "content:beforeSave" || value === "content:afterSave" ? value : undefined;
}

async function contentGet(args: PluginOperationArgs, context: PluginOperationContext) {
	const collection = requireCollection(args);
	const id = requireString(args, "id");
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
}

async function contentList(args: PluginOperationArgs, context: PluginOperationContext) {
	const collection = requireCollection(args);
	const where = optionalRecord(args, "where");
	const fieldFilters = where?.fieldFilters;
	if (fieldFilters !== undefined && !isRecord(fieldFilters)) {
		throw new Error("Parameter where.fieldFilters must be an object when provided");
	}
	const options: ContentListOptions = {
		limit: clampedLimit(args.limit),
		cursor: optionalString(args, "cursor"),
		orderBy: requireOrderBy(args, "orderBy"),
		where: where
			? {
					status: optionalString(where, "status"),
					locale: optionalString(where, "locale"),
					// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the repository validates the open custom-field filter vocabulary
					fieldFilters: fieldFilters as ContentFieldFilters | undefined,
				}
			: undefined,
	};
	return contentAccess(context).list(collection, options);
}

async function contentCreate(args: PluginOperationArgs, context: PluginOperationContext) {
	const collection = requireCollection(args);
	const data = requireRecord(args, "data");
	const options = optionalRecord(args, "options");
	const locale = resolveLocale(options ? optionalString(options, "locale") : undefined, context);
	const translationOf = options ? optionalString(options, "translationOf") : undefined;
	return guardedContentWrite(context, () =>
		requireContentCreate(context)(context.plugin.pluginId, collection, data, {
			locale,
			translationOf,
			originHook: originHookOf(args),
			sandboxOrigin: true,
		}),
	);
}

async function contentUpdate(args: PluginOperationArgs, context: PluginOperationContext) {
	const collection = requireCollection(args);
	const id = requireString(args, "id");
	const data = requireRecord(args, "data");
	const item = await guardedContentWrite(context, () =>
		requireContentUpdate(context)(context.plugin.pluginId, collection, id, data),
	);
	return updatedItemReply(collection, item);
}

async function contentDelete(args: PluginOperationArgs, context: PluginOperationContext) {
	const collection = requireCollection(args);
	const id = requireString(args, "id");
	return guardedContentWrite(context, () =>
		requireContentDelete(context)(context.plugin.pluginId, collection, id),
	);
}

async function contentCreateMany(args: PluginOperationArgs, context: PluginOperationContext) {
	const collection = requireCollection(args);
	const items = requireRecordArray(args, "items");
	requireBatchSize(items.length);
	const locale = resolveLocale(undefined, context);
	return guardedContentBatch(
		context,
		items,
		() => requireContentCreate(context),
		(create, data) =>
			create(context.plugin.pluginId, collection, data, { locale, sandboxOrigin: true }),
	);
}

async function contentUpdateMany(args: PluginOperationArgs, context: PluginOperationContext) {
	const collection = requireCollection(args);
	const items = requireUpdateManyItems(args, "items");
	requireBatchSize(items.length);
	return guardedContentBatch(
		context,
		items,
		() => requireContentUpdate(context),
		async (update, item) =>
			updatedItemReply(
				collection,
				await update(context.plugin.pluginId, collection, item.id, item.data),
			),
	);
}

async function contentDeleteMany(args: PluginOperationArgs, context: PluginOperationContext) {
	const collection = requireCollection(args);
	const ids = requireStringArray(args, "ids");
	requireBatchSize(ids.length);
	const deleted = await guardedContentBatch(
		context,
		ids,
		() => requireContentDelete(context),
		(remove, id) => remove(context.plugin.pluginId, collection, id),
	);
	return deleted.filter(Boolean).length;
}

function contentAction(
	args: PluginOperationArgs,
	context: PluginOperationContext,
	run: (
		actions: ContentActionCallbacks,
		collection: string,
		id: string,
		invocationId: string | undefined,
	) => Promise<unknown>,
) {
	const collection = requireCollection(args);
	const id = requireString(args, "id");
	return run(requireContentActions(context), collection, id, invocationIdOf(args, context.plugin));
}

export const contentHandlers = {
	"content/get": contentGet,
	"content/list": contentList,
	"content/translations": (args, context) => {
		const collection = requireCollection(args);
		return contentAccess(context).getTranslations!(collection, requireString(args, "id"));
	},
	"content/publicUrl": (args, context) => {
		const collection = requireCollection(args);
		return contentAccess(context).getPublicUrl!(collection, requireString(args, "id"));
	},
	"content/listRevisions": (args, context) => {
		const collection = requireCollection(args);
		return contentAccess(context).listRevisions!(
			collection,
			requireString(args, "id"),
			optionalRecord(args, "options"),
		);
	},
	"content/getRevision": (args, context) => {
		const collection = requireCollection(args);
		return contentAccess(context).getRevision!(
			collection,
			requireString(args, "id"),
			requireString(args, "revisionId"),
		);
	},
	"content/create": contentCreate,
	"content/update": contentUpdate,
	"content/delete": contentDelete,
	"content/createMany": contentCreateMany,
	"content/updateMany": contentUpdateMany,
	"content/deleteMany": contentDeleteMany,
	"content/getVersioned": (args, context) =>
		contentAction(args, context, (actions, collection, id) =>
			actions.getVersioned(context.plugin.pluginId, collection, id),
		),
	"content/publish": (args, context) =>
		contentAction(args, context, (actions, collection, id, invocationId) =>
			actions.publish(
				context.plugin.pluginId,
				collection,
				id,
				{ _rev: requireString(args, "revision") },
				invocationId,
			),
		),
	"content/unpublish": (args, context) =>
		contentAction(args, context, (actions, collection, id, invocationId) =>
			actions.unpublish(
				context.plugin.pluginId,
				collection,
				id,
				{ _rev: requireString(args, "revision") },
				invocationId,
			),
		),
	"content/schedule": (args, context) =>
		contentAction(args, context, (actions, collection, id, invocationId) =>
			actions.schedule(
				context.plugin.pluginId,
				collection,
				id,
				{ scheduledAt: requireString(args, "scheduledAt"), _rev: requireString(args, "revision") },
				invocationId,
			),
		),
	"content/unschedule": (args, context) =>
		contentAction(args, context, (actions, collection, id, invocationId) =>
			actions.unschedule(
				context.plugin.pluginId,
				collection,
				id,
				{ _rev: requireString(args, "revision") },
				invocationId,
			),
		),
	"content/getTrashedVersioned": (args, context) =>
		contentAction(args, context, (actions, collection, id) =>
			actions.getTrashedVersioned(context.plugin.pluginId, collection, id),
		),
	"content/restore": (args, context) =>
		contentAction(args, context, (actions, collection, id, invocationId) =>
			actions.restore(
				context.plugin.pluginId,
				collection,
				id,
				{ _rev: requireString(args, "revision") },
				invocationId,
			),
		),
} satisfies Record<string, PluginOperationHandler>;
