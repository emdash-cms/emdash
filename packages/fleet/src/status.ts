import { z } from "zod";

import type { FleetSite, LoadedFleet, SiteLayout } from "./config.js";
import type { FleetEnv } from "./env.js";
import type { CommandDependencies } from "./provision.js";
import { createRedactor } from "./redact.js";
import type { PullRequestState } from "./repository-host.js";
import { commandResult, type CommandResult, type SiteResult, type SiteStatus } from "./result.js";
import { selectSites, type SiteSelection } from "./selection.js";
import {
	HEALTH_PATH,
	healthSchema,
	reportsDeploymentId,
	send,
	versionSchema,
} from "./site-http.js";
import { resolveSiteToken, siteTokenSource, type TokenSource } from "./site-token.js";
import { platformReader } from "./status-platform.js";
import { pullRequestReader } from "./status-pull-request.js";
import { fetchThroughZone, withZoneFallback } from "./zone-dns.js";

const CORE_UPDATE_PATH = "/_emdash/api/admin/core-update";

const DEFAULT_CONCURRENCY = 6;
const DEFAULT_TIMEOUT_MS = 10_000;

export type { TokenSource };

export interface StatusSite extends SiteResult {
	url: string;
	layout: SiteLayout;
	/** Whether the site answered the health request. An answer that breaks off counts as none. */
	reachable: boolean;
	/** The health response's HTTP status. */
	httpStatus?: number;
	/** The newest EmDash release the site knows of. */
	latestVersion?: string;
	updateAvailable?: boolean;
	/** Where the site's token came from: its `tokenEnv` variable or the `emdash login` store. */
	token: TokenSource;
	/** Why the renewed token couldn't be saved to the `emdash login` store. It worked for this run. */
	tokenUnsaved?: string;
	/** Whether the site's marker says it was removed. Only when the platform was read. */
	removed?: boolean;
	removedAt?: string;
	/**
	 * How many core migrations of the project's build the site's database lacks.
	 * Only for a `shared` site whose project is built, when the platform was read.
	 */
	pendingMigrations?: number;
	/** A `repo` site's open update pull request. Only when its repository host's token is set. */
	pullRequest?: PullRequestState;
}

export interface StatusResult extends CommandResult<StatusSite> {
	/**
	 * The provider that was asked whether each site was removed and for its
	 * pending migrations. Left out when the config names none or its credential
	 * isn't set; the sites then carry neither value.
	 */
	provider?: string;
}

export interface StatusOptions {
	/** Default: every site. */
	select?: SiteSelection;
	/** The variables that `tokenEnv` names are read from. Default: `process.env`. */
	env?: FleetEnv;
	/** How many sites are read at the same time. Default: 6. */
	concurrency?: number;
	/** Milliseconds each request may take. Default: 10000. */
	timeoutMs?: number;
	/** How the sites are reached. Tests replace these. */
	dependencies?: SiteRequests;
}

type SiteRequests = Pick<CommandDependencies, "fetch" | "fetchThroughZone">;

const coreUpdateSchema = z.object({
	data: z.object({
		latest: versionSchema.nullable(),
		updateAvailable: z.boolean(),
	}),
});

interface Step {
	name: string;
	status: SiteStatus;
	detail?: string;
}

function latestSkipped(detail: string): Step {
	return { name: "latest", status: "skipped", detail };
}

type Latest = (
	| { status: "done"; latest: string | null; updateAvailable: boolean }
	| { status: "waiting" | "failed"; detail: string }
) & { tokenUnsaved?: string };

