import type { CurrentPluginCapability } from "../types.js";

export interface PluginOperation {
	/** `null` when every plugin may call the operation. */
	readonly capability: CurrentPluginCapability | null;
	/** Method name on the Workers RPC bridge, or `null` when that bridge has no such method. */
	readonly rpcMethod: string | null;
}

/**
 * Every host operation a sandboxed plugin can call, keyed by its name on the
 * HTTP bridge.
 */
export const PLUGIN_OPERATIONS = {
	"kv/get": { capability: null, rpcMethod: "kvGet" },
	"kv/set": { capability: null, rpcMethod: "kvSet" },
	"kv/getVersioned": { capability: null, rpcMethod: "kvGetVersioned" },
	"kv/compareAndSet": { capability: null, rpcMethod: "kvCompareAndSet" },
	"kv/compareAndDelete": { capability: null, rpcMethod: "kvCompareAndDelete" },
	"kv/delete": { capability: null, rpcMethod: "kvDelete" },
	"kv/list": { capability: null, rpcMethod: "kvList" },

	"settings/get": { capability: null, rpcMethod: "settingsGet" },
	"settings/set": { capability: null, rpcMethod: "settingsSet" },
	"settings/getVersioned": { capability: null, rpcMethod: "settingsGetVersioned" },
	"settings/compareAndSet": { capability: null, rpcMethod: "settingsCompareAndSet" },
	"settings/compareAndDelete": { capability: null, rpcMethod: "settingsCompareAndDelete" },
	"settings/delete": { capability: null, rpcMethod: "settingsDelete" },
	"settings/list": { capability: null, rpcMethod: "settingsList" },

	"storage/get": { capability: null, rpcMethod: "storageGet" },
	"storage/getVersioned": { capability: null, rpcMethod: "storageGetVersioned" },
	"storage/compareAndSet": { capability: null, rpcMethod: "storageCompareAndSet" },
	"storage/compareAndDelete": { capability: null, rpcMethod: "storageCompareAndDelete" },
	"storage/updateIf": { capability: null, rpcMethod: "storageUpdateIf" },
	"storage/put": { capability: null, rpcMethod: "storagePut" },
	"storage/delete": { capability: null, rpcMethod: "storageDelete" },
	"storage/query": { capability: null, rpcMethod: "storageQuery" },
	"storage/count": { capability: null, rpcMethod: "storageCount" },
	"storage/getMany": { capability: null, rpcMethod: "storageGetMany" },
	"storage/putMany": { capability: null, rpcMethod: "storagePutMany" },
	"storage/deleteMany": { capability: null, rpcMethod: "storageDeleteMany" },

	"content/get": { capability: "content:read", rpcMethod: "contentGet" },
	"content/list": { capability: "content:read", rpcMethod: "contentList" },
	"content/translations": { capability: "content:read", rpcMethod: "contentTranslations" },
	"content/publicUrl": { capability: "content:read", rpcMethod: "contentPublicUrl" },
	"content/listRevisions": {
		capability: "content:revisions:read",
		rpcMethod: "contentListRevisions",
	},
	"content/getRevision": { capability: "content:revisions:read", rpcMethod: "contentGetRevision" },
	"content/create": { capability: "content:write", rpcMethod: "contentCreate" },
	"content/update": { capability: "content:write", rpcMethod: "contentUpdate" },
	"content/delete": { capability: "content:write", rpcMethod: "contentDelete" },
	"content/createMany": { capability: "content:write", rpcMethod: null },
	"content/updateMany": { capability: "content:write", rpcMethod: null },
	"content/deleteMany": { capability: "content:write", rpcMethod: null },
	"content/getVersioned": { capability: "content:publish", rpcMethod: "contentGetVersioned" },
	"content/publish": { capability: "content:publish", rpcMethod: "contentPublish" },
	"content/unpublish": { capability: "content:publish", rpcMethod: "contentUnpublish" },
	"content/schedule": { capability: "content:publish", rpcMethod: "contentSchedule" },
	"content/unschedule": { capability: "content:publish", rpcMethod: "contentUnschedule" },
	"content/getTrashedVersioned": {
		capability: "content:restore",
		rpcMethod: "contentGetTrashedVersioned",
	},
	"content/restore": { capability: "content:restore", rpcMethod: "contentRestore" },

	"schema/listCollections": { capability: "schema:read", rpcMethod: "schemaListCollections" },
	"schema/getCollection": { capability: "schema:read", rpcMethod: "schemaGetCollection" },

	"comments/get": { capability: "comments:read", rpcMethod: "commentGet" },
	"comments/list": { capability: "comments:read", rpcMethod: "commentList" },
	"comments/count": { capability: "comments:read", rpcMethod: "commentCount" },
	"comments/setStatus": { capability: "comments:moderate", rpcMethod: "commentSetStatus" },

	"taxonomy/list": { capability: "taxonomies:read", rpcMethod: "taxonomyList" },
	"taxonomy/terms": { capability: "taxonomies:read", rpcMethod: "taxonomyTerms" },
	"taxonomy/entryTerms": { capability: "taxonomies:read", rpcMethod: "taxonomyEntryTerms" },
	"taxonomy/createTerm": { capability: "taxonomies:write", rpcMethod: "taxonomyCreateTerm" },
	"taxonomy/addEntryTerms": { capability: "taxonomies:write", rpcMethod: "taxonomyAddEntryTerms" },
	"taxonomy/removeEntryTerms": {
		capability: "taxonomies:write",
		rpcMethod: "taxonomyRemoveEntryTerms",
	},

	"bylines/get": { capability: "bylines:read", rpcMethod: "bylineGet" },
	"bylines/list": { capability: "bylines:read", rpcMethod: "bylineList" },
	"bylines/entriesBylines": { capability: "bylines:read", rpcMethod: "bylineEntriesBylines" },

	"redirect/list": { capability: "redirects:read", rpcMethod: "redirectList" },
	"redirect/get": { capability: "redirects:read", rpcMethod: "redirectGet" },
	"redirect/create": { capability: "redirects:write", rpcMethod: "redirectCreate" },
	"redirect/update": { capability: "redirects:write", rpcMethod: "redirectUpdate" },
	"redirect/delete": { capability: "redirects:write", rpcMethod: "redirectDelete" },

	"media/get": { capability: "media:read", rpcMethod: "mediaGet" },
	"media/list": { capability: "media:read", rpcMethod: "mediaList" },
	"media/readBytes": { capability: "media:bytes:read", rpcMethod: "mediaReadBytes" },
	"media/updateMetadata": { capability: "media:metadata:write", rpcMethod: "mediaUpdateMetadata" },
	"media/upload": { capability: "media:write", rpcMethod: "mediaUpload" },
	"media/delete": { capability: "media:write", rpcMethod: "mediaDelete" },

	"http/fetch": { capability: "network:request", rpcMethod: "httpFetch" },

	"email/send": { capability: "email:send", rpcMethod: "emailSend" },

	"users/get": { capability: "users:read", rpcMethod: "userGet" },
	"users/getByEmail": { capability: "users:read", rpcMethod: "userGetByEmail" },
	"users/list": { capability: "users:read", rpcMethod: "userList" },

	"cron/schedule": { capability: null, rpcMethod: "cronSchedule" },
	"cron/cancel": { capability: null, rpcMethod: "cronCancel" },
	"cron/list": { capability: null, rpcMethod: "cronList" },

	log: { capability: null, rpcMethod: "log" },
} as const satisfies Record<string, PluginOperation>;

export type PluginOperationName = keyof typeof PLUGIN_OPERATIONS;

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

/** The Workers RPC method names of every operation that has one. */
export function pluginOperationRpcMethods(): string[] {
	return Object.values(PLUGIN_OPERATIONS).flatMap((operation: PluginOperation) =>
		operation.rpcMethod === null ? [] : [operation.rpcMethod],
	);
}
