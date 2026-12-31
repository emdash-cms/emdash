import { copyFile, link, lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { FleetProviderError } from "@emdash-cms/fleet";

import {
	DEFAULT_CRON,
	VERSION_METADATA_BINDING,
	type SiteResource,
	type StorageBinding,
	type StorageType,
} from "./deploy-config.js";

/** A project with this file builds into Cloudflare's Build Output (`@astrojs/cloudflare` 15). */
export const CLOUDFLARE_CONFIG_FILE = "cloudflare.config.ts";
const OUTPUT_DIR = join(".cloudflare", "output");
const OUTPUT_VERSION = "v1";
const VERSION_DIRECTORY_PATTERN = /^v\d+$/;
const WORKER_DIR = join("workers", "default");
const WORKER_CONFIG_FILE = "worker.config.json";
const ROOT_CONFIG_FILE = "config.json";

/** A Worker's `worker.config.json` in Cloudflare's Build Output. */
export type WorkerConfig = Record<string, unknown>;

export interface BuildOutput {
	/** The project's `.cloudflare/output/v1/`. */
	dir: string;
	/** The root `config.json`. */
	root: Record<string, unknown>;
	/** The deployed Worker's `worker.config.json`. */
	worker: WorkerConfig;
}

/** Binding types whose resource holds data and that a site can't get its own copy of. */
const UNCOPIED_BINDING_TYPES = new Set([
	"vectorize",
	"ai-search-namespace",
	"hyperdrive",
	"analytics-engine-dataset",
	"queue",
	"ai-search",
	"agent-memory",
	"artifacts",
	"pipeline",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function storageType(value: unknown): StorageType | undefined {
	return value === "d1" || value === "r2" || value === "kv" ? value : undefined;
}

async function exists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch {
		return false;
	}
}

export function usesBuildOutput(projectDir: string): Promise<boolean> {
	return exists(join(projectDir, CLOUDFLARE_CONFIG_FILE));
}

/** The path of the deployed Worker's config below a directory that holds `.cloudflare/output/`. */
export function workerConfigPath(dir: string): string {
	return join(dir, OUTPUT_DIR, OUTPUT_VERSION, WORKER_DIR, WORKER_CONFIG_FILE);
}

async function readJson(path: string, what: string): Promise<Record<string, unknown>> {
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
	if (!isRecord(parsed)) throw new FleetProviderError("BUILD_INVALID", `${path} isn't ${what}.`);
	return parsed;
}

/** The Build Output that the project's build wrote, `.cloudflare/output/v1/`. */
export async function readBuildOutput(projectDir: string): Promise<BuildOutput> {
	const outputDir = join(projectDir, OUTPUT_DIR);
	let versions: string[];
	try {
		versions = await readdir(outputDir);
	} catch (error) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${outputDir} can't be read. Build the project first, with the Cloudflare adapter.`,
			{ cause: error },
		);
	}
	const other = versions.filter(
		(version) => VERSION_DIRECTORY_PATTERN.test(version) && version !== OUTPUT_VERSION,
	);
	if (other.length > 0) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`The build in ${outputDir} has Build Output ${other.join(", ")}, and this version of the provider reads only ${OUTPUT_VERSION}. Update @emdash-cms/cloudflare and the fleet together.`,
		);
	}
	const dir = join(outputDir, OUTPUT_VERSION);
	const root = await readJson(join(dir, ROOT_CONFIG_FILE), "a Build Output config");
	const worker = await readJson(join(dir, WORKER_DIR, WORKER_CONFIG_FILE), "a Worker config");
	if (typeof worker.name !== "string" || worker.name.length === 0) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${join(dir, WORKER_DIR, WORKER_CONFIG_FILE)} names no Worker.`,
		);
	}
	return { dir, root, worker };
}

/** A generated `worker.config.json`, or `undefined` when there is none. */
export async function readWorkerConfig(path: string): Promise<WorkerConfig | undefined> {
	try {
		const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function bindings(worker: WorkerConfig): [string, Record<string, unknown>][] {
	return isRecord(worker.env)
		? Object.entries(worker.env).flatMap(([name, binding]) =>
				isRecord(binding) ? [[name, binding]] : [],
			)
		: [];
}

/** Every D1, R2 and KV binding of a Worker config. */
export function workerStorageBindings(worker: WorkerConfig): StorageBinding[] {
	return bindings(worker).flatMap(([name, binding]) => {
		const type = storageType(binding.type);
		return type ? [{ type, binding: name }] : [];
	});
}

/** Bindings to a resource that holds data and that a site can't get its own copy of. */
export function workerUncopiedBindings(worker: WorkerConfig): { field: string; binding: string }[] {
	return bindings(worker).flatMap(([name, binding]) =>
		typeof binding.type === "string" && UNCOPIED_BINDING_TYPES.has(binding.type)
			? [{ field: binding.type, binding: name }]
			: [],
	);
}

/**
 * The Workflows the Worker defines itself: its exports of type `workflow`, and
 * workflow bindings to its own classes.
 */
export function workerWorkflows(worker: WorkerConfig): string[] {
	const exported = isRecord(worker.exports)
		? Object.entries(worker.exports).flatMap(([className, entry]) =>
				isRecord(entry) && entry.type === "workflow"
					? [typeof entry.name === "string" ? entry.name : className]
					: [],
			)
		: [];
	const bound = bindings(worker).flatMap(([name, binding]) =>
		binding.type === "workflow" && binding.worker === worker.name
			? [typeof binding.name === "string" ? binding.name : name]
			: [],
	);
	return [...new Set([...exported, ...bound])];
}

function triggers(worker: WorkerConfig): Record<string, unknown>[] {
	return Array.isArray(worker.triggers) ? worker.triggers.filter(isRecord) : [];
}

/** The queues the Worker consumes. */
export function workerConsumedQueues(worker: WorkerConfig): string[] {
	return triggers(worker).flatMap((trigger) =>
		trigger.type === "queue" ? [String(trigger.name)] : [],
	);
}

/** The D1 and R2 bindings that name a jurisdiction. */
export function workerStorageJurisdictions(
	worker: WorkerConfig,
): { type: "d1" | "r2"; binding: string; jurisdiction: string }[] {
	return bindings(worker).flatMap(([name, binding]) => {
		const type = storageType(binding.type);
		return (type === "d1" || type === "r2") && typeof binding.jurisdiction === "string"
			? [{ type, binding: name, jurisdiction: binding.jurisdiction }]
			: [];
	});
}

export function workerCronExpressions(worker: WorkerConfig): string[] {
	const expressions = triggers(worker).flatMap((trigger) =>
		trigger.type === "scheduled" && typeof trigger.schedule === "string" ? [trigger.schedule] : [],
	);
	return expressions.length > 0 ? expressions : [DEFAULT_CRON];
}

export interface SiteWorkerConfigInput {
	workerName: string;
	/** The site's resource for a binding, or `undefined` for one the sites share. */
	resource: (binding: StorageBinding) => SiteResource | undefined;
	/** The site's hostname once its custom domain is attached. */
	customDomain?: string;
}

// `cf deploy --no-provision` fails on a binding without its resource's ID, and
// without that option it would create a new, empty resource instead.
function missingId(binding: string): FleetProviderError {
	return new FleetProviderError(
		"BUILD_INVALID",
		`The binding ${binding} has no resource ID. A binding listed in sharedBindings needs its ID in the project's ${CLOUDFLARE_CONFIG_FILE}.`,
	);
}

