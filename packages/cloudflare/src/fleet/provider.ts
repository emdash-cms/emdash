import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import {
	FleetProviderError,
	FleetUsageError,
	isHeaderValue,
	onStopSignal,
	otherStorageName,
	trimHttpWhitespace,
	type BuildInfo,
	type FleetProvider,
	type LimitReport,
	type ProviderContext,
	type RepositoryConfig,
	type ResourceKind,
	type ResourceRef,
	type ResourceReport,
	type SiteSpec,
} from "@emdash-cms/fleet";
import type { Database, Storage } from "emdash";
import { configuredOrigin, createGuardedFetch } from "emdash/internal/egress";
import { Kysely, type Dialect } from "kysely";

import {
	name as packageName,
	version as packageVersion,
} from "../../package.json" with { type: "json" };
import { D1RestDialect } from "../db/d1-rest-dialect.js";
import {
	CloudflareApi,
	CloudflareApiError,
	DEFAULT_REQUEST_BUDGET,
	MAX_ERROR_LENGTH,
	type ApiCall,
	type ApiDependencies,
	type RequestBudget,
} from "./api.js";
import {
	CLOUDFLARE_CONFIG_FILE,
	readBuildOutput,
	readWorkerConfig,
	siteRootConfig,
	siteWorkerConfig,
	usesBuildOutput,
	workerConfigPath,
	workerConsumedQueues,
	workerCronExpressions,
	workerStorageBindings,
	workerStorageJurisdictions,
	workerUncopiedBindings,
	workerWorkflows,
	writeSiteBuildOutput,
	type BuildOutput,
	type SiteWorkerConfigInput,
} from "./build-output.js";
import {
	readCloudflareConfig,
	siteCloudflareConfig,
	workerConfigDifference,
} from "./cloudflare-config.js";
import {
	consumedQueues,
	cronExpressions,
	definedWorkflows,
	readBuildConfig,
	siteDeployConfig,
	storageBindings,
	storageJurisdictions,
	uncopiedBindings,
	type SiteResource,
	type StorageBinding,
	type StorageType,
	type WranglerConfig,
} from "./deploy-config.js";
import { r2RestStorage } from "./r2-storage.js";
import {
	parseRepositoryConfig,
	REPOSITORY_CONFIG_FILES,
	requireRepositoryConfig,
	siteRepositoryConfig,
	UNSUPPORTED_CONFIG_FILES,
} from "./repository-config.js";

const TOKEN_ENV = "CLOUDFLARE_API_TOKEN";
/** Workers Paid limits, from Cloudflare's Workers limits page. */
const WORKERS_PER_ACCOUNT = 500;
const CUSTOM_DOMAINS_PER_ZONE = 100;
/** The statements the core migrations send to an empty database, each as one request. */
const MIGRATION_REQUESTS = 600;
const MIN_MIGRATION_REQUESTS = 20;
/** Wrangler sends its own requests during a deploy, with the same token. */
const DEPLOY_REQUESTS = 30;
const CRON_LIMIT_PATTERN = /cron trigger|schedule/i;
const LIMIT_PATTERN = /limit|exceed|maximum|too many/i;
// Only phrasings that name the API's rate limit: a bare 429, 971 or "rate limit" also
// turns up in a deploy's normal output, such as a Rate Limiting binding in the
// bindings table or "Uploaded 971 files".
const RATE_LIMIT_PATTERN =
	/\b(?:HTTP|status)"?:? ?429\b|\[code: 971\]|Cloudflare API rate limit reached|rate limit exceeded|too many requests|throttling your request speed/i;
const API_PATH_PATTERN = /\(\/(?:accounts|zones)\/[^)\s]*\)/g;
const WRANGLER_OUTPUT_TAIL = 12;
const BOX_DRAWING_PATTERN = /[\u2500-\u257f]/g;
const D1_QUERY_TIMEOUT_MS = 30_000;
const SECRETS_FILE_PATTERN = /^\.secrets-.+\.json$/;
const WRANGLER_ENV_FILE = "wrangler.env";
/** Ignores case, as Windows does in variable names. */
const TOOL_SETTING_PATTERN = /^(?:CLOUDFLARE|CF|WRANGLER)_/i;

export interface CloudflareFleetOptions {
	/** The account the fleet's sites live in. */
	accountId: string;
	/** Location hint for a new D1 database, such as `weur`. It can't be changed later. */
	d1Location?: string;
	/** Location hint for a new R2 bucket. Default: `d1Location`. */
	r2Location?: string;
	/** The project's binding names. Default: `DB`, `MEDIA` and `SESSION`. */
	bindings?: { database?: string; media?: string; session?: string };
	/** The account's limits, when they differ from Workers Paid: 500 Workers, 100 custom domains per zone. */
	limits?: { workers?: number; customDomainsPerZone?: number };
	/** How many API requests the provider sends per window. Default: 1,100 per 300 seconds. */
	requestBudget?: RequestBudget;
}

export interface WranglerRun {
	args: string[];
	/** The built project, whose own Wrangler runs. */
	cwd: string;
	env: Record<string, string>;
	/** Stops Wrangler when it aborts. */
	signal?: AbortSignal;
}

export interface CfRun {
	args: string[];
	/** The built project, whose own Cloudflare CLI runs. */
	projectDir: string;
	/** The site's copy of the Build Output, which `cf deploy --prebuilt` reads. */
	cwd: string;
	env: Record<string, string>;
	/** Stops cf when it aborts. */
	signal?: AbortSignal;
}

export interface CloudflareDependencies extends ApiDependencies {
	/** Runs the project's Wrangler and returns what it printed. */
	runWrangler: (run: WranglerRun) => Promise<string>;
	/** Runs the project's Cloudflare CLI, `cf`, and returns what it printed. */
	runCf: (run: CfRun) => Promise<string>;
}

/** What the project's build wrote: Wrangler's config, or Cloudflare's Build Output. */
type ProjectBuild =
	| { format: "wrangler"; config: WranglerConfig }
	| { format: "build-output"; output: BuildOutput };

async function readProjectBuild(projectDir: string): Promise<ProjectBuild> {
	return (await usesBuildOutput(projectDir))
		? { format: "build-output", output: await readBuildOutput(projectDir) }
		: { format: "wrangler", config: await readBuildConfig(projectDir) };
}

