import { PluginStorageRepository } from "../../../database/repositories/plugin-storage.js";
import { chunks } from "../../../utils/chunks.js";
import {
	optionalRecord,
	requireExpectedRevision,
	requireOrderBy,
	requireStorageItems,
	requireString,
	requireStringArray,
	validateStorageCollection,
} from "./args.js";
import type {
	PluginOperationArgs,
	PluginOperationContext,
	PluginOperationHandler,
} from "./types.js";

/** Items per database batch, where the host batches writes. */
const PUT_MANY_BATCH_SIZE = 100;

function storageRepo(args: PluginOperationArgs, { plugin, host }: PluginOperationContext) {
	const collection = requireString(args, "collection");
	validateStorageCollection(plugin, collection);
	const config = plugin.storageConfig?.[collection];
	return new PluginStorageRepository(host.db, plugin.pluginId, collection, [
		...(config?.indexes ?? []),
		...(config?.uniqueIndexes ?? []),
	]);
}

export const storageHandlers = {
	"storage/get": (args, context) => storageRepo(args, context).get(requireString(args, "id")),
	"storage/getVersioned": (args, context) =>
		storageRepo(args, context).getVersioned(requireString(args, "id")),
	"storage/compareAndSet": (args, context) =>
		storageRepo(args, context).compareAndSet(
			requireString(args, "id"),
			requireExpectedRevision(args),
			args.data,
		),
	"storage/compareAndDelete": (args, context) =>
		storageRepo(args, context).compareAndDelete(
			requireString(args, "id"),
			requireString(args, "expectedRevision"),
		),
	"storage/updateIf": (args, context) =>
		storageRepo(args, context).updateIf(requireString(args, "id"), args.args),
	"storage/put": async (args, context) => {
		await storageRepo(args, context).put(requireString(args, "id"), args.data);
	},
	"storage/delete": (args, context) => storageRepo(args, context).delete(requireString(args, "id")),
	"storage/query": async (args, context) => {
		const repo = storageRepo(args, context);
		const result = await repo.query({
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the repository validates the where clause vocabulary
			where: optionalRecord(args, "where") as never,
			orderBy: requireOrderBy(args, "orderBy"),
			limit: typeof args.limit === "number" ? Math.max(1, Math.min(args.limit, 100)) : undefined,
			cursor: typeof args.cursor === "string" ? args.cursor : undefined,
		});
		return { items: result.items, hasMore: result.hasMore, cursor: result.cursor };
	},
	"storage/count": (args, context) => {
		const repo = storageRepo(args, context);
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the repository validates the where clause vocabulary
		return repo.count(optionalRecord(args, "where") as never);
	},
	"storage/getMany": async (args, context) => {
		const repo = storageRepo(args, context);
		const ids = requireStringArray(args, "ids");
		if (ids.length === 0) return new Map<string, unknown>();
		return repo.getMany(ids);
	},
	"storage/putMany": async (args, context) => {
		const repo = storageRepo(args, context);
		const items = requireStorageItems(args, "items");
		if (items.length === 0) return;
		const { batch } = context.host;
		if (!batch) {
			await repo.putMany(items);
			return;
		}
		for (const chunk of chunks(items, PUT_MANY_BATCH_SIZE)) {
			await batch(repo.compilePutMany(chunk));
		}
	},
	"storage/deleteMany": async (args, context) => {
		const repo = storageRepo(args, context);
		const ids = requireStringArray(args, "ids");
		if (ids.length === 0) return 0;
		return repo.deleteMany(ids);
	},
} satisfies Record<string, PluginOperationHandler>;
