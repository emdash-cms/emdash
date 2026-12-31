import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import {
	projectDirectory,
	readProjectBuild,
	requireProviderVersion,
	type ProjectBuild,
} from "./build.js";
import type { FleetSite, LoadedFleet, SiteLayout } from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { cliMigrator } from "./migrate.js";
import {
	childEnvironment,
	differentDatabase,
	FleetProviderError,
	requireProvider,
	siteSpec,
	wasDeleted,
	type FleetProvider,
	type ResourceReport,
} from "./provider.js";
import {
	needsSetup,
	shortId,
	staleStorageName,
	waitForHealth,
	type RunOptions,
} from "./provision.js";
import { resourcesWithoutDatabase } from "./reconcile.js";
import { createRedactor, errorMessage, type Redactor } from "./redact.js";
import {
	commandResult,
	type CommandResult,
	type SiteResult,
	type SiteStatus,
	type SiteStep,
} from "./result.js";
import { selectSites, type SiteSelection } from "./selection.js";
import { checkOwnership, readSiteDatabase } from "./site-database.js";
import { siteTokenSource } from "./site-token.js";
import { orderSites, runWaves } from "./waves.js";
import { fetchThroughZone, withZoneFallback } from "./zone-dns.js";

const DEFAULT_TIMEOUT_MS = 2 * 60 * 1000;

export interface DeployOptions extends RunOptions {
	/** Which sites to deploy to. A selection is required. */
	select: SiteSelection;
	/** How many sites are deployed at the same time. Default: 1. */
	waveSize?: number;
	/** Site keys that go first, in this order. The other selected sites follow in the config's order. */
	order?: string[];
	/**
	 * The ID of a database found by name that the operator has checked. The
	 * site with that database is deployed although it runs on another one.
	 */
	acceptDatabase?: string;
	/** How long a site may take to report the build and its new deployment. Default: 120000 milliseconds. */
	timeoutMs?: number;
	/** Read what a deploy would do for every selected site, and change nothing. */
	dryRun?: boolean;
}

export interface DeployedSite extends SiteResult {
	url: string;
	layout: SiteLayout;
	/** The wave the site ran in, counted from 1. Left out for a site that no wave reached. */
	wave?: number;
}

export interface DeployResult extends CommandResult<DeployedSite> {
	/** How many waves started. */
	waves: number;
	/** The wave after which no further one started, when it left sites out. */
	stoppedAfter?: number;
}

interface Deployment {
	fleet: LoadedFleet;
	provider: FleetProvider;
	/** In a dry run: the provider bound to a directory that is deleted afterwards. */
	scratch?: { provider: FleetProvider; dir: string };
	builds: Map<string, ProjectBuild>;
	env: FleetEnv;
	redact: Redactor;
	dryRun: boolean;
	options: DeployOptions;
	/** Set once the platform refused a site's requests for their rate. */
	rateLimited: boolean;
}

class SiteNotOwned extends Error {}

