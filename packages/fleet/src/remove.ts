import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

import type { Database } from "emdash";
import { getCredentials } from "emdash/internal/cli/credentials";
import type { Kysely } from "kysely";
import { z } from "zod";

import type { FleetSite, LoadedFleet, SiteLayout } from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { STOP_SIGNALS } from "./migrate.js";
import {
	childEnvironment,
	FleetProviderError,
	requireProvider,
	siteSpec,
	type FleetProvider,
	type ResourceRef,
	type SiteSpec,
} from "./provider.js";
import { createRedactor, errorMessage } from "./redact.js";
import {
	commandResult,
	type CommandResult,
	type SiteResult,
	type SiteStatus,
	type SiteStep,
} from "./result.js";
import {
	checkOwnership,
	markRemoved,
	readSiteDatabase,
	type SiteDatabaseState,
} from "./site-database.js";
import { HEALTH_PATH, healthSchema, LOOPBACK_HOSTS, send, type Answer } from "./site-http.js";
import { resolveSiteToken, siteTokenSource, type SiteToken } from "./site-token.js";

const EXPORTS_PATH = "/_emdash/api/admin/transfer/exports?limit=1";
const EXPORT_SCOPE = "transfer:export";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 60 * 60 * 1000;
const STDERR_TAIL_LINES = 5;

const exportFailureSchema = z.object({
	error: z.object({ code: z.string().optional(), message: z.string().min(1) }),
});

/** Why `emdash site export` failed: with `--json` it prints the error to stdout, and progress to stderr. */
function exportFailure(stdout: string, stderr: string, fallback: string): string {
	try {
		const { error } = exportFailureSchema.parse(JSON.parse(stdout));
		return error.code ? `${error.message} (${error.code})` : error.message;
	} catch {
		return stderr.trim().split("\n").slice(-STDERR_TAIL_LINES).join("\n") || fallback;
	}
}

export interface SiteExport {
	site: FleetSite;
	/** The site's origin. */
	url: string;
	/** Absolute path of the package file to write. */
	output: string;
	/**
	 * The environment of the export: the tool's own, without the provider's
	 * credentials, any site's encryption key, any other site's token or an
	 * `EMDASH_HEADERS` of the tool's own. With a token from the entry's
	 * `tokenEnv`, `EMDASH_TOKEN` holds it and `EMDASH_HEADERS` the headers that
	 * `emdash login --header` stored for the site.
	 */
	env: Record<string, string>;
}

/** Writes a site's export package. */
export interface Exporter {
	export(run: SiteExport): Promise<void>;
}

/**
 * Runs `emdash site export` as its own process. The token reaches it through
 * its environment or the `emdash login` store, never as an argument. The
 * export waits for the site for as long as the site reports it as running, so
 * the process is stopped after `timeoutMs`. It is stopped too when this
 * process gets a signal to stop, and it isn't started for a site whose URL
 * would carry the token over plain HTTP to another machine.
 */
export function cliExporter(
	cli: string = createRequire(import.meta.url).resolve("emdash/cli"),
	timeoutMs: number = EXPORT_TIMEOUT_MS,
): Exporter {
	const limit =
		timeoutMs >= 60_000
			? `${Math.round(timeoutMs / 60_000)} minutes`
			: `${timeoutMs / 1000} seconds`;
	return {
		export: (run) =>
			new Promise((done, reject) => {
				const { protocol, hostname, origin } = new URL(run.url);
				if (protocol !== "https:" && !LOOPBACK_HOSTS.has(hostname)) {
					reject(
						new Error(
							`${origin} isn't an https address, so no token or stored header is sent to it; set the site's url to its https address`,
						),
					);
					return;
				}
				const running = new AbortController();
				const stopOnSignal = (signal: NodeJS.Signals) => {
					running.abort();
					process.kill(process.pid, signal);
				};
				for (const signal of STOP_SIGNALS) process.once(signal, stopOnSignal);
				execFile(
					process.execPath,
					[cli, "site", "export", "--url", run.url, "--output", run.output, "--json"],
					{
						env: run.env,
						maxBuffer: MAX_OUTPUT_BYTES,
						timeout: timeoutMs,
						signal: running.signal,
					},
					(error, stdout, stderr) => {
						for (const signal of STOP_SIGNALS) process.removeListener(signal, stopOnSignal);
						if (!error) return done();
						if (error.killed && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
							return reject(
								new Error(`emdash site export didn't finish within ${limit} and was stopped`),
							);
						}
						reject(
							new Error(
								`emdash site export failed: ${exportFailure(stdout, stderr, error.message)}`,
							),
						);
					},
				);
			}),
	};
}

