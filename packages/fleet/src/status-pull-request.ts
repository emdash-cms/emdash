import { UPDATE_BRANCH } from "./checkout.js";
import { credentialVariables } from "./child-env.js";
import type { FleetSite, LoadedFleet } from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { siteSpec } from "./provider.js";
import { createRedactor, errorMessage } from "./redact.js";
import { RepositoryHostError, repositoryHostFor, type RepositoryHost } from "./repository-host.js";
import type { SiteStep } from "./result.js";
import { trimHttpWhitespace } from "./site-http.js";
import type { StatusSite } from "./status.js";

const STEP = "pull-request";

/** Adds a `repo` site's open update pull request to its status. */
export interface PullRequestReader {
	read(site: FleetSite, status: StatusSite): Promise<void>;
}

/**
 * Reads the newest pull request for the update branch from each site's
 * repository host and reports it while it is open. A site gets no step when
 * it has no repository, and a skipped one when its host has no pull requests
 * or no token. Throws when the host of one of `sites` has a token variable
 * that is set but empty or holds only whitespace. It changes nothing on the
 * Git host.
 */
export function pullRequestReader(
	fleet: LoadedFleet,
	env: FleetEnv,
	sites: readonly FleetSite[],
): PullRequestReader {
	for (const site of sites) {
		if (site.layout !== "repo" || !site.repository) continue;
		const host = repositoryHostFor(fleet, site);
		if (!host?.pullRequest) continue;
		const blank = host.credentialEnv.find((name) => {
			const value = env[name];
			return value !== undefined && !trimHttpWhitespace(value);
		});
		if (blank) {
			throw new FleetUsageError(
				"CREDENTIAL_MISSING",
				`${blank} is set but ${env[blank] === "" ? "empty" : "holds only whitespace"}. \`status\` reads update pull requests with it for the ${host.name} repository host: set it to the token, or unset it to leave the PULL REQUEST column out.`,
			);
		}
	}
	const bound = new Map<RepositoryHost, RepositoryHost>();
	const limited = new Set<RepositoryHost>();
	const redact = createRedactor();

	return {
		async read(site, status) {
			if (site.layout !== "repo" || !site.repository) return;
			const record = (step: Omit<SiteStep, "name">) => status.steps.push({ name: STEP, ...step });
			const skip = (detail: string) => record({ status: "skipped", detail });

			const host = repositoryHostFor(fleet, site);
			if (!host) return void skip(`no repository host handles ${site.repository}`);
			if (!host.pullRequest)
				return void skip(`the ${host.name} repository host has no pull requests`);
			const unset = host.credentialEnv.find((name) => !env[name]);
			if (unset) return void skip(`${unset} isn't set`);
			if (limited.has(host)) return void skip("not read after the rate limit");

			let run = bound.get(host);
			if (!run) {
				for (const name of host.credentialEnv) redact.add(env[name]);
				run = host.withContext({ env, withheld: credentialVariables(fleet) });
				bound.set(host, run);
			}
			try {
				const found = await run.pullRequest?.(siteSpec(fleet, site), UPDATE_BRANCH);
				if (found?.state === "open") {
					status.pullRequest = found;
					record({ status: "done" });
				} else {
					record({ status: "done", detail: "no open update pull request" });
				}
			} catch (error) {
				const detail = redact(errorMessage(error));
				const code = error instanceof RepositoryHostError ? error.code : undefined;
				if (code === "RATE_LIMITED") {
					limited.add(host);
					record({ status: "failed", detail });
					if (status.status !== "failed") {
						status.status = "failed";
						status.error = { code, message: detail };
					}
				} else if (code === "CREDENTIAL_REFUSED" || code === "CREDENTIAL_UNSENDABLE") {
					record({ status: "waiting", detail });
					if (status.status === "done") status.status = "waiting";
				} else {
					skip(`couldn't read the update pull request: ${detail}`);
				}
			}
		},
	};
}
