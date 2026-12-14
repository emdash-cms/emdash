import { AsyncLocalStorage } from "node:async_hooks";

import { RpcTarget } from "cloudflare:workers";
import type {
	ContentActionCallbacks,
	DatabaseDescriptor,
	Database,
	I18nConfig,
	SandboxCommentModerateCallback,
	SandboxContentCreateCallback,
	SandboxOptions,
	TaxonomyAccessWithWrite,
} from "emdash";
import type { PluginOperationName } from "emdash/internal/plugins/operations";
import { createPluginSecretRedactor } from "emdash/plugins/secret-redactor";
import type { Kysely } from "kysely";

import type { CloudflareHostEnv } from "./bridge-host.js";

/**
 * The operations a plugin runs against the runtime isolate that started its
 * invocation, so they see that request's database, hooks and caches. Each
 * method passes its arguments to core's shared plugin operation dispatcher.
 */
export class PluginRuntimeBridge extends RpcTarget {
	// RPC callbacks enter a fresh async context, but the runtime DB is request-scoped.
	#runInContext = AsyncLocalStorage.snapshot();
	#pluginId: string;
	#capabilities: string[];
	#invocationId: string;
	#env: CloudflareHostEnv;
	#database: DatabaseDescriptor | undefined;
	#contentCreate: SandboxContentCreateCallback | null;
	#contentActions: ContentActionCallbacks | null;
	#taxonomyWrite: TaxonomyAccessWithWrite | null;
	#commentModerate: SandboxCommentModerateCallback | null;
	#i18nConfig: I18nConfig | null;
	#beforeContentWrite: SandboxOptions["beforeContentWrite"];

	constructor(
		pluginId: string,
		capabilities: string[],
		invocationId: string,
		env: CloudflareHostEnv,
		callbacks: {
			database?: DatabaseDescriptor;
			contentCreate?: SandboxContentCreateCallback | null;
			contentActions?: ContentActionCallbacks | null;
			taxonomyWrite?: TaxonomyAccessWithWrite | null;
			commentModerate?: SandboxCommentModerateCallback | null;
			i18nConfig?: I18nConfig | null;
			beforeContentWrite?: SandboxOptions["beforeContentWrite"];
		},
	) {
		super();
		this.#pluginId = pluginId;
		this.#capabilities = capabilities;
		this.#invocationId = invocationId;
		this.#env = env;
		this.#database = callbacks.database;
		this.#contentCreate = callbacks.contentCreate ?? null;
		this.#contentActions = callbacks.contentActions ?? null;
		this.#taxonomyWrite = callbacks.taxonomyWrite ?? null;
		this.#commentModerate = callbacks.commentModerate ?? null;
		this.#i18nConfig = callbacks.i18nConfig ?? null;
		this.#beforeContentWrite = callbacks.beforeContentWrite;
	}

	#run(name: PluginOperationName, args: Record<string, unknown>): Promise<unknown> {
		return this.#runInContext(async () => {
			const { createCloudflareOperationContext, runCloudflareOperation } =
				await import("./bridge-host.js");
			const { getRequestContext } = await import("emdash/request-context");
			const run = async (db: Kysely<Database>) => {
				const context = createCloudflareOperationContext(
					this.#env,
					{
						pluginId: this.#pluginId,
						capabilities: this.#capabilities,
						allowedHosts: [],
						storageCollections: [],
						secretRedactor: createPluginSecretRedactor(),
						i18nConfig: this.#i18nConfig,
						invocationId: this.#invocationId,
					},
					{
						contentCreate: () => this.#contentCreate,
						contentActions: () => this.#contentActions,
						taxonomyWrite: () => this.#taxonomyWrite,
						commentModerate: () => this.#commentModerate,
						beforeContentWrite: this.#beforeContentWrite,
					},
					db,
					this.#database,
				);
				return runCloudflareOperation(name, args, context);
			};
			const requestDb = getRequestContext()?.db;
			if (requestDb) {
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Core owns the database in the restored request context.
				return run(requestDb as Kysely<Database>);
			}
			const { withBridgeDb } = await import("./bridge-db.js");
			return withBridgeDb(this.#database, run, this.#env.DB);
		});
	}

	contentCreate(
		collection: string,
		data: Record<string, unknown>,
		options?: Record<string, unknown>,
		invocationId?: string,
	) {
		return this.#run("content/create", { collection, data, options, invocationId });
	}

	contentUpdate(collection: string, id: string, data: Record<string, unknown>) {
		return this.#run("content/update", { collection, id, data });
	}

	contentDelete(collection: string, id: string, invocationId?: string) {
		return this.#run("content/delete", { collection, id, invocationId });
	}

	contentGetVersioned(collection: string, id: string) {
		return this.#run("content/getVersioned", { collection, id });
	}

	contentPublish(collection: string, id: string, revision: string, _invocationId?: string) {
		return this.#run("content/publish", { collection, id, revision });
	}

	contentUnpublish(collection: string, id: string, revision: string, _invocationId?: string) {
		return this.#run("content/unpublish", { collection, id, revision });
	}

	contentSchedule(
		collection: string,
		id: string,
		scheduledAt: string,
		revision: string,
		_invocationId?: string,
	) {
		return this.#run("content/schedule", { collection, id, scheduledAt, revision });
	}

	contentUnschedule(collection: string, id: string, revision: string, _invocationId?: string) {
		return this.#run("content/unschedule", { collection, id, revision });
	}

	contentGetTrashedVersioned(collection: string, id: string) {
		return this.#run("content/getTrashedVersioned", { collection, id });
	}

	contentRestore(collection: string, id: string, revision: string, _invocationId?: string) {
		return this.#run("content/restore", { collection, id, revision });
	}

	mediaDelete(id: string, _invocationId?: string) {
		return this.#run("media/delete", { id });
	}

	taxonomyCreateTerm(taxonomy: string, input: unknown) {
		return this.#run("taxonomy/createTerm", { taxonomy, input });
	}

	taxonomyAddEntryTerms(collection: string, entryId: string, taxonomy: string, termIds: string[]) {
		return this.#run("taxonomy/addEntryTerms", { collection, entryId, taxonomy, termIds });
	}

	taxonomyRemoveEntryTerms(
		collection: string,
		entryId: string,
		taxonomy: string,
		termIds: string[],
	) {
		return this.#run("taxonomy/removeEntryTerms", { collection, entryId, taxonomy, termIds });
	}

	commentSetStatus(id: string, status: string, expectedStatus: string) {
		return this.#run("comments/setStatus", { id, status, expectedStatus });
	}
}
