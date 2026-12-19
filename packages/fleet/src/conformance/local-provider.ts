import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Database, Storage } from "emdash";
import { createDialect } from "emdash/db/sqlite";
import { Kysely, sql } from "kysely";

import {
	FleetProviderError,
	otherStorageName,
	type BuildInfo,
	type FleetProvider,
	type LimitReport,
	type ProviderContext,
	type RepositoryConfig,
	type ResourceKind,
	type ResourceRef,
	type ResourceReport,
	type SiteSpec,
} from "../provider.js";
import { HEALTH_PATH } from "../site-http.js";

export interface LocalProviderOptions {
	/** The directory that stands in for the platform. */
	root: string;
	/** How many sites the platform holds. Default: 100. */
	maxSites?: number;
	/** How many sites can have a schedule. Default: no limit. */
	maxSchedules?: number;
	/** `false`: a platform that needs no session store, like a Node.js server. */
	sessionStore?: boolean;
	/** `false`: a platform whose sites run their scheduled work themselves. */
	schedule?: boolean;
	/** The other storage bindings a build declares, such as a cache. */
	otherStorage?: string[];
	/** Default: `EMDASH_FLEET_LOCAL_TOKEN`. */
	credentialEnv?: string[];
	/** The package a project has to have installed in the same version. Default: none. */
	package?: { name: string; version: string };
}

interface LocalDeployment {
	id: string;
	version: string;
	database: string;
	secrets: string[];
}

interface LocalPlatform {
	databases: Record<string, string>;
	mediaStorage: Record<string, string>;
	sessionStores: Record<string, string>;
	otherStorage: Record<string, string>;
	deployments: Record<string, LocalDeployment>;
	/** Deployment name to its schedule. */
	schedules: Record<string, string>;
	/** Hostname to deployment name. */
	domains: Record<string, string>;
}

interface LocalDeployConfig {
	name: string;
	version: string;
	database: { name: string; id: string };
	domain?: string;
}

const SCHEDULE = "every minute";
/** The deployment config the local provider writes into a `repo` site's project. */
const REPOSITORY_CONFIG = "emdash-local.json";
const EMPTY_PLATFORM: LocalPlatform = {
	databases: {},
	mediaStorage: {},
	sessionStores: {},
	otherStorage: {},
	deployments: {},
	schedules: {},
	domains: {},
};

function statePath(root: string): string {
	return join(root, "platform.json");
}

// Reads and writes are synchronous, so two runs in one process never see half an update.
function readPlatform(root: string): LocalPlatform {
	if (!existsSync(statePath(root))) return structuredClone(EMPTY_PLATFORM);
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the file is written by `update` below
	return JSON.parse(readFileSync(statePath(root), "utf8")) as LocalPlatform;
}

function update<Result>(root: string, change: (platform: LocalPlatform) => Result): Result {
	const platform = readPlatform(root);
	const result = change(platform);
	mkdirSync(root, { recursive: true });
	writeFileSync(statePath(root), JSON.stringify(platform, null, "\t"));
	return result;
}

function unsupported(operation: string): never {
	throw new Error(`The local provider's storage doesn't support ${operation}.`);
}

function directoryStorage(directory: string): Storage {
	return {
		async upload({ key, body }) {
			const path = join(directory, key);
			await mkdir(dirname(path), { recursive: true });
			const bytes =
				body instanceof ReadableStream
					? new Uint8Array(await new Response(body).arrayBuffer())
					: body;
			await writeFile(path, bytes);
			return { key, url: `/${key}`, size: bytes.byteLength };
		},
		async download(key) {
			const bytes = await readFile(join(directory, key));
			return {
				body: new Response(bytes).body!,
				contentType: "application/octet-stream",
				size: bytes.byteLength,
			};
		},
		async delete(key) {
			await rm(join(directory, key), { force: true });
		},
		async exists(key) {
			return stat(join(directory, key)).then(
				() => true,
				() => false,
			);
		},
		async list() {
			const names = await readdir(directory, { recursive: true }).catch(() => []);
			return { files: names.map((key) => ({ key, size: 0, lastModified: new Date(0) })) };
		},
		getSignedUploadUrl: () => unsupported("signed uploads"),
		getPublicUrl: (key) => `/${key}`,
	};
}

class LocalProvider implements FleetProvider {
	readonly name = "local";
	readonly credentialEnv: string[];
	readonly package?: { name: string; version: string };
	readonly #options: LocalProviderOptions;
	readonly #context: ProviderContext | undefined;

	constructor(options: LocalProviderOptions, context?: ProviderContext) {
		this.#options = options;
		this.#context = context;
		this.credentialEnv = options.credentialEnv ?? ["EMDASH_FLEET_LOCAL_TOKEN"];
		this.package = options.package;
	}

