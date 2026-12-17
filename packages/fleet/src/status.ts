import { z } from "zod";

import type { FleetSite, LoadedFleet, SiteLayout } from "./config.js";
import type { FleetEnv } from "./env.js";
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

const CORE_UPDATE_PATH = "/_emdash/api/admin/core-update";

const DEFAULT_CONCURRENCY = 6;
const DEFAULT_TIMEOUT_MS = 10_000;

export type { TokenSource };

export interface StatusSite extends SiteResult {
	url: string;
	layout: SiteLayout;
	/** Whether the health request got an HTTP response. */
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
}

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

type Latest =
	| { status: "done"; latest: string | null; updateAvailable: boolean; tokenUnsaved?: string }
	| { status: "waiting" | "failed"; detail: string };

async function readLatest(
	site: FleetSite,
	origin: string,
	env: FleetEnv,
	timeoutMs: number,
): Promise<Latest> {
	const signIn = `run \`emdash login --url ${origin}\``;
	const token = await resolveSiteToken(site, env, { timeoutMs });
	if (token.source === "none") {
		const reason = token.reason ?? "the site's token is no longer in the store";
		return token.signInNeeded
			? { status: "waiting", detail: `${reason}; ${signIn}` }
			: { status: "failed", detail: reason };
	}

	const answer = await send(
		new URL(CORE_UPDATE_PATH, origin),
		{ headers: { ...token.headers, Authorization: `Bearer ${token.token}` } },
		timeoutMs,
	);
	if ("failure" in answer) {
		return {
			status: "failed",
			detail: answer.unsent
				? answer.failure
				: `couldn't read the newest version: ${answer.failure}`,
		};
	}
	if (answer.status === 401 || answer.status === 403) {
		const fix =
			token.source === "env" ? `set ${site.tokenEnv} to a token with the admin scope` : signIn;
		return {
			status: "waiting",
			detail: `the site refused the token (HTTP ${answer.status}); ${fix}`,
		};
	}
	const parsed = coreUpdateSchema.safeParse(answer.body);
	if (answer.status !== 200 || !parsed.success) {
		return {
			status: "failed",
			detail: answer.unread
				? `couldn't read the newest version: HTTP ${answer.status}, but its body couldn't be read: ${answer.unread}`
				: `couldn't read the newest version: HTTP ${answer.status}`,
		};
	}
	return {
		status: "done",
		...parsed.data.data,
		...(token.unsaved ? { tokenUnsaved: token.unsaved } : {}),
	};
}

async function siteStatus(site: FleetSite, env: FleetEnv, timeoutMs: number): Promise<StatusSite> {
	const origin = new URL(site.url).origin;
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
	if (credential.problem) {
		return fail("health", "CREDENTIAL_UNSENDABLE", credential.problem, [
			latestSkipped("the site wasn't asked"),
		]);
	}
	const health = await send(
		new URL(HEALTH_PATH, origin),
		{ headers: credential.headers },
		timeoutMs,
	);
	if ("failure" in health) {
		return health.unsent
			? fail("health", "REQUEST_NOT_SENT", health.failure, [latestSkipped("the site wasn't asked")])
			: fail("health", "SITE_UNREACHABLE", `no answer from ${origin}: ${health.failure}`, [
					latestSkipped("the site didn't answer"),
				]);
	}
	result.reachable = true;
	result.httpStatus = health.status;
	if (health.unread) {
		return fail(
			"health",
			"RESPONSE_INCOMPLETE",
			`${origin} answered with HTTP ${health.status}, but its body couldn't be read: ${health.unread}`,
			[latestSkipped("the site's answer couldn't be read")],
		);
	}
	const parsed = healthSchema.safeParse(health.body);
	if (health.status !== 200 || !parsed.success) {
		const redirected = health.status >= 300 && health.status < 400;
		return fail(
			"health",
			"NOT_EMDASH",
			redirected
				? `${origin} answered with a redirect (HTTP ${health.status}), which isn't followed; if the site's address changed, set its url to the new one`
				: `${origin} answered with HTTP ${health.status}, but not as an EmDash site`,
			[latestSkipped("the site didn't answer as EmDash")],
		);
	}
	result.version = parsed.data.data.version;
	if (parsed.data.data.deploymentId) result.deploymentId = parsed.data.data.deploymentId;
	result.steps.push({
		name: "health",
		status: "done",
		...(!result.deploymentId && reportsDeploymentId(health.body)
			? {
					detail:
						"the site's deployment ID isn't shown: it is longer than 128 characters or holds a control character",
				}
			: {}),
	});

	if (credential.source === "none") {
		result.steps.push(
			latestSkipped(site.tokenEnv ? `no token: ${site.tokenEnv} isn't set` : "no token"),
		);
		return result;
	}
	const latest = await readLatest(site, origin, env, timeoutMs);
	if (latest.status !== "done") {
		if (latest.status === "failed") return fail("latest", "LATEST_FAILED", latest.detail);
		result.status = "waiting";
		result.steps.push({ name: "latest", status: "waiting", detail: latest.detail });
		return result;
	}
	if (latest.latest) result.latestVersion = latest.latest;
	if (latest.tokenUnsaved) result.tokenUnsaved = latest.tokenUnsaved;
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
 * EmDash.
 */
export async function status(
	fleet: LoadedFleet,
	options: StatusOptions = {},
): Promise<CommandResult<StatusSite>> {
	const sites = selectSites(fleet, options.select);
	const env = options.env ?? process.env;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
	return commandResult(
		"status",
		await mapConcurrently(sites, concurrency, (site) => siteStatus(site, env, timeoutMs)),
	);
}