function buildStorageBindings(build: ProjectBuild): StorageBinding[] {
	return build.format === "wrangler"
		? storageBindings(build.config)
		: workerStorageBindings(build.output.worker);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function execTool(
	script: string,
	args: string[],
	cwd: string,
	env: Record<string, string>,
	signal?: AbortSignal,
) {
	return new Promise<string>((done, reject) => {
		execFile(
			process.execPath,
			[script, ...args],
			{ cwd, env, maxBuffer: 16 * 1024 * 1024, signal },
			(error, stdout, stderr) => {
				if (error) reject(new Error(`${stdout}\n${stderr}`.trim() || error.message));
				else done(stdout);
			},
		);
	});
}

const PROJECT_ROOT_MARKERS = [
	"pnpm-lock.yaml",
	"package-lock.json",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
	".git",
];

/** The nearest of `directory` and the directories above it that holds a lockfile or `.git`. */
function projectRoot(directory: string): string | undefined {
	if (PROJECT_ROOT_MARKERS.some((marker) => existsSync(join(directory, marker)))) return directory;
	const parent = dirname(directory);
	return parent === directory ? undefined : projectRoot(parent);
}

/**
 * The directory of the package `name` in the `node_modules` of `directory` or
 * of a directory above it, up to the project's root: the nearest directory
 * with a lockfile or `.git`, such as a workspace's root. Without one, only
 * `directory` itself, so a package in a shared directory above the project
 * never runs. Not `createRequire`: it also searches `NODE_PATH`, which pnpm's
 * command shims set to the workspace's hoisted packages, so a project without
 * the tool would run another copy.
 */
function installedPackage(directory: string, name: string): string | undefined {
	const root = projectRoot(directory) ?? directory;
	for (let current = directory; ; current = dirname(current)) {
		const candidate = join(current, "node_modules", name);
		if (existsSync(join(candidate, "package.json"))) return candidate;
		if (current === root) return undefined;
	}
}

async function runProjectCf(run: CfRun): Promise<string> {
	let cf: string;
	try {
		const dir = installedPackage(resolve(run.projectDir), "cf");
		if (!dir) throw new Error("cf isn't installed");
		const manifest: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
		const bin = isRecord(manifest)
			? typeof manifest.bin === "string"
				? manifest.bin
				: isRecord(manifest.bin)
					? manifest.bin.cf
					: undefined
			: undefined;
		if (typeof bin !== "string") throw new Error("cf names no command");
		cf = join(dir, bin);
	} catch (error) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${run.projectDir} has no Cloudflare CLI (cf) installed. Install the project's dependencies first.`,
			{ cause: error },
		);
	}
	// Unless CF_DELEGATION is set, cf hands the run to any other copy of cf it finds
	// from its working directory, which is the site's copy outside the project.
	return execTool(cf, run.args, run.cwd, { ...run.env, CF_DELEGATION: "1" }, run.signal);
}

async function runProjectWrangler(run: WranglerRun): Promise<string> {
	const dir = installedPackage(resolve(run.cwd), "wrangler");
	if (!dir) {
		throw new FleetProviderError(
			"BUILD_INVALID",
			`${run.cwd} has no Wrangler installed. Install the project's dependencies first.`,
		);
	}
	const wrangler = join(dir, "bin", "wrangler.js");
	return execTool(wrangler, run.args, run.cwd, run.env, run.signal);
}

