import { z } from "zod";

import { parsePluginMediaMetadataPatch } from "../media.js";
import type { CurrentPluginCapability } from "../types.js";
import {
	anyValue,
	boundedLimit,
	bytes,
	clampedLimit,
	collectionName,
	commentStatus,
	contentData,
	emailMessage,
	expectedRevision,
	lenient,
	logLevel,
	optCommentStatus,
	optOpenRecord,
	optStr,
	orderBy,
	redirectCreateInput,
	redirectListOption,
	redirectUpdateInput,
	storageItems,
	str,
	stringArray,
	unchecked,
	validateStorageCollection,
} from "./handlers/input.js";
import type { PluginOperationArgs, PluginOperationCaller } from "./handlers/types.js";

export interface PluginOperation {
	/** `null` when every plugin may call the operation. */
	readonly capability: CurrentPluginCapability | null;
	/** Method name on the Workers RPC bridge. */
	readonly rpcMethod: string;
	/**
	 * The operation's arguments. The dispatcher parses them before the handler
	 * runs and removes any argument the schema does not declare.
	 */
	readonly input: z.ZodObject;
	/**
	 * Runs before the input is parsed, for a check that depends on the calling
	 * plugin and that the operation reports ahead of any invalid argument.
	 */
	readonly checkCaller?: (args: PluginOperationArgs, plugin: PluginOperationCaller) => void;
}

const key = z.object({ key: str("key") });
const keyPrefix = z.object({ prefix: optStr("prefix") });
const keyValue = z.object({ key: str("key"), value: anyValue() });
const keyCompareAndSet = z.object({
	key: str("key"),
	expectedRevision: expectedRevision(),
	value: anyValue(),
});
const keyCompareAndDelete = z.object({
	key: str("key"),
	expectedRevision: str("expectedRevision"),
});

function declaredStorageCollection(args: PluginOperationArgs, plugin: PluginOperationCaller) {
	if (typeof args.collection === "string") validateStorageCollection(plugin, args.collection);
}

const storageItem = z.object({ collection: str("collection"), id: str("id") });
const storageIds = z.object({ collection: str("collection"), ids: stringArray("ids") });

const entry = z.object({ collection: collectionName(), id: str("id") });
const entryTransition = entry.extend({
	revision: str("revision"),
	invocationId: optStr("invocationId"),
});
const entryTerms = entry.omit({ id: true }).extend({
	entryId: str("entryId"),
	taxonomy: str("taxonomy"),
	termIds: stringArray("termIds"),
});

const id = z.object({ id: str("id") });

/**
 * Every host operation a sandboxed plugin can call, keyed by its name on the
 * HTTP bridge.
 *
 * Arguments that a schema declares with {@link anyValue}, {@link contentData} or
 * {@link optOpenRecord} are open: the host does not decide their keys. They
 * are KV and storage values, content field values (less the attribution the
 * host owns), custom-field filters, storage `where` clauses and `updateIf`
 * changes (which the storage repository validates), cron job data, log data,
 * and the HTTP request options (which the handler parses after the host
 * allowlist check, so a refused host never reads the request body).
 */