async function readLatest(
	site: FleetSite,
	origin: string,
	env: FleetEnv,
	timeoutMs: number,
	requests: { renew: typeof globalThis.fetch | undefined; read: typeof globalThis.fetch },
): Promise<Latest> {
	const signIn = `run \`emdash login --url ${origin}\``;
	// A renewal carries a body, which a request through the zone's nameservers doesn't send.
	const token = await resolveSiteToken(site, env, { timeoutMs, fetch: requests.renew });
	if (token.source === "none") {
		const reason = token.reason ?? "the site's token is no longer in the store";
		return token.signInNeeded
			? { status: "waiting", detail: `${reason}; ${signIn}` }
			: { status: "failed", detail: reason };
	}
	const unsaved = token.unsaved ? { tokenUnsaved: token.unsaved } : {};

	const answer = await send(
		new URL(CORE_UPDATE_PATH, origin),
		{ headers: { ...token.headers, Authorization: `Bearer ${token.token}` } },
		timeoutMs,
		requests.read,
	);
	if ("failure" in answer) {
		return {
			status: "failed",
			detail: `couldn't read the newest version: ${answer.failure}`,
			...unsaved,
		};
	}
	if (answer.status === 401 || answer.status === 403) {
		const fix =
			token.source === "env" ? `set ${site.tokenEnv} to a token with the admin scope` : signIn;
		return {
			status: "waiting",
			detail: `the site refused the token (HTTP ${answer.status}); ${fix}`,
			...unsaved,
		};
	}
	const parsed = coreUpdateSchema.safeParse(answer.body);
	if (answer.status !== 200 || !parsed.success) {
		return {
			status: "failed",
			detail: `couldn't read the newest version: HTTP ${answer.status}`,
			...unsaved,
		};
	}
	const { latest, updateAvailable } = parsed.data.data;
	const redact = createRedactor([token.token, ...Object.values(token.headers)]);
	return {
		status: "done",
		latest: latest === null ? null : redact(latest),
		updateAvailable,
		...unsaved,
	};
}

/** `withhold`: why the site's token and its stored headers aren't sent. */
async function siteStatus(
	site: FleetSite,
	env: FleetEnv,
	timeoutMs: number,
	dependencies: SiteRequests,
	withhold: "removed" | "unread" | undefined,
): Promise<StatusSite> {
	const { origin, hostname } = new URL(site.url);
	const credential = siteTokenSource(site, env);
	const result: StatusSite = {
		key: site.key,
		status: "done",
		steps: [],
		url: site.url,
		layout: site.layout,
		reachable: false,
		token: credential.source,
	};
	const fail = (step: string, code: string, message: string, rest: Step[] = []): StatusSite => {
		result.status = "failed";
		result.steps.push({ name: step, status: "failed", detail: message }, ...rest);
		result.error = { code, message };
		return result;
	};
	if (credential.problem && !withhold) {
		return fail("health", "CREDENTIAL_UNSENDABLE", credential.problem, [
			latestSkipped("the site wasn't asked"),
		]);
	}
	const reach = withZoneFallback(
		dependencies.fetch ?? globalThis.fetch,
		dependencies.fetchThroughZone ?? fetchThroughZone,
	);
	const health = await send(
		new URL(HEALTH_PATH, origin),
		{ headers: withhold ? {} : credential.headers },
		timeoutMs,
		reach.fetch,
	);
	const headersWithheld =
		withhold === "unread" &&
		(credential.problem !== undefined || Object.keys(credential.headers).length > 0)
			? "; the headers stored for the site weren't sent, because it isn't known whether the site was removed"
			: "";
	if ("failure" in health) {
		return fail(
			"health",
			"SITE_UNREACHABLE",
			`no answer from ${origin}: ${health.failure}${headersWithheld}`,
			[latestSkipped("the site didn't answer")],
		);
	}
	result.reachable = true;
	result.httpStatus = health.status;
	const parsed = healthSchema.safeParse(health.body);
	if (health.status !== 200 || !parsed.success) {
		const redirected = health.status >= 300 && health.status < 400;
		const answer = redirected
			? `${origin} answered with a redirect (HTTP ${health.status}), which isn't followed; if the site's address changed, set its url to the new one`
			: `${origin} answered with HTTP ${health.status}, but not as an EmDash site`;
		return fail("health", "NOT_EMDASH", `${answer}${headersWithheld}`, [
			latestSkipped("the site didn't answer as EmDash"),
		]);
	}
	const redact = createRedactor(Object.values(credential.headers));
	result.version = redact(parsed.data.data.version);
	if (parsed.data.data.deploymentId) result.deploymentId = redact(parsed.data.data.deploymentId);
	const notes = [
		reach.used
			? `asked through its zone's nameservers: this machine's resolver doesn't know ${hostname} yet, so a browser here may not open the site for a while`
			: undefined,
		!result.deploymentId && reportsDeploymentId(health.body)
			? "the site's deployment ID isn't shown: it is longer than 128 characters or holds a control character"
			: undefined,
	].filter((note) => note !== undefined);
	result.steps.push({
		name: "health",
		status: "done",
		...(notes.length > 0 ? { detail: notes.join("; ") } : {}),
	});

	if (withhold) {
		result.steps.push(
			latestSkipped(
				withhold === "removed"
					? "the site is marked as removed, so its token isn't sent"
					: "it isn't known whether the site was removed, so its token isn't sent",
			),
		);
		return result;
	}
	if (credential.source === "none") {
		result.steps.push(
			latestSkipped(site.tokenEnv ? `no token: ${site.tokenEnv} isn't set` : "no token"),
		);
		return result;
	}
	const latest = await readLatest(site, origin, env, timeoutMs, {
		renew: dependencies.fetch,
		read: reach.fetch,
	});
	if (latest.tokenUnsaved) result.tokenUnsaved = latest.tokenUnsaved;
	if (latest.status !== "done") {
		if (latest.status === "failed") return fail("latest", "LATEST_FAILED", latest.detail);
		result.status = "waiting";
		result.steps.push({ name: "latest", status: "waiting", detail: latest.detail });
		return result;
	}
	if (latest.latest) result.latestVersion = latest.latest;
	result.updateAvailable = latest.updateAvailable;
	result.steps.push({
		name: "latest",
		status: "done",
		...(latest.latest
			? {}
			: {
					detail: "the site reports no newest version: its update check is off or hasn't run yet",
				}),
	});
	return result;
}

