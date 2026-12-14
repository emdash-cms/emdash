import { defineCommand } from "citty";
import { consola } from "consola";

import {
	type CacheInvalidateEntry,
	type CacheInvalidateOptions,
	type CacheInvalidateResult,
	EmDashApiError,
} from "../../client/index.js";
import { connectionArgs, createClientFromArgs } from "../client-factory.js";
import { configureOutputMode, escapeForTerminal, output } from "../output.js";

const VALUE_TAKING_OTHER_FLAGS = new Set(["--url", "-u", "--token", "-t", "--header", "-H"]);
const VALUE_TAKING_OTHER_LONG_FLAG_PREFIXES = ["--url=", "--token=", "--header=", "-H="];

function isMissingFlagValue(next: string | undefined): boolean {
	return next === undefined || next === "" || next.startsWith("-");
}

function parseBooleanFlagValue(flag: string, rawValue: string): boolean {
	if (rawValue === "true") return true;
	if (rawValue === "false") return false;
	throw new Error(`Invalid value for ${flag}: expected "true" or "false"`);
}

/**
 * Parse repeatable target flags and `--locale` / `--all` / `--json` from raw CLI tokens,
 * rejecting unexpected positional arguments, unknown flags, or missing/empty option values.
 */
export function parseRawCacheInvalidateArgs(rawArgs: readonly string[]): ParsedCacheInvalidateArgs {
	const entries: string[] = [];
	const paths: string[] = [];
	const tags: string[] = [];
	let locale: string | undefined;
	let all = false;
	let json: boolean | undefined;

	for (let i = 0; i < rawArgs.length; i++) {
		const arg = rawArgs[i];
		if (arg === undefined) break;
		if (arg === "--") {
			if (i + 1 < rawArgs.length) {
				throw new Error(`Unexpected argument: ${rawArgs[i + 1]}`);
			}
			break;
		}

		if (arg === "--all") {
			all = true;
			continue;
		}
		if (arg === "--no-all") {
			all = false;
			continue;
		}
		if (arg.startsWith("--all=")) {
			all = parseBooleanFlagValue("--all", arg.slice("--all=".length));
			continue;
		}
		if (arg.startsWith("--no-all=")) {
			all = !parseBooleanFlagValue("--no-all", arg.slice("--no-all=".length));
			continue;
		}
		if (arg === "--json") {
			json = true;
			continue;
		}
		if (arg === "--no-json") {
			json = false;
			continue;
		}
		if (arg.startsWith("--json=")) {
			json = parseBooleanFlagValue("--json", arg.slice("--json=".length));
			continue;
		}
		if (arg.startsWith("--no-json=")) {
			json = !parseBooleanFlagValue("--no-json", arg.slice("--no-json=".length));
			continue;
		}
		if (arg === "--help" || arg === "-h") {
			continue;
		}
		if (arg === "--entry" || arg === "--path" || arg === "--tag") {
			const next = rawArgs[i + 1];
			if (next === undefined || isMissingFlagValue(next)) {
				throw new Error(`${arg} requires a value`);
			}
			if (arg === "--entry") entries.push(next);
			else if (arg === "--path") paths.push(next);
			else tags.push(next);
			i++;
			continue;
		}
		if (arg.startsWith("--entry=") || arg.startsWith("--path=") || arg.startsWith("--tag=")) {
			const eq = arg.indexOf("=");
			const flag = arg.slice(0, eq);
			const value = arg.slice(eq + 1);
			if (!value) {
				throw new Error(`${flag} requires a value`);
			}
			if (flag === "--entry") entries.push(value);
			else if (flag === "--path") paths.push(value);
			else tags.push(value);
			continue;
		}
		if (arg === "--locale") {
			const next = rawArgs[i + 1];
			if (next === undefined || isMissingFlagValue(next)) {
				throw new Error("--locale requires a value");
			}
			locale = next;
			i++;
			continue;
		}
		if (arg.startsWith("--locale=")) {
			const value = arg.slice("--locale=".length);
			if (!value) {
				throw new Error("--locale requires a value");
			}
			locale = value;
			continue;
		}
		if (VALUE_TAKING_OTHER_FLAGS.has(arg)) {
			const next = rawArgs[i + 1];
			if (next === undefined || isMissingFlagValue(next)) {
				throw new Error(`${arg} requires a value`);
			}
			i++;
			continue;
		}
		const matchingPrefix = VALUE_TAKING_OTHER_LONG_FLAG_PREFIXES.find((prefix) =>
			arg.startsWith(prefix),
		);
		if (matchingPrefix) {
			const flag = matchingPrefix.slice(0, -1);
			const value = arg.slice(matchingPrefix.length);
			if (!value) {
				throw new Error(`${flag} requires a value`);
			}
			continue;
		}
		if (arg.startsWith("-")) {
			const flagName = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
			throw new Error(`Unknown option: ${flagName}`);
		}
		throw new Error(`Unexpected argument: ${arg}`);
	}

	return { entries, paths, tags, locale, all, ...(json !== undefined ? { json } : {}) };
}

