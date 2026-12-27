import { FleetProviderError } from "@emdash-cms/fleet";
import { applyEdits, modify, parse, visit, type JSONPath, type ParseError } from "jsonc-parser";

import {
	cronExpressions,
	DEFAULT_CRON,
	storageBindings,
	VERSION_METADATA_BINDING,
	type SiteResource,
	type StorageBinding,
	type StorageType,
	type WranglerConfig,
} from "./deploy-config.js";

/** The Wrangler config files the provider edits in a site's repository, in the order Wrangler looks for them. */
export const REPOSITORY_CONFIG_FILES = ["wrangler.json", "wrangler.jsonc"];
/** Wrangler config files it finds and can't edit without losing what they hold. */
export const UNSUPPORTED_CONFIG_FILES = ["wrangler.toml"];

const INDENT_PATTERN = /\n([ \t]+)\S/;
const FIELDS: [field: string, type: StorageType][] = [
	["d1_databases", "d1"],
	["r2_buckets", "r2"],
	["kv_namespaces", "kv"],
];

export interface SiteRepositoryConfigInput {
	/** The file's name, for error messages. */
	file: string;
	workerName: string;
	/** The binding the session namespace has, which the project's config may leave to the adapter. */
	sessionBinding: string;
	/** The site's resource for a binding, or `undefined` for one the sites share. */
	resource: (binding: StorageBinding) => SiteResource | undefined;
	/** The site's hostname once its custom domain is attached. */
	customDomain?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valueAt(config: unknown, path: JSONPath): unknown {
	let current = config;
	for (const segment of path) {
		if (Array.isArray(current) && typeof segment === "number") current = current[segment];
		else if (isRecord(current) && typeof segment === "string") current = current[segment];
		else return undefined;
	}
	return current;
}

/** The first key that one object of the text names twice, with its line. */
function repeatedKey(text: string): { key: string; line: number } | undefined {
	const objects: Set<string>[] = [];
	let repeated: { key: string; line: number } | undefined;
	visit(
		text,
		{
			onObjectBegin: () => {
				objects.push(new Set());
			},
			onObjectEnd: () => {
				objects.pop();
			},
			onObjectProperty: (key, _offset, _length, startLine) => {
				const keys = objects.at(-1);
				if (!keys || repeated) return;
				if (keys.has(key)) repeated = { key, line: startLine + 1 };
				keys.add(key);
			},
		},
		{ allowTrailingComma: true },
	);
	return repeated;
}

/** Reads a Wrangler config with comments and trailing commas. */
export function parseRepositoryConfig(text: string, file: string): WranglerConfig {
	const errors: ParseError[] = [];
	const parsed: unknown = parse(text, errors, { allowTrailingComma: true });
	if (errors.length > 0 || !isRecord(parsed)) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${file} in the site's repository isn't a Wrangler config the tool can read.`,
		);
	}
	// The parsed config holds a repeated key's last value, and an edit changes its first.
	const repeated = repeatedKey(text);
	if (repeated) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${file}, line ${repeated.line}: The key \`${repeated.key}\` is there twice.`,
		);
	}
	return parsed;
}

/**
 * Stops at a config the tool can't keep in step with the site's resources:
 * one with `env` sections, or a binding the sites share without its resource
 * ID. `shared` says which bindings the sites share.
 */
export function requireRepositoryConfig(
	config: WranglerConfig,
	file: string,
	shared: (binding: StorageBinding) => boolean,
): void {
	if (isRecord(config.env) && Object.keys(config.env).length > 0) {
		// A named environment inherits no binding, so `wrangler deploy --env` would bind new, empty resources.
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${file} has \`env\` sections, which the tool can't keep in step with the site's resources. Remove \`env\` from the config.`,
		);
	}
	for (const [field, type] of FIELDS) {
		const entries = Array.isArray(config[field]) ? config[field] : [];
		for (const entry of entries) {
			if (!isRecord(entry) || typeof entry.binding !== "string") continue;
			if (!shared({ type, binding: entry.binding })) continue;
			// Wrangler's automatic provisioning would create a new, empty resource for a
			// binding without an ID instead of failing the deploy.
			const id = type === "d1" ? entry.database_id : type === "kv" ? entry.id : "shared";
			if (typeof id !== "string" || id.length === 0) {
				throw new FleetProviderError(
					"BUILD_INVALID",
					`The binding ${entry.binding} has no resource ID. A binding listed in sharedBindings needs its ID in ${file}.`,
				);
			}
		}
	}
}

