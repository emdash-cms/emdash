import { relative } from "node:path";

import { projectDirectory, readProjectBuild, requireProviderVersion } from "./build.js";
import type { LoadedFleet, SiteLayout } from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { FleetProviderError, requireProvider, siteSpec } from "./provider.js";
import { needsSetup } from "./provision.js";
import { createRedactor, errorMessage } from "./redact.js";
import { openSiteDatabase } from "./remove.js";
import {
	commandResult,
	type CommandResult,
	type SiteResult,
	type SiteStatus,
	type SiteStep,
} from "./result.js";
import { checkOwnership, clearRemoved } from "./site-database.js";

export interface RestoreOptions {
	/**
	 * The ID of a database found by name that the operator has checked. The
	 * site with that database is restored although it runs on another one.
	 */
	acceptDatabase?: string;
	/** The variables that credentials are read from. Default: `process.env`. */
	env?: FleetEnv;
	onStep?: (key: string, step: SiteStep) => void;
}

export interface RestoredSite extends SiteResult {
	url: string;
	layout: SiteLayout;
	/** What is left for the operator, once every step is done. */
	next?: string[];
}

/**
 * Brings a removed site back into service: sets its schedule, attaches its
 * domain, and then takes the removal out of the site's marker. The marker
 * goes last, so a run that stopped can run again. A site without its schedule
 * gets no domain. Waits when the database found by name isn't the one the
 * site runs on, and stops when the first visitor could claim the site on the
 * database it runs on.
 *
 * The schedule of a `shared` site is the one its project's build names: the
 * site's deploy config is written from that build first, so the project has
 * to be built. A `repo` site's config is in its repository, so it gets the
 * provider's default until its pipeline deploys again.
 */