function siteBinding(
	name: string,
	binding: Record<string, unknown>,
	type: StorageType,
	resource: SiteResource | undefined,
): Record<string, unknown> {
	if (resource === undefined) {
		if (type !== "r2" && (typeof binding.id !== "string" || binding.id.length === 0)) {
			throw missingId(name);
		}
		return binding;
	}
	if (type === "r2") return { type, name: resource.name };
	if (!resource.id) throw missingId(name);
	return type === "d1" ? { type, id: resource.id, name: resource.name } : { type, id: resource.id };
}

/**
 * A site's Worker config: the build's own config with the site's Worker name
 * and resources, and without a public URL until the custom domain is attached.
 * Every field it doesn't set stays as the build wrote it, because the format
 * rejects fields its reader doesn't know.
 */
export function siteWorkerConfig(base: WorkerConfig, input: SiteWorkerConfigInput): WorkerConfig {
	const env: Record<string, unknown> = {};
	for (const [name, binding] of bindings(base)) {
		if (binding.type === "version-metadata") continue;
		const type = storageType(binding.type);
		if (type) {
			env[name] = siteBinding(name, binding, type, input.resource({ type, binding: name }));
		} else if (binding.type === "durable-object" && binding.worker === base.name) {
			// The class is the Worker's own, so the binding follows the Worker's name.
			env[name] = { ...binding, worker: input.workerName };
		} else {
			env[name] = binding;
		}
	}
	env[VERSION_METADATA_BINDING] = { type: "version-metadata" };

	const kept = triggers(base).filter((trigger) => trigger.type !== "fetch");
	const config: WorkerConfig = {
		...base,
		name: input.workerName,
		env,
		triggers: kept.some((trigger) => trigger.type === "scheduled")
			? kept
			: [...kept, { type: "scheduled", schedule: DEFAULT_CRON }],
		workersDev: false,
		previewUrls: false,
	};
	if (input.customDomain) config.domains = [input.customDomain];
	else delete config.domains;
	return config;
}

