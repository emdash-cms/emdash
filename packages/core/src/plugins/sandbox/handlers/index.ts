import {
	isPluginOperation,
	PLUGIN_OPERATIONS,
	requirePluginOperationCapability,
	type PluginOperationName,
} from "../operations.js";
import { contentHandlers } from "./content.js";
import { kvHandlers } from "./kv.js";
import { platformHandlers } from "./platform.js";
import { siteHandlers } from "./site.js";
import { storageHandlers } from "./storage.js";
import type {
	PluginOperationArgs,
	PluginOperationContext,
	PluginOperationHandler,
} from "./types.js";

export type {
	PluginMediaStorage,
	PluginOperationArgs,
	PluginOperationCaller,
	PluginOperationContext,
	PluginOperationHandler,
	PluginOperationHost,
} from "./types.js";

/** The one implementation of every operation in {@link PLUGIN_OPERATIONS}. */
export const PLUGIN_OPERATION_HANDLERS: Record<PluginOperationName, PluginOperationHandler> = {
	...kvHandlers,
	...storageHandlers,
	...contentHandlers,
	...siteHandlers,
	...platformHandlers,
} satisfies Record<keyof typeof PLUGIN_OPERATIONS, PluginOperationHandler>;

/**
 * Run a plugin operation: look it up, check the calling plugin holds its
 * capability, and call its handler.
 *
 * @throws Error for an unknown operation or a missing capability, and
 *   whatever the operation's handler throws.
 */
export async function dispatchPluginOperation(
	name: string,
	args: PluginOperationArgs,
	context: PluginOperationContext,
): Promise<unknown> {
	if (!isPluginOperation(name)) throw new Error(`Unknown bridge method: ${name}`);
	requirePluginOperationCapability(name, context.plugin.capabilities);
	return PLUGIN_OPERATION_HANDLERS[name](args, context);
}
