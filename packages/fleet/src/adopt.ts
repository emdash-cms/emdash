import { requireCredentialsStayOut } from "./child-env.js";
import type { LoadedFleet } from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { shortLines } from "./process.js";
import {
	FleetProviderError,
	requireProvider,
	siteSpec,
	type ResourceKind,
	type StaleBinding,
	wasDeleted,
} from "./provider.js";
import { staleStorageName } from "./provision.js";
import { createRedactor, errorMessage } from "./redact.js";
import { RepositoryHostError, requireRepositoryHosts } from "./repository-host.js";
import {
	commandResult,
	type CommandResult,
	type SiteResult,
	type SiteStatus,
	type SiteStep,
} from "./result.js";
import { readSiteDatabase, type SiteDatabaseState } from "./site-database.js";
import { HEALTH_PATH, healthSchema, send } from "./site-http.js";
import { siteTokenSource } from "./site-token.js";
import { HEADERS_WITHHELD, platformReader } from "./status-platform.js";

const HEALTH_TIMEOUT_MS = 10_000;

const RESOURCE_LABELS: Record<ResourceKind, string> = {
	deployment: "deployment",
	database: "database",
	mediaStorage: "media storage",
	sessionStore: "session store",
	otherStorage: "other storage",
	schedule: "schedule",
	domain: "domain",
};

/**
 * Says that storage found under a site's names isn't what the site runs on,
 * and names both ways to settle it. Which one is right is the operator's call:
 * the one found can be an old or empty copy, and a deploy would move the site
 * onto it.
 */
export function unboundStorage(
	key: string,
	stale: readonly StaleBinding[],
	runsOn?: string,
): string {
	const one = stale.length === 1;
	const them = one ? "the one" : "the ones";
	return `${stale.map(staleStorageName).join(" and ")}, found by name, ${one ? "isn't" : "aren't"} ${them} the site runs on${runsOn ? `, ${runsOn}` : ""}. Name ${them} it runs on under \`resources\` in the entry, or run \`deploy\` for "${key}" if the site should move to ${them} found`;
}

export interface AdoptOptions {
	/** The variables that credentials are read from. Default: `process.env`. */
	env?: FleetEnv;
	onStep?: (key: string, step: SiteStep) => void;
	/** Sends the request to the site itself. Default: the global `fetch`. */
	fetch?: typeof globalThis.fetch;
}

export interface AdoptedSite extends SiteResult {
	url: string;
}

class CheckFailed extends Error {
	readonly code: string;

	constructor(message: string, code = "ADOPT_CHECK_FAILED") {
		super(message);
		this.code = code;
	}
}

function removedSite(key: string, removedAt: string): CheckFailed {
	return new CheckFailed(
		`the site was removed on ${removedAt}. To bring it back, run reconcile --site ${key} --restore`,
		"SITE_REMOVED",
	);
}

/**
 * Checks an entry for a site that already exists: for a `shared` site the
 * resources exist, the database found by name is the one the site runs on,
 * and it carries no other fleet's marker and no removal; then the URL answers
 * as EmDash. A `repo` site's database is read too when the provider's
 * credential is set: a removed site is refused, and a site whose database
 * wasn't read is asked without the headers stored for it. When its entry
 * names a repository, the repository exists and has a commit. Changes nothing.
 */
