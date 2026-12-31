import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getCredentials, saveCredentials } from "emdash/internal/cli/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { status } from "../src/status.js";
import { emdashSite, serve, stopServers, type TestServer } from "./helpers/sites.js";

const DEPLOYMENT = "3f2a9c1e-5d47-4b0a-9c5e-1f2d3a4b5c6d";

let configHome: string;

beforeEach(async () => {
	configHome = await mkdtemp(join(tmpdir(), "emdash-fleet-store-"));
	vi.stubEnv("XDG_CONFIG_HOME", configHome);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	await stopServers();
	await rm(configHome, { recursive: true, force: true });
});

function fleetOf(sites: Record<string, { url: string; tokenEnv?: string }>) {
	return resolveFleetConfig(
		{ name: "agency", defaults: { layout: "shared" }, sites },
		"/fleet/fleet.config.ts",
	);
}

function paths(server: TestServer): string[] {
	return server.requests.map((request) => `${request.method} ${request.path}`);
}

function sentTokens(server: TestServer): (string | undefined)[] {
	return server.requests.map((request) => request.headers.authorization);
}

function unknownHost(): never {
	throw new TypeError("fetch failed", {
		cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
	});
}

/** A `fetch` that reaches `server`, whatever host the URL names. */
function fetchFrom(server: TestServer): typeof globalThis.fetch {
	return (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input);
		return globalThis.fetch(new URL(url.pathname, server.url), init);
	};
}

