import { relative } from "node:path";

import { createMagicLinkUrl } from "@emdash-cms/auth";
import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
import type { Database, Storage } from "emdash";
import { generateEncryptionKey, parseEncryptionKeys } from "emdash/internal/config/secrets";
import { resolveSeed } from "emdash/internal/seed/resolve";
import { runSetup } from "emdash/internal/setup";
import type { Kysely } from "kysely";
import { z } from "zod";

import {
	projectDirectory,
	readProjectBuild,
	requireEmdashVersion,
	requireProviderVersion,
	type ProjectBuild,
} from "./build.js";
import type { FleetSite, LoadedFleet } from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { cliMigrator, type Migrator } from "./migrate.js";
import {
	childEnvironment,
	FleetProviderError,
	requireProvider,
	siteSpec,
	type FleetProvider,
	type ResourceReport,
	type SiteSpec,
} from "./provider.js";
import { provisionRepoSite } from "./provision-repo.js";
import { createRedactor, errorMessage, type Redactor } from "./redact.js";
import {
	commandResult,
	type CommandResult,
	type SiteResult,
	type SiteStatus,
	type SiteStep,
} from "./result.js";
import {
	checkOwnership,
	readAdmin,
	readMarker,
	readSiteDatabase,
	writeProvisionedMarker,
	type SiteDatabaseState,
} from "./site-database.js";
import { HEALTH_PATH, healthSchema, send } from "./site-http.js";
import { siteTokenSource } from "./site-token.js";
import type { TemplateSource } from "./template.js";
import { fetchThroughZone, withZoneFallback } from "./zone-dns.js";

export const ENCRYPTION_KEY_SECRET = "EMDASH_ENCRYPTION_KEY";

const SECURITY_SETTINGS_PATH = "/_emdash/admin/settings/security?addPasskey=1";
const DEFAULT_LINK_TTL_SECONDS = 60 * 60;
const MAX_LINK_TTL_SECONDS = 24 * 60 * 60;
const MIN_LINK_TTL_SECONDS = 60;
const DEFAULT_HEALTH_TIMEOUT_MS = 2 * 60 * 1000;
const HEALTH_REQUEST_TIMEOUT_MS = 10_000;
const HEALTH_POLL_MS = 2_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a command uses besides the provider. Tests replace these. */
export interface CommandDependencies {
	/** Sends the requests to the sites themselves. Default: the global `fetch`. */
	fetch?: typeof globalThis.fetch;
	/**
	 * Reaches a site whose hostname this machine's resolver doesn't know yet.
	 * Default: asks the nameservers of the hostname's zone for its address.
	 */
	fetchThroughZone?: (hostname: string) => Promise<typeof globalThis.fetch | undefined>;
	/** Default: `emdash migrate` from the project, as its own process. */
	migrator?: Migrator;
	sleep?: (milliseconds: number) => Promise<void>;
	/** Downloads a `repo` site's template. Default: giget. */
	templates?: TemplateSource;
}

export interface SiteSetupOptions {
	/**
	 * Email of the site's first Admin. Needed until the site has one. Spaces
	 * around it are dropped; anything that isn't an email address is refused.
	 */
	admin?: string;
	/** Default: the seed's title, or the site key. */
	title?: string;
	/** Default: the seed's tagline. */
	tagline?: string;
	/** The project signs users in through an external provider, such as Cloudflare Access. */
	externalAuth?: boolean;
	/**
	 * Create the Admin's one-time sign-in link and return it in the result.
	 * Anyone who reads it can sign in as the Admin until it is used or expires.
	 */
	signInLink?: boolean;
	/** How long the link is valid. Default: 3600 seconds; at most 86400. */
	linkTtlSeconds?: number;
	/** How long to wait for the site's health route. Default: 120000 milliseconds. */
	healthTimeoutMs?: number;
}

export interface RunOptions {
	/** The variables that credentials are read from. Default: `process.env`. */
	env?: FleetEnv;
	/** Called for each step as it ends, for output while the command runs. */
	onStep?: (key: string, step: SiteStep) => void;
	/** Receives the provider calls a dry run would make. */
	log?: (line: string) => void;
	dependencies?: CommandDependencies;
}

export interface ProvisionOptions extends SiteSetupOptions, RunOptions {
	/** Create nothing, run no migration and write no database row. */
	dryRun?: boolean;
	/** `repo` layout: the template for an empty repository, in place of the entry's `template`. */
	template?: string;
	/**
	 * `repo` layout: variables the install and the build of a new checkout get
	 * besides the standard ones, such as a private registry's token.
	 */
	passEnv?: readonly string[];
}