export interface RemoveOptions {
	/** The directory the site's export is written into, as `<key>.emdash`. */
	out: string;
	/**
	 * The ID of a database found by name that the operator has checked. The
	 * site with that database is removed although it runs on another one.
	 */
	acceptDatabase?: string;
	/** The variables that credentials are read from. Default: `process.env`. */
	env?: FleetEnv;
	/** What `out` is relative to. Default: `process.cwd()`. */
	cwd?: string;
	onStep?: (key: string, step: SiteStep) => void;
	dependencies?: {
		/** Sends the requests to the site itself. Default: the global `fetch`. */
		fetch?: typeof globalThis.fetch;
		/** Default: `emdash site export`, as its own process. */
		exporter?: Exporter;
		now?: () => Date;
	};
}

export interface RemovedSite extends SiteResult {
	url: string;
	layout: SiteLayout;
	/** When the site was marked as removed, once it is. */
	removedAt?: string;
	/** The export this run wrote. Left out when an earlier run had exported the site. */
	exportPath?: string;
	/** What is left for the operator, once every step is done. */
	next?: string[];
}

function refusal(
	code:
		| "EXPORT_TOKEN_MISSING"
		| "EXPORT_TOKEN_REFUSED"
		| "REMOVE_REFUSED"
		| "EXPORT_EXISTS"
		| "CREDENTIAL_UNSENDABLE"
		| "REQUEST_NOT_SENT",
	key: string,
	reason: string,
): FleetUsageError {
	return new FleetUsageError(code, `"${key}" wasn't removed: ${reason} Nothing was changed.`);
}

function unanswered(
	site: FleetSite,
	answer: Extract<Answer, { failure: string }>,
): FleetUsageError {
	return answer.unsent
		? refusal("REQUEST_NOT_SENT", site.key, `${answer.failure}.`)
		: refusal(
				"REMOVE_REFUSED",
				site.key,
				`${new URL(site.url).origin} didn't answer (${answer.failure}), so the site can't be exported.`,
			);
}

/**
 * Stops unless the URL answers as EmDash, so the site's token goes to nothing
 * else. Stops too when the answer names another deployment ID than the one
 * `deployment` runs.
 */
async function requireEmdashSite(
	site: FleetSite,
	headers: Record<string, string>,
	fetch: typeof globalThis.fetch | undefined,
	deployment: { name: string; id: string } | undefined,
): Promise<void> {
	const origin = new URL(site.url).origin;
	const answer = await send(new URL(HEALTH_PATH, origin), { headers }, REQUEST_TIMEOUT_MS, fetch);
	if ("failure" in answer) throw unanswered(site, answer);
	const health = answer.status === 200 ? healthSchema.safeParse(answer.body) : undefined;
	if (!health?.success) {
		throw refusal(
			"REMOVE_REFUSED",
			site.key,
			`${origin} didn't answer as an EmDash site (HTTP ${answer.status}), so the site's token wasn't sent and the site can't be exported.`,
		);
	}
	const reported = health.data.data.deploymentId;
	// With the name as its ID, the provider couldn't tell which deployment is running.
	const running = deployment && deployment.id !== deployment.name ? deployment.id : undefined;
	if (reported !== undefined && running !== undefined && reported !== running) {
		throw refusal(
			"REMOVE_REFUSED",
			site.key,
			`${origin} reports another deployment ID than the one ${deployment?.name} runs (${running}), so the site's token wasn't sent and the site can't be exported. Check that the entry's URL is this site's. If a gradual deployment splits the deployment's traffic, finish it first.`,
		);
	}
}