/** The root config for a site's copy, aimed at the fleet's account. */
export function siteRootConfig(
	root: Record<string, unknown>,
	accountId: string,
): Record<string, unknown> {
	if (!isRecord(root.settings) || root.settings.accountId === undefined) return root;
	return { ...root, settings: { ...root.settings, accountId } };
}

/** Stops at a symbolic link in the deployed Worker's files, which Cloudflare refuses. */
export async function requireNoLinks(source: BuildOutput): Promise<void> {
	const entries = await readdir(join(source.dir, WORKER_DIR), {
		recursive: true,
		withFileTypes: true,
	});
	const found = entries.find((entry) => entry.isSymbolicLink());
	if (found) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${join(found.parentPath, found.name)} is a symbolic link, which Cloudflare's Build Output doesn't allow. Build the project again.`,
		);
	}
}

async function linkTree(from: string, to: string): Promise<void> {
	await mkdir(to, { recursive: true });
	for (const entry of await readdir(from, { withFileTypes: true })) {
		const source = join(from, entry.name);
		const target = join(to, entry.name);
		if (entry.isDirectory()) {
			// oxlint-disable-next-line no-await-in-loop -- one directory at a time
			await linkTree(source, target);
			continue;
		}
		try {
			// oxlint-disable-next-line no-await-in-loop -- one file at a time
			await link(source, target);
		} catch {
			// Another file system, or one without hard links.
			// oxlint-disable-next-line no-await-in-loop -- one file at a time
			await copyFile(source, target);
		}
	}
}

/**
 * Writes a site's copy of the Build Output below `siteDir`: the two configs as
 * new files, everything else hard-linked to the build (copied where that fails).
 * Only the deployed Worker is copied. `requireNoLinks` has to have passed.
 */
export async function writeSiteBuildOutput(
	source: BuildOutput,
	siteDir: string,
	root: Record<string, unknown>,
	worker: WorkerConfig,
): Promise<string> {
	const outputDir = join(siteDir, ".cloudflare");
	await rm(outputDir, { recursive: true, force: true });
	const dir = join(siteDir, OUTPUT_DIR, OUTPUT_VERSION);
	const workerDir = join(dir, WORKER_DIR);
	await mkdir(workerDir, { recursive: true });
	for (const entry of await readdir(join(source.dir, WORKER_DIR), { withFileTypes: true })) {
		if (entry.name === WORKER_CONFIG_FILE) continue;
		const from = join(source.dir, WORKER_DIR, entry.name);
		if (entry.isDirectory()) {
			// oxlint-disable-next-line no-await-in-loop -- one directory at a time
			await linkTree(from, join(workerDir, entry.name));
		} else {
			// oxlint-disable-next-line no-await-in-loop -- a few files
			await copyFile(from, join(workerDir, entry.name));
		}
	}
	await writeFile(join(dir, ROOT_CONFIG_FILE), `${JSON.stringify(root, null, "\t")}\n`);
	const path = join(workerDir, WORKER_CONFIG_FILE);
	await writeFile(path, `${JSON.stringify(worker, null, "\t")}\n`);
	return path;
}
