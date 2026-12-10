/** Cloudflare Access verification for state-changing endpoints. */

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const ACCESS_TOKEN_HEADER = "cf-access-jwt-assertion";
const MAX_ACCESS_TOKEN_CHARS = 16 * 1024;
const JWKS_CACHE_SYMBOL = Symbol.for("@emdash-cms/perf-monitor/access-jwks-cache");

/**
 * `ACCESS_TEAM_DOMAIN` is the Access team origin, such as
 * `https://example.cloudflareaccess.com`. `ACCESS_AUD` is the application's
 * audience tag. Requests are refused while either is unset.
 */
export interface AccessEnv {
	ACCESS_TEAM_DOMAIN?: string;
	ACCESS_AUD?: string;
}

function parseTeamDomain(raw: string | undefined): string | null {
	if (!raw) return null;
	try {
		const url = new URL(raw);
		if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) return null;
		return url.origin;
	} catch {
		return null;
	}
}

function getAccessJwks(teamDomain: string): JWTVerifyGetKey {
	const target = globalThis as typeof globalThis & {
		[JWKS_CACHE_SYMBOL]?: Map<string, JWTVerifyGetKey>;
	};
	const cache = (target[JWKS_CACHE_SYMBOL] ??= new Map());
	let resolver = cache.get(teamDomain);
	if (!resolver) {
		resolver = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
		cache.set(teamDomain, resolver);
	}
	return resolver;
}

/** Returns null when the request carries a valid Access token, otherwise an error response. */
export async function requireAccess(request: Request, env: AccessEnv): Promise<Response | null> {
	const teamDomain = parseTeamDomain(env.ACCESS_TEAM_DOMAIN);
	const audience = env.ACCESS_AUD?.trim();
	if (!teamDomain || !audience) {
		return Response.json({ error: "Access authentication is not configured" }, { status: 503 });
	}
	const token = request.headers.get(ACCESS_TOKEN_HEADER);
	if (!token) {
		return Response.json({ error: "Access authentication required" }, { status: 401 });
	}
	if (token.length > MAX_ACCESS_TOKEN_CHARS) {
		return Response.json({ error: "Access authorization failed" }, { status: 403 });
	}
	try {
		await jwtVerify(token, getAccessJwks(teamDomain), {
			algorithms: ["RS256"],
			audience,
			issuer: teamDomain,
			clockTolerance: 5,
			requiredClaims: ["exp", "iat", "sub"],
		});
		return null;
	} catch {
		return Response.json({ error: "Access authorization failed" }, { status: 403 });
	}
}