/** Parse a `collection/id-or-slug` value for `--entry`. */
export function parseEntryTarget(value: string, locale?: string): CacheInvalidateEntry {
	const slashIndex = value.indexOf("/");
	if (slashIndex <= 0 || slashIndex === value.length - 1) {
		throw new Error(
			`Invalid --entry value "${value}". Expected "collection/id-or-slug" (for example "posts/hello-world").`,
		);
	}
	const collection = value.slice(0, slashIndex);
	const id = value.slice(slashIndex + 1);
	return locale ? { collection, id, locale } : { collection, id };
}

export interface ParsedCacheInvalidateArgs {
	entries: string[];
	paths: string[];
	tags: string[];
	locale?: string;
	all: boolean;
	json?: boolean;
}

/** Build the REST request payload from parsed CLI flags. */
export function buildCacheInvalidatePayload(
	parsed: ParsedCacheInvalidateArgs,
): CacheInvalidateOptions {
	const hasTargets = parsed.entries.length > 0 || parsed.paths.length > 0 || parsed.tags.length > 0;

	if (parsed.all) {
		if (hasTargets) {
			throw new Error("--all cannot be combined with --entry, --path, or --tag");
		}
		if (parsed.locale) {
			throw new Error("--locale can only be used with --entry");
		}
		return { all: true };
	}

	if (!hasTargets) {
		throw new Error("Specify at least one --entry, --path, or --tag, or pass --all");
	}

	if (parsed.locale && parsed.entries.length === 0) {
		throw new Error("--locale can only be used with --entry");
	}

	const entries =
		parsed.entries.length > 0
			? parsed.entries.map((raw) => parseEntryTarget(raw, parsed.locale))
			: undefined;
	const paths = parsed.paths.length > 0 ? parsed.paths : undefined;
	const tags = parsed.tags.length > 0 ? parsed.tags : undefined;

	if (entries) {
		const [firstEntry, ...restEntries] = entries;
		if (firstEntry !== undefined) {
			return {
				entries: [firstEntry, ...restEntries],
				...(paths ? { paths } : {}),
				...(tags ? { tags } : {}),
			};
		}
	}
	if (paths) {
		const [firstPath, ...restPaths] = paths;
		if (firstPath !== undefined) {
			return {
				paths: [firstPath, ...restPaths],
				...(tags ? { tags } : {}),
			};
		}
	}
	if (tags) {
		const [firstTag, ...restTags] = tags;
		if (firstTag !== undefined) {
			return { tags: [firstTag, ...restTags] };
		}
	}
	throw new Error("Specify at least one --entry, --path, or --tag, or pass --all");
}

const ROUTE_CACHE_STATUS_LABELS: Record<CacheInvalidateResult["routeCache"], string> = {
	invalidated: "invalidated",
	not_configured: "not_configured",
};

const OBJECT_CACHE_STATUS_LABELS: Record<CacheInvalidateResult["objectCache"], string> = {
	invalidated: "invalidated",
	not_configured: "not_configured",
	not_requested: "not_requested",
};

