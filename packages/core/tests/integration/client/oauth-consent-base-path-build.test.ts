import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TEST_IDENTITY_HEADER } from "../fixture/external-auth.js";
import type { BuiltTestServerContext } from "../server.js";
import { assertNodeVersion, createBuiltTestServer } from "../server.js";

const REDIRECT_URI = "http://127.0.0.1:8765/callback";

let ctx: BuiltTestServerContext;

beforeAll(async () => {
	assertNodeVersion();
	ctx = await createBuiltTestServer({
		port: 4627,
		env: { EMDASH_TEST_BASE: "/cms", EMDASH_TEST_EXTERNAL_AUTH: "1" },
		readyPath: "/cms/_emdash/api/health",
	});
}, 240_000);

afterAll(async () => {
	await ctx?.cleanup();
});

/** Registers outside the base, so the tests depend only on how the consent page is handled. */
async function registerClient(): Promise<string> {
	const response = await fetch(`${ctx.baseUrl}/_emdash/api/oauth/register`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			client_name: "Base path client",
			redirect_uris: [REDIRECT_URI],
			grant_types: ["authorization_code"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});
	expect(response.status).toBe(201);
	return ((await response.json()) as { client_id: string }).client_id;
}

function consentUrl(clientId: string): string {
	const url = new URL(`${ctx.baseUrl}/cms/_emdash/oauth/authorize`);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", clientId);
	url.searchParams.set("redirect_uri", REDIRECT_URI);
	url.searchParams.set("scope", "content:read");
	url.searchParams.set("state", "state-1");
	url.searchParams.set("code_challenge", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
	url.searchParams.set("code_challenge_method", "S256");
	return url.toString();
}

describe("OAuth consent page in a build with an external provider under an Astro base", () => {
	it("signs in a first-time visitor through the provider and shows the consent page", async () => {
		const clientId = await registerClient();

		const response = await fetch(consentUrl(clientId), {
			headers: { [TEST_IDENTITY_HEADER]: "visitor@example.com" },
			redirect: "manual",
		});

		expect(response.status).toBe(200);
		const html = await response.text();
		expect(html).toContain("Signed in as <strong>External User</strong>");
		expect(html).toContain('src="/cms/_emdash/oauth/authorize-guard?v=');
	});

	it("refuses a visitor the provider does not identify", async () => {
		const clientId = await registerClient();

		const response = await fetch(consentUrl(clientId), { redirect: "manual" });

		expect(response.status).toBe(401);
	});
});
