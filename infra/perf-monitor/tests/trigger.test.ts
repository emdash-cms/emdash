import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { handleApi } from "../src/api.js";

const TEAM_DOMAIN = "https://perf-test.cloudflareaccess.com";
const AUDIENCE = "perf-trigger-audience";
const KEY_ID = "perf-access-test";

let privateKey: CryptoKey;
let jwks: { keys: unknown[] };

beforeAll(async () => {
	const keys = await generateKeyPair("RS256", { extractable: true });
	privateKey = keys.privateKey;
	const publicJwk = await exportJWK(keys.publicKey);
	jwks = { keys: [{ ...publicJwk, kid: KEY_ID, alg: "RS256", use: "sig" }] };
});

afterEach(() => {
	vi.unstubAllGlobals();
});

function accessToken(audience = AUDIENCE): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	return new SignJWT({ email: "operator@example.com", type: "app" })
		.setProtectedHeader({ alg: "RS256", kid: KEY_ID, typ: "JWT" })
		.setIssuer(TEAM_DOMAIN)
		.setAudience(audience)
		.setSubject("operator")
		.setIssuedAt(now)
		.setNotBefore(now - 1)
		.setExpirationTime(now + 300)
		.sign(privateKey);
}

function testEnv(access: { ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string } = {}) {
	let probeCalls = 0;
	const probe = {
		fetch: async () => {
			probeCalls += 1;
			return Response.json({
				probeRegion: "test",
				results: [
					{
						path: "/",
						label: "Home",
						coldTtfbMs: 100,
						warmTtfbMs: 50,
						p95TtfbMs: 60,
						statusCode: 200,
						cfColo: "IAD",
						cfPlacement: null,
						coldServerTimings: null,
						warmServerTimings: null,
					},
				],
			});
		},
	};
	const env = {
		PROBE_USE: probe,
		PROBE_EUW: probe,
		PROBE_APE: probe,
		PROBE_APS: probe,
		PROBE_SAE: probe,
		PROBE_OCE: probe,
		...access,
	} as unknown as Env;
	return { env, probeCalls: () => probeCalls };
}

function trigger(env: Env, token?: string): Promise<Response | null> {
	const headers = new Headers({ "content-type": "application/json" });
	if (token) headers.set("cf-access-jwt-assertion", token);
	const body = JSON.stringify({ ephemeral: true, note: "test" });
	headers.set("content-length", String(body.length));
	const request = new Request("https://perf.example.com/api/trigger", {
		method: "POST",
		headers,
		body,
	});
	return handleApi(request, new URL(request.url), env);
}

function stubAccessCerts() {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : input.toString();
			if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) return Response.json(jwks);
			throw new Error(`Unexpected fetch: ${url}`);
		}),
	);
}

describe("POST /api/trigger", () => {
	it("refuses to run measurements when Access is not configured", async () => {
		const { env, probeCalls } = testEnv();
		const response = await trigger(env);
		expect(response?.status).toBe(503);
		expect(probeCalls()).toBe(0);
	});

	it("requires an Access token", async () => {
		const { env, probeCalls } = testEnv({ ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUDIENCE });
		const response = await trigger(env);
		expect(response?.status).toBe(401);
		expect(probeCalls()).toBe(0);
	});

	it("rejects an Access token for another application", async () => {
		stubAccessCerts();
		const { env, probeCalls } = testEnv({ ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUDIENCE });
		const response = await trigger(env, await accessToken("another-application"));
		expect(response?.status).toBe(403);
		expect(probeCalls()).toBe(0);
	});

	it("runs measurements with a valid Access token", async () => {
		stubAccessCerts();
		const { env, probeCalls } = testEnv({ ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUDIENCE });
		const response = await trigger(env, await accessToken());
		expect(response?.status).toBe(200);
		await expect(response?.json()).resolves.toMatchObject({ ephemeral: true, inserted: 0 });
		expect(probeCalls()).toBeGreaterThan(0);
	});
});