export async function restore(
	fleet: LoadedFleet,
	key: string,
	options: RestoreOptions = {},
): Promise<CommandResult<RestoredSite>> {
	const site = fleet.sites.find((candidate) => candidate.key === key);
	if (!site) {
		throw new FleetUsageError("SITE_UNKNOWN", `${fleet.configPath} has no site "${key}".`);
	}
	const redact = createRedactor();
	const { provider, credentials } = requireProvider(fleet, "reconcile --restore", {
		env: options.env ?? process.env,
		dryRun: false,
		log: () => {},
	});
	for (const credential of credentials) redact.add(credential);
	const spec = siteSpec(fleet, site);
	const refuse = (reason: string) =>
		new FleetUsageError(
			"RESTORE_REFUSED",
			`"${key}" wasn't restored: ${reason}. Nothing was changed.`,
		);

	const readFailure = (name: string) => (reason: string) =>
		`"${key}" wasn't restored: the database ${name} couldn't be read: ${redact(reason)}${reason.endsWith(".") ? "" : "."} Nothing was changed.`;

	const report = await provider.inspect(spec);
	const { database } = report.found;
	if (!database) throw refuse(`the database ${spec.names.database} doesn't exist`);
	const { db, state } = await openSiteDatabase(provider, spec, readFailure(spec.names.database));
	try {
		const { marker } = state;
		if (
			state.foreign ||
			marker === "invalid" ||
			(marker && (marker.fleet !== fleet.name || marker.key !== key))
		) {
			const ownership = checkOwnership(spec, state);
			throw refuse(
				`the database ${spec.names.database} ${ownership.owned ? "isn't this site's" : ownership.reason}`,
			);
		}

		const steps: SiteStep[] = [];
		const record = (name: string, status: SiteStatus, detail: string) => {
			const step: SiteStep = { name, status, detail: redact(detail) };
			steps.push(step);
			options.onStep?.(key, step);
		};
		const restored: RestoredSite = {
			key,
			status: "done",
			steps,
			url: site.url,
			layout: site.layout,
		};
		if (!marker?.removedAt) {
			record("marker", "skipped", "the site isn't marked as removed");
			restored.status = "skipped";
			return commandResult("reconcile", [restored]);
		}
		if (!report.found.deployment) {
			throw refuse(
				`the deployment ${spec.names.deployment} doesn't exist any more, so there is nothing to give the domain to`,
			);
		}

		const build =
			site.layout === "shared" ? await readProjectBuild(projectDirectory(fleet, site)) : undefined;
		if (build) await requireProviderVersion(provider, build);

		const bound = await provider.boundDatabase(spec);
		if (!bound) {
			throw refuse(
				`the deployment ${spec.names.deployment} is bound to no database, so the database the site would run on can't be compared with ${database.name}`,
			);
		}
		const differs = bound.id !== database.id;
		let served = state;
		if (differs) {
			const other = await openSiteDatabase(
				provider,
				{ ...spec, names: { ...spec.names, database: bound.name } },
				readFailure(bound.name),
			);
			await other.db.destroy();
			served = other.state;
		}
		if (needsSetup(served)) {
			throw refuse(
				`${served.setupComplete ? `the database the site runs on, ${bound.name}, has no user` : `setup never finished in the database the site runs on, ${bound.name}`}, so the restore would publish a site that anyone can claim`,
			);
		}
		if (!differs) {
			record("database", "done", `the site runs on ${database.name}`);
		} else if (options.acceptDatabase === database.id) {
			record(
				"database",
				"done",
				`accepted ${database.name} (${database.id}); the site runs on ${bound.name} (${bound.id})`,
			);
		} else {
			record(
				"database",
				"waiting",
				`the database found by name, ${database.name} (${database.id}), isn't the one the site runs on, ${bound.name} (${bound.id}). The domain goes to the deployment, which serves ${bound.name}, and the removal is taken out of ${database.name}. Check both, then run the command again with --accept-database ${database.id}`,
			);
			restored.status = "waiting";
			return commandResult("reconcile", [restored]);
		}

		let current = "config";
		try {
			if (build) {
				const config = await provider.writeDeployConfig(spec, build);
				record("config", "done", `wrote ${relative(process.cwd(), config.path) || config.path}`);
			}

			current = "schedule";
			const schedule = await provider.ensureSchedule(spec);
			if (!schedule) {
				record("schedule", "skipped", "the site runs its scheduled work itself");
			} else {
				record(
					"schedule",
					schedule.created ? "done" : "skipped",
					`${schedule.created ? "set" : "found"} ${schedule.name}`,
				);
			}

			current = "domain";
			if (report.found.domain) {
				record("domain", "skipped", `found ${spec.names.domain}`);
			} else {
				await provider.attachDomain(spec);
				record("domain", "done", `attached ${spec.names.domain}`);
			}

			current = "marker";
			await clearRemoved(db);
			record("marker", "done", `back in service; it was removed on ${marker.removedAt}`);
			if (site.layout === "repo" && schedule) {
				restored.next = [
					"Run the deploy pipeline of the site's repository if its config names a schedule of its own: for a repo site, this command sets only the provider's default schedule.",
				];
			}
		} catch (error) {
			const reason = redact(errorMessage(error));
			const state = `The site is still marked as removed${current === "config" || current === "schedule" ? " and has no domain" : ""}`;
			const message =
				current === "config"
					? `${reason}${reason.endsWith(".") ? "" : "."} ${state}. A restore creates none of the site's resources: if the build names one that the site doesn't have, create it on the platform under the name above, then run reconcile --site ${key} --restore again.`
					: `${reason}${reason.endsWith(".") ? "" : "."} ${state}: run reconcile --site ${key} --restore again to finish.`;
			record(current, "failed", message);
			restored.status = "failed";
			restored.error = {
				code: error instanceof FleetProviderError ? error.code : `${current.toUpperCase()}_FAILED`,
				message,
			};
		}
		return commandResult("reconcile", [restored]);
	} finally {
		await db.destroy();
	}
}