export async function adopt(
	fleet: LoadedFleet,
	key: string,
	options: AdoptOptions = {},
): Promise<CommandResult<AdoptedSite>> {
	const site = fleet.sites.find((candidate) => candidate.key === key);
	if (!site) {
		throw new FleetUsageError("SITE_UNKNOWN", `${fleet.configPath} has no site "${key}".`);
	}
	const redact = createRedactor();
	const env = options.env ?? process.env;
	const run =
		site.layout === "shared"
			? requireProvider(fleet, "adopt", {
					env,
					dryRun: false,
					log: () => {},
					redact,
				})
			: undefined;
	for (const credential of run?.credentials ?? []) redact.add(credential);
	const platform =
		site.layout === "repo"
			? platformReader(
					fleet,
					env,
					(provider) =>
						`\`adopt\` reads with it whether the site was removed, for the ${provider} provider: set it to the credential, or unset it to have the site asked without that look.`,
				)
			: undefined;
	const hosted =
		site.layout === "repo" && site.repository
			? requireRepositoryHosts(fleet, [site], "adopt", { env }).get(key)
			: undefined;
	if (hosted) requireCredentialsStayOut(fleet, "adopt", env);
	for (const credential of hosted?.credentials ?? []) redact.add(credential);

	const steps: SiteStep[] = [];
	/** Text from a site, a host or the platform, which can be of any length. */
	const foreign = (text: string) => shortLines(redact(text));
	const record = (name: string, status: SiteStatus, detail: string) => {
		const step: SiteStep = { name, status, detail: redact(detail) };
		steps.push(step);
		options.onStep?.(key, step);
	};
	const adopted: AdoptedSite = { key, status: "done", steps, url: site.url };

	let current = "health";
	const checkHealth = async (withhold = false) => {
		current = "health";
		const credential = siteTokenSource(site, env);
		if (credential.problem && !withhold) {
			throw new CheckFailed(credential.problem, "CREDENTIAL_UNSENDABLE");
		}
		for (const value of Object.values(credential.headers)) redact.add(value);
		const answer = await send(
			new URL(HEALTH_PATH, site.url),
			{ headers: withhold ? {} : credential.headers },
			HEALTH_TIMEOUT_MS,
			options.fetch,
		);
		const stored = credential.problem !== undefined || Object.keys(credential.headers).length > 0;
		const withheld = withhold && stored ? HEADERS_WITHHELD : "";
		if ("failure" in answer) {
			throw new CheckFailed(`${site.url} didn't answer: ${foreign(answer.failure)}${withheld}`);
		}
		const health = answer.status === 200 ? healthSchema.safeParse(answer.body) : undefined;
		if (!health?.success) {
			throw new CheckFailed(
				`${site.url} answered HTTP ${answer.status}, not as an EmDash site${withheld}`,
			);
		}
		// A site can echo a header it was sent.
		adopted.version = redact(health.data.data.version);
		if (health.data.data.deploymentId) {
			adopted.deploymentId = redact(health.data.data.deploymentId);
		}
		record("health", "done", foreign(`${site.url} reports emdash ${adopted.version}`));
	};

	try {
		const spec = siteSpec(fleet, site);
		if (!run) {
			current = "marker";
			const removal = await platform?.removal(site);
			const unread = removal !== undefined && "unread" in removal;
			if (removal && "unread" in removal) {
				record(
					"marker",
					"skipped",
					`the site is asked without the headers stored for it: ${foreign(removal.unread)}`,
				);
			} else if (removal?.removedAt) {
				throw removedSite(key, foreign(removal.removedAt));
			}
			await checkHealth(unread);
			if (!hosted) {
				record(
					"repository",
					"skipped",
					"the entry names no `repository`, so `update` skips the site",
				);
				return commandResult("adopt", [adopted]);
			}
			current = "repository";
			const found = await hosted.host.findRepository(spec);
			if (!found) throw new CheckFailed(`found no repository at ${site.repository}`);
			if (found.empty) throw new CheckFailed(`${foreign(found.repository)} has no commit yet`);
			record(
				"repository",
				"done",
				foreign(
					`found ${found.repository}; update pull requests go to ${site.ref ?? found.defaultBranch}`,
				),
			);
			return commandResult("adopt", [adopted]);
		}

		// The site's database says whether the fleet removed the site, so it is
		// read before anything, the site's token included, goes to its URL.
		current = "resources";
		const report = await run.provider.inspect(spec);
		const found = Object.entries(report.found)
			.map(
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys of a ResourceReport's `found` are resource kinds
				([kind, resource]) => `${RESOURCE_LABELS[kind as ResourceKind]} ${foreign(resource.name)}`,
			)
			.join(", ");
		const database = report.found.database;
		let state: SiteDatabaseState | undefined;
		if (database) {
			current = "marker";
			const db = await run.provider.connectDatabase(spec);
			try {
				state = await readSiteDatabase(db);
			} finally {
				await db.destroy();
			}
			const { marker } = state;
			// A removal can be recorded in the database found by name while the
			// site runs on another one, or on none, so it counts first.
			if (
				marker &&
				marker !== "invalid" &&
				marker.fleet === fleet.name &&
				marker.key === key &&
				marker.removedAt
			) {
				throw removedSite(key, foreign(marker.removedAt));
			}
			current = "resources";
		}
		if (report.found.deployment && !database) {
			const lost = await run.provider.boundDatabase(spec);
			if (lost && wasDeleted(lost)) {
				throw new CheckFailed(
					`the running site is bound to the deleted database ${lost.name}, and there is no ${spec.names.database} either`,
				);
			}
		}
		if (!report.found.deployment || !database || !state) {
			const absent = report.found.deployment
				? `database ${spec.names.database}`
				: `deployment ${spec.names.deployment}`;
			throw new CheckFailed(
				`found no ${absent}. Name the site's resources under \`resources\` in its entry.`,
			);
		}
		// The database alone has its own check below, which names what the site runs on.
		const stale = report.staleBindings ?? [];
		const others = stale.filter((entry) => entry.kind !== "database");
		if (others.length > 0) {
			const runsOn =
				others.length < stale.length ? await run.provider.boundDatabase(spec) : undefined;
			throw new CheckFailed(
				runsOn && wasDeleted(runsOn)
					? `the running site is bound to the deleted database ${runsOn.name}, and ${unboundStorage(key, others)}`
					: unboundStorage(key, stale),
			);
		}
		const missing = report.missing.map((kind) => RESOURCE_LABELS[kind]).join(", ");
		const unnamed =
			report.otherStorage === undefined
				? "; the provider can't name the site's other storage, for example because the project has no build, so build it and run `adopt` again before the first deploy"
				: "";
		record(
			"resources",
			"done",
			`found ${found}${missing ? `; missing: ${missing}` : ""}${unnamed}`,
		);

		current = "database";
		const bound = await run.provider.boundDatabase(spec);
		if (!bound) throw new CheckFailed("the running site is bound to no database");
		if (bound.id !== database.id) {
			throw new CheckFailed(
				wasDeleted(bound)
					? `the running site is bound to the deleted database ${bound.name}, not to ${database.name}, which was found by name. Run \`deploy\` for "${key}" if the site should move to the one found`
					: unboundStorage(key, [{ kind: "database", name: database.name }], bound.name),
			);
		}
		record("database", "done", `the site runs on ${database.name}`);

		current = "marker";
		const { marker } = state;
		if (state.foreign) {
			throw new CheckFailed("the database holds tables that aren't an EmDash site's");
		}
		if (marker === "invalid") {
			throw new CheckFailed("the database holds a fleet marker this version can't read");
		}
		if (marker && (marker.fleet !== fleet.name || marker.key !== key)) {
			throw new CheckFailed(
				`the database belongs to the site "${foreign(marker.key)}" of the fleet "${foreign(marker.fleet)}"`,
			);
		}
		if (!state.setupComplete) {
			throw new CheckFailed(
				`the site's setup isn't complete: finish it in the setup wizard, or with provision ${key} --admin <email>`,
			);
		}
		record(
			"marker",
			"done",
			`${marker ? `marked for ${fleet.name} (${marker.origin})` : "no marker: an adopted site"}${state.users.length === 0 ? "; the database has no user yet" : ""}`,
		);

		await checkHealth();
	} catch (error) {
		// A failed check can list more storage than one short line holds.
		const message =
			error instanceof CheckFailed ? redact(error.message) : foreign(errorMessage(error));
		record(current, "failed", message);
		adopted.status = "failed";
		adopted.error = {
			code:
				error instanceof CheckFailed
					? error.code
					: error instanceof FleetProviderError || error instanceof RepositoryHostError
						? error.code
						: `${current.toUpperCase()}_FAILED`,
			message,
		};
	}
	return commandResult("adopt", [adopted]);
}