export const PLUGIN_OPERATIONS = {
	"kv/get": { capability: null, rpcMethod: "kvGet", input: key },
	"kv/set": { capability: null, rpcMethod: "kvSet", input: keyValue },
	"kv/getVersioned": { capability: null, rpcMethod: "kvGetVersioned", input: key },
	"kv/compareAndSet": { capability: null, rpcMethod: "kvCompareAndSet", input: keyCompareAndSet },
	"kv/compareAndDelete": {
		capability: null,
		rpcMethod: "kvCompareAndDelete",
		input: keyCompareAndDelete,
	},
	"kv/delete": { capability: null, rpcMethod: "kvDelete", input: key },
	"kv/list": { capability: null, rpcMethod: "kvList", input: keyPrefix },

	"settings/get": { capability: null, rpcMethod: "settingsGet", input: key },
	"settings/set": { capability: null, rpcMethod: "settingsSet", input: keyValue },
	"settings/getVersioned": { capability: null, rpcMethod: "settingsGetVersioned", input: key },
	"settings/compareAndSet": {
		capability: null,
		rpcMethod: "settingsCompareAndSet",
		input: keyCompareAndSet,
	},
	"settings/compareAndDelete": {
		capability: null,
		rpcMethod: "settingsCompareAndDelete",
		input: keyCompareAndDelete,
	},
	"settings/delete": { capability: null, rpcMethod: "settingsDelete", input: key },
	"settings/list": { capability: null, rpcMethod: "settingsList", input: keyPrefix },

	"storage/get": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageGet",
		input: storageItem,
	},
	"storage/getVersioned": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageGetVersioned",
		input: storageItem,
	},
	"storage/compareAndSet": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageCompareAndSet",
		input: storageItem.extend({ expectedRevision: expectedRevision(), data: anyValue() }),
	},
	"storage/compareAndDelete": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageCompareAndDelete",
		input: storageItem.extend({ expectedRevision: str("expectedRevision") }),
	},
	"storage/updateIf": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageUpdateIf",
		input: storageItem.extend({ args: anyValue() }),
	},
	"storage/put": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storagePut",
		input: storageItem.extend({ data: anyValue() }),
	},
	"storage/delete": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageDelete",
		input: storageItem,
	},
	"storage/query": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageQuery",
		input: z.object({
			collection: str("collection"),
			where: optOpenRecord("where"),
			orderBy: orderBy(),
			limit: lenient((value) =>
				typeof value === "number" ? Math.max(1, Math.min(value, 100)) : undefined,
			),
			cursor: lenient((value) => (typeof value === "string" ? value : undefined)),
		}),
	},
	"storage/count": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageCount",
		input: z.object({ collection: str("collection"), where: optOpenRecord("where") }),
	},
	"storage/getMany": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageGetMany",
		input: storageIds,
	},
	"storage/putMany": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storagePutMany",
		input: z.object({ collection: str("collection"), items: storageItems("items") }),
	},
	"storage/deleteMany": {
		capability: null,
		checkCaller: declaredStorageCollection,
		rpcMethod: "storageDeleteMany",
		input: storageIds,
	},

	"content/get": { capability: "content:read", rpcMethod: "contentGet", input: entry },
	"content/list": {
		capability: "content:read",
		rpcMethod: "contentList",
		input: z.object({
			collection: collectionName(),
			where: z
				.object(
					{
						fieldFilters: optOpenRecord("where.fieldFilters"),
						status: optStr("status"),
						locale: optStr("locale"),
					},
					{ error: "Parameter where must be an object when provided" },
				)
				.optional(),
			limit: lenient(clampedLimit),
			cursor: optStr("cursor"),
			orderBy: orderBy(),
		}),
	},
	"content/translations": {
		capability: "content:read",
		rpcMethod: "contentTranslations",
		input: entry,
	},
	"content/publicUrl": { capability: "content:read", rpcMethod: "contentPublicUrl", input: entry },
	"content/listRevisions": {
		capability: "content:revisions:read",
		rpcMethod: "contentListRevisions",
		input: entry.extend({
			options: z
				.object(
					{ limit: unchecked<number>() },
					{ error: "Parameter options must be an object when provided" },
				)
				.optional(),
		}),
	},
	"content/getRevision": {
		capability: "content:revisions:read",
		rpcMethod: "contentGetRevision",
		input: entry.extend({ revisionId: str("revisionId") }),
	},
	"content/create": {
		capability: "content:write",
		rpcMethod: "contentCreate",
		input: z.object({
			collection: collectionName(),
			data: contentData(),
			options: z
				.object(
					{ locale: optStr("locale"), translationOf: optStr("translationOf") },
					{ error: "Parameter options must be an object when provided" },
				)
				.optional(),
			originHook: optStr("originHook").transform((value) =>
				value === "content:beforeSave" || value === "content:afterSave" ? value : undefined,
			),
		}),
	},
	"content/update": {
		capability: "content:write",
		rpcMethod: "contentUpdate",
		input: entry.extend({ data: contentData() }),
	},
	"content/delete": { capability: "content:write", rpcMethod: "contentDelete", input: entry },
	"content/getVersioned": {
		capability: "content:publish",
		rpcMethod: "contentGetVersioned",
		input: entry,
	},
	"content/publish": {
		capability: "content:publish",
		rpcMethod: "contentPublish",
		input: entryTransition,
	},
	"content/unpublish": {
		capability: "content:publish",
		rpcMethod: "contentUnpublish",
		input: entryTransition,
	},
	"content/schedule": {
		capability: "content:publish",
		rpcMethod: "contentSchedule",
		input: entry.extend({
			scheduledAt: str("scheduledAt"),
			revision: str("revision"),
			invocationId: optStr("invocationId"),
		}),
	},
	"content/unschedule": {
		capability: "content:publish",
		rpcMethod: "contentUnschedule",
		input: entryTransition,
	},
	"content/getTrashedVersioned": {
		capability: "content:restore",
		rpcMethod: "contentGetTrashedVersioned",
		input: entry,
	},
	"content/restore": {
		capability: "content:restore",
		rpcMethod: "contentRestore",
		input: entryTransition,
	},

	"schema/listCollections": {
		capability: "schema:read",
		rpcMethod: "schemaListCollections",
		input: z.object({}),
	},
	"schema/getCollection": {
		capability: "schema:read",
		rpcMethod: "schemaGetCollection",
		input: z.object({ slug: collectionName("slug") }),
	},

	"comments/get": { capability: "comments:read", rpcMethod: "commentGet", input: id },
	"comments/list": {
		capability: "comments:read",
		rpcMethod: "commentList",
		input: z.object({
			status: optCommentStatus("status"),
			collection: optStr("collection"),
			contentId: optStr("contentId"),
			limit: boundedLimit(),
			cursor: optStr("cursor"),
		}),
	},
	"comments/count": {
		capability: "comments:read",
		rpcMethod: "commentCount",
		input: z.object({
			status: optCommentStatus("status"),
			collection: optStr("collection"),
			contentId: optStr("contentId"),
		}),
	},
	"comments/setStatus": {
		capability: "comments:moderate",
		rpcMethod: "commentSetStatus",
		input: z.object({
			id: str("id"),
			status: commentStatus("status"),
			expectedStatus: commentStatus("expectedStatus"),
		}),
	},

	"taxonomy/list": {
		capability: "taxonomies:read",
		rpcMethod: "taxonomyList",
		input: z.object({ locale: optStr("locale") }),
	},
	"taxonomy/terms": {
		capability: "taxonomies:read",
		rpcMethod: "taxonomyTerms",
		input: z.object({ taxonomy: str("taxonomy"), locale: optStr("locale") }),
	},
	"taxonomy/entryTerms": {
		capability: "taxonomies:read",
		rpcMethod: "taxonomyEntryTerms",
		input: z.object({
			collection: str("collection"),
			entryId: str("entryId"),
			taxonomy: optStr("taxonomy"),
			locale: optStr("locale"),
		}),
	},
	"taxonomy/createTerm": {
		capability: "taxonomies:write",
		rpcMethod: "taxonomyCreateTerm",
		input: z.object({
			taxonomy: str("taxonomy"),
			input: z.object(
				{
					parentId: z
						.custom<string | null>((value) => value === null || typeof value === "string", {
							error: "Parameter input.parentId must be a string or null",
						})
						.optional(),
					slug: optStr("slug"),
					description: optStr("description"),
					locale: optStr("locale"),
					translationOf: optStr("translationOf"),
					label: str("label"),
				},
				{ error: "Missing required object parameter: input" },
			),
		}),
	},
	"taxonomy/addEntryTerms": {
		capability: "taxonomies:write",
		rpcMethod: "taxonomyAddEntryTerms",
		input: entryTerms,
	},
	"taxonomy/removeEntryTerms": {
		capability: "taxonomies:write",
		rpcMethod: "taxonomyRemoveEntryTerms",
		input: entryTerms,
	},

	"bylines/get": { capability: "bylines:read", rpcMethod: "bylineGet", input: id },
	"bylines/list": {
		capability: "bylines:read",
		rpcMethod: "bylineList",
		input: z.object({ locale: optStr("locale"), limit: boundedLimit(), cursor: optStr("cursor") }),
	},
	"bylines/entriesBylines": {
		capability: "bylines:read",
		rpcMethod: "bylineEntriesBylines",
		input: z.object({
			collection: collectionName(),
			entryIds: stringArray("entryIds", "entryIds must be an array of strings"),
		}),
	},

	"redirect/list": {
		capability: "redirects:read",
		rpcMethod: "redirectList",
		input: z.object({
			limit: redirectListOption((value): value is number => typeof value === "number").optional(),
			cursor: redirectListOption((value): value is string => typeof value === "string").optional(),
			search: redirectListOption((value): value is string => typeof value === "string").optional(),
			group: redirectListOption((value): value is string => typeof value === "string").optional(),
			enabled: redirectListOption(
				(value): value is boolean => typeof value === "boolean",
			).optional(),
			auto: redirectListOption((value): value is boolean => typeof value === "boolean").optional(),
		}),
	},
	"redirect/get": { capability: "redirects:read", rpcMethod: "redirectGet", input: id },
	"redirect/create": {
		capability: "redirects:write",
		rpcMethod: "redirectCreate",
		input: z.object({ input: redirectCreateInput() }),
	},
	"redirect/update": {
		capability: "redirects:write",
		rpcMethod: "redirectUpdate",
		input: z.object({ id: str("id"), input: redirectUpdateInput() }),
	},
	"redirect/delete": {
		capability: "redirects:write",
		rpcMethod: "redirectDelete",
		input: z.object({ id: str("id"), revision: str("revision") }),
	},

	"media/get": { capability: "media:read", rpcMethod: "mediaGet", input: id },
	"media/list": {
		capability: "media:read",
		rpcMethod: "mediaList",
		input: z.object({
			limit: lenient((value) => (typeof value === "number" ? value : undefined)),
			cursor: optStr("cursor"),
			mimeType: optStr("mimeType"),
		}),
	},
	"media/readBytes": {
		capability: "media:bytes:read",
		rpcMethod: "mediaReadBytes",
		input: z.object({
			maxBytes: z
				.custom<number>((value) => typeof value === "number", {
					error: "media/readBytes: maxBytes must be a number",
					params: { errorType: "TypeError" },
				})
				.optional(),
			id: str("id"),
		}),
	},
	"media/updateMetadata": {
		capability: "media:metadata:write",
		rpcMethod: "mediaUpdateMetadata",
		input: z.object({
			id: str("id"),
			patch: z.unknown().optional().transform(parsePluginMediaMetadataPatch),
		}),
	},
	"media/upload": {
		capability: "media:write",
		rpcMethod: "mediaUpload",
		input: z.object({
			filename: str("filename"),
			contentType: str("contentType"),
			bytes: bytes("media/upload: bytes must be a base64-encoded string or an array of bytes"),
		}),
	},
	"media/delete": {
		capability: "media:write",
		rpcMethod: "mediaDelete",
		input: z.object({ id: str("id"), invocationId: optStr("invocationId") }),
	},

	"http/fetch": {
		capability: "network:request",
		rpcMethod: "httpFetch",
		input: z.object({ url: str("url"), init: anyValue() }),
	},

	"email/send": {
		capability: "email:send",
		rpcMethod: "emailSend",
		input: z.object({ message: emailMessage() }),
	},

	"users/get": { capability: "users:read", rpcMethod: "userGet", input: id },
	"users/getByEmail": {
		capability: "users:read",
		rpcMethod: "userGetByEmail",
		input: z.object({ email: str("email") }),
	},
	"users/list": {
		capability: "users:read",
		rpcMethod: "userList",
		input: z.object({
			role: lenient((value) => (value === undefined ? undefined : Number(value))),
			limit: lenient(clampedLimit),
			cursor: lenient((value) => (typeof value === "string" && value ? value : undefined)),
		}),
	},

	"cron/schedule": {
		capability: null,
		rpcMethod: "cronSchedule",
		input: z.object({
			name: str("name"),
			schedule: str("schedule"),
			data: optOpenRecord("data"),
		}),
	},
	"cron/cancel": {
		capability: null,
		rpcMethod: "cronCancel",
		input: z.object({ name: str("name") }),
	},
	"cron/list": { capability: null, rpcMethod: "cronList", input: z.object({}) },

	log: {
		capability: null,
		rpcMethod: "log",
		input: z.object({ level: logLevel("level"), msg: str("msg"), data: anyValue() }),
	},
} as const satisfies Record<string, PluginOperation>;

export type PluginOperationName = keyof typeof PLUGIN_OPERATIONS;

/** An operation's arguments after the dispatcher has parsed them. */
export type PluginOperationInput<N extends PluginOperationName> = z.output<
	(typeof PLUGIN_OPERATIONS)[N]["input"]
>;

export function isPluginOperation(name: string): name is PluginOperationName {
	return Object.hasOwn(PLUGIN_OPERATIONS, name);
}

/** @throws Error when the plugin does not hold the capability the operation declares. */
export function requirePluginOperationCapability(
	name: PluginOperationName,
	capabilities: readonly string[],
): void {
	const { capability } = PLUGIN_OPERATIONS[name];
	if (capability === null || capabilities.includes(capability)) return;
	if (capability === "network:request" && capabilities.includes("network:request:unrestricted")) {
		return;
	}
	throw new Error(`Missing capability: ${capability}`);
}

/** The Workers RPC method names of every operation. */
export function pluginOperationRpcMethods(): string[] {
	return Object.values(PLUGIN_OPERATIONS).map((operation: PluginOperation) => operation.rpcMethod);
}
