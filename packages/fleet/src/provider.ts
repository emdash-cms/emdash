import { dirname } from "node:path";

import type { Database, Storage } from "emdash";
import type { Kysely } from "kysely";

import type { FleetSite, LoadedFleet, SiteEntry, SiteLayout, SiteResources } from "./config.js";
import { credentialAdvice, type FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { trimHttpWhitespace } from "./site-http.js";

export type ResourceKind =
	| "deployment"
	| "database"
	| "mediaStorage"
	| "sessionStore"
	| "otherStorage"
	| "schedule"
	| "domain";

export interface ResourceRef {
	kind: ResourceKind;
	/** For `otherStorage`: the binding it backs. */
	binding?: string;
	name: string;
	id: string;
	created: boolean;
}

export interface LimitReport {
	ok: boolean;
	limits: { name: string; used: number; limit: number }[];
}

/** Storage found under a site's name whose binding in the running deployment holds another resource. */
export interface StaleBinding {
	kind: Extract<ResourceKind, "database" | "mediaStorage" | "sessionStore" | "otherStorage">;
	/** For `otherStorage`: the binding it backs. */
	binding?: string;
	/** The resource found under the site's name, which the deployment doesn't bind. */
	name: string;
}

export interface ResourceReport {
	/**
	 * For `deployment`, `id` is the ID of the deployment that is running, or
	 * the deployment's name when the provider can't tell which one is.
	 */
	found: Partial<Record<ResourceKind, { name: string; id: string }>>;
	missing: ResourceKind[];
	/**
	 * The site's own resources for the other storage its build binds, those
	 * that exist; when one doesn't, `missing` holds `otherStorage`. Left out
	 * when the provider can't name them: without a build that says which
	 * storage it binds, or when `otherStorageName` refuses a name.
	 */
	otherStorage?: { binding: string; name: string; id: string }[];
	/**
	 * Storage found under the site's names whose binding in the running
	 * deployment holds another resource, so the site runs on that one until the
	 * next deploy. For storage the deployment binds by its ID, that happens once
	 * the resource was created again; storage it binds by its name is stale only
	 * when it binds another name. Storage the deployment has no binding for is
	 * never stale. Left out when there is none, and while the site's traffic is
	 * split between versions.
	 */
	staleBindings?: StaleBinding[];
	/**
	 * The running deployment splits the site's traffic between versions, whose
	 * bindings can differ. Left out otherwise.
	 */
	split?: true;
}

/** A site entry with `defaults` applied, its key, its fleet's name and its resolved resource names. */
export interface SiteSpec extends SiteEntry {
	key: string;
	fleet: string;
	layout: SiteLayout;
	groups: string[];
	sharedBindings: string[];
	resources: SiteResources;
	/** The fleet's `namePrefix`, or `emdash`. Other storage the entry doesn't name is `<namePrefix>-<key>-<binding>`. */
	namePrefix: string;
	/** For `domain`, the URL's hostname; for `schedule`, the deployment it belongs to. */
	names: Record<Exclude<ResourceKind, "otherStorage">, string>;
	/**
	 * The database, media storage and session store names of the fleet's other
	 * sites, and the other storage their entries name outside `sharedBindings`
	 * that this site's entry doesn't name too, each with its site's key.
	 * `otherStorageName` never returns one.
	 */
	reservedNames: Record<string, string>;
}

/** A project's build, as `provision` and `deploy` use it. */
export interface BuildInfo {
	/** Absolute path of the built Astro project. */
	projectDir: string;
	/** The build's `emdash` version. */
	version: string;
}

/** What a provider wrote into the checkout of a site's repository. */
export interface RepositoryConfig {
	/** The files it changed, as paths inside the project. Empty: the config already was current. */
	files: string[];
	/** The storage it ensured for the other bindings the project's config declares. */
	otherStorage: RepositoryStorageRef[];
}

export interface RepositoryStorageRef extends ResourceRef {
	/** Whether the project's config already named this resource for the binding before the call. */
	bound: boolean;
}

export interface ProviderContext {
	/** Where the provider looks up the variables in its `credentialEnv`. */
	env: FleetEnv;
	/** Where generated files go, below `.emdash/fleet/`: the fleet config's directory, or a directory of the run's own. */
	fleetDir: string;
	/**
	 * The environment for a process the provider starts: the tool's own, without
	 * any site's token or encryption key. The provider adds its credentials.
	 */
	processEnv: Record<string, string>;
	/** Read what exists, change nothing, and report each change through `log` instead. */
	dryRun: boolean;
	log(line: string): void;
	/**
	 * Hides every secret the command knows. A provider passes a tool's output
	 * through it before it cuts that output, so a cut can't leave part of a
	 * secret that nothing recognises afterwards.
	 */
	redact?(text: string): string;
}

export interface FleetProvider {
	readonly name: string;
	/** Variables that hold the provider's credentials: redacted in output, kept out of installs and builds. */
	readonly credentialEnv: string[];
	/**
	 * The npm package the provider comes from, when the project it deploys
	 * depends on that package too. A command that deploys the project's build
	 * stops when the project has another version of it installed.
	 */
	readonly package?: { name: string; version: string };
	/**
	 * The provider for one command run. The config holds a provider without a
	 * context, and its other methods can be called only on the provider this
	 * returns.
	 */
	withContext(context: ProviderContext): FleetProvider;
	checkLimits(site: SiteSpec): Promise<LimitReport>;
	ensureDatabase(site: SiteSpec): Promise<ResourceRef>;
	connectDatabase(site: SiteSpec): Promise<Kysely<Database>>;
	ensureMediaStorage(site: SiteSpec): Promise<ResourceRef>;
	/** Core's `Storage` interface, used to write the seed's media. */
	connectMediaStorage(site: SiteSpec): Promise<Storage>;
	/** `null`: the platform needs no separate session store. */
	ensureSessionStore(site: SiteSpec): Promise<ResourceRef | null>;
	/** Per-site copies of any other storage the build binds, except `sharedBindings`. */
	ensureOtherStorage(site: SiteSpec, build: BuildInfo): Promise<ResourceRef[]>;
	/** `null`: the site runs its scheduled work in its own process. */
	ensureSchedule(site: SiteSpec): Promise<ResourceRef | null>;
	removeSchedule(site: SiteSpec): Promise<void>;
	listSecretNames(site: SiteSpec): Promise<string[]>;
	/**
	 * Reads the platform and writes a file: it changes nothing on the platform.
	 * Carries the custom domain once it's attached, so a deploy keeps it.
	 */
	writeDeployConfig(site: SiteSpec, build: BuildInfo): Promise<{ path: string }>;
	/**
	 * Writes the deployment config a `repo` site's own pipeline deploys with
	 * into the project's source: the site's resources, and the custom domain
	 * once it's attached. The file is committed, so it holds no secret. Calling
	 * it again on its own result changes nothing. Without it, the provider
	 * can't provision `repo` sites.
	 */
	writeRepositoryConfig?(site: SiteSpec, projectDir: string): Promise<RepositoryConfig>;
	/**
	 * Called after a `repo` site's checkout is built and before anything is
	 * pushed. A provider whose deployment config is code that the build runs
	 * checks here that the build deploys what `writeRepositoryConfig` wrote
	 * and holds nothing the provider can't set up for each site, and throws
	 * `BUILD_INVALID` otherwise.
	 */
	checkRepositoryBuild?(site: SiteSpec, build: BuildInfo): Promise<void>;
	/**
	 * What the operator sets up so the repository's pipeline can deploy the
	 * site: one line each, such as the token it needs and what that token may do.
	 */
	pipelineSetup?(site: SiteSpec): string[];
	/** The arguments `emdash migrate` needs to reach the site's database. */
	migrationTarget(site: SiteSpec, configPath: string): Promise<string[]>;
	/**
	 * Called before `emdash migrate` applies `pending` of the build's `total`
	 * migrations in its own process. A provider that counts its requests against
	 * a budget waits here until that run fits.
	 */
	beforeMigrate?(site: SiteSpec, migrations: { pending: number; total: number }): Promise<void>;
	/**
	 * `secrets`: set with this deployment; secrets it doesn't name stay as they
	 * are. A secret the site already has is never replaced: the deploy stops
	 * with `SECRET_EXISTS` and deploys nothing.
	 */
	deploy(
		site: SiteSpec,
		configPath: string,
		secrets?: Record<string, string>,
	): Promise<{ deploymentId: string }>;
	/**
	 * The database the running site is bound to, or `null` before the first
	 * deploy. One that no longer exists has its ID as its name, so one that
	 * exists needs an ID that differs from its name. Stops with
	 * `DEPLOYMENT_SPLIT` while the site's traffic is split.
	 */
	boundDatabase(site: SiteSpec): Promise<ResourceRef | null>;
	/** Stops with `DEPLOYMENT_SPLIT` while the site's traffic is split. */
	attachDomain(site: SiteSpec): Promise<void>;
	detachDomain(site: SiteSpec): Promise<void>;
	inspect(site: SiteSpec): Promise<ResourceReport>;
	/**
	 * Site keys that have resources under the prefix, for `reconcile`. A fleet
	 * whose prefix continues this one, as `client-north` continues `client`,
	 * has its sites in the list too, each with its prefix's remainder in front.
	 */
	listSiteKeys(namePrefix: string): Promise<string[]>;
	deleteResources(site: SiteSpec, which: ResourceKind[]): Promise<void>;
}

export type FleetProviderErrorCode =
	/** The platform refused a request for its rate; `retryAfterSeconds` says for how long. */
	| "RATE_LIMITED"
	/** The account has no scheduled trigger left for the site. */
	| "SCHEDULE_LIMIT"
	| "CREDENTIAL_MISSING"
	| "BUILD_INVALID"
	/**
	 * The site's other storage would use the name of another site's database,
	 * media storage or session store, or a site with a longer key can derive the
	 * name; or a derived name would be the site's own database, media storage or
	 * session store, or other storage another site's entry names.
	 */
	| "NAME_CONFLICT"
	| "NAME_TOO_LONG"
	/**
	 * The site's deployment splits its traffic between versions. A deploy would
	 * replace that split, a domain would reach every version, and one version's
	 * bindings don't say which database the site runs on. The site waits until
	 * someone finishes or rolls back that deployment.
	 */
	| "DEPLOYMENT_SPLIT"
	/**
	 * A secret `deploy` was asked to set is already set on the site: another
	 * run has deployed it since the caller looked. Nothing was deployed.
	 */
	| "SECRET_EXISTS"
	| "PLATFORM_ERROR";

/** An error a provider reports. Its message is safe to print: it holds no credential. */
export class FleetProviderError extends Error {
	override readonly name = "FleetProviderError";
	readonly retryAfterSeconds?: number;

	constructor(
		readonly code: FleetProviderErrorCode,
		message: string,
		options?: { cause?: unknown; retryAfterSeconds?: number },
	) {
		super(message, options?.cause === undefined ? undefined : { cause: options.cause });
		this.retryAfterSeconds = options?.retryAfterSeconds;
	}
}

const DEFAULT_NAME_PREFIX = "emdash";
const MAX_NAME_LENGTH = 63;

/**
 * The name the entry gives the binding under `resources.otherStorage`, or
 * `<prefix>-<key>-<binding>`, with the binding in lower case and `_` as `-`.
 *
 * Throws when the name is
 * - that of another site's database, media storage or session store, as with
 *   the sites `shop` and `shop-analytics` and a binding `ANALYTICS`;
 * - one that a site with a longer key can derive, as `bakery`'s `TWO_CACHE` and
 *   `bakery-two`'s `CACHE` would both be `emdash-bakery-two-cache`.
 *
 * Throws for a derived name also when it is
 * - that of the site's own database, media storage or session store;
 * - that of other storage another site's entry names;
 * - longer than a resource name can be.
 */
export function otherStorageName(site: SiteSpec, binding: string): string {
	const named = site.resources.otherStorage?.[binding];
	const name =
		named ?? `${site.namePrefix}-${site.key}-${binding.toLowerCase().replaceAll("_", "-")}`;
	if (named === undefined && name.length > MAX_NAME_LENGTH) {
		throw new FleetProviderError(
			"NAME_TOO_LONG",
			`The binding ${binding} of "${site.key}" would use ${name}, which is longer than the ${MAX_NAME_LENGTH} characters a resource name can have. Name a resource for it under \`resources.otherStorage\` in the entry, or list the binding in \`sharedBindings\`.`,
		);
	}
	const owner = site.reservedNames[name];
	if (owner !== undefined) {
		throw new FleetProviderError(
			"NAME_CONFLICT",
			`The binding ${binding} of "${site.key}" would use ${name}, which belongs to the site "${owner}". Name another resource for it under \`resources.otherStorage\` in the entry, or list the binding in \`sharedBindings\`.`,
		);
	}
	const { database, mediaStorage, sessionStore } = site.names;
	if (named === undefined && [database, mediaStorage, sessionStore].includes(name)) {
		throw new FleetProviderError(
			"NAME_CONFLICT",
			`The binding ${binding} of "${site.key}" would use ${name}, which is the name of the site's own database, media storage or session store. Name another resource for it under \`resources.otherStorage\` in the entry, or list the binding in \`sharedBindings\`.`,
		);
	}
	const longer = Object.values(site.reservedNames).find(
		(key) =>
			key.length > site.key.length &&
			(name === `${site.namePrefix}-${key}` || name.startsWith(`${site.namePrefix}-${key}-`)),
	);
	if (longer !== undefined) {
		throw new FleetProviderError(
			"NAME_CONFLICT",
			`The binding ${binding} of "${site.key}" would use ${name}, a name the site "${longer}" can derive for its own resources. Name another resource for it under \`resources.otherStorage\` in the entry, or list the binding in \`sharedBindings\`.`,
		);
	}
	return name;
}

/** Whether the database that a deployment is bound to no longer exists: the provider has only its ID to name it. */
export function wasDeleted(bound: ResourceRef): boolean {
	return bound.name === bound.id;
}

/** Says that the database found by name isn't the one the site's deployment is bound to. */
export function differentDatabase(
	found: Pick<ResourceRef, "name" | "id">,
	bound: ResourceRef,
): string {
	const other = wasDeleted(bound)
		? `deployment is bound to, ${bound.id}, which was deleted`
		: `site runs on, ${bound.name} (${bound.id})`;
	return `the database found by name, ${found.name} (${found.id}), isn't the one the ${other}`;
}

/** The prefix of the fleet's derived resource names: its `namePrefix`, or `emdash`. */
export function namePrefix(fleet: LoadedFleet): string {
	return fleet.namePrefix ?? DEFAULT_NAME_PREFIX;
}

export function resourceNames(fleet: LoadedFleet, site: FleetSite): SiteSpec["names"] {
	const base = `${namePrefix(fleet)}-${site.key}`;
	const deployment = site.resources.worker ?? base;
	return {
		deployment,
		database: site.resources.database ?? base,
		mediaStorage: site.resources.mediaStorage ?? `${base}-media`,
		sessionStore: site.resources.sessionStore ?? `${base}-session`,
		schedule: deployment,
		domain: new URL(site.url).hostname,
	};
}

/** Resolves a site's resource names: the entry's `resources` where it names one, derived from the key otherwise. */
export function siteSpec(fleet: LoadedFleet, site: FleetSite): SiteSpec {
	const named = new Set(Object.values(site.resources.otherStorage ?? {}));
	const reservedNames: Record<string, string> = {};
	for (const other of fleet.sites) {
		if (other.key === site.key) continue;
		const names = resourceNames(fleet, other);
		for (const name of [names.database, names.mediaStorage, names.sessionStore]) {
			reservedNames[name] = other.key;
		}
		for (const [binding, name] of Object.entries(other.resources.otherStorage ?? {})) {
			if (!other.sharedBindings.includes(binding) && !named.has(name)) {
				reservedNames[name] = other.key;
			}
		}
	}
	return {
		...site,
		fleet: fleet.name,
		namePrefix: namePrefix(fleet),
		names: resourceNames(fleet, site),
		reservedNames,
	};
}

/**
 * The environment for a process the tool starts: the tool's own, without any
 * site's token or encryption key, plus the variables that process needs, each
 * as a request would send it.
 */
export function childEnvironment(
	fleet: LoadedFleet,
	env: FleetEnv,
	needs: readonly string[],
): Record<string, string> {
	// Windows reads a variable whatever the case of its name.
	const withheld = new Set<string>();
	for (const site of fleet.sites) {
		if (site.tokenEnv) withheld.add(site.tokenEnv.toLowerCase());
		if (site.encryptionKeyEnv) withheld.add(site.encryptionKeyEnv.toLowerCase());
	}
	const child: Record<string, string> = {};
	for (const [name, value] of Object.entries(process.env)) {
		if (value !== undefined && !withheld.has(name.toLowerCase())) child[name] = value;
	}
	for (const name of needs) {
		const value = env[name];
		if (value !== undefined) child[name] = trimHttpWhitespace(value);
	}
	return child;
}

export interface ProviderRun {
	provider: FleetProvider;
	/** The values of the provider's credentials as a request sends them, for redaction. */
	credentials: string[];
}

/**
 * The config's provider, bound to this run. Stops when the config names no
 * provider or one of its credentials isn't set. A credential of only
 * whitespace counts as not set.
 */
export function requireProvider(
	fleet: LoadedFleet,
	command: string,
	context: Omit<ProviderContext, "fleetDir" | "processEnv" | "redact"> &
		Partial<Pick<ProviderContext, "fleetDir" | "processEnv">> &
		Required<Pick<ProviderContext, "redact">>,
): ProviderRun {
	const provider = fleet.provider;
	if (!provider) {
		throw new FleetUsageError(
			"PROVIDER_REQUIRED",
			`${fleet.configPath} names no provider, and \`${command}\` needs one. Add \`provider\` to the config.`,
		);
	}
	const credentials: string[] = [];
	for (const name of provider.credentialEnv) {
		const value = context.env[name] ?? "";
		if (!trimHttpWhitespace(value)) {
			throw new FleetUsageError(
				"CREDENTIAL_MISSING",
				`${name} ${context.env[name] === undefined ? "isn't set" : "is set but empty"}. \`${command}\` needs it for the ${provider.name} provider: ${credentialAdvice(provider.name, fleet.configPath, context.env[name] === undefined)}`,
			);
		}
		credentials.push(trimHttpWhitespace(value));
	}
	return {
		provider: provider.withContext({
			...context,
			fleetDir: context.fleetDir ?? dirname(fleet.configPath),
			processEnv: context.processEnv ?? childEnvironment(fleet, context.env, []),
		}),
		credentials,
	};
}