function plural(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

async function deploySite(run: Deployment, site: FleetSite, wave: number): Promise<DeployedSite> {
	const { fleet, provider, redact, dryRun, options } = run;
	const spec = siteSpec(fleet, site);
	const steps: SiteStep[] = [];
	const record = (name: string, status: SiteStatus, detail: string) => {
		const step: SiteStep = { name, status, detail: redact(detail) };
		steps.push(step);
		options.onStep?.(site.key, step);
	};
	const result = (status: SiteStatus, extra: Partial<DeployedSite> = {}): DeployedSite => ({
		key: site.key,
		status,
		steps,
		url: site.url,
		layout: site.layout,
		wave,
		...extra,
	});

	let current = "resources";
	if (dryRun && run.rateLimited) {
		record("resources", "skipped", "not read after the rate limit");
		return result("skipped");
	}
	try {
		const report = await provider.inspect(spec);
		const database = report.found.database;
		if (!database) {
			if (resourcesWithoutDatabase(spec, report) === 0) {
				record(
					"resources",
					"skipped",
					`the site has no database yet: create it with provision ${site.key}`,
				);
				return result("skipped");
			}
			throw new Error(
				`the database ${spec.names.database} is missing, and other resources under the site's names exist`,
			);
		}

		current = "marker";
		const db = await provider.connectDatabase(spec);
		let state;
		try {
			state = await readSiteDatabase(db);
		} finally {
			await db.destroy();
		}
		const { marker } = state;
		if (
			state.foreign ||
			marker === "invalid" ||
			(marker && (marker.fleet !== fleet.name || marker.key !== site.key))
		) {
			const ownership = checkOwnership(spec, state);
			throw new SiteNotOwned(
				`the database ${database.name} ${ownership.owned ? "isn't this site's" : ownership.reason}`,
			);
		}
		if (marker?.removedAt) {
			record("marker", "skipped", `removed on ${marker.removedAt}`);
			return result("skipped");
		}
		if (!report.found.deployment) {
			if (!checkOwnership(spec, state).owned) {
				current = "resources";
				throw new Error(
					`the deployment ${spec.names.deployment} is missing, and this tool can't create it: provision didn't create this site. Deploy it the way it was deployed before the site was adopted.`,
				);
			}
			record(
				"resources",
				"waiting",
				`the deployment ${spec.names.deployment} is missing, and other resources of the site exist. Finish the site with provision ${site.key}.`,
			);
			return result("waiting");
		}
		const awaitsDomain = marker?.origin === "provisioned" && report.missing.includes("domain");
		// Provision deploys no deployed site, so it can't go on while the deployment binds other storage.
		if (awaitsDomain && (needsSetup(state) || !report.staleBindings?.length)) {
			record(
				"resources",
				"waiting",
				`the custom domain ${spec.names.domain} isn't attached to ${spec.names.deployment}. Finish the site with provision ${site.key}.`,
			);
			return result("waiting");
		}
		record(
			"marker",
			"done",
			marker ? `marked for ${fleet.name} (${marker.origin})` : "no marker: an adopted site",
		);

		current = "database";
		const build = run.builds.get(projectDirectory(fleet, site))!;
		const bound = await provider.boundDatabase(spec);
		if (!bound) throw new Error(`${spec.names.deployment} is bound to no database`);
		if (bound.id === database.id) {
			const noUser = `the site runs on ${database.name}, which has no user account`;
			if (state.users.length === 0 && !build.externalAuth) {
				record(
					"database",
					"waiting",
					`${noUser}, and the build ${build.externalAuth === false ? "uses EmDash's own sign-in" : "doesn't say which sign-in it uses"}, so anyone who opens the site's setup could become its Admin. Have the site's owner sign in to the running site first, then run the command again`,
				);
				return result("waiting");
			}
			record(
				"database",
				"done",
				state.users.length === 0
					? `${noUser}: the first person the build's external sign-in lets through becomes its Admin`
					: `the site runs on ${database.name}`,
			);
		} else if (needsSetup(state)) {
			const differs = differentDatabase(database, bound);
			if (options.acceptDatabase === database.id) {
				throw new Error(
					`${differs}, and it can't be accepted: ${state.setupComplete ? "it has no user" : "setup never finished in it"}, so the deploy would publish a site that anyone can claim`,
				);
			}
			record(
				"database",
				"waiting",
				`${differs}. ${state.setupComplete ? `${database.name} has no user` : `Setup never finished in ${database.name}`}, so --accept-database can't accept it`,
			);
			return result("waiting");
		} else if (options.acceptDatabase === database.id) {
			record(
				"database",
				"done",
				`accepted ${database.name} (${database.id}); the ${wasDeleted(bound) ? `deployment was bound to the deleted database ${bound.id}` : `site ran on ${bound.name} (${bound.id})`}`,
			);
		} else {
			record(
				"database",
				"waiting",
				`${differentDatabase(database, bound)}. Check ${database.name}, then run the command again with --accept-database ${database.id}`,
			);
			return result("waiting");
		}

		current = "config";
		const writer = run.scratch?.provider ?? provider;
		const config = await writer.writeDeployConfig(spec, build);
		const configPath = run.scratch
			? join(dirname(fleet.configPath), relative(run.scratch.dir, config.path))
			: config.path;
		record(
			"config",
			dryRun ? "skipped" : "done",
			`${dryRun ? "would write" : "wrote"} ${relative(process.cwd(), configPath) || configPath}`,
		);

		current = "migrate";
		const migrator = options.dependencies?.migrator ?? cliMigrator;
		const migration = {
			site: spec,
			projectDir: build.projectDir,
			target: await writer.migrationTarget(spec, config.path),
			env: childEnvironment(fleet, run.env, provider.credentialEnv),
			redact,
		};
		const pending = await migrator.status(migration);
		const unknown = pending.unknownApplied ?? [];
		if (unknown.length > 0) {
			throw new Error(
				`the database has ${plural(unknown.length, "migration")} the build doesn't know (${unknown.join(", ")}), so the build is older than the database. Build the project with the version of emdash that has ${unknown.length === 1 ? "it" : "them"}, then deploy again.`,
			);
		}
		if (pending.pending === 0) {
			record("migrate", "skipped", "no pending migrations");
		} else if (dryRun) {
			record(
				"migrate",
				"skipped",
				`would apply ${plural(pending.pending, "migration")}: ${pending.names.join(", ")}`,
			);
		} else {
			await provider.beforeMigrate?.(spec, { pending: pending.pending, total: build.migrations });
			const { applied } = await migrator.apply(migration, pending);
			record("migrate", "done", `applied ${plural(applied, "migration")}`);
		}

		current = "deploy";
		const stale = staleStorage(report);
		const instead =
			stale.length > 0
				? `${stale.join(" and ")} instead of the ${stale.length === 1 ? "one" : "ones"} it ${dryRun ? "is" : "was"} bound to`
				: undefined;
		if (dryRun) {
			record(
				"deploy",
				"skipped",
				`would deploy ${spec.names.deployment} with emdash ${build.version}${instead ? ` and bind the site to ${instead}` : ""}`,
			);
			record("check", "skipped", "would compare the database with the build's migrations");
			record(
				"health",
				"skipped",
				awaitsDomain
					? `${spec.names.deployment} has no custom domain yet, so the site wouldn't be asked. Finish the site with provision ${site.key} after the deploy`
					: `would wait for ${site.url} to report emdash ${build.version} and the new deployment`,
			);
			return result("skipped", { version: build.version });
		}
		const { deploymentId } = await provider.deploy(spec, config.path);
		const reported = `emdash ${build.version}, deployment ${shortId(deploymentId)}`;
		record(
			"deploy",
			"done",
			`deployed ${spec.names.deployment}, deployment ${shortId(deploymentId)}${instead ? `; the site now runs on ${instead}` : ""}`,
		);

		current = "check";
		const check = await migrator.check(migration);
		if (check.pending.length > 0 || check.unknownApplied.length > 0) {
			const problems = [
				...(check.pending.length > 0
					? [
							`${plural(check.pending.length, "migration")} of the build ${check.pending.length === 1 ? "isn't" : "aren't"} applied`,
						]
					: []),
				...(check.unknownApplied.length > 0
					? [
							`the database has ${plural(check.unknownApplied.length, "migration")} the build doesn't know`,
						]
					: []),
			];
			throw new Error(`${spec.names.deployment} is deployed, and ${problems.join(", and ")}`);
		}
		record("check", "done", "the database has the build's migrations and no other");

		current = "health";
		if (awaitsDomain) {
			record(
				"health",
				"waiting",
				`${spec.names.deployment} has no custom domain yet, so the site wasn't asked whether the new deployment is up. Finish the site with provision ${site.key}.`,
			);
			return result("waiting", { version: build.version, deploymentId });
		}
		const credential = siteTokenSource(site, run.env);
		// Someone else can have the hostname of a site that isn't at a custom domain of its deployment.
		const attached = report.found.domain !== undefined;
		if (credential.problem && attached) {
			throw new FleetUsageError("CREDENTIAL_UNSENDABLE", credential.problem);
		}
		const headers = attached ? credential.headers : {};
		for (const value of Object.values(headers)) redact.add(value);
		const dependencies = options.dependencies ?? {};
		const reach = withZoneFallback(
			dependencies.fetch ?? globalThis.fetch,
			dependencies.fetchThroughZone ?? fetchThroughZone,
		);
		const last = await waitForHealth(
			{
				fleet,
				site,
				spec,
				provider,
				env: run.env,
				redact,
				dryRun,
				setup: { healthTimeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS },
				dependencies: { ...dependencies, fetch: reach.fetch },
			},
			{ version: build.version, deploymentId },
			headers,
		);
		const withheld =
			!attached && (credential.problem || Object.keys(credential.headers).length > 0);
		if (last?.maybeProxy && withheld) {
			record(
				"health",
				"waiting",
				`${site.url} didn't report ${reported} in time. Its last answer: ${last.text}. It was asked without the headers stored for the site, because ${spec.names.domain} isn't a custom domain of ${spec.names.deployment} and another site could be answering there. Check yourself that the site is up, or attach ${spec.names.domain} to ${spec.names.deployment} as a custom domain, so the next deploy can.`,
			);
			return result("waiting", { version: build.version, deploymentId });
		}
		if (last !== undefined) {
			throw new Error(
				`${site.url} didn't report ${reported} in time. Its last answer: ${last.text}.`,
			);
		}
		record(
			"health",
			"done",
			reach.used
				? `${site.url} reports ${reported}, asked through its zone's nameservers: this machine's resolver doesn't know ${new URL(site.url).hostname} yet, so a browser here may not open the site for a while`
				: `${site.url} reports ${reported}`,
		);
		return result("done", { version: build.version, deploymentId });
	} catch (error) {
		const message = redact(errorMessage(error));
		if (error instanceof FleetProviderError && error.code === "DEPLOYMENT_SPLIT") {
			record(current, "waiting", message);
			return result("waiting");
		}
		record(current, "failed", message);
		let code = `${current.toUpperCase()}_FAILED`;
		if (error instanceof SiteNotOwned) code = "SITE_NOT_OWNED";
		if (error instanceof FleetProviderError || error instanceof FleetUsageError) code = error.code;
		if (code === "RATE_LIMITED") run.rateLimited = true;
		return result("failed", { error: { code, message } });
	}
}

/**
 * The storage found under the site's names, other than its database, while
 * the site's deployment is bound to another one.
 */
export function staleStorage(report: ResourceReport): string[] {
	return (report.staleBindings ?? [])
		.filter((stale) => stale.kind !== "database")
		.map(staleStorageName);
}

/**
 * Deploys each project's existing build to the selected `shared` sites, in
 * waves. A site is done when its health route reports the build's version and
 * the new deployment. `repo` sites, removed sites and sites that don't exist
 * yet are skipped. Once a site fails, the sites of its wave finish and no
 * further wave starts. A site that waits doesn't stop the waves.
 */
export async function deploy(fleet: LoadedFleet, options: DeployOptions): Promise<DeployResult> {
	const selected = orderSites(
		selectSites(fleet, options.select, { required: true }),
		options.order ?? [],
	);
	const env = options.env ?? process.env;
	const dryRun = options.dryRun === true;
	const redact = createRedactor();
	const log = (line: string) => options.log?.(redact(line));
	const { provider, credentials } = requireProvider(fleet, "deploy", {
		env,
		dryRun,
		log,
		redact,
	});
	for (const credential of credentials) redact.add(credential);

	const shared = selected.filter((site) => site.layout === "shared");
	const builds = new Map<string, ProjectBuild>();
	for (const directory of new Set(shared.map((site) => projectDirectory(fleet, site)))) {
		// oxlint-disable-next-line no-await-in-loop -- a fleet has a handful of projects, and the first problem stops the run
		const build = await readProjectBuild(directory);
		// oxlint-disable-next-line no-await-in-loop -- as above
		await requireProviderVersion(provider, build);
		builds.set(directory, build);
	}

	const results = new Map<string, DeployedSite>();
	for (const site of selected) {
		if (site.layout === "shared") continue;
		const step: SiteStep = {
			name: "layout",
			status: "skipped",
			detail: "repo layout: its own pipeline deploys it",
		};
		options.onStep?.(site.key, step);
		results.set(site.key, {
			key: site.key,
			status: "skipped",
			steps: [step],
			url: site.url,
			layout: site.layout,
		});
	}

	// A dry run reads the pending migrations through a deployment config, which
	// it writes outside the fleet's directory. The provider that writes it isn't
	// in dry-run mode, or it would only log the file: `writeDeployConfig` reads
	// the platform and changes nothing on it.
	const scratchDir = dryRun ? await mkdtemp(join(tmpdir(), "emdash-fleet-dry-run-")) : undefined;
	let run;
	try {
		const deployment: Deployment = {
			fleet,
			provider,
			builds,
			env,
			redact,
			dryRun,
			options,
			rateLimited: false,
			...(scratchDir
				? {
						scratch: {
							dir: scratchDir,
							provider: fleet.provider!.withContext({
								env,
								fleetDir: scratchDir,
								processEnv: childEnvironment(fleet, env, []),
								dryRun: false,
								log,
								redact,
							}),
						},
					}
				: {}),
		};
		run = await runWaves(shared, {
			waveSize: options.waveSize,
			// Nothing changes in a dry run, so it reads every site.
			...(dryRun ? { stopOn: [] } : {}),
			run: (site, wave) => deploySite(deployment, site, wave),
			notReached(site) {
				const step: SiteStep = {
					name: "wave",
					status: "skipped",
					detail:
						"not reached: an earlier wave stopped the run, and the site stays on its old version",
				};
				options.onStep?.(site.key, step);
				return {
					key: site.key,
					status: "skipped",
					steps: [step],
					url: site.url,
					layout: site.layout,
				};
			},
		});
	} finally {
		if (scratchDir) await rm(scratchDir, { recursive: true, force: true });
	}
	for (const site of run.results) results.set(site.key, site);

	return {
		...commandResult(
			"deploy",
			selected.map((site) => results.get(site.key)!),
		),
		waves: run.waves,
		...(run.stoppedAfter === undefined ? {} : { stoppedAfter: run.stoppedAfter }),
	};
}