export interface ProvisionedSite extends SiteResult {
	url: string;
	/** Only with `signInLink`, and only while the Admin has no passkey. */
	signInLink?: string;
	/** `repo` layout: the site's repository. */
	repository?: string;
	/** `repo` layout: what the operator still sets up so later deploys run, one item each. */
	handover?: string[];
}

export interface SiteRun {
	fleet: LoadedFleet;
	site: FleetSite;
	spec: SiteSpec;
	provider: FleetProvider;
	env: FleetEnv;
	redact: Redactor;
	dryRun: boolean;
	setup: SiteSetupOptions;
	onStep?: (key: string, step: SiteStep) => void;
	dependencies: CommandDependencies;
}

export function shortId(id: string): string {
	return UUID_PATTERN.test(id) ? id.slice(0, 8) : id;
}

function siteStatus(steps: SiteStep[], dryRun: boolean): SiteStatus {
	if (steps.some((step) => step.status === "failed")) return "failed";
	if (steps.some((step) => step.status === "waiting")) return "waiting";
	return dryRun ? "skipped" : "done";
}

function linkTtlSeconds(setup: SiteSetupOptions): number {
	const seconds = setup.linkTtlSeconds ?? DEFAULT_LINK_TTL_SECONDS;
	if (
		!Number.isInteger(seconds) ||
		seconds < MIN_LINK_TTL_SECONDS ||
		seconds > MAX_LINK_TTL_SECONDS
	) {
		throw new FleetUsageError(
			"OPTION_INVALID",
			"The sign-in link can be valid for 1 minute to 24 hours.",
		);
	}
	return seconds;
}

