import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { FleetProviderError } from "@emdash-cms/fleet";

export const VERSION_METADATA_BINDING = "CF_VERSION_METADATA";
export const DEFAULT_CRON = "* * * * *";

/** Fields the build's config carries for Wrangler's own bookkeeping. */
const BUILD_ONLY_FIELDS = ["configPath", "userConfigPath", "topLevelName", "definedEnvironments"];

export type StorageType = "d1" | "r2" | "kv";

export interface StorageBinding {
	type: StorageType;
	binding: string;
}

export type WranglerConfig = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bindingEntries(config: WranglerConfig, field: string): Record<string, unknown>[] {
	const entries = config[field];
	return Array.isArray(entries) ? entries.filter(isRecord) : [];
}

/** The Wrangler config that the project's build wrote, `dist/server/wrangler.json`. */
export async function readBuildConfig(projectDir: string): Promise<WranglerConfig> {
	const path = join(projectDir, "dist", "server", "wrangler.json");
	let parsed: unknown;
	try {
		parsed = JSON.parse(await readFile(path, "utf8"));
	} catch (error) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${path} can't be read. Build the project first, with the Cloudflare adapter.`,
			{ cause: error },
		);
	}
	if (!isRecord(parsed)) {
		throw new FleetProviderError("BUILD_INVALID", `${path} isn't a Wrangler config.`);
	}
	return parsed;
}

/** Every D1, R2 and KV binding of a Wrangler config. */
export function storageBindings(config: WranglerConfig): StorageBinding[] {
	const fields: [string, StorageType][] = [
		["d1_databases", "d1"],
		["r2_buckets", "r2"],
		["kv_namespaces", "kv"],
	];
	return fields.flatMap(([field, type]) =>
		bindingEntries(config, field).flatMap((entry) =>
			typeof entry.binding === "string" ? [{ type, binding: entry.binding }] : [],
		),
	);
}

/** Fields whose bindings name a resource with data of its own, other than D1, R2 and KV. */
const UNCOPIED_BINDING_FIELDS = [
	"vectorize",
	"ai_search_namespaces",
	"hyperdrive",
	"analytics_engine_datasets",
	"ai_search",
	"agent_memory",
	"artifacts",
	"pipelines",
];

/** Bindings to a resource that holds data and that a site can't get its own copy of. */
export function uncopiedBindings(config: WranglerConfig): { field: string; binding: string }[] {
	const queues = isRecord(config.queues) ? config.queues : {};
	return [
		...UNCOPIED_BINDING_FIELDS.map((field) => ({ field, entries: bindingEntries(config, field) })),
		{ field: "queues", entries: bindingEntries(queues, "producers") },
	].flatMap(({ field, entries }) =>
		entries.flatMap((entry) =>
			typeof entry.binding === "string" ? [{ field, binding: entry.binding }] : [],
		),
	);
}

/** The Workflows the Worker defines itself, rather than binds from another Worker. */
export function definedWorkflows(config: WranglerConfig): string[] {
	return bindingEntries(config, "workflows").flatMap((entry) =>
		entry.script_name === undefined || entry.script_name === config.name
			? [typeof entry.name === "string" ? entry.name : String(entry.binding)]
			: [],
	);
}

/** The queues the Worker consumes. */
export function consumedQueues(config: WranglerConfig): string[] {
	const queues = isRecord(config.queues) ? config.queues : {};
	return bindingEntries(queues, "consumers").map((entry) => String(entry.queue));
}

/** The D1 and R2 bindings that name a jurisdiction. */
export function storageJurisdictions(
	config: WranglerConfig,
): { type: "d1" | "r2"; binding: string; jurisdiction: string }[] {
	const fields = [
		["d1_databases", "d1"],
		["r2_buckets", "r2"],
	] as const;
	return fields.flatMap(([field, type]) =>
		bindingEntries(config, field).flatMap((entry) =>
			typeof entry.binding === "string" && typeof entry.jurisdiction === "string"
				? [{ type, binding: entry.binding, jurisdiction: entry.jurisdiction }]
				: [],
		),
	);
}