/** Format a human-readable summary of a cache invalidation response. */
export function formatCacheInvalidateSummary(result: CacheInvalidateResult): string[] {
	const routeStatus = Object.hasOwn(ROUTE_CACHE_STATUS_LABELS, result.routeCache)
		? ROUTE_CACHE_STATUS_LABELS[result.routeCache]
		: undefined;
	const objectStatus = Object.hasOwn(OBJECT_CACHE_STATUS_LABELS, result.objectCache)
		? OBJECT_CACHE_STATUS_LABELS[result.objectCache]
		: undefined;
	if (!routeStatus || !objectStatus) {
		throw new Error("Invalid cache invalidation response");
	}

	if (routeStatus !== "invalidated" && objectStatus !== "invalidated") {
		if (routeStatus === "not_configured" && objectStatus === "not_requested") {
			return ["Route caching is not configured on this site."];
		}
		return ["No route cache or object cache is configured on this site."];
	}

	const lines: string[] = [`Route cache: ${routeStatus}`, `Object cache: ${objectStatus}`];

	if (result.tags.length > 0) {
		lines.push(`Tags (${result.tags.length}): ${result.tags.map(escapeForTerminal).join(", ")}`);
	}
	if (result.paths.length > 0) {
		lines.push(`Paths (${result.paths.length}): ${result.paths.map(escapeForTerminal).join(", ")}`);
	}

	return lines;
}

export function extractCacheInvalidateFlags(
	args: {
		entry?: string;
		path?: string;
		tag?: string;
		locale?: string;
		all?: boolean;
		json?: boolean;
	},
	rawArgs?: readonly string[],
): ParsedCacheInvalidateArgs {
	if (rawArgs && rawArgs.length > 0) {
		return parseRawCacheInvalidateArgs(rawArgs);
	}

	return {
		entries: args.entry ? [args.entry] : [],
		paths: args.path ? [args.path] : [],
		tags: args.tag ? [args.tag] : [],
		locale: args.locale || undefined,
		all: args.all === true,
		...(args.json !== undefined ? { json: args.json } : {}),
	};
}

function detectJsonFlagFromRawArgs(rawArgs?: readonly string[]): boolean | undefined {
	if (!rawArgs) return undefined;
	let json: boolean | undefined;
	for (const arg of rawArgs) {
		if (arg === "--") break;
		if (arg === "--json" || arg === "--json=true" || arg === "--no-json=false") {
			json = true;
		} else if (arg === "--no-json" || arg === "--json=false" || arg === "--no-json=true") {
			json = false;
		}
	}
	return json;
}

const invalidateCommand = defineCommand({
	meta: {
		name: "invalidate",
		description:
			"Invalidate cached pages and object cache entries. Prefer --entry in scripts; --all costs several purge requests.",
	},
	args: {
		entry: {
			type: "string",
			description: 'Content entry as "collection/id-or-slug" (repeatable; recommended for scripts)',
		},
		locale: {
			type: "string",
			description: "Locale for resolving --entry slugs or matching entry IDs",
		},
		path: {
			type: "string",
			description: 'Exact pathname to invalidate, such as "/blog" (repeatable)',
		},
		tag: {
			type: "string",
			description: 'Cache tag to invalidate directly, such as "all" (repeatable)',
		},
		all: {
			type: "boolean",
			description: "Invalidate all EmDash content and chrome caches (costs several purge requests)",
		},
		...connectionArgs,
	},
	async run({ args, rawArgs }) {
		let jsonMode = detectJsonFlagFromRawArgs(rawArgs) ?? args.json === true;
		const effectiveOutputArgs = () => ({ json: jsonMode });
		configureOutputMode(effectiveOutputArgs());
		try {
			const parsed = extractCacheInvalidateFlags(args, rawArgs);
			if (parsed.json !== undefined) {
				jsonMode = parsed.json;
				configureOutputMode(effectiveOutputArgs());
			}
			const payload = buildCacheInvalidatePayload(parsed);
			const client = createClientFromArgs(args);
			const result = await client.invalidateCache(payload);
			if (jsonMode || !process.stdout.isTTY) {
				output(result, effectiveOutputArgs());
			} else {
				for (const line of formatCacheInvalidateSummary(result)) {
					consola.log(line);
				}
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unknown error";
			if (jsonMode || !process.stdout.isTTY) {
				const errorPayload: Record<string, unknown> = { message };
				if (error instanceof EmDashApiError) {
					errorPayload.code = error.code;
					if (error.details !== undefined) {
						errorPayload.details = error.details;
					}
				}
				output({ error: errorPayload }, effectiveOutputArgs());
			} else {
				consola.error(escapeForTerminal(message));
			}
			process.exitCode = 1;
		}
	},
});

export const cacheCommand = defineCommand({
	meta: {
		name: "cache",
		description: "Invalidate cached pages and object cache entries",
	},
	subCommands: {
		invalidate: invalidateCommand,
	},
});
