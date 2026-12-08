import { PluginStorageRepository } from "../../../database/repositories/plugin-storage.js";
import { chunks } from "../../../utils/chunks.js";
import type { PluginOperationContext, PluginOperationHandlers } from "./types.js";

/** Items per database batch, where the host batches writes. */
const PUT_MANY_BATCH_SIZE = 100;

function storageRepo(collection: string, { plugin, host }: PluginOperationContext) {
	const config = plugin.storageConfig?.[collection];
	return new PluginStorageRepository(host.db, plugin.pluginId, collection, [
		...(config?.indexes ?? []),
		...(config?.uniqueIndexes ?? []),
	]);
}

export const storageHandlers = {
	"storage/get": ({ collection, id }, context) => storageRepo(collection, context).get(id),
	"storage/getVersioned": ({ collection, id }, context) =>
		storageRepo(collection, context).getVersioned(id),
	"storage/compareAndSet": ({ collection, id, expectedRevision, data }, context) =>
		storageRepo(collection, context).compareAndSet(id, expectedRevision, data),
	"storage/compareAndDelete": ({ collection, id, expectedRevision }, context) =>
		storageRepo(collection, context).compareAndDelete(id, expectedRevision),
	"storage/updateIf": ({ collection, id, args }, context) =>
		storageRepo(collection, context).updateIf(id, args),
	"storage/put": async ({ collection, id, data }, context) => {
		await storageRepo(collection, context).put(id, data);
	},
	"storage/delete": ({ collection, id }, context) => storageRepo(collection, context).delete(id),
	"storage/query": async ({ collection, where, orderBy, limit, cursor }, context) => {
		const result = await storageRepo(collection, context).query({
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the repository validates the where clause vocabulary
			where: where as never,
			orderBy,
			limit,
			cursor,
		});
		return { items: result.items, hasMore: result.hasMore, cursor: result.cursor };
	},
	"storage/count": ({ collection, where }, context) =>
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the repository validates the where clause vocabulary
		storageRepo(collection, context).count(where as never),
	"storage/getMany": async ({ collection, ids }, context) => {
		const repo = storageRepo(collection, context);
		if (ids.length === 0) return new Map<string, unknown>();
		return repo.getMany(ids);
	},
	"storage/putMany": async ({ collection, items }, context) => {
		const repo = storageRepo(collection, context);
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
	"storage/deleteMany": async ({ collection, ids }, context) => {
		const repo = storageRepo(collection, context);
		if (ids.length === 0) return 0;
		return repo.deleteMany(ids);
	},
} satisfies Partial<PluginOperationHandlers>;