async function mapConcurrently<Item, Result>(
	items: Item[],
	limit: number,
	run: (item: Item) => Promise<Result>,
): Promise<Result[]> {
	const results: Result[] = [];
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			// oxlint-disable-next-line no-await-in-loop -- each worker takes one item at a time
			results[index] = await run(items[index]!);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

/**
 * Reads each selected site's running version and deployment from its health
 * route and, for a site with a token, the newest version it knows of. It
 * changes nothing, apart from renewing a stored token that has expired and
 * saving the new one. A site's token is sent only after the site answered as
 * EmDash. A site whose hostname this machine's resolver doesn't know is asked
 * through its zone's nameservers. When the config names a provider and its
 * credential is set, each site also says whether it was removed and how many
 * migrations are pending, and a removed site that doesn't answer as EmDash is
 * `skipped`, not `failed`. The site's database is read first: a removed site
 * is asked without its stored headers and its token, because its hostname may
 * be someone else's by now, and so is a site of which the database doesn't
 * say whether it was removed, because it may be a removed one. A `repo` site
 * whose repository host has its token also gets its open update pull request.
 */
export async function status(
	fleet: LoadedFleet,
	options: StatusOptions = {},
): Promise<StatusResult> {
	const sites = selectSites(fleet, options.select);
	const env = options.env ?? process.env;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
	const platform = platformReader(fleet, env);
	const pullRequests = pullRequestReader(fleet, env, sites);
	const read = await mapConcurrently(sites, concurrency, async (site) => {
		const removed = await platform?.removed(site);
		const withhold = removed ? "removed" : platform && removed === undefined ? "unread" : undefined;
		const result = await siteStatus(site, env, timeoutMs, options.dependencies ?? {}, withhold);
		await platform?.read(site, result);
		await pullRequests.read(site, result);
		return result;
	});
	return { ...commandResult("status", read), ...(platform ? { provider: platform.provider } : {}) };
}