export function cronExpressions(config: WranglerConfig): string[] {
	const crons = isRecord(config.triggers) ? config.triggers.crons : undefined;
	const expressions = Array.isArray(crons)
		? crons.filter((cron): cron is string => typeof cron === "string")
		: [];
	return expressions.length > 0 ? expressions : [DEFAULT_CRON];
}

export interface SiteResource {
	name: string;
	/** D1 and KV bind by ID; R2 binds by name. */
	id?: string;
}

export interface SiteDeployConfigInput {
	projectDir: string;
	accountId: string;
	workerName: string;
	/** The site's resource for a binding, or `undefined` for one the sites share. */
	resource: (binding: StorageBinding) => SiteResource | undefined;
	/** The site's hostname once its custom domain is attached. */
	customDomain?: string;
}

function siteBinding(
	entry: Record<string, unknown>,
	type: StorageType,
	resource: SiteResource | undefined,
): Record<string, unknown> {
	const shared = resource === undefined;
	if (type === "d1") {
		const id = shared ? entry.database_id : resource.id;
		if (typeof id !== "string" || id.length === 0) throw missingId(entry.binding);
		return shared
			? entry
			: { binding: entry.binding, database_name: resource.name, database_id: id };
	}
	if (type === "kv") {
		const id = shared ? entry.id : resource.id;
		if (typeof id !== "string" || id.length === 0) throw missingId(entry.binding);
		return shared ? entry : { binding: entry.binding, id };
	}
	return shared ? entry : { binding: entry.binding, bucket_name: resource.name };
}

// Wrangler's automatic provisioning would create a new, empty resource for a
// binding without an ID instead of failing the deploy.
function missingId(binding: unknown): FleetProviderError {
	return new FleetProviderError(
		"BUILD_INVALID",
		`The binding ${String(binding)} has no resource ID. A binding listed in sharedBindings needs its ID in the project's Wrangler config.`,
	);
}

/**
 * A site's deployment config: the build's own config with the site's Worker
 * name and resources, and without a public URL until the custom domain is
 * attached.
 */
export function siteDeployConfig(
	base: WranglerConfig,
	input: SiteDeployConfigInput,
): WranglerConfig {
	const serverDir = resolve(input.projectDir, "dist", "server");
	const config: WranglerConfig = { ...base, name: input.workerName, account_id: input.accountId };
	for (const field of BUILD_ONLY_FIELDS) delete config[field];

	// The generated file sits outside the build, so its paths can't stay relative.
	if (typeof base.main === "string") config.main = resolve(serverDir, base.main);
	if (isRecord(base.assets) && typeof base.assets.directory === "string") {
		config.assets = { ...base.assets, directory: resolve(serverDir, base.assets.directory) };
	}

	const fields: [string, StorageType][] = [
		["d1_databases", "d1"],
		["r2_buckets", "r2"],
		["kv_namespaces", "kv"],
	];
	for (const [field, type] of fields) {
		const entries = bindingEntries(base, field);
		if (entries.length === 0) continue;
		config[field] = entries.map((entry) =>
			siteBinding(
				entry,
				type,
				typeof entry.binding === "string"
					? input.resource({ type, binding: entry.binding })
					: undefined,
			),
		);
	}

	if (isRecord(base.durable_objects) && Array.isArray(base.durable_objects.bindings)) {
		config.durable_objects = {
			...base.durable_objects,
			bindings: base.durable_objects.bindings.map((binding: unknown) =>
				// The class is the Worker's own, so the binding follows the Worker's name.
				isRecord(binding) && typeof base.name === "string" && binding.script_name === base.name
					? { ...binding, script_name: input.workerName }
					: binding,
			),
		};
	}

	config.version_metadata = { binding: VERSION_METADATA_BINDING };
	config.triggers = {
		...(isRecord(base.triggers) ? base.triggers : {}),
		crons: cronExpressions(base),
	};
	config.workers_dev = false;
	config.preview_urls = false;
	delete config.route;
	if (input.customDomain) config.routes = [{ pattern: input.customDomain, custom_domain: true }];
	else delete config.routes;
	return config;
}
