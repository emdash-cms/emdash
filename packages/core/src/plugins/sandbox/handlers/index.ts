import {
	isPluginOperation,
	PLUGIN_OPERATIONS,
	requirePluginOperationCapability,
	type PluginOperation,
	type PluginOperationInput,
	type PluginOperationName,
} from "../operations.js";
import { contentHandlers } from "./content.js";
import { codedError } from "./input.js";
import { kvHandlers } from "./kv.js";
import { platformHandlers } from "./platform.js";
import { siteHandlers } from "./site.js";
import { storageHandlers } from "./storage.js";
import type {
	PluginOperationArgs,
	PluginOperationContext,
	PluginOperationHandler,
	PluginOperationHandlers,
} from "./types.js";

export type {
	PluginMediaStorage,
	PluginOperationArgs,
	PluginOperationCaller,
	PluginOperationContext,
	PluginOperationHandler,
	PluginOperationHandlers,
	PluginOperationHost,
} from "./types.js";

/** The one implementation of every operation in {@link PLUGIN_OPERATIONS}. */
export const PLUGIN_OPERATION_HANDLERS: PluginOperationHandlers = {
	...kvHandlers,
	...storageHandlers,
	...contentHandlers,
	...siteHandlers,
	...platformHandlers,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object") return false;
	const proto: unknown = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** The paths of the arguments present in `raw` that parsing removed. */
function droppedPaths(raw: unknown, parsed: unknown, prefix = ""): string[] {
	if (!isPlainObject(raw) || !isPlainObject(parsed) || raw === parsed) return [];
	return Object.keys(raw).flatMap((key) => {
		const path = prefix ? `${prefix}.${key}` : key;
		if (!Object.hasOwn(parsed, key)) return raw[key] === undefined ? [] : [path];
		return droppedPaths(raw[key], parsed[key], path);
	});
}

/**
 * Parse an operation's arguments with its declared input schema.
 *
 * @returns the input its handler receives, and the paths of the arguments
 *   the schema does not declare, which the input leaves out.
 * @throws Error with the first invalid argument's message.
 */
export function parsePluginOperationInput<N extends PluginOperationName>(
	name: N,
	args: PluginOperationArgs,
): { input: PluginOperationInput<N>; dropped: string[] } {
	const result = PLUGIN_OPERATIONS[name].input.safeParse(args);
	if (!result.success) {
		const issue = result.error.issues[0];
		const message = issue?.message ?? `Invalid arguments for ${name}`;
		const params = issue?.code === "custom" ? issue.params : undefined;
		if (typeof params?.code === "string") throw codedError(params.code, message);
		throw params?.errorType === "TypeError" ? new TypeError(message) : new Error(message);
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the schema for N produced it
	const input = result.data as PluginOperationInput<N>;
	return { input, dropped: droppedPaths(args, input) };
}

const WARNED_KEY = Symbol.for("emdash:plugin-operation-dropped-arguments");
const MAX_WARNINGS = 1000;

function warnDroppedArguments(pluginId: string, name: string, dropped: string[]): void {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	const globals = globalThis as { [WARNED_KEY]?: Set<string> };
	const warned = (globals[WARNED_KEY] ??= new Set());
	for (const path of dropped) {
		const key = `${pluginId}\0${name}\0${path}`;
		if (warned.has(key) || warned.size >= MAX_WARNINGS) continue;
		warned.add(key);
		console.warn(
			`[plugin:${pluginId}] ${name} ignored the argument "${path}", which the operation does not declare. A future major version will reject it.`,
		);
	}
}

/**
 * Run a plugin operation: look it up, check the calling plugin holds its
 * capability, parse its arguments, and call its handler with the parsed input.
 *
 * @throws Error for an unknown operation, a missing capability or an invalid
 *   argument, and whatever the operation's handler throws.
 */
export async function dispatchPluginOperation(
	name: string,
	args: PluginOperationArgs,
	context: PluginOperationContext,
): Promise<unknown> {
	if (!isPluginOperation(name)) throw new Error(`Unknown bridge method: ${name}`);
	requirePluginOperationCapability(name, context.plugin.capabilities);
	const operation: PluginOperation = PLUGIN_OPERATIONS[name];
	operation.checkCaller?.(args, context.plugin);
	const { input, dropped } = parsePluginOperationInput(name, args);
	if (import.meta.env.DEV && dropped.length > 0) {
		warnDroppedArguments(context.plugin.pluginId, name, dropped);
	}
	const handler: PluginOperationHandler = PLUGIN_OPERATION_HANDLERS[name];
	return handler(input, context);
}
