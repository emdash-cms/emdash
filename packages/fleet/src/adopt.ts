import type { LoadedFleet } from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { shortLines } from "./process.js";
import { FleetProviderError, requireProvider, siteSpec, type ResourceKind } from "./provider.js";
import { createRedactor, errorMessage } from "./redact.js";
import { RepositoryHostError, requireRepositoryHosts } from "./repository-host.js";
import {
	commandResult,
	type CommandResult,
	type SiteResult,
	type SiteStatus,
	type SiteStep,
} from "./result.js";
import { readSiteDatabase } from "./site-database.js";
import { HEALTH_PATH, healthSchema, send } from "./site-http.js";
import { siteTokenSource } from "./site-token.js";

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

/**
 * Checks an entry for a site that already exists: the URL answers as EmDash,
 * and for a `shared` site the resources exist, the database found by name is
 * the one the site runs on, and it carries no other fleet's marker. For a
 * `repo` site whose entry names a repository, the repository exists and has a
 * commit. Changes nothing.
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
				})
			: undefined;
	for (const credential of run?.credentials ?? []) redact.add(credential);
	const hosted =
		site.layout === "repo" && site.repository
			? requireRepositoryHosts(fleet, [site], "adopt", { env }).get(key)
			: undefined;
	for (const credential of hosted?.credentials ?? []) redact.add(credential);

	const steps: SiteStep[] = [];
	const record = (name: string, status: SiteStatus, detail: string) => {
		const step: SiteStep = { name, status, detail: shortLines(redact(detail)) };
		steps.push(step);
		options.onStep?.(key, step);
	};
	const adopted: AdoptedSite = { key, status: "done", steps, url: site.url };

	let current = "health";
	try {
		const credential = siteTokenSource(site, env);
		if (credential.problem) throw new CheckFailed(credential.problem, "CREDENTIAL_UNSENDABLE");
		const answer = await send(
			new URL(HEALTH_PATH, site.url),
			{ headers: credential.headers },
			HEALTH_TIMEOUT_MS,
			options.fetch,
		);
		if ("failure" in answer) {
			if (answer.unsent) throw new CheckFailed(answer.failure, "REQUEST_NOT_SENT");
			throw new CheckFailed(`${site.url} didn't answer: ${answer.failure}`);
		}
		const health = answer.status === 200 ? healthSchema.safeParse(answer.body) : undefined;
		if (!health?.success) {
			throw new CheckFailed(`${site.url} answered HTTP ${answer.status}, not as an EmDash site`);
		}
		adopted.version = health.data.data.version;
		if (health.data.data.deploymentId) adopted.deploymentId = health.data.data.deploymentId;
		record("health", "done", `${site.url} reports emdash ${adopted.version}`);

		const spec = siteSpec(fleet, site);
		if (!run) {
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
			if (found.empty) throw new CheckFailed(`${found.repository} has no commit yet`);
			record(
				"repository",
				"done",
				`found ${found.repository}; update pull requests go to ${site.ref ?? found.defaultBranch}`,
			);
			return commandResult("adopt", [adopted]);
		}

		current = "resources";
		const report = await run.provider.inspect(spec);
		const found = Object.entries(report.found)
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys of a ResourceReport's `found` are resource kinds
			.map(([kind, resource]) => `${RESOURCE_LABELS[kind as ResourceKind]} ${resource.name}`)
			.join(", ");
		const database = report.found.database;
		if (!report.found.deployment || !database) {
			const absent = report.found.deployment
				? `database ${spec.names.database}`
				: `deployment ${spec.names.deployment}`;
			throw new CheckFailed(
				`found no ${absent}. Name the site's resources under \`resources\` in its entry.`,
			);
		}
		const missing = report.missing.map((kind) => RESOURCE_LABELS[kind]).join(", ");
		record("resources", "done", `found ${found}${missing ? `; missing: ${missing}` : ""}`);

		current = "database";
		const bound = await run.provider.boundDatabase(spec);
		if (!bound) throw new CheckFailed("the running site is bound to no database");
		if (bound.id !== database.id) {
			throw new CheckFailed(
				`the database found by name, ${database.name} (${database.id}), isn't the one the site runs on (${bound.id})`,
			);
		}
		record("database", "done", `the site runs on ${database.name}`);

		current = "marker";
		const db = await run.provider.connectDatabase(spec);
		let marker;
		try {
			({ marker } = await readSiteDatabase(db));
		} finally {
			await db.destroy();
		}
		if (marker === "invalid") {
			throw new CheckFailed("the database holds a fleet marker this version can't read");
		}
		if (marker && (marker.fleet !== fleet.name || marker.key !== key)) {
			throw new CheckFailed(
				`the database belongs to the site "${marker.key}" of the fleet "${marker.fleet}"`,
			);
		}
		if (marker?.removedAt) {
			throw new CheckFailed(`the site was removed on ${marker.removedAt}`);
		}
		record(
			"marker",
			"done",
			marker ? `marked for ${fleet.name} (${marker.origin})` : "no marker: an adopted site",
		);
	} catch (error) {
		const message = shortLines(redact(errorMessage(error)));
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