function duration(seconds: number): string {
	if (seconds % 3600 === 0) return seconds === 3600 ? "1 hour" : `${seconds / 3600} hours`;
	const minutes = Math.round(seconds / 60);
	return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/**
 * The key a new site gets from the variable its entry names. Stops when the
 * variable doesn't hold exactly one valid key.
 */
async function suppliedEncryptionKey(variable: string, env: FleetEnv): Promise<string> {
	const value = env[variable]?.trim();
	if (!value) {
		throw new FleetUsageError(
			"ENCRYPTION_KEY_INVALID",
			`${variable} is empty. It has to hold the site's encryption key, as \`emdash secrets generate\` prints it.`,
		);
	}
	let count: number;
	try {
		count = (await parseEncryptionKeys(value))?.length ?? 0;
	} catch (error) {
		throw new FleetUsageError(
			"ENCRYPTION_KEY_INVALID",
			`${variable} doesn't hold a valid encryption key. Generate one with \`emdash secrets generate\`.`,
			{ cause: error },
		);
	}
	if (count !== 1) {
		throw new FleetUsageError(
			"ENCRYPTION_KEY_INVALID",
			`${variable} has to hold one encryption key, and it holds ${count}.`,
		);
	}
	return value;
}

function requireOwnership(spec: SiteSpec, state: SiteDatabaseState): void {
	const ownership = checkOwnership(spec, state);
	if (!ownership.owned) {
		throw new FleetUsageError(
			"SITE_NOT_OWNED",
			`"${spec.key}" can't be provisioned, because the database ${spec.names.database} ${ownership.reason}. Pick another key, or adopt the site.`,
		);
	}
	if (state.marker && state.marker !== "invalid" && state.marker.removedAt) {
		throw new FleetUsageError(
			"SITE_REMOVED",
			`"${spec.key}" was removed on ${state.marker.removedAt}, and a key never names another site. Pick another key for a new site.`,
		);
	}
}

function adminOf(state: SiteDatabaseState, email: string | undefined) {
	const wanted = email?.toLowerCase();
	const admins = state.users.filter((user) => user.isAdmin);
	return (wanted && admins.find((user) => user.email === wanted)) || admins[0];
}

/** The Admin that `--admin` names on a site whose setup is complete. */
async function chosenAdmin(db: Kysely<Database>, spec: SiteSpec, email: string) {
	const admin = await readAdmin(db, email);
	if (!admin) {
		throw new FleetUsageError(
			"OPTION_INVALID",
			`"${spec.key}" is set up, and ${email} isn't one of its Admins. Pass an Admin's address, or leave --admin out for the site's first Admin.`,
		);
	}
	return admin;
}

/** Whether setup still has work: it isn't complete, or it ended before the Admin existed. */
export function needsSetup(state: SiteDatabaseState | undefined): boolean {
	return !state?.setupComplete || state.users.length === 0;
}

/** Passes uploads through and keeps what each failed one threw, which the seed doesn't report. */
function recordUploadFailures(storage: Storage, failures: unknown[]): Storage {
	return new Proxy(storage, {
		get(target, property) {
			const value: unknown = Reflect.get(target, property, target);
			if (property !== "upload" || typeof value !== "function") {
				return typeof value === "function" ? value.bind(target) : value;
			}
			return async (...args: unknown[]) => {
				try {
					return await Reflect.apply(value, target, args);
				} catch (error) {
					failures.push(error);
					throw error;
				}
			};
		},
	});
}

export interface HealthTarget {
	/** Left out when this run didn't deploy: the site then runs whatever build it got last. */
	version?: string;
	deploymentId: string;
}

/**
 * Polls the site's health route until it reports the target. Returns the last
 * answer when the time is up. Throws at once when the request can't be sent.
 */
export async function waitForHealth(
	run: SiteRun,
	target: HealthTarget,
	headers: Record<string, string>,
): Promise<string | undefined> {
	const fetch = run.dependencies.fetch ?? globalThis.fetch;
	const sleep =
		run.dependencies.sleep ??
		((milliseconds: number) => new Promise<void>((done) => setTimeout(done, milliseconds)));
	const url = new URL(HEALTH_PATH, run.site.url);
	const deadline = Date.now() + (run.setup.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS);
	let last = "no answer";
	while (true) {
		// oxlint-disable-next-line no-await-in-loop -- polls until the site reports the deployment
		const answer = await send(url, { headers }, HEALTH_REQUEST_TIMEOUT_MS, fetch);
		if ("failure" in answer) {
			if (answer.unsent) throw new FleetUsageError("REQUEST_NOT_SENT", answer.failure);
			last = answer.failure;
		} else {
			const health = answer.status === 200 ? healthSchema.safeParse(answer.body) : undefined;
			if (!health?.success) {
				last = `HTTP ${answer.status}, not EmDash's health route`;
			} else if (
				(target.version === undefined || health.data.data.version === target.version) &&
				health.data.data.deploymentId === target.deploymentId
			) {
				return undefined;
			} else {
				last = `emdash ${health.data.data.version}, deployment ${health.data.data.deploymentId ?? "unknown"}`;
			}
		}
		if (Date.now() >= deadline) return last;
		// oxlint-disable-next-line no-await-in-loop -- waits between polls
		await sleep(HEALTH_POLL_MS);
	}
}

/** One site's provisioning run: its steps so far, and what the checks before the first change found. */
export interface Provisioning {
	readonly run: SiteRun;
	/** Names the step that a failure belongs to from here on. */
	begin(step: string): void;
	record(name: string, status: SiteStatus, detail?: string): void;
	/** The site's database, connected once for the run. */
	database(): Promise<Kysely<Database>>;
	/** What existed for the site before this run changed anything. */
	report: ResourceReport;
	/** The site's database as last read. `undefined` while the database doesn't exist. */
	state: SiteDatabaseState | undefined;
	/** The site has no encryption key yet, so its first deploy sends one. */
	needsKey: boolean;
	/** The key from the variable the entry names, when the site still needs one. */
	suppliedKey: string | undefined;
	/** `false` in a dry run that would create the database. */
	databaseExists: boolean;
	/**
	 * The session store and other storage bound by ID that this run created or
	 * would create, as "the session store <name>". A deployment from before the
	 * run isn't bound to them.
	 */
	createdStorage: string[];
	readonly linkTtlSeconds: number;
}

/** The build that a site is migrated, set up and deployed from. */
export interface SiteBuild {
	build: ProjectBuild;
	/** The deployment config that **migrate** and **deploy** run with. */
	configPath: string;
	/** The environment of `emdash migrate`. Default: the tool's own, with the provider's credentials. */
	migrationEnv?: Record<string, string>;
}

/** What **deploy** and the steps before it leave for the rest of the run. */
export interface DeployedSite {
	deploymentId: string;
	/** This run deployed the build. */
	deployedNow: boolean;
	admin: { id: string; email: string } | undefined;
	adminEmail: string | undefined;
	adminHasPasskey: boolean;
}

/**
 * Runs a site's provisioning steps and turns what they recorded into the
 * site's result. A `FleetUsageError` passes through while the run has changed
 * nothing. After that, it fails the step that was running, as any other error
 * does, except `DEPLOYMENT_SPLIT`, which leaves the step `waiting`.
 */
export async function runProvisioning(
	run: SiteRun,
	steps: (provisioning: Provisioning) => Promise<Partial<ProvisionedSite>>,
): Promise<ProvisionedSite> {
	const { spec, redact, dryRun } = run;
	const recorded: SiteStep[] = [];
	let current = "limits";
	let connection: Kysely<Database> | undefined;
	const provisioning: Provisioning = {
		run,
		begin(step) {
			current = step;
		},
		record(name, status, detail) {
			const step: SiteStep = { name, status, ...(detail ? { detail: redact(detail) } : {}) };
			recorded.push(step);
			run.onStep?.(spec.key, step);
		},
		database: async () => (connection ??= await run.provider.connectDatabase(spec)),
		report: { found: {}, missing: [] },
		state: undefined,
		needsKey: false,
		suppliedKey: undefined,
		databaseExists: false,
		createdStorage: [],
		linkTtlSeconds: linkTtlSeconds(run.setup),
	};
	const result = (extra: Partial<ProvisionedSite> = {}): ProvisionedSite => ({
		key: spec.key,
		status: siteStatus(recorded, dryRun),
		steps: recorded,
		url: run.site.url,
		...extra,
	});

	try {
		return result(await steps(provisioning));
	} catch (error) {
		if (error instanceof FleetProviderError && error.code === "DEPLOYMENT_SPLIT") {
			provisioning.record(current, "waiting", redact(error.message));
			return result();
		}
		const changed = recorded.some((step) => step.status === "done" && step.name !== "limits");
		if (error instanceof FleetUsageError && !changed) throw error;
		const message = redact(errorMessage(error));
		provisioning.record(current, "failed", message);
		const code =
			error instanceof FleetProviderError || error instanceof FleetUsageError
				? error.code
				: `${current.toUpperCase().replaceAll("-", "_")}_FAILED`;
		return result({ error: { code, message } });
	} finally {
		await connection?.destroy();
	}
}

/**
 * The storage under a name derived from the site's key that exists while the
 * site's database doesn't. `provision` creates a site's database before its
 * other storage, so storage that exists without it isn't the site's own.
 */
function storageWithoutDatabase(spec: SiteSpec, report: ResourceReport): string[] {
	if (report.found.database) return [];
	const { mediaStorage, sessionStore } = report.found;
	return [
		...(mediaStorage && !spec.resources.mediaStorage
			? [`the media storage ${mediaStorage.name}`]
			: []),
		...(sessionStore && !spec.resources.sessionStore
			? [`the session store ${sessionStore.name}`]
			: []),
		...(report.otherStorage ?? [])
			.filter((storage) => !spec.resources.otherStorage?.[storage.binding])
			.map((storage) => `the storage ${storage.name}`),
	];
}

/** What exists for the site. Stops at storage that isn't the site's. */
async function inspectSite(provider: FleetProvider, spec: SiteSpec): Promise<ResourceReport> {
	const first = await provider.inspect(spec);
	if (storageWithoutDatabase(spec, first).length === 0) return first;
	// A run of this site that created the storage meanwhile has its database by now.
	const report = await provider.inspect(spec);
	const existing = storageWithoutDatabase(spec, report);
	if (existing.length > 0) {
		throw new FleetUsageError(
			"SITE_NOT_OWNED",
			`"${spec.key}" can't be provisioned, because there's already ${existing.join(" and ")} but no database ${spec.names.database}, and a site gets its database first. Pick another key, or rename or delete what's there.`,
		);
	}
	return report;
}

/**
 * The checks that stop a run before it changes anything: whose the database,
 * the storage and the deployment under the site's names are, whether the site
 * can get an Admin, and whether a supplied encryption key is valid.
 */
export async function checkSite(provisioning: Provisioning): Promise<void> {
	const { site, spec, provider, env, redact, setup } = provisioning.run;
	const report = await inspectSite(provider, spec);
	provisioning.report = report;
	if (report.found.database) {
		provisioning.state = await readSiteDatabase(await provisioning.database());
		requireOwnership(spec, provisioning.state);
	}
	if (report.found.deployment) {
		const bound = await provider.boundDatabase(spec);
		if (!report.found.database || bound?.id !== report.found.database.id) {
			const advice = report.found.database
				? "Pick another key, or adopt the site."
				: "Pick another key, or rename or delete what's there.";
			throw new FleetUsageError(
				"SITE_NOT_OWNED",
				`"${spec.key}" can't be provisioned, because ${report.found.deployment.name} exists and ${bound ? `runs on the database ${bound.name}` : "is bound to no database"}, not on ${spec.names.database}. ${advice}`,
			);
		}
	}
	const { state } = provisioning;
	if (state && !needsSetup(state) && setup.admin) {
		await chosenAdmin(await provisioning.database(), spec, setup.admin.toLowerCase());
	}
	if (needsSetup(state) && !setup.admin && !(state && adminOf(state, undefined))) {
		throw new FleetUsageError(
			"ADMIN_REQUIRED",
			`"${spec.key}" has no Admin yet. Pass --admin <email>.`,
		);
	}
	const secretNames = report.found.deployment ? await provider.listSecretNames(spec) : [];
	provisioning.needsKey = !secretNames.includes(ENCRYPTION_KEY_SECRET);
	provisioning.suppliedKey =
		provisioning.needsKey && site.encryptionKeyEnv
			? await suppliedEncryptionKey(site.encryptionKeyEnv, env)
			: undefined;
	redact.add(provisioning.suppliedKey);
}

/** The steps **limits**, **database**, **media** and **sessions**. */
export async function createSiteStorage(provisioning: Provisioning): Promise<void> {
	const { spec, provider, redact, dryRun } = provisioning.run;
	const { record } = provisioning;

	const limits = await provider.checkLimits(spec);
	const usage = limits.limits
		.map((limit) => `${limit.name} ${limit.used}/${limit.limit}`)
		.join(", ");
	if (!limits.ok) {
		throw new FleetUsageError(
			"LIMIT_REACHED",
			`"${spec.key}" doesn't fit: ${redact(usage)}. Nothing was created.`,
		);
	}
	record("limits", "done", `ok (${usage})`);

	provisioning.begin("database");
	const databaseRef = await provider.ensureDatabase(spec);
	provisioning.databaseExists = !(dryRun && databaseRef.created);
	if (!databaseRef.created && !provisioning.state) {
		provisioning.state = await readSiteDatabase(await provisioning.database());
		requireOwnership(spec, provisioning.state);
	}
	record(
		"database",
		databaseRef.created ? (dryRun ? "skipped" : "done") : "skipped",
		`${databaseRef.created ? (dryRun ? "would create" : "created") : "found"} ${databaseRef.name}`,
	);

	const ensured = (name: string, ref: { name: string; created: boolean } | null, none: string) => {
		if (!ref) return record(name, "skipped", none);
		record(
			name,
			ref.created && !dryRun ? "done" : "skipped",
			`${ref.created ? (dryRun ? "would create" : "created") : "found"} ${ref.name}`,
		);
	};

	provisioning.begin("media");
	ensured("media", await provider.ensureMediaStorage(spec), "");

	provisioning.begin("sessions");
	const sessionStore = await provider.ensureSessionStore(spec);
	ensured("sessions", sessionStore, "the platform needs no session store");
	if (sessionStore?.created && !sessionStore.boundByName) {
		provisioning.createdStorage.push(`the session store ${sessionStore.name}`);
	}
}

/** Records the **storage** step from the other storage a provider ensured. */
export function recordOtherStorage(
	provisioning: Provisioning,
	other: readonly { name: string; created: boolean; boundByName?: boolean }[],
	none: string,
): void {
	const { dryRun } = provisioning.run;
	if (other.length === 0) {
		provisioning.record("storage", "skipped", none);
		return;
	}
	const created = other.filter((ref) => ref.created);
	provisioning.createdStorage.push(
		...created.filter((ref) => !ref.boundByName).map((ref) => `the storage ${ref.name}`),
	);
	provisioning.record(
		"storage",
		created.length > 0 && !dryRun ? "done" : "skipped",
		other
			.map((ref) => `${ref.created ? (dryRun ? "would create" : "created") : "found"} ${ref.name}`)
			.join(", "),
	);
}

/**
 * The steps **migrate**, **setup**, **deploy** and **schedule**, from a build
 * of the site's project. A site that is set up and deployed needs no build.
 */
export async function deploySite(
	provisioning: Provisioning,
	siteBuild: SiteBuild | undefined,
): Promise<DeployedSite> {
	const { fleet, site, spec, provider, env, redact, dryRun, setup } = provisioning.run;
	const { record, report, needsKey, suppliedKey } = provisioning;

	const built = (): SiteBuild => {
		if (!siteBuild) throw new Error("The site isn't deployed yet, and the run has no build of it.");
		return siteBuild;
	};

	provisioning.begin("migrate");
	const target = siteBuild ? await provider.migrationTarget(spec, siteBuild.configPath) : [];
	if (report.found.deployment && !needsKey) {
		record("migrate", "skipped", "the site is deployed, and `deploy` migrates a deployed site");
	} else if (dryRun) {
		record("migrate", "skipped", "would apply the pending core migrations");
	} else {
		const { build, migrationEnv } = built();
		const migrator = provisioning.run.dependencies.migrator ?? cliMigrator;
		const migration = {
			site: spec,
			projectDir: build.projectDir,
			target,
			env: migrationEnv ?? childEnvironment(fleet, env, provider.credentialEnv),
		};
		const pending = await migrator.status(migration);
		if (pending.pending === 0) {
			record("migrate", "skipped", "no pending migrations");
		} else {
			await provider.beforeMigrate?.(spec, {
				pending: pending.pending,
				total: build.migrations,
			});
			const { applied } = await migrator.apply(migration, pending);
			record("migrate", "done", `applied ${applied} migrations`);
		}
	}

	provisioning.begin("setup");
	let adminEmail = setup.admin?.toLowerCase();
	let adminHasPasskey = false;
	let admin: { id: string; email: string } | undefined;
	if (!provisioning.databaseExists) {
		record(
			"setup",
			"skipped",
			`would mark the site for ${fleet.name}, apply the seed, create the Admin ${adminEmail} and complete setup`,
		);
	} else {
		const db = await provisioning.database();
		const state = await readSiteDatabase(db);
		provisioning.state = state;
		requireOwnership(spec, state);
		if (!needsSetup(state)) {
			const chosen = adminEmail ? await chosenAdmin(db, spec, adminEmail) : undefined;
			admin = chosen ?? adminOf(state, undefined);
			adminHasPasskey = chosen ? chosen.hasPasskey : state.adminHasPasskey;
			record("setup", "skipped", "setup is complete");
		} else if (dryRun) {
			record(
				"setup",
				"skipped",
				`would mark the site for ${fleet.name}, apply the seed, create the Admin ${adminEmail ?? adminOf(state, undefined)?.email} and complete setup`,
			);
		} else {
			adminEmail ??= adminOf(state, undefined)?.email;
			if (!adminEmail) {
				throw new FleetUsageError(
					"ADMIN_REQUIRED",
					`"${spec.key}" has no Admin yet. Pass --admin <email>.`,
				);
			}
			const adminOnly = state.setupComplete;
			const { build } = built();
			await writeProvisionedMarker(db, spec);
			requireOwnership(spec, { ...state, marker: await readMarker(db) });
			const seed = resolveSeed(build.projectDir);
			const title = setup.title ?? seed.seed.settings?.title ?? spec.key;
			const failedUploads: unknown[] = [];
			const outcome = await runSetup(db, {
				site: {
					seed: seed.seed,
					mediaBasePath: "mediaBasePath" in seed ? seed.mediaBasePath : undefined,
					storage: recordUploadFailures(await provider.connectMediaStorage(spec), failedUploads),
					siteUrl: new URL(site.url).origin,
					title,
					tagline: setup.tagline,
					includeContent: true,
					externalAuth: setup.externalAuth === true,
					...(build.i18n === undefined ? {} : { i18n: build.i18n }),
				},
				admin: { email: adminEmail },
			});
			if (outcome.status === "invalid_seed") {
				throw new Error(`The project's seed is invalid: ${outcome.errors.join("; ")}`);
			}
			if (outcome.status === "admin_exists") {
				throw new Error(
					`The site's database holds a user other than ${adminEmail}, so setup can't create the Admin.`,
				);
			}
			if (outcome.status === "complete") admin = outcome.admin;
			else admin = adminOf(await readSiteDatabase(db), adminEmail);
			const missingMedia =
				failedUploads.length === 0
					? ""
					: `${failedUploads.length} of the seed's media files weren't uploaded, and setup doesn't apply the seed again: add them in the admin`;
			const refused = failedUploads.find(
				(failure): failure is FleetProviderError =>
					failure instanceof FleetProviderError && failure.code === "RATE_LIMITED",
			);
			if (refused) {
				throw new FleetProviderError(
					"RATE_LIMITED",
					`${refused.message} Setup is complete, but ${missingMedia}.`,
					{ retryAfterSeconds: refused.retryAfterSeconds },
				);
			}
			const seeded =
				seed.source === "default" ? "the default seed" : `the seed from ${seed.source}`;
			record(
				"setup",
				"done",
				adminOnly
					? `created the Admin ${adminEmail}, which the earlier setup didn't reach`
					: `marked for ${fleet.name}, applied ${seeded}, title "${title}", Admin ${adminEmail}, setup complete${missingMedia ? `; ${missingMedia} (${redact(errorMessage(failedUploads[0]))})` : ""}`,
			);
		}
	}

	provisioning.begin("deploy");
	let deploymentId: string;
	let deployedNow = false;
	// Another run of the same site may have sent the key since this one looked.
	const deployedMeanwhile =
		needsKey && !dryRun && (await provider.listSecretNames(spec)).includes(ENCRYPTION_KEY_SECRET)
			? (await provider.inspect(spec)).found.deployment
			: undefined;
	const deployment = needsKey ? deployedMeanwhile : report.found.deployment;
	const unbound = report.found.deployment ? provisioning.createdStorage : [];
	if (deployment && unbound.length > 0) {
		const them = unbound.length === 1 ? "it" : "them";
		const reason = `${deployment.name} was deployed before this run ${dryRun ? "would create" : "created"} ${unbound.join(" and ")}, so it isn't bound to ${them}`;
		if (!dryRun) {
			throw new Error(
				`${reason}. Run \`deploy\` for "${spec.key}" to bind ${them}: \`provision\` doesn't deploy a deployed site.`,
			);
		}
		deploymentId = deployment.id;
		record("deploy", "skipped", `found ${deployment.name}; ${reason}`);
	} else if (deployment) {
		deploymentId = deployment.id;
		record("deploy", "skipped", `found ${deployment.name}`);
	} else {
		deployedNow = !dryRun;
		const key = needsKey ? (suppliedKey ?? generateEncryptionKey()) : undefined;
		redact.add(key);
		const deployed = await provider.deploy(
			spec,
			built().configPath,
			key ? { [ENCRYPTION_KEY_SECRET]: key } : undefined,
		);
		deploymentId = deployed.deploymentId;
		record(
			"deploy",
			dryRun ? "skipped" : "done",
			`${dryRun ? "would deploy" : "deployed"} ${spec.names.deployment}${key ? ` with ${ENCRYPTION_KEY_SECRET}` : ""}${dryRun ? "" : `, deployment ${shortId(deploymentId)}`}${report.found.domain ? "" : " (no public URL yet)"}`,
		);
	}

	provisioning.begin("schedule");
	const schedule = await provider.ensureSchedule(spec);
	if (!schedule) {
		record("schedule", "skipped", "the site runs its scheduled work itself");
	} else {
		record(
			"schedule",
			schedule.created && !dryRun ? "done" : "skipped",
			`${schedule.created ? (dryRun ? "would set" : "set") : "found"} ${schedule.name}`,
		);
	}

	return { deploymentId, deployedNow, admin, adminEmail, adminHasPasskey };
}

const LOOPBACK_IPV4_PATTERN = /^127(?:\.\d{1,3}){3}$/;

/** Whether a browser treats the origin as secure: https, or http on this machine. */
function isSecureOrigin(origin: URL): boolean {
	if (origin.protocol === "https:") return true;
	const host = origin.hostname;
	return (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host === "[::1]" ||
		LOOPBACK_IPV4_PATTERN.test(host)
	);
}

/** The steps **health** and **sign-in-link**. Returns what they add to the site's result. */
export async function completeSite(
	provisioning: Provisioning,
	build: ProjectBuild | undefined,
	deployed: DeployedSite,
): Promise<Partial<ProvisionedSite>> {
	const { run, record } = provisioning;
	const { site, dryRun, setup, redact } = run;
	const { deploymentId, deployedNow, admin, adminEmail, adminHasPasskey } = deployed;
	const ttl = provisioning.linkTtlSeconds;

	provisioning.begin("health");
	if (dryRun) {
		record(
			"health",
			"skipped",
			`would wait for ${site.url} to report ${build ? `emdash ${build.version}` : "the build's version"}`,
		);
	} else {
		const version = deployedNow ? build?.version : undefined;
		const expected = `${version ? `emdash ${version}, ` : ""}deployment ${shortId(deploymentId)}`;
		const credential = siteTokenSource(site, run.env);
		if (credential.problem) throw new FleetUsageError("CREDENTIAL_UNSENDABLE", credential.problem);
		const reach = withZoneFallback(
			run.dependencies.fetch ?? globalThis.fetch,
			run.dependencies.fetchThroughZone ?? fetchThroughZone,
		);
		const last = await waitForHealth(
			{ ...run, dependencies: { ...run.dependencies, fetch: reach.fetch } },
			{ version, deploymentId },
			credential.headers,
		);
		if (last !== undefined) {
			throw new Error(`${site.url} didn't report ${expected} in time. Its last answer: ${last}.`);
		}
		record(
			"health",
			"done",
			reach.used
				? `${site.url} reports ${expected}, asked through its zone's nameservers: this machine's resolver doesn't know ${new URL(site.url).hostname} yet, so a browser here may not open the site for a while`
				: `${site.url} reports ${expected}`,
		);
	}

	provisioning.begin("sign-in-link");
	let signInLink: string | undefined;
	if (setup.externalAuth) {
		record(
			"sign-in-link",
			"skipped",
			`the Admin signs in through the identity provider as ${admin?.email ?? adminEmail}`,
		);
	} else if (adminHasPasskey) {
		record("sign-in-link", "skipped", `${admin?.email ?? "the Admin"} has a passkey`);
	} else if (!isSecureOrigin(new URL(site.url))) {
		record(
			"sign-in-link",
			"waiting",
			`not created: ${new URL(site.url).origin} uses plain http, which would send the link unencrypted, and a browser adds no passkey there; give the site an https URL and run the command again`,
		);
	} else if (dryRun) {
		record("sign-in-link", "skipped", "would create a one-time sign-in link for the Admin");
	} else if (!setup.signInLink) {
		record(
			"sign-in-link",
			"waiting",
			"not created: run the command again on a terminal, or with --print-sign-in-link",
		);
	} else {
		if (!admin) throw new Error("The site has no Admin to create a sign-in link for.");
		signInLink = await createMagicLinkUrl(
			createKyselyAdapter(await provisioning.database()),
			admin,
			new URL(site.url).origin,
			{ expiresInMs: ttl * 1000, redirect: SECURITY_SETTINGS_PATH },
		);
		redact.add(signInLink);
		record(
			"sign-in-link",
			"done",
			`open it within ${duration(ttl)} to sign in as ${admin.email} and add a passkey`,
		);
	}

	return {
		...(build && (deployedNow || dryRun) ? { version: build.version } : {}),
		...(dryRun ? {} : { deploymentId }),
		...(signInLink ? { signInLink } : {}),
	};
}

/**
 * Runs the provisioning steps of a `shared` site. Each step looks for its
 * result first and skips what exists, so the same call finishes a run that
 * stopped. Throws `FleetUsageError` for what stops a run before it changes
 * anything; a step that fails ends the site as `failed`.
 */
export function provisionSharedSite(run: SiteRun): Promise<ProvisionedSite> {
	const { fleet, site, spec, provider, dryRun } = run;
	return runProvisioning(run, async (provisioning) => {
		const { record } = provisioning;
		const build = await readProjectBuild(projectDirectory(fleet, site));
		requireEmdashVersion(build);
		await requireProviderVersion(provider, build);
		await checkSite(provisioning);
		await createSiteStorage(provisioning);

		provisioning.begin("storage");
		recordOtherStorage(
			provisioning,
			await provider.ensureOtherStorage(spec, build),
			"the build binds no other storage",
		);

		provisioning.begin("config");
		const config = await provider.writeDeployConfig(spec, build);
		const configPath = relative(process.cwd(), config.path) || config.path;
		record(
			"config",
			dryRun ? "skipped" : "done",
			`${dryRun ? "would write" : "wrote"} ${configPath}`,
		);

		const deployed = await deploySite(provisioning, { build, configPath: config.path });

		provisioning.begin("domain");
		if (provisioning.report.found.domain) {
			record("domain", "skipped", `found ${spec.names.domain}`);
		} else {
			await provider.attachDomain(spec);
			if (!dryRun) await provider.writeDeployConfig(spec, build);
			record(
				"domain",
				dryRun ? "skipped" : "done",
				`${dryRun ? "would attach" : "attached"} ${spec.names.domain}`,
			);
		}

		return completeSite(provisioning, build, deployed);
	});
}

// Checked as the setup wizard checks the Admin's address.
const adminEmailSchema = z.email();

function checkedAdminEmail(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	const email = value.trim();
	if (!adminEmailSchema.safeParse(email).success) {
		throw new FleetUsageError("OPTION_INVALID", `--admin takes an email address, not "${email}".`);
	}
	return email;
}

function findSite(fleet: LoadedFleet, key: string): FleetSite {
	const site = fleet.sites.find((candidate) => candidate.key === key);
	if (!site) {
		throw new FleetUsageError("SITE_UNKNOWN", `${fleet.configPath} has no site "${key}".`);
	}
	return site;
}

/**
 * Creates a new site from its entry, or finishes a run that stopped. Returns
 * once the site reports the build's version, or with the step that failed.
 */
export async function provision(
	fleet: LoadedFleet,
	key: string,
	options: ProvisionOptions = {},
): Promise<CommandResult<ProvisionedSite>> {
	const site = findSite(fleet, key);
	const admin = checkedAdminEmail(options.admin);
	const env = options.env ?? process.env;
	const dryRun = options.dryRun === true;
	const redact = createRedactor();
	if (site.layout === "repo") {
		return commandResult("provision", [
			await provisionRepoSite(fleet, site, { ...options, admin }),
		]);
	}
	const repoOption =
		options.template !== undefined
			? "--template"
			: (options.passEnv ?? []).length > 0
				? "--pass-env"
				: undefined;
	if (repoOption) {
		throw new FleetUsageError(
			"OPTION_INVALID",
			`${repoOption} is for a site in the repo layout, and "${site.key}" is in the shared layout.`,
		);
	}
	const { provider, credentials } = requireProvider(fleet, "provision", {
		env,
		dryRun,
		log: (line) => options.log?.(redact(line)),
	});
	for (const credential of credentials) redact.add(credential);
	const provisioned = await provisionSharedSite({
		fleet,
		site,
		spec: siteSpec(fleet, site),
		provider,
		env,
		redact,
		dryRun,
		setup: { ...options, admin },
		onStep: options.onStep,
		dependencies: options.dependencies ?? {},
	});
	return commandResult("provision", [provisioned]);
}