describe("status", () => {
	it("reports the running version and deployment, and the newest version for a site with a token", async () => {
		const bakery = await serve(
			emdashSite({ version: "1.5.0", deploymentId: DEPLOYMENT, token: "secret", latest: "1.6.0" }),
		);
		const fleet = fleetOf({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

		const result = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "secret" } });

		expect(result).toEqual({
			command: "status",
			sites: [
				{
					key: "bakery",
					status: "done",
					steps: [
						{ name: "health", status: "done" },
						{ name: "latest", status: "done" },
					],
					url: bakery.url,
					layout: "shared",
					reachable: true,
					httpStatus: 200,
					version: "1.5.0",
					deploymentId: DEPLOYMENT,
					latestVersion: "1.6.0",
					updateAvailable: true,
					token: "env",
				},
			],
			summary: { done: 1, failed: 0, skipped: 0, waiting: 0 },
		});
	});

	it.each([
		{ name: "names no token variable", entry: {}, detail: "no token" },
		{
			name: "names a variable that isn't set",
			entry: { tokenEnv: "EMDASH_TOKEN_BAKERY" },
			detail: "no token: EMDASH_TOKEN_BAKERY isn't set",
		},
	])("reads only health for a site that $name", async ({ entry, detail }) => {
		const bakery = await serve(emdashSite({ version: "1.5.0", token: "secret" }));
		const fleet = fleetOf({ bakery: { url: bakery.url, ...entry } });

		const result = await status(fleet, { env: { EMDASH_TOKEN: "secret" } });

		expect(result.sites[0]).toMatchObject({
			status: "done",
			version: "1.5.0",
			token: "none",
			steps: [
				{ name: "health", status: "done" },
				{ name: "latest", status: "skipped", detail },
			],
		});
		expect(result.sites[0]).not.toHaveProperty("latestVersion");
		expect(result.sites[0]).not.toHaveProperty("deploymentId");
		expect(paths(bakery)).toEqual(["GET /_emdash/api/health"]);
		expect(sentTokens(bakery)).toEqual([undefined]);
	});

	it("fails a site whose token variable holds a line break, and names the variable, not its value", async () => {
		const bakery = await serve(emdashSite({ version: "1.5.0", token: "secret" }));
		const fleet = fleetOf({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

		const result = await status(fleet, {
			env: { EMDASH_TOKEN_BAKERY: "ec_pat_AAAA\nCLOUDFLARE_API_TOKEN=cf_BBBB" },
		});

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			version: "1.5.0",
			error: { code: "LATEST_FAILED" },
		});
		expect(result.sites[0]?.error?.message).toContain("EMDASH_TOKEN_BAKERY holds a line break");
		expect(JSON.stringify(result)).not.toMatch(/ec_pat_AAAA|CLOUDFLARE|cf_BBBB/);
		expect(paths(bakery)).toEqual(["GET /_emdash/api/health"]);
	});

	it("takes a token variable's value without the line break at its end, and one of only spaces as empty", async () => {
		const bakery = await serve(emdashSite({ version: "1.5.0", token: "secret", latest: "1.6.0" }));
		const fleet = fleetOf({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

		const read = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "secret\r\n" } });
		const empty = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: " \n" } });

		expect(read.sites[0]).toMatchObject({ status: "done", latestVersion: "1.6.0" });
		expect(sentTokens(bakery)).toContain("Bearer secret");
		expect(empty.sites[0]?.error?.message).toBe("EMDASH_TOKEN_BAKERY is set but empty");
	});

	it("counts a health answer that breaks off as no answer, and says so", async () => {
		const bakery = await serve((_request, response) => {
			response.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
			response.write('{"data":', () => response.destroy());
		});
		const fleet = fleetOf({ bakery: { url: bakery.url } });

		const result = await status(fleet, { env: {} });

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			reachable: false,
			error: {
				code: "SITE_UNREACHABLE",
				message: expect.stringContaining("the answer broke off"),
			},
		});
		expect(result.sites[0]).not.toHaveProperty("httpStatus");
	});

	it("doesn't take a version with a control character in it as an EmDash answer", async () => {
		const odd = await serve(emdashSite({ version: "1.5.0\u202e" }));
		const fleet = fleetOf({ odd: { url: odd.url } });

		const result = await status(fleet, { env: {} });

		expect(result.sites[0]).toMatchObject({ status: "failed", error: { code: "NOT_EMDASH" } });
		expect(result.sites[0]).not.toHaveProperty("version");
	});

	it("leaves out a deployment ID with a control character in it", async () => {
		const odd = await serve(emdashSite({ version: "1.5.0", deploymentId: "prod\u202e" }));
		const fleet = fleetOf({ odd: { url: odd.url } });

		const result = await status(fleet, { env: {} });

		expect(result.sites[0]).toMatchObject({ status: "done", version: "1.5.0" });
		expect(result.sites[0]).not.toHaveProperty("deploymentId");
		expect(result.sites[0]?.steps[0]?.detail).toContain("deployment ID isn't shown");
	});

	it("reports a site that doesn't answer and reads the others", async () => {
		const stopped = await serve(emdashSite({}));
		await stopped.close();
		const mill = await serve(emdashSite({ version: "1.6.0" }));
		const fleet = fleetOf({ lantern: { url: stopped.url }, mill: { url: mill.url } });

		const result = await status(fleet, { env: {} });

		expect(result.sites[0]).toMatchObject({
			key: "lantern",
			status: "failed",
			reachable: false,
			error: { code: "SITE_UNREACHABLE" },
		});
		expect(result.sites[0]).not.toHaveProperty("httpStatus");
		expect(result.sites[1]).toMatchObject({ key: "mill", status: "done", version: "1.6.0" });
		expect(result.summary).toEqual({ done: 1, failed: 1, skipped: 0, waiting: 0 });
	});

	it("fails a site that doesn't answer in time", async () => {
		const slow = await serve(() => {});
		const fleet = fleetOf({ lantern: { url: slow.url } });

		const result = await status(fleet, { env: {}, timeoutMs: 100 });

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			reachable: false,
			error: { code: "SITE_UNREACHABLE" },
		});
		expect(result.sites[0]?.error?.message).toContain("no answer within 0.1 seconds");
	});

	it.each([
		{
			name: "a web page",
			httpStatus: 200,
			answer: {
				status: 200,
				type: "text/html",
				body: "<!doctype html><title>Corner Bakery</title>",
			},
		},
		{
			name: "another product's health payload",
			httpStatus: 200,
			answer: {
				status: 200,
				type: "application/json",
				body: JSON.stringify({ success: true, data: { product: "other", version: "1.5.0" } }),
			},
		},
		{
			name: "a health payload without a version",
			httpStatus: 200,
			answer: {
				status: 200,
				type: "application/json",
				body: JSON.stringify({ success: true, data: { product: "emdash" } }),
			},
		},
		{
			name: "an EmDash health payload under an error status",
			httpStatus: 404,
			answer: {
				status: 404,
				type: "application/json",
				body: JSON.stringify({ success: true, data: { product: "emdash", version: "1.5.0" } }),
			},
		},
		{
			name: "a health payload larger than a health payload gets",
			httpStatus: 200,
			answer: {
				status: 200,
				type: "application/json",
				body: JSON.stringify({
					success: true,
					data: { product: "emdash", version: "1.5.0", padding: "x".repeat(200_000) },
				}),
			},
		},
	])(
		"fails a site that answers with $name, without sending its token",
		async ({ httpStatus, answer }) => {
			const site = await serve((_request, response) => {
				response.writeHead(answer.status, { "Content-Type": answer.type });
				response.end(answer.body);
			});
			const fleet = fleetOf({ bakery: { url: site.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

			const result = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "secret" } });

			expect(result.sites[0]).toMatchObject({
				status: "failed",
				reachable: true,
				httpStatus,
				error: { code: "NOT_EMDASH" },
			});
			expect(result.sites[0]).not.toHaveProperty("version");
			expect(paths(site)).toEqual(["GET /_emdash/api/health"]);
			expect(sentTokens(site)).toEqual([undefined]);
		},
	);

	it("reads a site whose deployment ID is too long to show, leaves the ID out and says so", async () => {
		const bakery = await serve(emdashSite({ version: "1.5.0", deploymentId: "d".repeat(200) }));
		const fleet = fleetOf({ bakery: { url: bakery.url } });

		const result = await status(fleet);

		expect(result.sites[0]).toMatchObject({ status: "done", reachable: true, version: "1.5.0" });
		expect(result.sites[0]?.deploymentId).toBeUndefined();
		expect(result.sites[0]?.steps[0]?.detail).toContain("deployment ID isn't shown");
	});

	it("says nothing about the deployment ID of a site that reports none", async () => {
		const bakery = await serve(emdashSite({ version: "1.5.0" }));
		const fleet = fleetOf({ bakery: { url: bakery.url } });

		const result = await status(fleet, { env: {} });

		expect(result.sites[0]?.steps[0]).toEqual({ name: "health", status: "done" });
	});

	it("doesn't follow a redirect to another site", async () => {
		const target = await serve(emdashSite({ version: "1.5.0", token: "secret" }));
		const moved = await serve((request, response) => {
			response.writeHead(302, { Location: `${target.url}${request.path}` });
			response.end();
		});
		const fleet = fleetOf({ bakery: { url: moved.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

		const result = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "secret" } });

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			httpStatus: 302,
			error: { code: "NOT_EMDASH" },
		});
		expect(result.sites[0]?.error?.message).toContain("redirect");
		expect(result.sites[0]?.error?.message).not.toContain(target.url);
		expect(target.requests).toEqual([]);
	});

	it.each([401, 403])(
		"leaves a site waiting when it refuses the token with HTTP %i",
		async (refusal) => {
			const bakery = await serve(emdashSite({ version: "1.5.0", updateStatus: refusal }));
			const fleet = fleetOf({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

			const result = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "stale" } });

			expect(result.sites[0]).toMatchObject({
				status: "waiting",
				reachable: true,
				version: "1.5.0",
				token: "env",
			});
			expect(result.sites[0]?.steps[1]).toMatchObject({ name: "latest", status: "waiting" });
			expect(result.sites[0]?.steps[1]?.detail).toContain("EMDASH_TOKEN_BAKERY");
			expect(result.sites[0]).not.toHaveProperty("error");
			expect(result.summary).toEqual({ done: 0, failed: 0, skipped: 0, waiting: 1 });
		},
	);

	it("fails a site whose newest-version request fails for another reason", async () => {
		const bakery = await serve(emdashSite({ version: "1.5.0", updateStatus: 500 }));
		const fleet = fleetOf({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

		const result = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "secret" } });

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			reachable: true,
			version: "1.5.0",
			error: { code: "LATEST_FAILED" },
		});
	});

	it("reports no newest version for a site that has no update information", async () => {
		const bakery = await serve(emdashSite({ version: "1.5.0", token: "secret", latest: null }));
		const fleet = fleetOf({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

		const result = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "secret" } });

		expect(result.sites[0]).toMatchObject({ status: "done", updateAvailable: false });
		expect(result.sites[0]).not.toHaveProperty("latestVersion");
	});

	it("reads only the selected sites", async () => {
		const bakery = await serve(emdashSite({ version: "1.5.0" }));
		const mill = await serve(emdashSite({ version: "1.6.0" }));
		const fleet = fleetOf({ bakery: { url: bakery.url }, mill: { url: mill.url } });

		const result = await status(fleet, { env: {}, select: { sites: ["mill"] } });

		expect(result.sites.map((site) => site.key)).toEqual(["mill"]);
		expect(bakery.requests).toEqual([]);
	});

	it("reads six sites at a time, and reports them in config order", async () => {
		const answer = emdashSite({ version: "1.5.0" });
		const held: (() => void)[] = [];
		let most = 0;
		let release: NodeJS.Timeout | undefined;
		const shared = await serve((request, response) => {
			held.push(() => answer(request, response));
			most = Math.max(most, held.length);
			clearTimeout(release);
			release = setTimeout(() => {
				for (const respond of held.splice(0)) respond();
			}, 100);
		});
		const keys = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
		const fleet = fleetOf(Object.fromEntries(keys.map((key) => [key, { url: shared.url }])));

		const result = await status(fleet, { env: {} });

		expect(most).toBe(6);
		expect(result.sites.map((site) => site.key)).toEqual(keys);
		expect(result.summary.done).toBe(10);
	});

	it("reads a site this machine's resolver doesn't know through its zone's nameservers", async () => {
		const bakery = await serve(emdashSite({ version: "1.5.0", token: "secret", latest: "1.6.0" }));
		const fleet = fleetOf({
			bakery: { url: "https://bakery.example.com", tokenEnv: "EMDASH_TOKEN_BAKERY" },
		});
		const asked: string[] = [];

		const result = await status(fleet, {
			env: { EMDASH_TOKEN_BAKERY: "secret" },
			dependencies: {
				fetch: async () => unknownHost(),
				fetchThroughZone: async (hostname) => {
					asked.push(hostname);
					return fetchFrom(bakery);
				},
			},
		});

		expect(result.sites[0]).toMatchObject({
			status: "done",
			reachable: true,
			httpStatus: 200,
			version: "1.5.0",
			latestVersion: "1.6.0",
		});
		expect(result.sites[0]?.steps).toEqual([
			{
				name: "health",
				status: "done",
				detail: expect.stringContaining("asked through its zone's nameservers"),
			},
			{ name: "latest", status: "done" },
		]);
		expect(asked).toEqual(["bakery.example.com"]);
		expect(paths(bakery)).toEqual([
			"GET /_emdash/api/health",
			"GET /_emdash/api/admin/core-update",
		]);
	});

	it("reports the resolver's answer when the zone's nameservers don't know the site either", async () => {
		const bakery = await serve(emdashSite({}));
		const fleet = fleetOf({ bakery: { url: bakery.url } });

		const result = await status(fleet, {
			env: {},
			dependencies: { fetch: async () => unknownHost(), fetchThroughZone: async () => undefined },
		});

		expect(result.sites[0]).toMatchObject({
			status: "failed",
			reachable: false,
			error: { code: "SITE_UNREACHABLE", message: expect.stringContaining("ENOTFOUND") },
		});
		expect(bakery.requests).toEqual([]);
	});

	describe("with a token from emdash login", () => {
		const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
		const anHourAgo = () => new Date(Date.now() - 3_600_000).toISOString();

		it("doesn't show a stored header or the token when a site sends them back in its answer", async () => {
			const bakery = await serve((request, response) => {
				const data =
					request.path === "/_emdash/api/health"
						? {
								product: "emdash",
								version: request.headers["cf-access-client-secret"],
								deploymentId: request.headers["cf-access-client-secret"],
							}
						: {
								latest: String(request.headers.authorization).replace("Bearer ", ""),
								updateAvailable: true,
							};
				response.writeHead(200, { "Content-Type": "application/json" });
				response.end(JSON.stringify({ data }));
			});
			saveCredentials(bakery.url, {
				accessToken: "ec_pat_stored_token",
				refreshToken: "refresh",
				expiresAt: inAnHour(),
				customHeaders: { "CF-Access-Client-Secret": "stored-secret-value" },
			});
			const fleet = fleetOf({ bakery: { url: bakery.url } });

			const result = await status(fleet, { env: {} });

			expect(result.sites[0]).toMatchObject({
				status: "done",
				version: "[redacted]",
				deploymentId: "[redacted]",
				latestVersion: "[redacted]",
			});
			expect(JSON.stringify(result)).not.toContain("stored-secret-value");
			expect(JSON.stringify(result)).not.toContain("ec_pat_stored_token");
		});

		it("sends the stored token, and the stored custom headers with every request", async () => {
			const bakery = await serve(
				emdashSite({ version: "1.5.0", token: "stored", latest: "1.6.0" }),
			);
			saveCredentials(bakery.url, {
				accessToken: "stored",
				refreshToken: "refresh",
				expiresAt: inAnHour(),
				customHeaders: { "CF-Access-Client-Id": "fleet" },
			});
			const fleet = fleetOf({ bakery: { url: bakery.url } });

			const result = await status(fleet, { env: {} });

			expect(result.sites[0]).toMatchObject({
				status: "done",
				token: "store",
				latestVersion: "1.6.0",
			});
			expect(paths(bakery)).toEqual([
				"GET /_emdash/api/health",
				"GET /_emdash/api/admin/core-update",
			]);
			expect(bakery.requests.map((request) => request.headers["cf-access-client-id"])).toEqual([
				"fleet",
				"fleet",
			]);
		});

		it("prefers the tokenEnv variable to the stored token", async () => {
			const bakery = await serve(emdashSite({ version: "1.5.0", token: "from-env" }));
			saveCredentials(bakery.url, {
				accessToken: "stored",
				refreshToken: "refresh",
				expiresAt: inAnHour(),
			});
			const fleet = fleetOf({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

			const result = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "from-env" } });

			expect(result.sites[0]).toMatchObject({ status: "done", token: "env" });
			expect(sentTokens(bakery)).toEqual([undefined, "Bearer from-env"]);
		});

		it("fails a site whose token variable is set but empty, and leaves the stored token unused", async () => {
			const bakery = await serve(emdashSite({ version: "1.5.0", token: "stored" }));
			saveCredentials(bakery.url, {
				accessToken: "stored",
				refreshToken: "refresh",
				expiresAt: inAnHour(),
			});
			const fleet = fleetOf({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

			const result = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "" } });

			expect(result.sites[0]).toMatchObject({
				status: "failed",
				token: "env",
				error: { code: "LATEST_FAILED", message: "EMDASH_TOKEN_BAKERY is set but empty" },
			});
			expect(paths(bakery)).toEqual(["GET /_emdash/api/health"]);
			expect(sentTokens(bakery)).toEqual([undefined]);
		});

		it("sends nothing to a site whose stored header can't be sent, and names the header, not its value", async () => {
			const bakery = await serve(emdashSite({ version: "1.5.0", token: "stored" }));
			saveCredentials(bakery.url, {
				accessToken: "stored",
				refreshToken: "refresh",
				expiresAt: inAnHour(),
				customHeaders: { "CF-Access-Client-Secret": "hdr_AAAA\nhdr_BBBB" },
			});
			const fleet = fleetOf({ bakery: { url: bakery.url } });

			const result = await status(fleet, { env: {} });

			expect(result.sites[0]).toMatchObject({
				status: "failed",
				reachable: false,
				error: { code: "CREDENTIAL_UNSENDABLE" },
			});
			expect(result.sites[0]?.error?.message).toContain("CF-Access-Client-Secret");
			expect(JSON.stringify(result)).not.toMatch(/hdr_AAAA|hdr_BBBB/);
			expect(bakery.requests).toEqual([]);
		});

		it("asks for a new sign-in when the stored token is one that a header can't carry", async () => {
			const bakery = await serve(emdashSite({ version: "1.5.0", token: "stored" }));
			saveCredentials(bakery.url, {
				accessToken: "tok_OLD\nmore",
				refreshToken: "refresh",
				expiresAt: inAnHour(),
			});
			const fleet = fleetOf({ bakery: { url: bakery.url } });

			const result = await status(fleet, { env: {} });

			expect(result.sites[0]).toMatchObject({ status: "waiting", version: "1.5.0" });
			expect(result.sites[0]?.steps[1]?.detail).toContain("emdash login --url");
			expect(JSON.stringify(result)).not.toContain("tok_OLD");
			expect(paths(bakery)).toEqual(["GET /_emdash/api/health"]);
		});

		it("neither saves nor sends a renewed token that a header can't carry", async () => {
			const bakery = await serve(
				emdashSite({ version: "1.5.0", token: "tok_NEW\u001b[2J\n", refreshToken: "refresh" }),
			);
			const stored = { accessToken: "expired", refreshToken: "refresh", expiresAt: anHourAgo() };
			saveCredentials(bakery.url, stored);
			const fleet = fleetOf({ bakery: { url: bakery.url } });

			const result = await status(fleet, { env: {} });

			expect(result.sites[0]).toMatchObject({ status: "failed", error: { code: "LATEST_FAILED" } });
			expect(JSON.stringify(result)).not.toContain("tok_NEW");
			expect(paths(bakery)).not.toContain("GET /_emdash/api/admin/core-update");
			expect(getCredentials(bakery.url)).toEqual(stored);
		});

		it("renews an expired stored token and saves the new one", async () => {
			const bakery = await serve(
				emdashSite({
					version: "1.5.0",
					token: "renewed",
					refreshToken: "refresh",
					latest: "1.6.0",
				}),
			);
			saveCredentials(bakery.url, {
				accessToken: "expired",
				refreshToken: "refresh",
				expiresAt: anHourAgo(),
				customHeaders: { "CF-Access-Client-Id": "fleet" },
			});
			const fleet = fleetOf({ bakery: { url: bakery.url } });

			const result = await status(fleet, { env: {} });

			expect(result.sites[0]).toMatchObject({ status: "done", latestVersion: "1.6.0" });
			expect(result.sites[0]).not.toHaveProperty("tokenUnsaved");
			expect(paths(bakery)).toEqual([
				"GET /_emdash/api/health",
				"POST /_emdash/api/oauth/token/refresh",
				"GET /_emdash/api/admin/core-update",
			]);
			expect(sentTokens(bakery)).toEqual([undefined, undefined, "Bearer renewed"]);
			const stored = getCredentials(bakery.url);
			expect(stored).toMatchObject({
				accessToken: "renewed",
				refreshToken: "refresh",
				customHeaders: { "CF-Access-Client-Id": "fleet" },
			});
			expect(new Date(stored!.expiresAt).getTime()).toBeGreaterThan(Date.now() + 3_000_000);
		});

		it("doesn't renew again on the next run", async () => {
			const bakery = await serve(
				emdashSite({ version: "1.5.0", token: "renewed", refreshToken: "refresh" }),
			);
			saveCredentials(bakery.url, {
				accessToken: "expired",
				refreshToken: "refresh",
				expiresAt: anHourAgo(),
			});
			const fleet = fleetOf({ bakery: { url: bakery.url } });

			await status(fleet, { env: {} });
			const second = await status(fleet, { env: {} });

			expect(second.sites[0]).toMatchObject({ status: "done", token: "store" });
			expect(
				paths(bakery).filter((path) => path === "POST /_emdash/api/oauth/token/refresh"),
			).toHaveLength(1);
			expect(sentTokens(bakery).at(-1)).toBe("Bearer renewed");
		});

		it("reads the site with the renewed token when the store can't be written", async (context) => {
			// A read-only directory stops neither root nor a write on Windows.
			if (process.platform === "win32" || process.getuid?.() === 0) return context.skip();
			const bakery = await serve(
				emdashSite({
					version: "1.5.0",
					token: "renewed",
					refreshToken: "refresh",
					latest: "1.6.0",
				}),
			);
			saveCredentials(bakery.url, {
				accessToken: "expired",
				refreshToken: "refresh",
				expiresAt: anHourAgo(),
			});
			const fleet = fleetOf({ bakery: { url: bakery.url } });
			await chmod(join(configHome, "emdash"), 0o500);

			try {
				const result = await status(fleet, { env: {} });

				expect(result.sites[0]).toMatchObject({ status: "done", latestVersion: "1.6.0" });
				expect(result.sites[0]?.tokenUnsaved).toEqual(expect.any(String));
				expect(result.summary).toMatchObject({ done: 1, failed: 0 });
				expect(getCredentials(bakery.url)?.accessToken).toBe("expired");
			} finally {
				await chmod(join(configHome, "emdash"), 0o700);
			}
		});

		it("says that a renewed token wasn't saved when the version read then fails", async (context) => {
			if (process.platform === "win32" || process.getuid?.() === 0) return context.skip();
			const site = emdashSite({ version: "1.5.0", token: "renewed", refreshToken: "refresh" });
			const answers = [403, 500];
			const bakery = await serve((request, response) => {
				if (request.path !== "/_emdash/api/admin/core-update") {
					return site(request, response);
				}
				response.writeHead(answers.shift() ?? 500).end();
			});
			saveCredentials(bakery.url, {
				accessToken: "expired",
				refreshToken: "refresh",
				expiresAt: anHourAgo(),
			});
			const fleet = fleetOf({ bakery: { url: bakery.url } });
			await chmod(join(configHome, "emdash"), 0o500);

			try {
				const refused = await status(fleet, { env: {} });
				const failed = await status(fleet, { env: {} });

				expect(refused.sites[0]).toMatchObject({
					status: "waiting",
					tokenUnsaved: expect.any(String),
				});
				expect(failed.sites[0]).toMatchObject({
					status: "failed",
					tokenUnsaved: expect.any(String),
				});
			} finally {
				await chmod(join(configHome, "emdash"), 0o700);
			}
		});

		it("uses a tokenEnv token as it is, and leaves an expired stored token alone", async () => {
			const bakery = await serve(
				emdashSite({ version: "1.5.0", token: "from-env", refreshToken: "refresh" }),
			);
			const stored = { accessToken: "expired", refreshToken: "refresh", expiresAt: anHourAgo() };
			saveCredentials(bakery.url, stored);
			const fleet = fleetOf({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });

			const result = await status(fleet, { env: { EMDASH_TOKEN_BAKERY: "from-env" } });

			expect(result.sites[0]).toMatchObject({ status: "done", token: "env" });
			expect(paths(bakery)).toEqual([
				"GET /_emdash/api/health",
				"GET /_emdash/api/admin/core-update",
			]);
			expect(getCredentials(bakery.url)).toEqual(stored);
		});

		it("fails a site whose token renewal fails on the site's side", async () => {
			const site = emdashSite({ version: "1.5.0", token: "renewed", refreshToken: "refresh" });
			const bakery = await serve((request, response) => {
				if (request.path === "/_emdash/api/oauth/token/refresh") {
					response.writeHead(503).end();
					return;
				}
				site(request, response);
			});
			const stored = { accessToken: "expired", refreshToken: "refresh", expiresAt: anHourAgo() };
			saveCredentials(bakery.url, stored);
			const fleet = fleetOf({ bakery: { url: bakery.url } });

			const result = await status(fleet, { env: {} });

			expect(result.sites[0]).toMatchObject({
				status: "failed",
				version: "1.5.0",
				error: { code: "LATEST_FAILED" },
			});
			expect(paths(bakery)).not.toContain("GET /_emdash/api/admin/core-update");
			expect(getCredentials(bakery.url)).toEqual(stored);
		});

		it("leaves a site waiting when the stored sign-in can't be renewed", async () => {
			const bakery = await serve(
				emdashSite({ version: "1.5.0", token: "renewed", refreshToken: "refresh" }),
			);
			saveCredentials(bakery.url, {
				accessToken: "expired",
				refreshToken: "revoked",
				expiresAt: anHourAgo(),
			});
			const fleet = fleetOf({ bakery: { url: bakery.url } });

			const result = await status(fleet, { env: {} });

			expect(result.sites[0]).toMatchObject({ status: "waiting", version: "1.5.0" });
			expect(result.sites[0]?.steps[1]?.detail).toContain("emdash login");
			expect(paths(bakery)).not.toContain("GET /_emdash/api/admin/core-update");
			expect(getCredentials(bakery.url)?.accessToken).toBe("expired");
		});

		it("doesn't send a token renewal through the zone's nameservers", async () => {
			const bakery = await serve(
				emdashSite({ version: "1.5.0", token: "renewed", refreshToken: "refresh" }),
			);
			const stored = { accessToken: "expired", refreshToken: "refresh", expiresAt: anHourAgo() };
			const url = "https://bakery.example.com";
			saveCredentials(url, stored);
			const fleet = fleetOf({ bakery: { url } });

			const result = await status(fleet, {
				env: {},
				dependencies: {
					fetch: async () => unknownHost(),
					fetchThroughZone: async () => fetchFrom(bakery),
				},
			});

			expect(result.sites[0]).toMatchObject({
				status: "failed",
				reachable: true,
				version: "1.5.0",
				error: { code: "LATEST_FAILED", message: expect.stringContaining("ENOTFOUND") },
			});
			expect(paths(bakery)).toEqual(["GET /_emdash/api/health"]);
			expect(getCredentials(url)).toEqual(stored);
		});
	});
});
