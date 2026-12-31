import { getCredentials, saveCredentials } from "emdash/internal/cli/credentials";
import { z } from "zod";

import type { FleetSite } from "./config.js";
import { envVariable, type FleetEnv } from "./env.js";
import { isHeaderName, isHeaderValue, send, trimHttpWhitespace } from "./site-http.js";

const TOKEN_REFRESH_PATH = "/_emdash/api/oauth/token/refresh";

const refreshedTokenSchema = z.object({
	data: z.object({
		access_token: z.string().min(1).refine(isHeaderValue),
		expires_in: z.number().positive().optional(),
	}),
});

/** `env`: the variable the entry's `tokenEnv` names. `store`: what `emdash login` saved. */
export type TokenSource = "env" | "store" | "none";

export interface SiteTokenSource {
	source: TokenSource;
	/** The custom headers `emdash login` stored for the site. */
	headers: Record<string, string>;
	/** Why the stored headers can't be sent. Nothing is sent to the site then. */
	problem?: string;
}

export type SiteToken =
	| {
			source: "env" | "store";
			token: string;
			headers: Record<string, string>;
			/** Why a renewed token couldn't be saved to the store. It works for this run. */
			unsaved?: string;
	  }
	| {
			source: "none";
			headers: Record<string, string>;
			/** Why a stored token couldn't be used. Left out when the site has no token at all. */
			reason?: string;
			/** With a `reason`: the site refused the renewal, so only a new sign-in helps. */
			signInNeeded?: boolean;
	  };

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function signIn(site: FleetSite): string {
	return `run \`emdash login --url ${new URL(site.url).origin}\``;
}

// A problem names the header or the variable, never the value: the value is
// a credential, or what a damaged one has swallowed. A damaged name can have
// swallowed the value too.
function headersProblem(site: FleetSite, headers: Record<string, string>): string | undefined {
	if (!Object.keys(headers).every(isHeaderName)) {
		return `the name of a stored header holds a character that can't be sent; ${signIn(site)} with the header corrected`;
	}
	const damaged = Object.keys(headers).find((name) => !isHeaderValue(headers[name]!));
	return damaged === undefined
		? undefined
		: `the stored header ${damaged} holds a line break or another character that can't be sent; ${signIn(site)} with the header corrected`;
}

/** Where the site's token comes from, and the site's stored custom headers. Sends nothing. */
export function siteTokenSource(site: FleetSite, env: FleetEnv): SiteTokenSource {
	const stored = getCredentials(site.url);
	const headers = stored?.customHeaders ?? {};
	const problem = headersProblem(site, headers);
	if (problem) return { source: stored ? "store" : "none", headers: {}, problem };
	// A variable that is set, even to nothing, is the site's token: an empty one never falls back to the store.
	if (site.tokenEnv && envVariable(env, site.tokenEnv).state !== "unset") {
		return { source: "env", headers };
	}
	return { source: stored ? "store" : "none", headers };
}

/**
 * The site's EmDash token: the variable its `tokenEnv` names, or the token
 * `emdash login` stored. A stored token that has expired is renewed, and the
 * new one is saved to the store, as the `emdash` CLI does. A token from a
 * variable is used as it is.
 */
export async function resolveSiteToken(
	site: FleetSite,
	env: FleetEnv,
	options: { timeoutMs: number; fetch?: typeof globalThis.fetch },
): Promise<SiteToken> {
	const stored = getCredentials(site.url);
	const headers = stored?.customHeaders ?? {};
	const problem = headersProblem(site, headers);
	if (problem) return { source: "none", headers: {}, reason: problem };
	const variable = site.tokenEnv ? envVariable(env, site.tokenEnv) : undefined;
	if (variable && variable.state !== "unset") {
		// A secret saved from a command's output ends in a line break.
		const token = variable.state === "set" ? trimHttpWhitespace(variable.value) : "";
		if (!token) return { source: "none", headers, reason: `${site.tokenEnv} is set but empty` };
		if (!isHeaderValue(token)) {
			return {
				source: "none",
				headers,
				reason: `${site.tokenEnv} holds a line break or another character that no token has; check its value, and its quotes if it comes from an env file`,
			};
		}
		return { source: "env", token, headers };
	}
	if (!stored) return { source: "none", headers };
	if (new Date(stored.expiresAt) > new Date()) {
		if (!isHeaderValue(stored.accessToken)) {
			return {
				source: "none",
				headers,
				reason: "the stored token holds a line break or another character that no token has",
				signInNeeded: true,
			};
		}
		return { source: "store", token: stored.accessToken, headers };
	}

	const answer = await send(
		new URL(TOKEN_REFRESH_PATH, site.url),
		{
			method: "POST",
			headers: { ...headers, "Content-Type": "application/json" },
			body: JSON.stringify({ grant_type: "refresh_token", refresh_token: stored.refreshToken }),
		},
		options.timeoutMs,
		options.fetch,
	);
	if ("failure" in answer) {
		return {
			source: "none",
			headers,
			reason: `the stored token couldn't be renewed: ${answer.failure}`,
		};
	}
	const refreshed = answer.status === 200 ? refreshedTokenSchema.safeParse(answer.body) : undefined;
	if (!refreshed?.success) {
		return {
			source: "none",
			headers,
			reason: `the stored sign-in has expired and couldn't be renewed (HTTP ${answer.status})`,
			signInNeeded: answer.status >= 400 && answer.status < 500,
		};
	}
	const { access_token: token, expires_in: expiresIn } = refreshed.data.data;
	if (expiresIn === undefined) {
		return { source: "store", token, headers, unsaved: "the site didn't say when it expires" };
	}
	try {
		saveCredentials(site.url, {
			...stored,
			accessToken: token,
			expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
		});
	} catch (error) {
		return { source: "store", token, headers, unsaved: errorMessage(error) };
	}
	return { source: "store", token, headers };
}