/** Stops unless the site accepts the token for the export scope. Reads, and changes nothing. */
async function requireExportToken(
	site: FleetSite,
	token: SiteToken,
	fetch: typeof globalThis.fetch | undefined,
): Promise<void> {
	const origin = new URL(site.url).origin;
	const obtain = site.tokenEnv
		? `Set ${site.tokenEnv} to a token with the ${EXPORT_SCOPE} scope, or run \`emdash login --url ${origin}\`.`
		: `Run \`emdash login --url ${origin}\`, or name a variable in the entry's \`tokenEnv\` and set it to a token with the ${EXPORT_SCOPE} scope.`;
	if (token.source === "none") {
		throw refusal(
			"EXPORT_TOKEN_MISSING",
			site.key,
			`${token.reason ? `${token.reason}, and ` : ""}the export needs a token with the ${EXPORT_SCOPE} scope. ${obtain}`,
		);
	}
	const answer = await send(
		new URL(EXPORTS_PATH, origin),
		{ headers: { ...token.headers, Authorization: `Bearer ${token.token}` } },
		REQUEST_TIMEOUT_MS,
		fetch,
	);
	if ("failure" in answer) throw unanswered(site, answer);
	if (answer.status === 401 || answer.status === 403) {
		throw refusal(
			"EXPORT_TOKEN_REFUSED",
			site.key,
			`the site refused the token for an export (HTTP ${answer.status}). ${obtain}`,
		);
	}
	if (answer.status !== 200) {
		throw refusal(
			"REMOVE_REFUSED",
			site.key,
			`${origin} answered HTTP ${answer.status} when asked for its exports, so the site can't be exported.`,
		);
	}
}

/**
 * Connects to a site's database and reads it. A read that fails for another
 * reason than the provider's own becomes a `PLATFORM_ERROR` with `message`'s
 * text, so the command stops with that message and not with a stack trace.
 */
export async function openSiteDatabase(
	provider: FleetProvider,
	spec: SiteSpec,
	message: (reason: string) => string,
): Promise<{ db: Kysely<Database>; state: SiteDatabaseState }> {
	let db: Kysely<Database> | undefined;
	try {
		db = await provider.connectDatabase(spec);
		return { db, state: await readSiteDatabase(db) };
	} catch (error) {
		await db?.destroy();
		if (error instanceof FleetProviderError) throw error;
		throw new FleetProviderError("PLATFORM_ERROR", message(errorMessage(error)));
	}
}

function exportEnvironment(
	fleet: LoadedFleet,
	provider: FleetProvider,
	env: FleetEnv,
	token: SiteToken,
): Record<string, string> {
	const child = childEnvironment(fleet, env, []);
	for (const name of [...provider.credentialEnv, "EMDASH_TOKEN", "EMDASH_URL", "EMDASH_HEADERS"]) {
		delete child[name];
	}
	if (token.source === "env") {
		child.EMDASH_TOKEN = token.token;
		// With EMDASH_TOKEN set, the export doesn't read the login store, where the site's headers are.
		const headers = Object.entries(token.headers).map(([name, value]) => `${name}: ${value}`);
		if (headers.length > 0) child.EMDASH_HEADERS = headers.join("\n");
	}
	return child;
}

function nextSteps(
	fleet: LoadedFleet,
	site: FleetSite,
	exportPath: string | undefined,
	accepted: Record<"recorded" | "bound", Pick<ResourceRef, "name" | "id">> | undefined,
): string[] {
	const kept = accepted
		? `Two databases still exist: ${accepted.recorded.name} (${accepted.recorded.id}), which holds the removal, and ${accepted.bound.name} (${accepted.bound.id}), which the deployment is bound to. The media storage and the deployment still exist too, and the site's session store and other storage where it has them.`
		: "The site's database, media storage and deployment still exist, and its session store and other storage where it has them.";
	return [
		`Delete the entry "${site.key}" from ${fleet.configPath}. Until then, commands that read the site find it unreachable.`,
		`The export${exportPath ? ` ${exportPath}` : ""} holds the site's content and its users' personal data: keep it like a backup.`,
		`${kept} Delete them on the platform once the data is no longer needed.`,
		...(site.layout === "repo"
			? [
					"Disable the deploy pipeline of the site's repository: its next run would deploy the site again, with its schedule and its domain.",
				]
			: []),
	];
}

