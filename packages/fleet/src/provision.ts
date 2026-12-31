import { relative } from "node:path";

import { createMagicLinkUrl } from "@emdash-cms/auth";
import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
import type { Database } from "emdash";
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
import { shortLines } from "./process.js";
import {
	childEnvironment,
	FleetProviderError,
	requireProvider,
	siteSpec,
	type FleetProvider,
	type ResourceReport,
	type SiteSpec,
	type StaleBinding,
	wasDeleted,
} from "./provider.js";
import { provisionRepoSite } from "./provision-repo.js";
import { createRedactor, errorMessage, type Redactor } from "./redact.js";
import { RepositoryHostError } from "./repository-host.js";
import {
	commandResult,
	type CommandResult,
	type SiteResult,
	type SiteStatus,
	type SiteStep,
} from "./result.js";
import {
	checkOwnership,
	claimFirstDeploy,
	readAdmin,
	readMarker,
	readSiteDatabase,
	markerNames,
	writeProvisionedMarker,
	type SiteDatabaseState,
} from "./site-database.js";
import { HEALTH_PATH, healthSchema, send, trimHttpWhitespace } from "./site-http.js";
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
const SENTENCE_END = /[.!?]$/;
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
	/**
	 * The project signs users in through an external provider, such as
	 * Cloudflare Access. Default: what the project's build says.
	 */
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
	 * `repo` layout: use a repository that exists before the site is set up and
	 * deployed and that the site's database doesn't name, where the repository
	 * host could have created it, also one that an earlier run created. Without it, such a run stops, because someone else can have
	 * made the repository.
	 */
	acceptRepository?: boolean;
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
	const value = trimHttpWhitespace(env[variable] ?? "");
	if (!value) {
		throw new FleetUsageError(
			"ENCRYPTION_KEY_INVALID",
			`${variable} ${env[variable] === undefined ? "isn't set" : "is set but empty"}. It has to hold the site's encryption key, as \`emdash secrets generate\` prints it.`,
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
	const { marker } = state;
	if (
		marker &&
		marker !== "invalid" &&
		marker.removedAt &&
		marker.fleet === spec.fleet &&
		marker.key === spec.key
	) {
		throw new FleetUsageError(
			"SITE_REMOVED",
			`"${spec.key}" was removed on ${marker.removedAt}. To bring it back, run reconcile --site ${spec.key} --restore. For a new site pick another key, because a key never names another site.`,
		);
	}
	const ownership = checkOwnership(spec, state);
	if (!ownership.owned) {
		throw new FleetUsageError(
			"SITE_NOT_OWNED",
			`"${spec.key}" can't be provisioned, because the database ${spec.names.database} ${ownership.reason}. Pick another key${ownership.adoptable ? ", or adopt the site" : ""}.`,
		);
	}
}

function firstAdmin(state: SiteDatabaseState) {
	return state.users.find((user) => user.isAdmin);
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

/**
 * What a step says about an error. Cuts a long line, which comes from the
 * output of another program, and leaves the tool's own messages whole.
 */
export function failureText(error: unknown, redact: Redactor): string {
	const text = redact(errorMessage(error));
	return error instanceof FleetUsageError || error instanceof FleetProviderError
		? text
		: shortLines(text);
}

/** Whether setup still has work: it isn't complete, or it ended before the Admin existed. */
export function needsSetup(state: SiteDatabaseState | undefined): boolean {
	return !state?.setupComplete || state.users.length === 0;
}

export interface HealthTarget {
	/** Left out when this run didn't deploy: the site then runs whatever build it got last. */
	version?: string;
	deploymentId: string;
}

const emdashErrorSchema = z.object({ error: z.object({ code: z.string() }) });

/** The last answer of a site that didn't report the deployment in time. */
interface UnhealthyAnswer {
	text: string;
	/**
	 * A proxy in front of the site can have given it, such as a sign-in page or a
	 * refusal. A server error, a missing route and an error in EmDash's own format
	 * are the site's.
	 */
	maybeProxy: boolean;
}

/**
 * Polls the site's health route until it reports the target. When the time is
 * up, returns the last answer that the site gave itself, or else the last one.
 */
export async function waitForHealth(
	run: SiteRun,
	target: HealthTarget,
	headers: Record<string, string>,
): Promise<UnhealthyAnswer | undefined> {
	const fetch = run.dependencies.fetch ?? globalThis.fetch;
	const sleep =
		run.dependencies.sleep ??
		((milliseconds: number) => new Promise<void>((done) => setTimeout(done, milliseconds)));
	const url = new URL(HEALTH_PATH, run.site.url);
	const deadline = Date.now() + (run.setup.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS);
	let last: UnhealthyAnswer = { text: "no answer", maybeProxy: false };
	let own: UnhealthyAnswer | undefined;
	while (true) {
		// oxlint-disable-next-line no-await-in-loop -- polls until the site reports the deployment
		const answer = await send(url, { headers }, HEALTH_REQUEST_TIMEOUT_MS, fetch);
		if ("failure" in answer) {
			last = { text: answer.failure, maybeProxy: false };
		} else {
			const health = answer.status === 200 ? healthSchema.safeParse(answer.body) : undefined;
			if (!health?.success) {
				last = {
					text: `HTTP ${answer.status}, not EmDash's health route`,
					maybeProxy:
						answer.status < 500 &&
						answer.status !== 404 &&
						!emdashErrorSchema.safeParse(answer.body).success,
				};
			} else if (
				(target.version === undefined || health.data.data.version === target.version) &&
				health.data.data.deploymentId === target.deploymentId
			) {
				return undefined;
			} else {
				last = {
					text: `emdash ${health.data.data.version}, deployment ${health.data.data.deploymentId ?? "unknown"}`,
					maybeProxy: false,
				};
			}
			if (!last.maybeProxy) own = last;
		}
		if (Date.now() >= deadline) return own ?? last;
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
	 * The storage besides the database that this run created or would create. A
	 * deployment from before the run may not be bound to it.
	 */
	createdStorage: Pick<StaleBinding, "kind" | "name">[];
	readonly linkTtlSeconds: number;
	/** `repo` layout: the URL of the repository this run uses, which goes into the site's marker. */
	repository?: string;
	/** This run changed something that no finished step shows yet. */
	changed?: boolean;
	/** Ends the message of a failure: what the next run needs that this one didn't. */
	retryNote?: string;
	/** Gives back the claim on the site's first deploy, while this run holds it. */
	releaseClaim?: () => Promise<void>;
}

/** Another run of the same site is about to send it an encryption key, or is sending it. */
class FirstDeployClaimed extends Error {}

/**
 * Takes the claim on the deploy that sends the encryption key, so that of two
 * runs at once only one sends one. It is held in the site's database, which
 * both reach.
 */
async function claimEncryptionKey(provisioning: Provisioning): Promise<void> {
	const { spec } = provisioning.run;
	const claim = await claimFirstDeploy(await provisioning.database());
	if ("heldUntil" in claim) {
		throw new FirstDeployClaimed(
			`another run of provision is deploying ${spec.names.deployment} with the site's encryption key. Run provision ${spec.key} again once it has ended. If it was stopped halfway, that works from ${claim.heldUntil} on.`,
		);
	}
	provisioning.releaseClaim = async () => {
		provisioning.releaseClaim = undefined;
		// Left behind, the claim ends on its own.
		await claim.release().catch(() => undefined);
	};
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
	/** This run deployed the build, or would without `--dry-run`. */
	deployedNow: boolean;
	/** The run itself would build the site, which its dry run doesn't. */
	buildSkipped?: boolean;
	admin: { id: string; email: string } | undefined;
	adminEmail: string | undefined;
	adminHasPasskey: boolean;
}

/**
 * Runs a site's provisioning steps and turns what they recorded into the
 * site's result. A `FleetUsageError` passes through while the run has changed
 * nothing. After that, it fails the step that was running, as any other error
 * does, except `DEPLOYMENT_SPLIT` and a first deploy that another run has
 * claimed, which leave the step `waiting`.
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
		if (
			error instanceof FirstDeployClaimed ||
			(error instanceof FleetProviderError && error.code === "DEPLOYMENT_SPLIT")
		) {
			provisioning.record(current, "waiting", redact(error.message));
			return result();
		}
		const changed =
			provisioning.changed ||
			recorded.some((step) => step.status === "done" && step.name !== "limits");
		if (error instanceof FleetUsageError && !changed) throw error;
		const failure = failureText(error, redact);
		const { retryNote } = provisioning;
		let message = failure;
		if (retryNote) {
			// Below a program's output, on a line of its own.
			const between = failure.includes("\n") ? "\n" : SENTENCE_END.test(failure) ? " " : ". ";
			message = `${failure}${between}${retryNote}`;
		}
		provisioning.record(current, "failed", message);
		const code =
			error instanceof FleetProviderError ||
			error instanceof FleetUsageError ||
			error instanceof RepositoryHostError
				? error.code
				: `${current.toUpperCase().replaceAll("-", "_")}_FAILED`;
		return result({ error: { code, message } });
	} finally {
		await provisioning.releaseClaim?.();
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
			const deleted = bound !== null && wasDeleted(bound);
			const advice = !report.found.database
				? "Pick another key, or rename or delete what's there."
				: bound && !deleted
					? `Pick another key, or name ${bound.name} under \`resources.database\` in the site's entry and adopt the site.`
					: "Pick another key.";
			throw new FleetUsageError(
				"SITE_NOT_OWNED",
				`"${spec.key}" can't be provisioned, because ${report.found.deployment.name} exists and is bound to ${bound ? `the ${deleted ? "deleted " : ""}database ${bound.name}` : "no database"}, not to ${spec.names.database}. ${advice}`,
			);
		}
	}
	const { state } = provisioning;
	if (state && !needsSetup(state) && setup.admin) {
		await chosenAdmin(await provisioning.database(), spec, setup.admin.toLowerCase());
	}
	if (needsSetup(state) && !setup.admin && !(state && firstAdmin(state))) {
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

	const ensured = (
		name: string,
		kind: StaleBinding["kind"],
		ref: { name: string; created: boolean } | null,
	) => {
		if (!ref) return record(name, "skipped", "the platform needs no session store");
		if (ref.created) provisioning.createdStorage.push({ kind, name: ref.name });
		record(
			name,
			ref.created && !dryRun ? "done" : "skipped",
			`${ref.created ? (dryRun ? "would create" : "created") : "found"} ${ref.name}`,
		);
	};

	provisioning.begin("media");
	ensured("media", "mediaStorage", await provider.ensureMediaStorage(spec));

	provisioning.begin("sessions");
	ensured("sessions", "sessionStore", await provider.ensureSessionStore(spec));
}

/** A stale binding's storage, as a message names it. */
export function staleStorageName({ kind, name }: Pick<StaleBinding, "kind" | "name">): string {
	if (kind === "database") return `the database ${name}`;
	if (kind === "sessionStore") return `the session store ${name}`;
	if (kind === "mediaStorage") return `the media storage ${name}`;
	return `the storage ${name}`;
}

function pronoun(names: string[]): string {
	return names.length === 1 ? "it" : "them";
}

/** Records the **storage** step from the other storage a provider ensured. */
export function recordOtherStorage(
	provisioning: Provisioning,
	other: readonly { name: string; created: boolean }[],
	none: string,
): void {
	const { dryRun } = provisioning.run;
	if (other.length === 0) {
		provisioning.record("storage", "skipped", none);
		return;
	}
	const created = other.filter((ref) => ref.created);
	provisioning.createdStorage.push(
		...created.map(({ name }) => ({ kind: "otherStorage" as const, name })),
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
	if (report.found.deployment && !needsKey && !needsSetup(provisioning.state)) {
		record(
			"migrate",
			"skipped",
			site.layout === "repo"
				? "the site is set up and deployed, so `provision` applies no migrations: its repository's pipeline deploys it"
				: "the site is deployed, and `deploy` migrates a deployed site",
		);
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
			redact,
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
		const { repository } = provisioning;
		const named = !repository || markerNames(state, repository);
		// The repository of a site that was set up and never deployed can have moved.
		if (!named && !needsSetup(state) && !dryRun) {
			await writeProvisionedMarker(db, spec, repository);
		}
		// Another run of the site can have got here first.
		if (named || !needsSetup(state)) provisioning.retryNote = undefined;
		if (!needsSetup(state)) {
			const chosen = adminEmail ? await chosenAdmin(db, spec, adminEmail) : undefined;
			admin = chosen ?? firstAdmin(state);
			adminHasPasskey = chosen ? chosen.hasPasskey : state.adminHasPasskey;
			record("setup", "skipped", "setup is complete");
		} else if (dryRun) {
			record(
				"setup",
				"skipped",
				`would mark the site for ${fleet.name}, apply the seed, create the Admin ${adminEmail ?? firstAdmin(state)?.email} and complete setup`,
			);
		} else {
			adminEmail ??= firstAdmin(state)?.email;
			if (!adminEmail) {
				throw new FleetUsageError(
					"ADMIN_REQUIRED",
					`"${spec.key}" has no Admin yet. Pass --admin <email>.`,
				);
			}
			const adminOnly = state.setupComplete;
			const { build } = built();
			await writeProvisionedMarker(db, spec, repository);
			provisioning.retryNote = undefined;
			requireOwnership(spec, { ...state, marker: await readMarker(db) });
			const seed = resolveSeed(build.projectDir);
			const title = setup.title ?? seed.seed.settings?.title ?? spec.key;
			const outcome = await runSetup(db, {
				site: {
					seed: seed.seed,
					mediaBasePath: "mediaBasePath" in seed ? seed.mediaBasePath : undefined,
					storage: await provider.connectMediaStorage(spec),
					siteUrl: new URL(site.url).origin,
					title,
					tagline: setup.tagline,
					includeContent: true,
					externalAuth: setup.externalAuth ?? build.externalAuth ?? false,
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
			else admin = await chosenAdmin(db, spec, adminEmail);
			const seeded =
				seed.source === "default" ? "the default seed" : `the seed from ${seed.source}`;
			const lost = outcome.status === "complete" ? (outcome.seed?.media.failed ?? 0) : 0;
			const withoutMedia =
				lost > 0
					? `. ${lost} of the seed's media references ${lost === 1 ? "names" : "name"} a file that couldn't be read or downloaded, so the content is there without it: add it in the admin`
					: "";
			record(
				"setup",
				"done",
				adminOnly
					? `created the Admin ${adminEmail}, which the earlier setup didn't reach`
					: `marked for ${fleet.name}, applied ${seeded}, title "${title}", Admin ${adminEmail}, setup complete${withoutMedia}`,
			);
		}
	}

	provisioning.begin("deploy");
	let deploymentId: string;
	let deployedNow = false;
	if (needsKey && !dryRun) await claimEncryptionKey(provisioning);
	// Another run of the same site may have sent the key since this one looked.
	const deployedMeanwhile =
		needsKey && !dryRun && (await provider.listSecretNames(spec)).includes(ENCRYPTION_KEY_SECRET)
			? (await provider.inspect(spec)).found.deployment
			: undefined;
	const deployment = needsKey ? deployedMeanwhile : report.found.deployment;
	const createdStorage = report.found.deployment ? provisioning.createdStorage : [];
	const current = createdStorage.length > 0 && !dryRun ? await provider.inspect(spec) : report;
	const stale = (current.staleBindings ?? []).map(staleStorageName);
	// Only storage that the report found, for traffic that isn't split, was compared with the deployment.
	const created = createdStorage
		.filter(
			({ kind, name }) =>
				current.split ||
				!(kind === "otherStorage"
					? current.otherStorage?.some((storage) => storage.name === name)
					: current.found[kind]),
		)
		.map(staleStorageName);
	const unbound = [...created, ...stale];
	if (deployment && unbound.length > 0) {
		const them = pronoun(unbound);
		const causes = [
			stale.length > 0 &&
				`binds other storage than ${stale.join(" and ")}, so it isn't bound to ${pronoun(stale)}`,
			created.length > 0 &&
				`was deployed before this run ${dryRun ? "would create" : "created"} ${created.join(" and ")}, so it may not be bound to ${pronoun(created)}`,
		];
		const reason = `${deployment.name} ${causes.filter(Boolean).join(", and it ")}`;
		if (!dryRun) {
			throw new Error(
				site.layout === "repo"
					? `${reason}. \`provision\` doesn't deploy a deployed site, and \`deploy\` leaves a \`repo\` site to its repository's pipeline. If the site should run on ${them}, bind ${them} in the repository's config and run its deploy pipeline.`
					: `${reason}. Run \`deploy\` for "${spec.key}" to bind ${them}: \`provision\` doesn't deploy a deployed site.`,
			);
		}
		deploymentId = deployment.id;
		record("deploy", "skipped", `found ${deployment.name}; ${reason}`);
	} else if (deployment) {
		deploymentId = deployment.id;
		record("deploy", "skipped", `found ${deployment.name}`);
	} else {
		deployedNow = true;
		const key = needsKey ? (suppliedKey ?? generateEncryptionKey()) : undefined;
		redact.add(key);
		const deployed = await provider.deploy(
			spec,
			built().configPath,
			key ? { [ENCRYPTION_KEY_SECRET]: key } : undefined,
		);
		deploymentId = deployed.deploymentId;
		// A deployed site without its key gets deployed again, which binds the storage found by name.
		const moved =
			report.found.deployment && unbound.length > 0
				? dryRun
					? ` and bind the site to ${unbound.join(" and ")}, which the running deployment ${created.length > 0 ? "may not be" : "isn't"} bound to`
					: `; the site now runs on ${unbound.join(" and ")}, which the earlier deployment ${created.length > 0 ? "may not have been" : "wasn't"} bound to`
				: "";
		record(
			"deploy",
			dryRun ? "skipped" : "done",
			`${dryRun ? "would deploy" : "deployed"} ${spec.names.deployment}${key ? ` with ${ENCRYPTION_KEY_SECRET}` : ""}${dryRun ? "" : `, deployment ${shortId(deploymentId)}`}${report.found.domain ? "" : " (no public URL yet)"}${moved}`,
		);
	}

	await provisioning.releaseClaim?.();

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

/** The steps **health** and **sign-in-link**. Returns what they add to the site's result. */
export async function completeSite(
	provisioning: Provisioning,
	build: ProjectBuild | undefined,
	deployed: DeployedSite,
): Promise<Partial<ProvisionedSite>> {
	const { run, record } = provisioning;
	const { site, dryRun, setup, redact } = run;
	const { deploymentId, deployedNow, buildSkipped, admin, adminEmail, adminHasPasskey } = deployed;
	const ttl = provisioning.linkTtlSeconds;

	provisioning.begin("health");
	if (dryRun) {
		record(
			"health",
			"skipped",
			`would wait for ${site.url} to report ${!deployedNow ? `deployment ${shortId(deploymentId)}` : build ? `emdash ${build.version}` : "the build's version"}`,
		);
	} else {
		const version = deployedNow ? build?.version : undefined;
		const expected = `${version ? `emdash ${version}, ` : ""}deployment ${shortId(deploymentId)}`;
		const credential = siteTokenSource(site, run.env);
		if (credential.problem) throw new FleetUsageError("CREDENTIAL_UNSENDABLE", credential.problem);
		// A site can echo a header it was sent, and its last answer goes into the step's failure.
		for (const value of Object.values(credential.headers)) redact.add(value);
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
			throw new Error(
				`${site.url} didn't report ${expected} in time. Its last answer: ${last.text}.`,
			);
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
	if (setup.externalAuth ?? build?.externalAuth) {
		record(
			"sign-in-link",
			"skipped",
			`the Admin signs in through the identity provider as ${admin?.email ?? adminEmail}`,
		);
	} else if (adminHasPasskey) {
		record("sign-in-link", "skipped", `${admin?.email ?? "the Admin"} has a passkey`);
	} else if (dryRun) {
		// Without a build, only the option says how the project signs users in.
		let condition = "";
		if (!build && setup.externalAuth !== false) {
			condition = buildSkipped
				? ", unless the project's build has an external sign-in"
				: "; this run reads no build, so pass --external-auth if the site signs people in through an identity provider";
		}
		record(
			"sign-in-link",
			"skipped",
			`would create a one-time sign-in link for the Admin${condition}`,
		);
	} else if (!setup.signInLink) {
		record(
			"sign-in-link",
			"waiting",
			`not created: run the command again on a terminal, or with --print-sign-in-link${
				build || setup.externalAuth !== undefined
					? ""
					: ". This run read no build: if the site signs people in through an identity provider, pass --external-auth instead"
			}`,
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
		...(build && deployedNow ? { version: build.version } : {}),
		...(dryRun ? {} : { deploymentId }),
		...(signInLink ? { signInLink } : {}),
	};
}

/**
 * Fails for a build or a storage name that the provider refuses. A site that
 * isn't deployed yet asks before its first resource, so nothing is left behind.
 */
async function checkBuild(run: SiteRun, build: ProjectBuild): Promise<void> {
	const { provider } = requireProvider(run.fleet, "provision", {
		env: run.env,
		dryRun: true,
		log: () => {},
		redact: run.redact,
	});
	await provider.ensureOtherStorage(run.spec, build);
	await provider.writeDeployConfig(run.spec, build);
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
		if (!provisioning.report.found.deployment) {
			provisioning.begin("storage");
			await checkBuild(run, build);
			provisioning.begin("limits");
		}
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
				: options.acceptRepository
					? "--accept-repository"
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
		redact,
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
