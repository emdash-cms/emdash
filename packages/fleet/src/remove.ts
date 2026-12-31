import { execFile } from "node:child_process";
import { existsSync, lstatSync, statSync } from "node:fs";
import { mkdir, rm, rmdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import type { Database } from "emdash";
import { getCredentials } from "emdash/internal/cli/credentials";
import type { Kysely } from "kysely";
import { z } from "zod";

import type { FleetSite, LoadedFleet, SiteLayout } from "./config.js";
import { staleStorage } from "./deploy.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { shortLines } from "./process.js";
import {
	childEnvironment,
	differentDatabase,
	FleetProviderError,
	requireProvider,
	siteSpec,
	wasDeleted,
	type FleetProvider,
	type ResourceRef,
	type ResourceReport,
	type SiteSpec,
} from "./provider.js";
import { failureText, needsSetup } from "./provision.js";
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
import { HEALTH_PATH, healthSchema, send, type Answer } from "./site-http.js";
import { resolveSiteToken, siteTokenSource, type SiteToken } from "./site-token.js";
import { onStopSignal } from "./stop-signals.js";

const EXPORTS_PATH = "/_emdash/api/admin/transfer/exports?limit=1";
const EXPORT_SCOPE = "transfer:export";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 60 * 60 * 1000;
/** How old an unfinished export can be for `remove` to go on with it. */
const RESUMABLE_MS = 24 * 60 * 60 * 1000;
const STDERR_TAIL_LINES = 5;

const exportFailureSchema = z.object({
	error: z.object({ code: z.string().optional(), message: z.string().min(1) }),
});

interface Ownership {
	uid: number;
	mode: number;
}

/**
 * Why another user of the machine could read an export written to the path,
 * or `undefined`. A group that can write to the directory counts as other
 * users, because its members can't be read from here. A file that another
 * user left under a name the export writes to stays theirs, also once the
 * directory is closed to them. Anything can be in a directory of parts that was
 * ever open to others, so only a private one is taken. Windows has no owners or
 * modes to read.
 */
export function readableExport(
	exportPath: string,
	uid: number | undefined,
	directoryAt: (path: string) => Ownership = statSync,
	entryAt: (path: string) => Ownership | undefined = (path) =>
		lstatSync(path, { throwIfNoEntry: false }),
): string | undefined {
	if (uid === undefined) return undefined;
	const directory = dirname(exportPath);
	const { uid: owner, mode } = directoryAt(directory);
	const problem =
		owner !== uid
			? "belongs to another user"
			: (mode & 0o002) !== 0
				? "can be written by every user"
				: (mode & 0o020) !== 0
					? "can be written by its group"
					: undefined;
	if (problem) {
		return `${directory} ${problem}, who could read the export. Pass a directory to --out that is yours and that only you can write to, as after chmod go-w`;
	}
	for (const suffix of [".partial", ".partial.json", ".parts"]) {
		const entry = entryAt(exportPath + suffix);
		if (entry && entry.uid !== uid) {
			return `${exportPath}${suffix} belongs to another user, who could read the export. Remove it, or pass another directory to --out`;
		}
		if (entry && suffix === ".parts" && (entry.mode & 0o077) !== 0) {
			return `${exportPath}${suffix} is open to other users, who could read the export. Remove it, or pass another directory to --out`;
		}
	}
	return undefined;
}

/** Why `emdash site export` failed: with `--json` it prints the error to stdout, and progress to stderr. */
function exportFailure(
	stdout: string,
	stderr: string,
	fallback: string,
	redact: (text: string) => string,
): string {
	try {
		const { error } = exportFailureSchema.parse(JSON.parse(stdout));
		return shortLines(redact(error.code ? `${error.message} (${error.code})` : error.message));
	} catch {
		return shortLines(
			redact(stderr.trim()).split("\n").slice(-STDERR_TAIL_LINES).join("\n") || redact(fallback),
		);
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
	 * `tokenEnv`, or a renewed one that couldn't be saved to the `emdash login`
	 * store, `EMDASH_TOKEN` holds it and `EMDASH_HEADERS` the headers that
	 * `emdash login --header` stored for the site.
	 */
	env: Record<string, string>;
	/** Hides every secret the command knows, in what the export printed before it's cut. */
	redact(text: string): string;
}

/** Writes a site's export package. */
export interface Exporter {
	export(run: SiteExport): Promise<void>;
}

/**
 * Runs `emdash site export` as its own process. The token reaches it through
 * its environment or the `emdash login` store, never as an argument. The
 * export waits for the site for as long as the site reports it as running, so
 * the process is stopped after `timeoutMs`, and when this process gets a
 * signal to stop.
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
				const running = new AbortController();
				const unregister = onStopSignal(() => running.abort());
				// The process starts with this umask, so only the operator can read the files it writes.
				const umask = process.umask(0o077);
				try {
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
							unregister();
							if (!error) return done();
							if (error.killed && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
								return reject(
									new Error(`emdash site export didn't finish within ${limit} and was stopped`),
								);
							}
							reject(
								new Error(
									`emdash site export failed: ${exportFailure(stdout, stderr, error.message, run.redact)}`,
								),
							);
						},
					);
				} finally {
					process.umask(umask);
				}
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
	/** Why the renewed token couldn't be saved to the `emdash login` store. It worked for this run. */
	tokenUnsaved?: string;
	/** What is left for the operator, once every step is done. */
	next?: string[];
}

function refusal(
	code:
		| "EXPORT_TOKEN_MISSING"
		| "EXPORT_TOKEN_REFUSED"
		| "REMOVE_REFUSED"
		| "EXPORT_EXISTS"
		| "CREDENTIAL_UNSENDABLE",
	key: string,
	reason: string,
): FleetUsageError {
	return new FleetUsageError(code, `"${key}" wasn't removed: ${reason} Nothing was changed.`);
}

function unanswered(
	site: FleetSite,
	answer: Extract<Answer, { failure: string }>,
): FleetUsageError {
	return refusal(
		"REMOVE_REFUSED",
		site.key,
		`${new URL(site.url).origin} didn't answer (${answer.failure}), so the site can't be exported.`,
	);
}

/** The ID of the running deployment, or nothing when the provider gives the name as the ID because it can't tell. */
function runningDeployment(
	deployment: { name: string; id: string } | undefined,
): string | undefined {
	return deployment && deployment.id !== deployment.name ? deployment.id : undefined;
}

/** Whether a site reports a deployment ID other than the one the provider knows to be running. */
function reportsAnother(
	reported: string | undefined,
	deployment: { name: string; id: string } | undefined,
): boolean {
	const running = runningDeployment(deployment);
	return reported !== undefined && running !== undefined && reported !== running;
}

/**
 * Stops unless the URL answers as EmDash, so the site's token goes to nothing
 * else. Stops too when the answer names another deployment ID than the one
 * `deployment` runs. When the hostname isn't attached to the deployment,
 * someone else can have it: the request then carries no stored header, and the
 * answer has to name the deployment ID.
 */
async function requireEmdashSite(
	site: FleetSite,
	headers: Record<string, string>,
	fetch: typeof globalThis.fetch | undefined,
	deployment: { name: string; id: string } | undefined,
	attached: boolean,
): Promise<void> {
	const { origin, hostname } = new URL(site.url);
	const answer = await send(
		new URL(HEALTH_PATH, origin),
		{ headers: attached ? headers : {} },
		REQUEST_TIMEOUT_MS,
		fetch,
	);
	if ("failure" in answer) throw unanswered(site, answer);
	const attach = `Attach ${hostname} to ${deployment?.name} as a custom domain, or give the site another custom domain and make that its url. Then run the command again.`;
	const health = answer.status === 200 ? healthSchema.safeParse(answer.body) : undefined;
	if (!health?.success) {
		const withheld =
			attached || Object.keys(headers).length === 0
				? ""
				: ` It was asked without the headers stored for the site, because ${hostname} isn't a custom domain of ${deployment?.name}. ${attach}`;
		throw refusal(
			"REMOVE_REFUSED",
			site.key,
			`${origin} didn't answer as an EmDash site (HTTP ${answer.status}), so the site's token wasn't sent and the site can't be exported.${withheld}`,
		);
	}
	const reported = health.data.data.deploymentId;
	if (!attached && (reported === undefined || !runningDeployment(deployment))) {
		throw refusal(
			"REMOVE_REFUSED",
			site.key,
			`${hostname} isn't a custom domain of ${deployment?.name}, and ${reported === undefined ? `${origin} reports no deployment ID` : "the provider can't tell which deployment is running"}, so another site could be answering there. The site's token and the headers stored for it weren't sent, and the site can't be exported. ${attach}`,
		);
	}
	if (reportsAnother(reported, deployment)) {
		throw refusal(
			"REMOVE_REFUSED",
			site.key,
			`${origin} reports another deployment ID than the one ${deployment?.name} runs (${deployment?.id}), so the site's token wasn't sent and the site can't be exported. Check that the entry's URL is this site's. If a gradual deployment splits the deployment's traffic, finish it first.`,
		);
	}
}

/** Why a request failed when no server is behind the hostname any more. */
const NO_SERVER = new Set(["ENOTFOUND", "ECONNREFUSED"]);

/**
 * Whether the site's URL still answers as this deployment's EmDash. `unclear`
 * holds an answer that doesn't say what is behind it, such as a sign-in page,
 * a server error or a timeout. Sends no token and no stored header.
 */
async function siteAtAddress(
	site: FleetSite,
	fetch: typeof globalThis.fetch | undefined,
	deployment: { name: string; id: string },
): Promise<"serving" | "gone" | { unclear: string }> {
	const url = new URL(HEALTH_PATH, new URL(site.url).origin);
	const answer = await send(url, {}, REQUEST_TIMEOUT_MS, fetch);
	if ("failure" in answer) {
		return NO_SERVER.has(answer.failure) ? "gone" : { unclear: answer.failure };
	}
	const { status } = answer;
	if (status === 404 || status === 410) return "gone";
	const health = status === 200 ? healthSchema.safeParse(answer.body) : undefined;
	if (!health?.success) return { unclear: `HTTP ${status}` };
	// The site can have been deployed again since the provider was asked.
	return reportsAnother(health.data.data.deploymentId, deployment)
		? { unclear: "EmDash with another deployment ID" }
		: "serving";
}

/**
 * Stops unless the site accepts the token for the export scope. Reads, and
 * changes nothing. A stored login isn't used while the entry's variable is set.
 */
async function requireExportToken(
	site: FleetSite,
	token: SiteToken,
	fromVariable: boolean,
	fetch: typeof globalThis.fetch | undefined,
): Promise<void> {
	const origin = new URL(site.url).origin;
	const obtain = site.tokenEnv
		? `Set ${site.tokenEnv} to a token with the ${EXPORT_SCOPE} scope, or ${fromVariable ? "unset it and " : ""}run \`emdash login --url ${origin}\`.`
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
	// Windows ignores case in a variable's name.
	const withheld = new Set(
		[...provider.credentialEnv, "EMDASH_TOKEN", "EMDASH_URL", "EMDASH_HEADERS"].map((name) =>
			name.toUpperCase(),
		),
	);
	for (const name of Object.keys(child)) {
		if (withheld.has(name.toUpperCase())) delete child[name];
	}
	// The login store still holds the expired token when the renewed one couldn't be saved.
	if (token.source === "env" || (token.source === "store" && token.unsaved)) {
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
	accepted: { recorded: Pick<ResourceRef, "name" | "id">; bound: ResourceRef } | undefined,
	report: ResourceReport,
	provisioned: boolean,
	waiting: boolean,
): string[] {
	const { hostname } = new URL(site.url);
	const deployed = report.found.deployment !== undefined;
	const stale = staleStorage(report);
	const kept =
		accepted && !wasDeleted(accepted.bound)
			? `Two databases still exist: ${accepted.recorded.name} (${accepted.recorded.id}), which holds the removal, and ${accepted.bound.name} (${accepted.bound.id}), which the deployment is bound to. The media storage and the deployment still exist too, and the site's session store and other storage where it has them.`
			: `The site's ${deployed ? "database, media storage and deployment" : "database and media storage"} still exist, and its session store and other storage where it has them.`;
	const variables = fleet.provider?.credentialEnv ?? [];
	const unseen =
		variables.length > 0
			? ` A run without ${variables.join(" or ")} can't tell that the site was removed. Once someone else has ${hostname}, it sends them the headers that emdash login stored for the site, and status can send them its token too.`
			: "";
	return [
		// The next run of `remove` still needs the entry and the storage, and lists the storage again.
		...(waiting
			? []
			: [
					`Delete the entry "${site.key}" from ${fleet.configPath} now, and from every other copy of the config.${unseen}${deployed ? " Put the entry back before you restore the site." : ""}`,
				]),
		`The export${exportPath ? ` ${exportPath}` : ""} holds the site's content and its users' personal data: keep it like a backup.`,
		waiting ? kept : `${kept} Delete them on the platform once the data is no longer needed.`,
		...(!deployed || (provisioned && site.layout !== "repo")
			? []
			: [
					`Turn off every other public address of the deployment on the platform. The tool detaches only the custom domain ${hostname}, and ${site.layout === "repo" ? "the deployment config in the site's repository can set others" : "a site from before the fleet can have others"}.`,
				]),
		...(stale.length > 0 && !waiting
			? [
					`Look at the deployment's bindings before you delete storage: the deployment isn't bound to ${stale.join(" and ")}, which ${stale.length === 1 ? "was" : "were"} found by name.`,
				]
			: []),
		...(!deployed || report.otherStorage !== undefined || waiting
			? []
			: [
					"Look at the deployment's bindings before you delete storage: it wasn't checked whether the deployment is bound to the site's other storage, because the provider couldn't name that storage.",
				]),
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
		redact,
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

		let bound: Awaited<ReturnType<typeof provider.boundDatabase>>;
		try {
			bound = await provider.boundDatabase(spec);
		} catch (error) {
			if (!(error instanceof FleetProviderError && error.code === "DEPLOYMENT_SPLIT")) throw error;
			record("database", "waiting", errorMessage(error));
			removed.status = "waiting";
			return commandResult("remove", [removed]);
		}
		const differs = bound !== null && bound.id !== database.id;
		if (bound && differs) {
			const found = differentDatabase(database, bound);
			if (!state.setupComplete && options.acceptDatabase === database.id) {
				throw refusal(
					"REMOVE_REFUSED",
					key,
					`${found}, and it can't be accepted: setup never finished in it.`,
				);
			}
			if (options.acceptDatabase !== database.id) {
				const again = `then run the command again with --accept-database ${database.id}`;
				let advice = `The export holds what the site serves, and the removal is recorded in ${database.name}. Check both, ${again}`;
				if (!state.setupComplete) {
					advice = `Setup never finished in ${database.name}, so --accept-database can't accept it`;
				} else if (wasDeleted(bound)) {
					advice = removedBefore
						? `The removal is recorded in ${database.name}. Check it, ${again}`
						: `The site can't be exported without its database. ${
								needsSetup(state)
									? `${database.name} has no user, so the site can't be deployed onto it either`
									: `If it should run on ${database.name}, check that one and deploy the site onto it first`
							}`;
				}
				record("database", "waiting", `${found}. ${advice}`);
				removed.status = "waiting";
				return commandResult("remove", [removed]);
			}
		}
		if (!state.setupComplete) {
			throw refusal(
				"REMOVE_REFUSED",
				key,
				site.layout === "shared"
					? `setup never finished on it, so there is nothing to export. \`reconcile --abandon ${key}\` deletes a provisioning nobody has used.`
					: `setup never finished on it, so there is nothing to export. Finish its setup and run the command again, or delete its resources on the platform: reconcile --abandon works on shared sites only.`,
			);
		}
		if (!bound && !removedBefore) {
			throw refusal(
				"REMOVE_REFUSED",
				key,
				`the deployment ${spec.names.deployment} ${report.found.deployment ? "is bound to no database" : "doesn't exist"}, so the database the site runs on can't be compared with ${database.name}.`,
			);
		}
		// Provision puts the site behind its domain, so without the domain another server can answer at the URL.
		if (!removedBefore && marker?.origin === "provisioned" && report.missing.includes("domain")) {
			throw refusal(
				"REMOVE_REFUSED",
				key,
				`the custom domain ${spec.names.domain} isn't attached to ${spec.names.deployment}, so the site's token wasn't sent there and the site can't be exported. Finish the site with provision ${key}, then run the command again.`,
			);
		}
		const accepted = bound && differs ? { recorded: database, bound } : undefined;
		const flag = accepted ? ` with --accept-database ${database.id}` : "";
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
				`accepted ${database.name} (${database.id}); the ${wasDeleted(bound) ? `deployment is bound to the deleted database ${bound.id}` : `site runs on ${bound.name} (${bound.id})`}`,
			);
		} else {
			record("database", "done", `the site runs on ${database.name}`);
		}
		let token: SiteToken | undefined;
		let unsaved: string | undefined;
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
					report.found.domain !== undefined,
				);
				token = await resolveSiteToken(site, env, {
					timeoutMs: REQUEST_TIMEOUT_MS,
					fetch: options.dependencies?.fetch,
				});
				if (token.source !== "none") redact.add(token.token);
				unsaved = "unsaved" in token ? token.unsaved : undefined;
				await requireExportToken(
					site,
					token,
					credential.source === "env",
					options.dependencies?.fetch,
				);
				if (existsSync(exportPath)) {
					throw refusal(
						"EXPORT_EXISTS",
						key,
						`${exportPath} exists, and the site isn't marked as removed, so that file isn't this run's export. Move it away, or pass another directory to --out.`,
					);
				}
			} catch (error) {
				// A refusal quotes why a request failed, and that reason can quote a header the request carried.
				if (error instanceof FleetUsageError) {
					const note = unsaved
						? ` The site's renewed token couldn't be saved either: ${unsaved}. The next run renews it again.`
						: "";
					throw new FleetUsageError(error.code, redact(`${error.message}${note}`));
				}
				throw error;
			}
			if (unsaved) removed.tokenUnsaved = redact(unsaved);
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
				const directory = dirname(exportPath);
				await mkdir(directory, { recursive: true, mode: 0o700 });
				const problem = readableExport(exportPath, process.getuid?.());
				if (problem) throw new Error(problem);
				const parts = `${exportPath}.parts`;
				const isNew = (await mkdir(parts, { recursive: true, mode: 0o700 })) !== undefined;
				if (isNew && process.getuid && ((await stat(parts)).mode & 0o077) !== 0) {
					await rmdir(parts);
					throw new Error(
						`the file system of ${directory} keeps no permissions, so other users could read the export. Pass a directory on another one to --out`,
					);
				}
				// The export writes this file from its start, and one that is there keeps its mode.
				await rm(`${exportPath}.partial`, { force: true });
				// With this file the export goes on with the one it names, which lacks what changed on the site since it started.
				const unfinished = `${exportPath}.partial.json`;
				const started = lstatSync(unfinished, { throwIfNoEntry: false })?.mtimeMs;
				if (started !== undefined && Date.now() - started > RESUMABLE_MS) await rm(unfinished);
				const exporter = options.dependencies?.exporter ?? cliExporter();
				await exporter.export({
					site,
					url: new URL(site.url).origin,
					output: exportPath,
					env: exportEnvironment(fleet, provider, env, token),
					redact,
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
			} else if (marker?.origin === "provisioned" || !report.found.deployment) {
				// Whatever answers at the URL of a deployment that is gone is another site.
				record("domain", "skipped", `${spec.names.domain} isn't attached`);
			} else {
				const address = await siteAtAddress(
					site,
					options.dependencies?.fetch,
					report.found.deployment,
				);
				const { origin } = new URL(site.url);
				const none = `${spec.names.domain} isn't a custom domain of ${spec.names.deployment}, so there was none to detach`;
				if (address === "serving") {
					record(
						"domain",
						"waiting",
						`${none}, and ${origin} still answers as EmDash. Take that address off the deployment on the platform, then run remove ${key} again${flag}.`,
					);
					removed.status = "waiting";
				} else if (address === "gone") {
					record("domain", "skipped", `${spec.names.domain} isn't attached`);
				} else {
					record(
						"domain",
						"skipped",
						`${none}. ${origin} gave no clear answer (${address.unclear}), so check on the platform that the deployment has no public address left`,
					);
				}
			}

			current = "schedule";
			if (report.found.schedule) {
				await provider.removeSchedule(spec);
				record("schedule", "done", `removed ${report.found.schedule.name}`);
			} else {
				record("schedule", "skipped", "the site has no schedule on the platform");
			}
			removed.next = nextSteps(
				fleet,
				site,
				removed.exportPath,
				accepted,
				report,
				marker?.origin === "provisioned",
				removed.status === "waiting",
			);
		} catch (error) {
			const reason = failureText(error, redact);
			const unmarked = (current === "export" || current === "marker") && existsSync(exportPath);
			const message = `${reason}${reason.endsWith(".") ? "" : "."} ${
				unmarked
					? `The site is still in service. Move ${exportPath} away, then run remove ${key} again${flag}: it exports the site again.`
					: `Run remove ${key} again${flag} to finish.`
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