/**
 * Takes a site out of service and keeps its data: exports it, records the
 * removal in the site's marker, detaches its domain and removes its schedule.
 * Stops before it changes anything unless the site accepts a token for the
 * export, and waits when the database found by name isn't the one the site
 * runs on. A run that stopped after it marked the site finishes when it runs
 * again, and doesn't export a second time.
 */
export async function remove(
	fleet: LoadedFleet,
	key: string,
	options: RemoveOptions,
): Promise<CommandResult<RemovedSite>> {
	const site = fleet.sites.find((candidate) => candidate.key === key);
	if (!site) {
		throw new FleetUsageError("SITE_UNKNOWN", `${fleet.configPath} has no site "${key}".`);
	}
	const env = options.env ?? process.env;
	const redact = createRedactor();
	const { provider, credentials } = requireProvider(fleet, "remove", {
		env,
		dryRun: false,
		log: () => {},
	});
	for (const credential of credentials) redact.add(credential);
	const spec = siteSpec(fleet, site);
	const exportPath = join(resolve(options.cwd ?? process.cwd(), options.out), `${key}.emdash`);

	const report = await provider.inspect(spec);
	const { database } = report.found;
	if (!database) {
		throw refusal(
			"REMOVE_REFUSED",
			key,
			`the database ${spec.names.database} doesn't exist, so there is no site to remove.`,
		);
	}
	const { db, state } = await openSiteDatabase(
		provider,
		spec,
		(reason) =>
			`"${key}" wasn't removed: the database ${spec.names.database} couldn't be read: ${redact(reason)}${reason.endsWith(".") ? "" : "."} Nothing was changed.`,
	);
	try {
		const { marker } = state;
		if (
			state.foreign ||
			marker === "invalid" ||
			(marker && (marker.fleet !== fleet.name || marker.key !== key))
		) {
			const ownership = checkOwnership(spec, state);
			throw refusal(
				"REMOVE_REFUSED",
				key,
				`the database ${spec.names.database} ${ownership.owned ? "isn't this site's" : ownership.reason}.`,
			);
		}
		const removedBefore = marker?.removedAt;
		const steps: SiteStep[] = [];
		const record = (name: string, status: SiteStatus, detail: string) => {
			const step: SiteStep = { name, status, detail: redact(detail) };
			steps.push(step);
			options.onStep?.(key, step);
		};
		const removed: RemovedSite = {
			key,
			status: "done",
			steps,
			url: site.url,
			layout: site.layout,
			...(removedBefore ? { removedAt: removedBefore } : {}),
		};

		const bound = await provider.boundDatabase(spec);
		const differs = bound !== null && bound.id !== database.id;
		if (bound && differs) {
			const found = `the database found by name, ${database.name} (${database.id}), isn't the one the site runs on, ${bound.name} (${bound.id})`;
			if (!state.setupComplete && options.acceptDatabase === database.id) {
				throw refusal(
					"REMOVE_REFUSED",
					key,
					`${found}, and it can't be accepted: setup never finished in it.`,
				);
			}
			if (options.acceptDatabase !== database.id) {
				record(
					"database",
					"waiting",
					state.setupComplete
						? `${found}. The export holds what the site serves, and the removal is recorded in ${database.name}. Check both, then run the command again with --accept-database ${database.id}`
						: `${found}. Setup never finished in ${database.name}, so --accept-database can't accept it`,
				);
				removed.status = "waiting";
				return commandResult("remove", [removed]);
			}
		}
		if (!state.setupComplete) {
			throw refusal(
				"REMOVE_REFUSED",
				key,
				`setup never finished on it, so there is nothing to export. \`reconcile --abandon ${key}\` deletes a provisioning nobody has used.`,
			);
		}
		if (!bound && !removedBefore) {
			throw refusal(
				"REMOVE_REFUSED",
				key,
				`the deployment ${spec.names.deployment} ${report.found.deployment ? "is bound to no database" : "doesn't exist"}, so the database the site runs on can't be compared with ${database.name}.`,
			);
		}
		const accepted = bound && differs ? { recorded: database, bound } : undefined;
		if (!bound) {
			record(
				"database",
				"skipped",
				`${spec.names.deployment} ${report.found.deployment ? "is bound to no database" : "doesn't exist"}`,
			);
		} else if (accepted) {
			record(
				"database",
				"done",
				`accepted ${database.name} (${database.id}); the site runs on ${bound.name} (${bound.id})`,
			);
		} else {
			record("database", "done", `the site runs on ${database.name}`);
		}
		let token: SiteToken | undefined;
		if (!removedBefore) {
			for (const value of Object.values(getCredentials(site.url)?.customHeaders ?? {})) {
				redact.add(value);
			}
			const credential = siteTokenSource(site, env);
			if (credential.problem) {
				throw refusal("CREDENTIAL_UNSENDABLE", key, `${credential.problem}.`);
			}
			try {
				await requireEmdashSite(
					site,
					credential.headers,
					options.dependencies?.fetch,
					report.found.deployment,
				);
				token = await resolveSiteToken(site, env, {
					timeoutMs: REQUEST_TIMEOUT_MS,
					fetch: options.dependencies?.fetch,
				});
				if (token.source !== "none") redact.add(token.token);
				await requireExportToken(site, token, options.dependencies?.fetch);
			} catch (error) {
				// A refusal quotes why a request failed, and that reason can quote a header the request carried.
				if (error instanceof FleetUsageError) {
					throw new FleetUsageError(error.code, redact(error.message));
				}
				throw error;
			}
			if (existsSync(exportPath)) {
				throw refusal(
					"EXPORT_EXISTS",
					key,
					`${exportPath} exists, and the site isn't marked as removed, so that file isn't this run's export. Move it away, or pass another directory to --out.`,
				);
			}
		}

		let current = "export";
		try {
			if (removedBefore || !token || token.source === "none") {
				record(
					"export",
					"skipped",
					`exported before the site was marked as removed on ${removedBefore}, and not again${report.found.domain ? "; what changed on the site since then isn't in that export" : ""}`,
				);
			} else {
				await mkdir(resolve(exportPath, ".."), { recursive: true });
				const exporter = options.dependencies?.exporter ?? cliExporter();
				await exporter.export({
					site,
					url: new URL(site.url).origin,
					output: exportPath,
					env: exportEnvironment(fleet, provider, env, token),
				});
				if (!existsSync(exportPath)) throw new Error(`the export didn't write ${exportPath}`);
				removed.exportPath = exportPath;
				record("export", "done", `wrote ${exportPath}`);
			}

			current = "marker";
			if (removedBefore) {
				record("marker", "skipped", `removed on ${removedBefore}`);
			} else {
				const now = options.dependencies?.now?.() ?? new Date();
				removed.removedAt = await markRemoved(db, spec, now.toISOString());
				record("marker", "done", `removed on ${removed.removedAt}`);
			}

			current = "domain";
			if (report.found.domain) {
				await provider.detachDomain(spec);
				record("domain", "done", `detached ${spec.names.domain}`);
			} else {
				record("domain", "skipped", `${spec.names.domain} isn't attached`);
			}

			current = "schedule";
			if (report.found.schedule) {
				await provider.removeSchedule(spec);
				record("schedule", "done", `removed ${report.found.schedule.name}`);
			} else {
				record("schedule", "skipped", "the site has no schedule on the platform");
			}
			removed.next = nextSteps(fleet, site, removed.exportPath, accepted);
		} catch (error) {
			const reason = redact(errorMessage(error));
			const unmarked = (current === "export" || current === "marker") && existsSync(exportPath);
			const message = `${reason}${reason.endsWith(".") ? "" : "."} ${
				unmarked
					? `The site is still in service. Move ${exportPath} away, then run remove ${key} again: it exports the site again.`
					: `Run remove ${key} again to finish.`
			}`;
			record(current, "failed", message);
			removed.status = "failed";
			removed.error = {
				code: error instanceof FleetProviderError ? error.code : `${current.toUpperCase()}_FAILED`,
				message,
			};
		}
		return commandResult("remove", [removed]);
	} finally {
		await db.destroy();
	}
}