/**
 * A site's Wrangler config as its repository holds it: the project's own
 * file with the site's Worker name and resources written into it, and
 * without a public URL until the custom domain is attached. Comments and
 * every other setting stay as they are, and a config that already says all
 * of this comes back unchanged. It expects a config that
 * `requireRepositoryConfig` accepts.
 */
export function siteRepositoryConfig(text: string, input: SiteRepositoryConfigInput): string {
	const indent = INDENT_PATTERN.exec(text)?.[1] ?? "\t";
	const formattingOptions = {
		insertSpaces: !indent.includes("\t"),
		tabSize: indent.includes("\t") ? 1 : indent.length,
		eol: text.includes("\r\n") ? "\r\n" : "\n",
	};
	let next = text;
	const set = (path: JSONPath, value: unknown) => {
		const current = valueAt(parseRepositoryConfig(next, input.file), path);
		if (JSON.stringify(current) === JSON.stringify(value)) return;
		next = applyEdits(next, modify(next, path, value, { formattingOptions }));
	};

	const config = parseRepositoryConfig(text, input.file);
	set(["name"], input.workerName);
	set(["account_id"], undefined);

	for (const [field, type] of FIELDS) {
		const entries = Array.isArray(config[field]) ? config[field] : [];
		for (const [index, entry] of entries.entries()) {
			if (!isRecord(entry) || typeof entry.binding !== "string") continue;
			const resource = input.resource({ type, binding: entry.binding });
			if (!resource) continue;
			if (type === "d1") {
				set([field, index, "database_name"], resource.name);
				set([field, index, "database_id"], resource.id);
			} else if (type === "r2") {
				set([field, index, "bucket_name"], resource.name);
			} else {
				set([field, index, "id"], resource.id);
			}
		}
	}

	const declared = storageBindings(config);
	if (!declared.some(({ type, binding }) => type === "kv" && binding === input.sessionBinding)) {
		const session = input.resource({ type: "kv", binding: input.sessionBinding });
		if (session) {
			const namespaces = Array.isArray(config.kv_namespaces) ? config.kv_namespaces : undefined;
			const entry = { binding: input.sessionBinding, id: session.id };
			if (namespaces) set(["kv_namespaces", namespaces.length], entry);
			else set(["kv_namespaces"], [entry]);
		}
	}

	const durableObjects = isRecord(config.durable_objects)
		? config.durable_objects.bindings
		: undefined;
	if (Array.isArray(durableObjects)) {
		for (const [index, binding] of durableObjects.entries()) {
			// The class is the Worker's own, so the binding follows the Worker's name.
			if (
				isRecord(binding) &&
				typeof config.name === "string" &&
				binding.script_name === config.name
			) {
				set(["durable_objects", "bindings", index, "script_name"], input.workerName);
			}
		}
	}

	set(["version_metadata"], { binding: VERSION_METADATA_BINDING });
	const crons = isRecord(config.triggers) ? config.triggers.crons : undefined;
	if (!Array.isArray(crons) || cronExpressions(config).join() !== crons.join()) {
		set(["triggers", "crons"], [DEFAULT_CRON]);
	}
	set(["workers_dev"], false);
	set(["preview_urls"], false);
	set(["route"], undefined);
	set(
		["routes"],
		input.customDomain ? [{ pattern: input.customDomain, custom_domain: true }] : undefined,
	);
	return next;
}