export const defaultDependencies: CloudflareDependencies = {
	fetch: createGuardedFetch(configuredOrigin("https://api.cloudflare.com")),
	now: () => Date.now(),
	sleep: (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
	notify: (line) => process.stderr.write(`emdash-fleet: ${line}\n`),
	runWrangler: runProjectWrangler,
	runCf: runProjectCf,
};

/**
 * The D1 dialect reports a refused request as a failed query. This puts the
 * rate limit error back in its place, so a run stops for the right reason.
 */
function withRateLimitErrors(dialect: Dialect, api: CloudflareApi): Dialect {
	return {
		createAdapter: () => dialect.createAdapter(),
		createQueryCompiler: () => dialect.createQueryCompiler(),
		createIntrospector: (db) => dialect.createIntrospector(db),
		createDriver: () => {
			const driver = dialect.createDriver();
			return {
				init: () => driver.init(),
				destroy: () => driver.destroy(),
				beginTransaction: (connection, settings) => driver.beginTransaction(connection, settings),
				commitTransaction: (connection) => driver.commitTransaction(connection),
				rollbackTransaction: (connection) => driver.rollbackTransaction(connection),
				releaseConnection: (connection) => driver.releaseConnection(connection),
				async acquireConnection() {
					const connection = await driver.acquireConnection();
					return {
						async executeQuery(query) {
							api.takeRefusal();
							try {
								return await connection.executeQuery(query);
							} catch (error) {
								throw api.takeRefusal() ?? error;
							}
						},
						streamQuery: (query, chunkSize) => connection.streamQuery(query, chunkSize),
					};
				},
			};
		},
	};
}

function isCronLimit(message: string): boolean {
	return CRON_LIMIT_PATTERN.test(message) && LIMIT_PATTERN.test(message);
}

function scheduleLimit(worker: string): FleetProviderError {
	return new FleetProviderError(
		"SCHEDULE_LIMIT",
		`Cloudflare refused the Cron Trigger of ${worker}: the account has none left (5 per account on Workers Free, 1,000 on Workers Paid). Free one, then run the command again.`,
	);
}

class CloudflareProvider implements FleetProvider {
	readonly name = "cloudflare";
	readonly credentialEnv = [TOKEN_ENV];
	readonly package = { name: packageName, version: packageVersion };
	readonly #options: CloudflareFleetOptions;
	readonly #dependencies: CloudflareDependencies;
	readonly #context: ProviderContext | undefined;
	#client: CloudflareApi | undefined;
	/** Zone name to zone ID, read once per run. */
	#zones: Map<string, string> | undefined;
	/** Site key to the project directory of the build its config was written from. */
	readonly #projects = new Map<string, string>();
	/** Site key to the format of that build. */
	readonly #formats = new Map<string, ProjectBuild["format"]>();
	/** Site key to the config file of its repository that the provider wrote the site into. */
	readonly #repositoryFiles = new Map<string, string>();
	/** Site key to the bindings that `writeRepositoryConfig` gave one of the site's resources. */
	readonly #repositoryBindings = new Map<string, StorageBinding[]>();

	constructor(
		options: CloudflareFleetOptions,
		dependencies: CloudflareDependencies,
		context?: ProviderContext,
	) {
		this.#options = options;
		this.#dependencies = dependencies;
		this.#context = context;
	}

	withContext(context: ProviderContext): FleetProvider {
		if (!isHeaderValue(trimHttpWhitespace(context.env[TOKEN_ENV] ?? ""))) {
			throw new FleetUsageError(
				"CREDENTIAL_UNSENDABLE",
				`${TOKEN_ENV} holds a line break or another character that no token has. Check its value, and its quotes if it comes from an env file.`,
			);
		}
		return new CloudflareProvider(this.#options, this.#dependencies, context);
	}

	get #run(): ProviderContext {
		if (!this.#context) {
			throw new Error("The Cloudflare provider has no context: call withContext().");
		}
		return this.#context;
	}

	get #token(): string {
		const token = trimHttpWhitespace(this.#run.env[TOKEN_ENV] ?? "");
		if (!token) throw new FleetProviderError("CREDENTIAL_MISSING", `${TOKEN_ENV} isn't set.`);
		return token;
	}

	get #api(): CloudflareApi {
		return (this.#client ??= new CloudflareApi(
			this.#token,
			this.#options.requestBudget ?? DEFAULT_REQUEST_BUDGET,
			this.#dependencies,
		));
	}

	get #account(): string {
		return `/accounts/${encodeURIComponent(this.#options.accountId)}`;
	}

	get #bindings(): { database: string; media: string; session: string } {
		return {
			database: this.#options.bindings?.database ?? "DB",
			media: this.#options.bindings?.media ?? "MEDIA",
			session: this.#options.bindings?.session ?? "SESSION",
		};
	}

	/** Sends a change, or in a dry run reports it and sends nothing. */
	async #change(call: ApiCall): Promise<unknown> {
		if (this.#run.dryRun) {
			this.#run.log(
				`${call.method} ${call.path}${call.body === undefined ? "" : ` ${JSON.stringify(call.body)}`}`,
			);
			return undefined;
		}
		return (await this.#api.request(call)).result;
	}

	#script(site: SiteSpec): string {
		return `${this.#account}/workers/scripts/${encodeURIComponent(site.names.deployment)}`;
	}

	#siteDir(site: SiteSpec): string {
		return join(this.#run.fleetDir, ".emdash", "fleet", site.key);
	}

	#configPath(site: SiteSpec): string {
		return join(this.#siteDir(site), "wrangler.json");
	}

	/** The site's generated config: a Worker config of a Build Output copy, or a Wrangler config. */
	async #generated(site: SiteSpec): Promise<ProjectBuild | undefined> {
		const worker = await readWorkerConfig(workerConfigPath(this.#siteDir(site)));
		if (worker) {
			return { format: "build-output", output: { dir: this.#siteDir(site), root: {}, worker } };
		}
		try {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the config this provider wrote
			const config = JSON.parse(await readFile(this.#configPath(site), "utf8")) as WranglerConfig;
			return { format: "wrangler", config };
		} catch {
			return undefined;
		}
	}

	async #findDatabase(name: string): Promise<string | undefined> {
		// `name` filters by substring, so only an exact match counts.
		const databases = await this.#api.list({
			method: "GET",
			path: `${this.#account}/d1/database`,
			query: { name },
		});
		return text(records(databases).find((database) => database.name === name)?.uuid);
	}

	async #findBucket(name: string): Promise<boolean> {
		const bucket = await this.#api.request(
			{ method: "GET", path: `${this.#account}/r2/buckets/${encodeURIComponent(name)}` },
			{ notFound: "null" },
		);
		return bucket !== null;
	}

	async #findNamespace(title: string): Promise<string | undefined> {
		const namespaces = await this.#api.list({
			method: "GET",
			path: `${this.#account}/storage/kv/namespaces`,
		});
		return text(records(namespaces).find((namespace) => namespace.title === title)?.id);
	}

	async #find(type: StorageType, name: string): Promise<SiteResource | undefined> {
		if (type === "d1") {
			const id = await this.#findDatabase(name);
			return id ? { name, id } : undefined;
		}
		if (type === "kv") {
			const id = await this.#findNamespace(name);
			return id ? { name, id } : undefined;
		}
		return (await this.#findBucket(name)) ? { name } : undefined;
	}

	async #ensure(
		kind: ResourceKind,
		type: StorageType,
		name: string,
		binding?: string,
	): Promise<ResourceRef> {
		const ref = (resource: SiteResource, created: boolean): ResourceRef => ({
			kind,
			name,
			id: resource.id ?? name,
			created,
			...(binding ? { binding } : {}),
		});
		const existing = await this.#find(type, name);
		if (existing) return ref(existing, false);

		const create: Record<StorageType, ApiCall> = {
			d1: {
				method: "POST",
				path: `${this.#account}/d1/database`,
				body: {
					name,
					...(this.#options.d1Location ? { primary_location_hint: this.#options.d1Location } : {}),
				},
			},
			r2: {
				method: "POST",
				path: `${this.#account}/r2/buckets`,
				body: {
					name,
					...((this.#options.r2Location ?? this.#options.d1Location)
						? { locationHint: this.#options.r2Location ?? this.#options.d1Location }
						: {}),
				},
			},
			kv: {
				method: "POST",
				path: `${this.#account}/storage/kv/namespaces`,
				body: { title: name },
			},
		};
		if (this.#run.dryRun) {
			await this.#change(create[type]);
			return ref({ name, id: `<${kind} id>` }, true);
		}
		let result: unknown;
		try {
			({ result } = await this.#api.request(create[type]));
		} catch (error) {
			// Another run may have created it since the lookup.
			if (!(error instanceof CloudflareApiError)) throw error;
			const raced = await this.#find(type, name);
			if (!raced) throw error;
			return ref(raced, false);
		}
		const answered = isRecord(result) ? result : {};
		const id = type === "r2" ? name : text(type === "d1" ? answered.uuid : answered.id);
		// A new resource can be missing from the list for a moment.
		const created = id ? { name, id } : await this.#find(type, name);
		if (!created) {
			throw new FleetProviderError(
				"PLATFORM_ERROR",
				`Cloudflare created ${name} and doesn't list it yet. Run the command again.`,
			);
		}
		return ref(created, true);
	}

	async #zone(hostname: string): Promise<{ id: string; name: string }> {
		if (!this.#zones) {
			const zones = await this.#api.list(
				{ method: "GET", path: "/zones", query: { "account.id": this.#options.accountId } },
				50,
			);
			this.#zones = new Map(
				records(zones).flatMap((zone) => {
					const name = text(zone.name);
					const id = text(zone.id);
					return name && id ? [[name, id] as const] : [];
				}),
			);
		}
		const match = [...this.#zones.keys()]
			.filter((zone) => hostname === zone || hostname.endsWith(`.${zone}`))
			.toSorted((a, b) => b.length - a.length)[0];
		if (!match) {
			throw new FleetProviderError(
				"PLATFORM_ERROR",
				`The account has no zone for ${hostname}. Add the domain to the account first.`,
			);
		}
		return { id: this.#zones.get(match)!, name: match };
	}

	async #domains(site: SiteSpec): Promise<string[]> {
		const { result } = await this.#api.request({
			method: "GET",
			path: `${this.#account}/workers/domains`,
			query: { hostname: site.names.domain, service: site.names.deployment },
		});
		// `detachDomain` deletes every record listed here, so the API's filter isn't enough.
		return records(result)
			.filter(
				(domain) =>
					domain.hostname === site.names.domain && domain.service === site.names.deployment,
			)
			.flatMap((domain) => text(domain.id) ?? []);
	}

	async #schedules(site: SiteSpec): Promise<string[] | undefined> {
		const found = await this.#api.request(
			{ method: "GET", path: `${this.#script(site)}/schedules` },
			{ notFound: "null" },
		);
		if (!found) return undefined;
		const schedules = isRecord(found.result) ? found.result.schedules : undefined;
		return records(schedules).flatMap((schedule) => text(schedule.cron) ?? []);
	}

	async #settings(site: SiteSpec): Promise<Record<string, unknown>[] | undefined> {
		return this.#workerBindings(site.names.deployment);
	}

	async #workerBindings(worker: string): Promise<Record<string, unknown>[] | undefined> {
		const found = await this.#api.request(
			{
				method: "GET",
				path: `${this.#account}/workers/scripts/${encodeURIComponent(worker)}/settings`,
			},
			{ notFound: "null" },
		);
		if (!found) return undefined;
		return records(isRecord(found.result) ? found.result.bindings : undefined);
	}

	/** The versions of the Worker's latest deployment, with their share of the traffic. */
	async #deployedVersions(site: SiteSpec): Promise<Record<string, unknown>[]> {
		const found = await this.#api.request(
			{ method: "GET", path: `${this.#script(site)}/deployments` },
			{ notFound: "null" },
		);
		const deployments = isRecord(found?.result) ? found.result.deployments : undefined;
		return records(records(deployments)[0]?.versions);
	}

	/** The version that takes the most traffic in the Worker's newest deployment. */
	async #runningVersion(site: SiteSpec): Promise<string | undefined> {
		const versions = await this.#deployedVersions(site);
		const main = versions.toSorted(
			(a, b) => Number(b.percentage ?? 0) - Number(a.percentage ?? 0),
		)[0];
		return text(main?.version_id);
	}

	async checkLimits(site: SiteSpec): Promise<LimitReport> {
		const zone = await this.#zone(site.names.domain);
		const [scripts, domains] = await Promise.all([
			this.#api.request({ method: "GET", path: `${this.#account}/workers/scripts` }),
			this.#api.list({
				method: "GET",
				path: `${this.#account}/workers/domains`,
				query: { zone_id: zone.id },
			}),
		]);
		const workers = records(scripts.result).flatMap((script) => text(script.id) ?? []);
		const hostnames = records(domains).flatMap((domain) => text(domain.hostname) ?? []);
		this.#requireFreeHostname(site, records(domains));
		const limits = [
			{
				name: "Workers",
				used: workers.length,
				limit: this.#options.limits?.workers ?? WORKERS_PER_ACCOUNT,
				adding: workers.includes(site.names.deployment) ? 0 : 1,
			},
			{
				name: `custom domains on ${zone.name}`,
				used: hostnames.length,
				limit: this.#options.limits?.customDomainsPerZone ?? CUSTOM_DOMAINS_PER_ZONE,
				adding: hostnames.includes(site.names.domain) ? 0 : 1,
			},
		];
		return {
			ok: limits.every((limit) => limit.used + limit.adding <= limit.limit),
			limits: limits.map(({ name, used, limit }) => ({ name, used, limit })),
		};
	}

	ensureDatabase(site: SiteSpec): Promise<ResourceRef> {
		return this.#ensure("database", "d1", site.names.database);
	}

	async connectDatabase(site: SiteSpec): Promise<Kysely<Database>> {
		const databaseId = await this.#findDatabase(site.names.database);
		if (!databaseId) {
			throw new FleetProviderError(
				"PLATFORM_ERROR",
				`The account has no D1 database named ${site.names.database}.`,
			);
		}
		const dialect = new D1RestDialect({
			accountId: this.#options.accountId,
			databaseId,
			token: this.#token,
			// The dialect's timer starts before the wait for the request budget.
			fetch: this.#api.fetchWithin(D1_QUERY_TIMEOUT_MS),
			timeoutMs: this.#api.longestWaitMs * 2 + D1_QUERY_TIMEOUT_MS,
		});
		return new Kysely<Database>({ dialect: withRateLimitErrors(dialect, this.#api) });
	}

	ensureMediaStorage(site: SiteSpec): Promise<ResourceRef> {
		return this.#ensure("mediaStorage", "r2", site.names.mediaStorage);
	}

	async connectMediaStorage(site: SiteSpec): Promise<Storage> {
		return r2RestStorage({
			api: this.#api,
			token: this.#token,
			accountId: this.#options.accountId,
			bucket: site.names.mediaStorage,
		});
	}

	ensureSessionStore(site: SiteSpec): Promise<ResourceRef | null> {
		return this.#ensure("sessionStore", "kv", site.names.sessionStore);
	}

	#isOther(site: SiteSpec, { binding }: StorageBinding): boolean {
		const own = this.#bindings;
		return (
			binding !== own.database &&
			binding !== own.media &&
			binding !== own.session &&
			!site.sharedBindings?.includes(binding)
		);
	}

	#requireCopyable(site: SiteSpec, build: ProjectBuild): void {
		const [workflow] =
			build.format === "wrangler"
				? definedWorkflows(build.config)
				: workerWorkflows(build.output.worker);
		if (workflow !== undefined) {
			throw new FleetProviderError(
				"BUILD_INVALID",
				`The project defines the Workflow ${workflow}. A Workflow's name is unique in the account, so the sites can't share one, and this provider doesn't give each site its own.`,
			);
		}
		const [queue] =
			build.format === "wrangler"
				? consumedQueues(build.config)
				: workerConsumedQueues(build.output.worker);
		if (queue !== undefined) {
			throw new FleetProviderError(
				"BUILD_INVALID",
				`The project consumes the queue ${queue}. A queue has one consumer, so the sites can't share one, and this provider doesn't give each site its own.`,
			);
		}
		// `sharedBindings` doesn't share the site's own database and bucket.
		const own = Object.values(this.#bindings);
		const placed = (
			build.format === "wrangler"
				? storageJurisdictions(build.config)
				: workerStorageJurisdictions(build.output.worker)
		).find(({ binding }) => own.includes(binding) || !site.sharedBindings?.includes(binding));
		if (placed) {
			const [resource, noun] =
				placed.type === "d1" ? ["a D1 database", "database"] : ["an R2 bucket", "bucket"];
			throw new FleetProviderError(
				"BUILD_INVALID",
				`The project binds ${placed.binding} to ${resource} in the jurisdiction ${placed.jurisdiction}, and this provider creates each site's ${noun} without a jurisdiction.`,
			);
		}
		const uncopied = (
			build.format === "wrangler"
				? uncopiedBindings(build.config)
				: workerUncopiedBindings(build.output.worker)
		).find(({ binding }) => !site.sharedBindings?.includes(binding));
		if (!uncopied) return;
		throw new FleetProviderError(
			"BUILD_INVALID",
			`The project binds ${uncopied.binding} (${uncopied.field}), and this provider can't create that resource for each site, so every site would use the same one. To share it between the sites, add ${uncopied.binding} to sharedBindings.`,
		);
	}

	async ensureOtherStorage(site: SiteSpec, build: BuildInfo): Promise<ResourceRef[]> {
		const project = await readProjectBuild(build.projectDir);
		this.#requireCopyable(site, project);
		const bindings = buildStorageBindings(project).filter((binding) =>
			this.#isOther(site, binding),
		);
		const refs: ResourceRef[] = [];
		for (const binding of bindings) {
			refs.push(
				// oxlint-disable-next-line no-await-in-loop -- one resource at a time, within the request budget
				await this.#ensure(
					"otherStorage",
					binding.type,
					otherStorageName(site, binding.binding),
					binding.binding,
				),
			);
		}
		return refs;
	}

	async ensureSchedule(site: SiteSpec): Promise<ResourceRef | null> {
		const ref = (crons: string[], created: boolean): ResourceRef => ({
			kind: "schedule",
			name: `Cron Trigger ${crons.map((cron) => `"${cron}"`).join(", ")}`,
			id: site.names.schedule,
			created,
		});
		const existing = await this.#schedules(site);
		if (existing && existing.length > 0) return ref(existing, false);

		const generated = await this.#generated(site);
		const crons =
			generated?.format === "build-output"
				? workerCronExpressions(generated.output.worker)
				: cronExpressions(generated?.config ?? {});
		try {
			await this.#change({
				method: "PUT",
				path: `${this.#script(site)}/schedules`,
				body: crons.map((cron) => ({ cron })),
			});
		} catch (error) {
			if (error instanceof CloudflareApiError && isCronLimit(error.detail)) {
				throw scheduleLimit(site.names.deployment);
			}
			throw error;
		}
		return ref(crons, true);
	}

	async removeSchedule(site: SiteSpec): Promise<void> {
		await this.#change({ method: "PUT", path: `${this.#script(site)}/schedules`, body: [] });
	}

	async listSecretNames(site: SiteSpec): Promise<string[]> {
		const found = await this.#api.request(
			{ method: "GET", path: `${this.#script(site)}/secrets` },
			{ notFound: "null" },
		);
		return records(found?.result).flatMap((secret) => text(secret.name) ?? []);
	}

	/** The site's name, resources and attached domain for the bindings of a build. */
	async #siteInput(site: SiteSpec, project: ProjectBuild): Promise<SiteWorkerConfigInput> {
		const own = this.#bindings;
		const resources = new Map<string, SiteResource>();
		for (const binding of buildStorageBindings(project)) {
			let name: string | undefined;
			if (binding.binding === own.database) name = site.names.database;
			else if (binding.binding === own.media) name = site.names.mediaStorage;
			else if (binding.binding === own.session) name = site.names.sessionStore;
			else if (this.#isOther(site, binding)) name = otherStorageName(site, binding.binding);
			if (!name) continue;
			// oxlint-disable-next-line no-await-in-loop -- one lookup at a time, within the request budget
			const found = await this.#find(binding.type, name);
			if (!found && !this.#run.dryRun) {
				throw new FleetProviderError(
					"PLATFORM_ERROR",
					`${name}, the site's resource for the binding ${binding.binding}, doesn't exist yet.`,
				);
			}
			resources.set(binding.binding, found ?? { name, id: `<${binding.binding} id>` });
		}
		if (!resources.has(own.database)) {
			throw new FleetProviderError(
				"BUILD_INVALID",
				`The build binds no D1 database as ${own.database}. Name the project's database binding in the provider's \`bindings\`.`,
			);
		}

		const attached = (await this.#domains(site)).length > 0;
		return {
			workerName: site.names.deployment,
			resource: (binding: StorageBinding) => resources.get(binding.binding),
			...(attached ? { customDomain: site.names.domain } : {}),
		};
	}

	async writeDeployConfig(site: SiteSpec, build: BuildInfo): Promise<{ path: string }> {
		const project = await readProjectBuild(build.projectDir);
		this.#requireCopyable(site, project);
		const input = await this.#siteInput(site, project);
		this.#projects.set(site.key, build.projectDir);
		this.#formats.set(site.key, project.format);
		if (project.format === "build-output") {
			const worker = siteWorkerConfig(project.output.worker, input);
			const path = workerConfigPath(this.#siteDir(site));
			if (this.#run.dryRun) {
				this.#run.log(`write ${path}\n${JSON.stringify(worker, null, "\t")}\n`);
			} else {
				await rm(this.#configPath(site), { force: true });
				await writeSiteBuildOutput(
					project.output,
					this.#siteDir(site),
					siteRootConfig(project.output.root, this.#options.accountId),
					worker,
				);
			}
			return { path };
		}

		const config = siteDeployConfig(project.config, {
			...input,
			projectDir: build.projectDir,
			accountId: this.#options.accountId,
		});
		const path = this.#configPath(site);
		const json = `${JSON.stringify(config, null, "\t")}\n`;
		if (this.#run.dryRun) {
			this.#run.log(`write ${path}\n${json}`);
		} else {
			await mkdir(dirname(path), { recursive: true });
			await rm(join(this.#siteDir(site), ".cloudflare"), { recursive: true, force: true });
			await writeFile(path, json);
		}
		return { path };
	}

	async writeRepositoryConfig(site: SiteSpec, projectDir: string): Promise<RepositoryConfig> {
		const [file, second] = [
			CLOUDFLARE_CONFIG_FILE,
			...REPOSITORY_CONFIG_FILES,
			...UNSUPPORTED_CONFIG_FILES,
		].filter((name) => existsSync(join(projectDir, name)));
		if (file && second) {
			throw new FleetProviderError(
				"BUILD_INVALID",
				`The project has both ${file} and ${second}. The tool writes a site's resources into one deployment config, and a deploy that reads the other wouldn't get them. Use a template with one of the two.`,
			);
		}
		if (!file || UNSUPPORTED_CONFIG_FILES.includes(file)) {
			throw new FleetProviderError(
				"BUILD_INVALID",
				file
					? `The project's Wrangler config is ${file}, which the tool can't write a site's resources into. Use a template with a ${CLOUDFLARE_CONFIG_FILE} or a wrangler.jsonc.`
					: `The project has no ${CLOUDFLARE_CONFIG_FILE}, wrangler.jsonc or wrangler.json to write the site's resources into.`,
			);
		}
		const path = join(projectDir, file);
		if ((await lstat(path)).isSymbolicLink()) {
			throw new FleetProviderError(
				"BUILD_INVALID",
				`The project's ${file} is a symbolic link. The tool writes a site's resources into the file itself, never through a link. Replace the link with the file.`,
			);
		}
		const current = await readFile(path, "utf8");
		const own = this.#bindings;
		const project: ProjectBuild =
			file === CLOUDFLARE_CONFIG_FILE
				? {
						format: "build-output",
						output: { dir: projectDir, root: {}, worker: readCloudflareConfig(current, file) },
					}
				: { format: "wrangler", config: parseRepositoryConfig(current, file) };
		this.#requireCopyable(site, project);
		const shared = (binding: StorageBinding) =>
			!this.#isOther(site, binding) &&
			binding.binding !== own.database &&
			binding.binding !== own.media &&
			binding.binding !== own.session;
		const base = { file, workerName: site.names.deployment, sessionBinding: own.session };
		if (project.format === "build-output") {
			// A first pass with made-up resources, so that a file the tool can't edit
			// stops the step before it creates any storage.
			siteCloudflareConfig(current, {
				...base,
				resource: (binding) => (shared(binding) ? undefined : { name: "site", id: "site" }),
			});
		} else {
			requireRepositoryConfig(project.config, file, shared);
		}
		const declared = buildStorageBindings(project);
		// The adapter adds the session binding at build time when the config leaves it out.
		if (!declared.some(({ type, binding }) => type === "kv" && binding === own.session)) {
			declared.push({ type: "kv", binding: own.session });
		}
		if (!declared.some(({ type, binding }) => type === "d1" && binding === own.database)) {
			throw new FleetProviderError(
				"BUILD_INVALID",
				`${file} binds no D1 database as ${own.database}. Name the project's database binding in the provider's \`bindings\`.`,
			);
		}

		const resources = new Map<string, SiteResource>();
		const otherStorage: ResourceRef[] = [];
		for (const binding of declared) {
			if (this.#isOther(site, binding)) {
				// oxlint-disable-next-line no-await-in-loop -- one resource at a time, within the request budget
				const ref = await this.#ensure(
					"otherStorage",
					binding.type,
					otherStorageName(site, binding.binding),
					binding.binding,
				);
				otherStorage.push(ref);
				resources.set(binding.binding, { name: ref.name, id: ref.id });
				continue;
			}
			let name: string | undefined;
			if (binding.binding === own.database) name = site.names.database;
			else if (binding.binding === own.media) name = site.names.mediaStorage;
			else if (binding.binding === own.session) name = site.names.sessionStore;
			if (!name) continue;
			// oxlint-disable-next-line no-await-in-loop -- one lookup at a time, within the request budget
			const found = await this.#find(binding.type, name);
			if (!found && !this.#run.dryRun) {
				throw new FleetProviderError(
					"PLATFORM_ERROR",
					`${name}, the site's resource for the binding ${binding.binding}, doesn't exist yet.`,
				);
			}
			resources.set(binding.binding, found ?? { name, id: `<${binding.binding} id>` });
		}

		const attached = (await this.#domains(site)).length > 0;
		const input = {
			...base,
			resource: (binding: StorageBinding) => resources.get(binding.binding),
			...(attached ? { customDomain: site.names.domain } : {}),
		};
		const next =
			project.format === "build-output"
				? siteCloudflareConfig(current, input)
				: siteRepositoryConfig(current, input);
		this.#repositoryFiles.set(site.key, file);
		this.#repositoryBindings.set(
			site.key,
			declared.filter(({ binding }) => resources.has(binding)),
		);
		if (next === current) return { files: [], otherStorage };
		if (this.#run.dryRun) this.#run.log(`write ${file}\n${next}`);
		else await writeFile(path, next);
		return { files: [file], otherStorage };
	}

	async checkRepositoryBuild(site: SiteSpec, build: BuildInfo): Promise<void> {
		// A Wrangler config is data. A Cloudflare config is code the build runs,
		// and the tool edited it without running it.
		if (this.#repositoryFiles.get(site.key) !== CLOUDFLARE_CONFIG_FILE) return;
		const project: ProjectBuild = {
			format: "build-output",
			output: await readBuildOutput(build.projectDir),
		};
		// The file as `writeRepositoryConfig` read it shows no Workflow, queue consumer or jurisdiction.
		this.#requireCopyable(site, project);
		const { output } = project;
		// The comparison below starts from the build's bindings, so it sees neither one that is gone nor one of another type.
		const built = buildStorageBindings(project);
		const lost = this.#repositoryBindings
			.get(site.key)
			?.find(
				(written) =>
					!built.some(({ type, binding }) => type === written.type && binding === written.binding),
			);
		if (lost) {
			throw new FleetProviderError(
				"BUILD_INVALID",
				`The build doesn't deploy the site as the tool wrote it into ${CLOUDFLARE_CONFIG_FILE}: it has no \`${lost.type}\` binding \`env.${lost.binding}\`, and the file binds one to the site's resource. Something in the file or in the build removes or replaces the binding after the tool's edit.`,
			);
		}
		const input = await this.#siteInput(site, project);
		const difference = workerConfigDifference(
			output.worker,
			siteWorkerConfig(output.worker, input),
		);
		if (!difference) return;
		throw new FleetProviderError(
			"BUILD_INVALID",
			`The build doesn't deploy the site as the tool wrote it into ${CLOUDFLARE_CONFIG_FILE}: ${difference}. Something in the file or in the build sets that value after the tool's edit. Write it out in ${CLOUDFLARE_CONFIG_FILE}.`,
		);
	}

	pipelineSetup(site: SiteSpec): string[] {
		const token = `The pipeline needs a Cloudflare API token of its own. Create it as an account-owned token under Manage Account > Account API Tokens, with the scope Specified Workers for ${site.names.deployment} and the role Editor. A token with Account: Workers Scripts: Edit can change every Worker on the account. If the pipeline runs migrations, add Account: D1: Edit, which covers every database on the account. A workflow reads the token from the secret ${TOKEN_ENV}, and the account from CLOUDFLARE_ACCOUNT_ID (${this.#options.accountId}).`;
		const domain = `The token also needs Zone: Workers Routes: Edit on the zone of ${site.names.domain}, because a deploy sends the site's custom domain along. That permission covers the whole zone.`;
		const file = this.#repositoryFiles.get(site.key);
		if (file === CLOUDFLARE_CONFIG_FILE) {
			return [
				`A workflow that builds the project and then runs \`cf deploy --prebuilt --no-provision\` can be that pipeline. Workers Builds can be too, with that as its deploy command: its default, \`npx wrangler deploy\`, doesn't read ${file}.`,
				token,
				`${domain} The committed ${file} has the domain as the tool attached it, so leave \`domains\` in it as it is.`,
			];
		}
		if (file) {
			return [
				"Workers Builds, or a workflow that runs `wrangler deploy`, can be that pipeline.",
				token,
				`${domain} The committed Wrangler config has the domain as the tool attached it, so leave \`routes\` in it as it is.`,
			];
		}
		return [
			`Workers Builds, or a workflow that deploys with the project's own deploy command, can be that pipeline: \`wrangler deploy\`, or \`cf deploy --prebuilt --no-provision\` after a build for a project with ${CLOUDFLARE_CONFIG_FILE}.`,
			token,
			`${domain} Leave the domain in the committed deployment config as it is.`,
		];
	}

	async migrationTarget(site: SiteSpec, _configPath: string): Promise<string[]> {
		const id = await this.#findDatabase(site.names.database);
		return ["--d1", id ?? site.names.database, "--account-id", this.#options.accountId];
	}

	async beforeMigrate(
		_site: SiteSpec,
		migrations: { pending: number; total: number },
	): Promise<void> {
		const share = migrations.total > 0 ? migrations.pending / migrations.total : 1;
		await this.#api.reserve(
			Math.max(MIN_MIGRATION_REQUESTS, Math.ceil(MIGRATION_REQUESTS * Math.min(1, share))),
		);
	}

	async deploy(
		site: SiteSpec,
		configPath: string,
		secrets?: Record<string, string>,
	): Promise<{ deploymentId: string }> {
		const projectDir = this.#projects.get(site.key);
		if (!projectDir) {
			throw new Error(`Write the deploy config of ${site.key} before deploying it.`);
		}
		const prebuilt = this.#formats.get(site.key) === "build-output";
		const tool = prebuilt ? "cf" : "wrangler";
		const hasSecrets = secrets !== undefined && Object.keys(secrets).length > 0;
		const secretsDir = this.#siteDir(site);
		const secretsPath = join(secretsDir, `.secrets-${randomUUID()}.json`);
		const envFile = join(secretsDir, WRANGLER_ENV_FILE);
		// Outside a terminal, cf stops when the Worker was last changed through the
		// API, which the schedule and domain steps may count as, unless it gets --force.
		// Wrangler takes CLOUDFLARE_ENV as an environment that deploys another Worker,
		// unless --env names the config's top level. --env-file replaces the project's
		// `.env` files, which Wrangler reads for every variable left unset or empty.
		const args = prebuilt
			? ["deploy", "--prebuilt", "--no-provision", "--force"]
			: ["deploy", "--config", configPath, "--env", "", "--env-file", envFile];
		if (hasSecrets) args.push("--secrets-file", secretsPath);
		if (this.#run.dryRun) {
			this.#run.log(
				`${tool} ${args.map((arg) => (arg === "" ? '""' : arg)).join(" ")}${hasSecrets ? `  (secrets: ${Object.keys(secrets).join(", ")})` : ""}`,
			);
			return { deploymentId: "<deployment id>" };
		}

		await this.#api.reserve(DEPLOY_REQUESTS);
		// Wrangler outside a terminal, and cf with --force, replace a gradual
		// deployment without asking.
		await this.#requireNoSplit(site);
		// A run that was killed during an earlier deploy can have left its file.
		for (const name of await readdir(secretsDir)) {
			// oxlint-disable-next-line no-await-in-loop -- at most a few files
			if (SECRETS_FILE_PATTERN.test(name)) await rm(join(secretsDir, name), { force: true });
		}
		const running = new AbortController();
		const unregister = onStopSignal(() => {
			running.abort();
			rmSync(secretsPath, { force: true });
		});
		try {
			if (hasSecrets) {
				await writeFile(secretsPath, JSON.stringify(secrets), { mode: 0o600, flag: "wx" });
			}
			// The tools get only the Cloudflare and Wrangler variables set here: the
			// operator's own can pick another Worker, API host or credential.
			const env = {
				...Object.fromEntries(
					Object.entries(this.#run.processEnv).filter(([name]) => !TOOL_SETTING_PATTERN.test(name)),
				),
				[TOKEN_ENV]: this.#token,
				CLOUDFLARE_ACCOUNT_ID: this.#options.accountId,
				WRANGLER_LOG_SANITIZE: "true",
				WRANGLER_HIDE_BANNER: "true",
				WRANGLER_SEND_METRICS: "false",
				DO_NOT_TRACK: "1",
			};
			if (prebuilt) {
				await this.#dependencies.runCf({
					args,
					projectDir,
					cwd: secretsDir,
					env: { ...env, CI: "1" },
					signal: running.signal,
				});
			} else {
				// Node, which runs Wrangler, exits when the file is missing, and a file
				// that a killed run left behind may hold anything.
				await rm(envFile, { force: true });
				await writeFile(envFile, "", { flag: "wx" });
				await this.#dependencies.runWrangler({
					args,
					cwd: projectDir,
					env,
					signal: running.signal,
				});
			}
		} catch (error) {
			if (error instanceof FleetProviderError) throw error;
			const output = (error instanceof Error ? error.message : String(error)).replace(
				BOX_DRAWING_PATTERN,
				"",
			);
			// The request path in the output ends in `/schedules`, and both it and the
			// Worker's name can read like a limit.
			const said = output.replace(API_PATH_PATTERN, "").replaceAll(site.names.deployment, "");
			if (isCronLimit(said)) throw scheduleLimit(site.names.deployment);
			const rateLimited = RATE_LIMIT_PATTERN.test(said);
			const intro = rateLimited
				? `${tool} deploy of ${site.names.deployment} was refused because the API's rate limit is used up. Run the command again in five minutes. ${tool} printed:\n`
				: `${tool} deploy failed for ${site.names.deployment}:\n`;
			const tail = this.#api
				.redact(output.trim().split("\n").slice(-WRANGLER_OUTPUT_TAIL).join("\n"), Infinity)
				.slice(-(MAX_ERROR_LENGTH - intro.length));
			throw new FleetProviderError(
				rateLimited ? "RATE_LIMITED" : "PLATFORM_ERROR",
				`${intro}${tail}`,
			);
		} finally {
			await rm(secretsPath, { force: true });
			await rm(envFile, { force: true });
			unregister();
		}

		const deploymentId = await this.#runningVersion(site);
		if (!deploymentId) {
			throw new FleetProviderError(
				"PLATFORM_ERROR",
				`Cloudflare lists no deployment of ${site.names.deployment} after the deploy.`,
			);
		}
		return { deploymentId };
	}

	async #requireNoSplit(site: SiteSpec): Promise<void> {
		const versions = await this.#deployedVersions(site);
		if (versions.length <= 1) return;
		throw new FleetProviderError(
			"DEPLOYMENT_SPLIT",
			`${site.names.deployment} splits its traffic between ${versions.length} versions in a gradual deployment. Finish or roll back that deployment in Cloudflare, then run the command again.`,
		);
	}

	async boundDatabase(site: SiteSpec): Promise<ResourceRef | null> {
		const bindings = await this.#settings(site);
		if (!bindings) return null;
		const databases = bindings.filter((binding) => binding.type === "d1");
		const bound =
			databases.find((binding) => binding.name === this.#bindings.database) ??
			(databases.length === 1 ? databases[0] : undefined);
		const id = text(bound?.database_id) ?? text(bound?.id);
		if (!id) return null;
		const found = await this.#api.request(
			{ method: "GET", path: `${this.#account}/d1/database/${encodeURIComponent(id)}` },
			{ notFound: "null" },
		);
		const name = isRecord(found?.result) ? text(found.result.name) : undefined;
		return { kind: "database", name: name ?? id, id, created: false };
	}

	/** Stops when the site's hostname is attached to a Worker other than the site's. */
	#requireFreeHostname(site: SiteSpec, domains: Record<string, unknown>[]): void {
		const taken = domains.find(
			(domain) =>
				domain.hostname === site.names.domain && text(domain.service) !== site.names.deployment,
		);
		if (taken) {
			throw new FleetProviderError(
				"PLATFORM_ERROR",
				`${site.names.domain} is attached to the Worker ${text(taken.service) ?? "of another site"}. Detach it there, or give "${site.key}" another URL.`,
			);
		}
	}

	async attachDomain(site: SiteSpec): Promise<void> {
		const zone = await this.#zone(site.names.domain);
		const attached = await this.#api.request({
			method: "GET",
			path: `${this.#account}/workers/domains`,
			query: { hostname: site.names.domain },
		});
		this.#requireFreeHostname(site, records(attached.result));
		await this.#change({
			method: "PUT",
			path: `${this.#account}/workers/domains`,
			body: {
				hostname: site.names.domain,
				service: site.names.deployment,
				zone_id: zone.id,
				environment: "production",
			},
		});
	}

	async detachDomain(site: SiteSpec): Promise<void> {
		for (const id of await this.#domains(site)) {
			// oxlint-disable-next-line no-await-in-loop -- a site has one custom domain
			await this.#change({
				method: "DELETE",
				path: `${this.#account}/workers/domains/${encodeURIComponent(id)}`,
			});
		}
	}

	async inspect(site: SiteSpec): Promise<ResourceReport> {
		const { names } = site;
		const report: ResourceReport = { found: {}, missing: [] };
		const note = (kind: ResourceKind, resource: { name: string; id: string } | undefined) => {
			if (resource) report.found[kind] = resource;
			else report.missing.push(kind);
		};

		const deployed = (await this.#settings(site)) !== undefined;
		const version = deployed ? await this.#runningVersion(site) : undefined;
		note(
			"deployment",
			deployed ? { name: names.deployment, id: version ?? names.deployment } : undefined,
		);

		const databaseId = await this.#findDatabase(names.database);
		note("database", databaseId ? { name: names.database, id: databaseId } : undefined);
		note(
			"mediaStorage",
			(await this.#findBucket(names.mediaStorage))
				? { name: names.mediaStorage, id: names.mediaStorage }
				: undefined,
		);
		const namespaceId = await this.#findNamespace(names.sessionStore);
		note("sessionStore", namespaceId ? { name: names.sessionStore, id: namespaceId } : undefined);

		const crons = deployed ? ((await this.#schedules(site)) ?? []) : [];
		note(
			"schedule",
			crons.length > 0
				? { name: `Cron Trigger "${crons.join('", "')}"`, id: names.schedule }
				: undefined,
		);
		const domain = deployed ? (await this.#domains(site))[0] : undefined;
		note("domain", domain ? { name: names.domain, id: domain } : undefined);

		let other: (StorageBinding & { name: string })[] | undefined;
		try {
			other = await this.#otherStorage(site);
		} catch (error) {
			if (!(error instanceof FleetProviderError)) throw error;
		}
		if (other) {
			report.otherStorage = [];
			for (const { type, binding, name } of other) {
				// oxlint-disable-next-line no-await-in-loop -- one lookup at a time, within the request budget
				const found = await this.#find(type, name);
				if (found) report.otherStorage.push({ binding, name, id: found.id ?? name });
			}
			if (report.otherStorage.length < other.length) report.missing.push("otherStorage");
		}
		return report;
	}

	async listSiteKeys(namePrefix: string): Promise<string[]> {
		const prefix = `${namePrefix}-`;
		const keysOf = (names: (string | undefined)[]) =>
			names.flatMap((name) => (name?.startsWith(prefix) ? [name.slice(prefix.length)] : []));
		const scripts = await this.#api.request({
			method: "GET",
			path: `${this.#account}/workers/scripts`,
		});
		const workers = new Set(keysOf(records(scripts.result).map((script) => text(script.id))));
		const databases = await this.#api.list({
			method: "GET",
			path: `${this.#account}/d1/database`,
			query: { name: prefix },
		});
		const bound = new Map<string, Set<string>>();
		const keys = [...workers];
		for (const database of records(databases)) {
			const [key] = keysOf([text(database.name)]);
			const id = text(database.uuid);
			if (key === undefined || workers.has(key)) continue;
			// A site's extra database is named `<prefix>-<key>-<binding>`, which reads
			// like a key of its own. It isn't one when that site's Worker binds it.
			let extra = false;
			for (const worker of workers) {
				if (extra || !id || !key.startsWith(`${worker}-`)) continue;
				if (!bound.has(worker)) {
					// oxlint-disable-next-line no-await-in-loop -- one Worker at a time, within the request budget
					const bindings = (await this.#workerBindings(`${prefix}${worker}`)) ?? [];
					bound.set(
						worker,
						new Set(
							bindings
								.filter((binding) => binding.type === "d1")
								.flatMap((binding) => text(binding.database_id) ?? text(binding.id) ?? []),
						),
					);
				}
				extra = bound.get(worker)!.has(id);
			}
			if (!extra) keys.push(key);
		}
		return keys;
	}

	async #deleteStorage(type: StorageType, name: string): Promise<void> {
		const found = await this.#find(type, name);
		if (!found) return;
		if (type === "d1") {
			await this.#change({
				method: "DELETE",
				path: `${this.#account}/d1/database/${encodeURIComponent(found.id!)}`,
			});
		} else if (type === "kv") {
			await this.#change({
				method: "DELETE",
				path: `${this.#account}/storage/kv/namespaces/${encodeURIComponent(found.id!)}`,
			});
		} else {
			const storage = r2RestStorage({
				api: this.#api,
				token: this.#token,
				accountId: this.#options.accountId,
				bucket: name,
			});
			// A bucket can be deleted only when it is empty.
			while (!this.#run.dryRun) {
				// oxlint-disable-next-line no-await-in-loop -- pages are read until none is left
				const { files } = await storage.list({ limit: 100 });
				if (files.length === 0) break;
				// oxlint-disable-next-line no-await-in-loop -- within the request budget
				for (const file of files) await storage.delete(file.key);
			}
			if (this.#run.dryRun) this.#run.log(`delete every object in the R2 bucket ${name}`);
			await this.#change({
				method: "DELETE",
				path: `${this.#account}/r2/buckets/${encodeURIComponent(name)}`,
			});
		}
	}

	/**
	 * The site's other storage, from the bindings of the generated config or of
	 * the project's build. A name prefix would also match another site whose key
	 * starts with this site's.
	 */
	async #otherStorage(site: SiteSpec): Promise<(StorageBinding & { name: string })[]> {
		const build =
			(await this.#generated(site)) ??
			(await readProjectBuild(
				this.#projects.get(site.key) ?? resolve(this.#run.fleetDir, site.project ?? "."),
			));
		return buildStorageBindings(build)
			.filter((binding) => this.#isOther(site, binding))
			.map((binding) => ({ ...binding, name: otherStorageName(site, binding.binding) }));
	}

	async deleteResources(site: SiteSpec, which: ResourceKind[]): Promise<void> {
		const { names } = site;
		const other = which.includes("otherStorage") ? await this.#otherStorage(site) : [];
		if (which.includes("domain")) await this.detachDomain(site);
		if (which.includes("schedule") && (await this.#schedules(site))?.length) {
			await this.removeSchedule(site);
		}
		if (which.includes("deployment") && (await this.#settings(site)) !== undefined) {
			await this.#change({
				method: "DELETE",
				path: this.#script(site),
				query: { force: "true" },
			});
		}
		for (const { type, name } of other) {
			// oxlint-disable-next-line no-await-in-loop -- one resource at a time
			await this.#deleteStorage(type, name);
		}
		if (which.includes("sessionStore")) await this.#deleteStorage("kv", names.sessionStore);
		if (which.includes("mediaStorage")) await this.#deleteStorage("r2", names.mediaStorage);
		if (which.includes("database")) await this.#deleteStorage("d1", names.database);
		if (which.includes("deployment") && !this.#run.dryRun) {
			await rm(dirname(this.#configPath(site)), { recursive: true, force: true });
		}
	}
}

/** The provider with its dependencies named, so tests can stand in for the network and Wrangler. */
export function createCloudflareProvider(
	options: CloudflareFleetOptions,
	dependencies: CloudflareDependencies = defaultDependencies,
): FleetProvider {
	return new CloudflareProvider(options, dependencies);
}