	withContext(context: ProviderContext): FleetProvider {
		return new LocalProvider(this.#options, context);
	}

	get #run(): ProviderContext {
		if (!this.#context) throw new Error("The local provider has no context: call withContext().");
		return this.#context;
	}

	get #root(): string {
		return this.#options.root;
	}

	#ensure(
		kind: ResourceKind,
		collection: "databases" | "mediaStorage" | "sessionStores" | "otherStorage",
		name: string,
		binding?: string,
	): ResourceRef {
		const existing = readPlatform(this.#root)[collection][name];
		if (existing)
			return { kind, name, id: existing, created: false, ...(binding ? { binding } : {}) };
		if (this.#run.dryRun) {
			this.#run.log(`create ${kind} ${name}`);
			return { kind, name, id: `<${kind} id>`, created: true, ...(binding ? { binding } : {}) };
		}
		return update(this.#root, (platform) => {
			const raced = platform[collection][name];
			if (raced) return { kind, name, id: raced, created: false, ...(binding ? { binding } : {}) };
			const id = randomUUID();
			platform[collection][name] = id;
			return { kind, name, id, created: true, ...(binding ? { binding } : {}) };
		});
	}

	async checkLimits(site: SiteSpec): Promise<LimitReport> {
		const deployments = Object.keys(readPlatform(this.#root).deployments);
		const adding = deployments.includes(site.names.deployment) ? 0 : 1;
		const limit = this.#options.maxSites ?? 100;
		return {
			ok: deployments.length + adding <= limit,
			limits: [{ name: "sites", used: deployments.length, limit }],
		};
	}

	async ensureDatabase(site: SiteSpec): Promise<ResourceRef> {
		return this.#ensure("database", "databases", site.names.database);
	}

	async connectDatabase(site: SiteSpec): Promise<Kysely<Database>> {
		if (!readPlatform(this.#root).databases[site.names.database]) {
			throw new FleetProviderError(
				"PLATFORM_ERROR",
				`The database ${site.names.database} doesn't exist.`,
			);
		}
		const db = new Kysely<Database>({
			dialect: createDialect({ url: `file:${this.#databasePath(site)}` }),
		});
		// The driver is synchronous and every connection of a test lives on one
		// thread, so waiting for a lock would stop the connection that holds it.
		await sql`PRAGMA busy_timeout = 0`.execute(db);
		return db;
	}

	#databasePath(site: SiteSpec): string {
		const path = join(this.#root, "databases", `${site.names.database}.db`);
		mkdirSync(dirname(path), { recursive: true });
		return path;
	}

	async ensureMediaStorage(site: SiteSpec): Promise<ResourceRef> {
		return this.#ensure("mediaStorage", "mediaStorage", site.names.mediaStorage);
	}

	async connectMediaStorage(site: SiteSpec): Promise<Storage> {
		return directoryStorage(join(this.#root, "media", site.names.mediaStorage));
	}

	async ensureSessionStore(site: SiteSpec): Promise<ResourceRef | null> {
		if (this.#options.sessionStore === false) return null;
		return this.#ensure("sessionStore", "sessionStores", site.names.sessionStore);
	}

	async ensureOtherStorage(site: SiteSpec, _build: BuildInfo): Promise<ResourceRef[]> {
		return (this.#options.otherStorage ?? [])
			.filter((binding) => !site.sharedBindings?.includes(binding))
			.map((binding) =>
				this.#ensure("otherStorage", "otherStorage", otherStorageName(site, binding), binding),
			);
	}

	async ensureSchedule(site: SiteSpec): Promise<ResourceRef | null> {
		if (this.#options.schedule === false) return null;
		const ref = { kind: "schedule" as const, name: SCHEDULE, id: site.names.schedule };
		const platform = readPlatform(this.#root);
		if (platform.schedules[site.names.schedule]) return { ...ref, created: false };
		if (Object.keys(platform.schedules).length >= (this.#options.maxSchedules ?? Infinity)) {
			throw new FleetProviderError(
				"SCHEDULE_LIMIT",
				`The platform has no schedule left for ${site.names.schedule} (${this.#options.maxSchedules} of ${this.#options.maxSchedules} used).`,
			);
		}
		if (this.#run.dryRun) this.#run.log(`set schedule of ${site.names.schedule}`);
		else update(this.#root, (next) => void (next.schedules[site.names.schedule] = SCHEDULE));
		return { ...ref, created: true };
	}

	async removeSchedule(site: SiteSpec): Promise<void> {
		if (this.#run.dryRun) {
			this.#run.log(`remove schedule of ${site.names.schedule}`);
			return;
		}
		update(this.#root, (platform) => void delete platform.schedules[site.names.schedule]);
	}

	async listSecretNames(site: SiteSpec): Promise<string[]> {
		return readPlatform(this.#root).deployments[site.names.deployment]?.secrets ?? [];
	}

	async writeDeployConfig(site: SiteSpec, build: BuildInfo): Promise<{ path: string }> {
		const platform = readPlatform(this.#root);
		const path = join(this.#run.fleetDir, ".emdash", "fleet", site.key, "local.json");
		const config: LocalDeployConfig = {
			name: site.names.deployment,
			version: build.version,
			database: {
				name: site.names.database,
				id: platform.databases[site.names.database] ?? "<database id>",
			},
			...(platform.domains[site.names.domain] === site.names.deployment
				? { domain: site.names.domain }
				: {}),
		};
		const text = JSON.stringify(config, null, "\t");
		if (this.#run.dryRun) {
			this.#run.log(`write ${path}\n${text}`);
		} else {
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, text);
		}
		return { path };
	}

	async writeRepositoryConfig(site: SiteSpec, projectDir: string): Promise<RepositoryConfig> {
		const otherStorage = (this.#options.otherStorage ?? [])
			.filter((binding) => !site.sharedBindings?.includes(binding))
			.map((binding) =>
				this.#ensure("otherStorage", "otherStorage", otherStorageName(site, binding), binding),
			);
		const platform = readPlatform(this.#root);
		const config = {
			name: site.names.deployment,
			database: {
				name: site.names.database,
				id: platform.databases[site.names.database] ?? "<database id>",
			},
			mediaStorage: site.names.mediaStorage,
			otherStorage: Object.fromEntries(otherStorage.map((ref) => [ref.binding, ref.name])),
			...(platform.domains[site.names.domain] === site.names.deployment
				? { domain: site.names.domain }
				: {}),
		};
		const path = join(projectDir, REPOSITORY_CONFIG);
		const text = `${JSON.stringify(config, null, "\t")}\n`;
		if (existsSync(path) && readFileSync(path, "utf8") === text) {
			return { files: [], otherStorage };
		}
		if (this.#run.dryRun) this.#run.log(`write ${REPOSITORY_CONFIG}\n${text}`);
		else writeFileSync(path, text);
		return { files: [REPOSITORY_CONFIG], otherStorage };
	}

	pipelineSetup(site: SiteSpec): string[] {
		return [
			`The pipeline deploys ${site.names.deployment} with a token of its own in ${this.credentialEnv[0] ?? "its secrets"}.`,
		];
	}

	async migrationTarget(site: SiteSpec, _configPath: string): Promise<string[]> {
		return ["--database", this.#databasePath(site)];
	}

	async deploy(
		site: SiteSpec,
		configPath: string,
		secrets?: Record<string, string>,
	): Promise<{ deploymentId: string }> {
		if (this.#run.dryRun) {
			const names = Object.keys(secrets ?? {});
			this.#run.log(
				`deploy ${site.names.deployment} from ${configPath}${names.length > 0 ? ` with the secrets ${names.join(", ")}` : ""}`,
			);
			return { deploymentId: "<deployment id>" };
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- written by writeDeployConfig above
		const config = JSON.parse(readFileSync(configPath, "utf8")) as LocalDeployConfig;
		return update(this.#root, (platform) => {
			const previous = platform.deployments[site.names.deployment];
			const deploymentId = randomUUID();
			platform.deployments[site.names.deployment] = {
				id: deploymentId,
				version: config.version,
				database: config.database.id,
				secrets: [...new Set([...(previous?.secrets ?? []), ...Object.keys(secrets ?? {})])],
			};
			return { deploymentId };
		});
	}

	async boundDatabase(site: SiteSpec): Promise<ResourceRef | null> {
		const platform = readPlatform(this.#root);
		const deployment = platform.deployments[site.names.deployment];
		if (!deployment) return null;
		const name =
			Object.entries(platform.databases).find(([, id]) => id === deployment.database)?.[0] ??
			deployment.database;
		return { kind: "database", name, id: deployment.database, created: false };
	}

	async attachDomain(site: SiteSpec): Promise<void> {
		if (this.#run.dryRun) {
			this.#run.log(`attach ${site.names.domain} to ${site.names.deployment}`);
			return;
		}
		update(
			this.#root,
			(platform) => void (platform.domains[site.names.domain] = site.names.deployment),
		);
	}

	async detachDomain(site: SiteSpec): Promise<void> {
		if (this.#run.dryRun) {
			this.#run.log(`detach ${site.names.domain} from ${site.names.deployment}`);
			return;
		}
		update(this.#root, (platform) => void delete platform.domains[site.names.domain]);
	}

	async inspect(site: SiteSpec): Promise<ResourceReport> {
		const platform = readPlatform(this.#root);
		const { names } = site;
		const deployment = platform.deployments[names.deployment];
		const candidates: [ResourceKind, { name: string; id: string } | undefined][] = [
			["deployment", deployment && { name: names.deployment, id: deployment.id }],
			[
				"database",
				platform.databases[names.database]
					? { name: names.database, id: platform.databases[names.database]! }
					: undefined,
			],
			[
				"mediaStorage",
				platform.mediaStorage[names.mediaStorage]
					? { name: names.mediaStorage, id: platform.mediaStorage[names.mediaStorage]! }
					: undefined,
			],
			[
				"schedule",
				platform.schedules[names.schedule]
					? { name: platform.schedules[names.schedule]!, id: names.schedule }
					: undefined,
			],
			[
				"domain",
				platform.domains[names.domain] === names.deployment
					? { name: names.domain, id: names.domain }
					: undefined,
			],
		];
		if (this.#options.sessionStore !== false) {
			candidates.push([
				"sessionStore",
				platform.sessionStores[names.sessionStore]
					? { name: names.sessionStore, id: platform.sessionStores[names.sessionStore]! }
					: undefined,
			]);
		}
		const report: ResourceReport = { found: {}, missing: [] };
		for (const [kind, resource] of candidates) {
			if (kind === "schedule" && this.#options.schedule === false) continue;
			if (resource) report.found[kind] = resource;
			else report.missing.push(kind);
		}
		try {
			const expected = (this.#options.otherStorage ?? [])
				.filter((binding) => !site.sharedBindings?.includes(binding))
				.map((binding) => ({ binding, name: otherStorageName(site, binding) }));
			report.otherStorage = expected.flatMap(({ binding, name }) => {
				const id = platform.otherStorage[name];
				return id ? [{ binding, name, id }] : [];
			});
			if (report.otherStorage.length < expected.length) report.missing.push("otherStorage");
		} catch (error) {
			if (!(error instanceof FleetProviderError)) throw error;
		}
		return report;
	}

	async listSiteKeys(namePrefix: string): Promise<string[]> {
		const platform = readPlatform(this.#root);
		const names = [...Object.keys(platform.databases), ...Object.keys(platform.deployments)];
		const prefix = `${namePrefix}-`;
		return [
			...new Set(
				names.filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length)),
			),
		];
	}

	async deleteResources(site: SiteSpec, which: ResourceKind[]): Promise<void> {
		const { names } = site;
		const other = which.includes("otherStorage")
			? (this.#options.otherStorage ?? [])
					.filter((binding) => !site.sharedBindings?.includes(binding))
					.map((binding) => otherStorageName(site, binding))
			: [];
		if (this.#run.dryRun) {
			this.#run.log(`delete ${which.join(", ")} of ${names.deployment}`);
			return;
		}
		update(this.#root, (platform) => {
			if (which.includes("domain")) delete platform.domains[names.domain];
			if (which.includes("schedule")) delete platform.schedules[names.schedule];
			if (which.includes("deployment")) delete platform.deployments[names.deployment];
			if (which.includes("sessionStore")) delete platform.sessionStores[names.sessionStore];
			if (which.includes("mediaStorage")) delete platform.mediaStorage[names.mediaStorage];
			if (which.includes("database")) delete platform.databases[names.database];
			for (const name of other) delete platform.otherStorage[name];
		});
		if (which.includes("mediaStorage")) {
			rmSync(join(this.#root, "media", names.mediaStorage), { recursive: true, force: true });
		}
		if (which.includes("database")) {
			for (const suffix of ["", "-wal", "-shm"]) {
				rmSync(join(this.#root, "databases", `${names.database}.db${suffix}`), { force: true });
			}
		}
	}
}

/**
 * A provider that keeps every resource in a local directory: SQLite files for
 * the databases, folders for the media, and one JSON file for the rest. It
 * exists to run the fleet commands and the conformance suite without a
 * platform.
 */
export function localProvider(options: LocalProviderOptions): FleetProvider {
	return new LocalProvider(options);
}

/**
 * Answers the health route of the local provider's sites: a site answers once
 * it is deployed and its domain is attached, as on a real platform.
 */
export function localSiteFetch(root: string): typeof globalThis.fetch {
	return async (input) => {
		const url = new URL(input instanceof Request ? input.url : input);
		const platform = readPlatform(root);
		const deployment = platform.deployments[platform.domains[url.hostname] ?? ""];
		if (!deployment || url.pathname !== HEALTH_PATH) {
			return Response.json({ success: false }, { status: 404 });
		}
		return Response.json({
			success: true,
			data: { product: "emdash", version: deployment.version, deploymentId: deployment.id },
		});
	};
}
