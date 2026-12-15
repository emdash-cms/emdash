import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClientFromArgs } from "../../../src/cli/client-factory.js";
import { resolveCredentialKey, saveCredentials } from "../../../src/cli/credentials.js";

const baseUrl = "https://cms.example.test";
const initialToken = "ec_oat_initial";
const refreshToken = "ec_ort_refresh";
const customHeaders = {
	"CF-Access-Client-Id": "client-id",
	"CF-Access-Client-Secret": "client-secret",
};

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function successResponse(): Response {
	return jsonResponse(200, { success: true, data: { items: [] } });
}

function invalidTokenResponse(): Response {
	return jsonResponse(401, {
		error: { code: "INVALID_TOKEN", message: "Invalid or expired token" },
	});
}

const configHomes: string[] = [];

beforeEach(() => {
	vi.stubEnv("EMDASH_TOKEN", "");
	vi.stubEnv("EMDASH_HEADERS", "");
});

afterEach(async () => {
	await Promise.all(
		configHomes.splice(0).map((configHome) => rm(configHome, { recursive: true, force: true })),
	);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("createClientFromArgs token refresh", () => {
	it.each([
		["unexpired", new Date(Date.now() + 60_000).toISOString()],
		["expired", new Date(Date.now() - 60_000).toISOString()],
	])("refreshes stored OAuth credentials when the token is %s", async (_state, expiresAt) => {
		const initiallyExpired = expiresAt < new Date().toISOString();
		const configHome = await mkdtemp(join(tmpdir(), "emdash-client-factory-"));
		configHomes.push(configHome);
		vi.stubEnv("XDG_CONFIG_HOME", configHome);
		saveCredentials(baseUrl, {
			accessToken: initialToken,
			refreshToken,
			expiresAt,
			customHeaders,
		});

		const apiRequests: Request[] = [];
		const refreshRequests: Request[] = [];
		let refreshCount = 0;
		let serverAcceptedToken = initiallyExpired ? "expired" : initialToken;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const request = input instanceof Request ? input : new Request(input);
				if (request.url.endsWith("/oauth/token/refresh")) {
					refreshRequests.push(request);
					refreshCount++;
					serverAcceptedToken = `ec_oat_refreshed_${refreshCount}`;
					return jsonResponse(200, {
						success: true,
						data: { access_token: serverAcceptedToken, expires_in: 3600 },
					});
				}

				apiRequests.push(request);
				const authorization = request.headers.get("Authorization") ?? "";
				const token = authorization.replace("Bearer ", "");
				return token === serverAcceptedToken ? successResponse() : invalidTokenResponse();
			}),
		);

		const client = createClientFromArgs({ url: baseUrl });
		await expect(client.collections()).resolves.toEqual([]);
		expect(apiRequests[0]?.headers.get("Authorization")).toBe(`Bearer ${initialToken}`);
		expect(apiRequests[0]?.headers.get("CF-Access-Client-Id")).toBe(
			customHeaders["CF-Access-Client-Id"],
		);
		expect(apiRequests[0]?.headers.get("CF-Access-Client-Secret")).toBe(
			customHeaders["CF-Access-Client-Secret"],
		);
		expect(refreshCount).toBe(initiallyExpired ? 1 : 0);

		serverAcceptedToken = "expired";
		await expect(client.collections()).resolves.toEqual([]);
		expect(refreshCount).toBe(initiallyExpired ? 2 : 1);

		const refreshCountBeforeValidRequest = refreshCount;
		await expect(client.collections()).resolves.toEqual([]);
		expect(refreshCount).toBe(refreshCountBeforeValidRequest);
		expect(apiRequests.at(-1)?.headers.get("Authorization")).toBe(
			`Bearer ec_oat_refreshed_${refreshCount}`,
		);

		serverAcceptedToken = "expired";
		await expect(client.collections()).resolves.toEqual([]);
		expect(refreshCount).toBe(initiallyExpired ? 3 : 2);
		expect(apiRequests.at(-1)?.headers.get("Authorization")).toBe(
			`Bearer ec_oat_refreshed_${refreshCount}`,
		);

		for (const request of refreshRequests) {
			expect(request.headers.get("CF-Access-Client-Id")).toBe(customHeaders["CF-Access-Client-Id"]);
			expect(request.headers.get("CF-Access-Client-Secret")).toBe(
				customHeaders["CF-Access-Client-Secret"],
			);
			expect(await request.json()).toEqual({
				grant_type: "refresh_token",
				refresh_token: refreshToken,
			});
		}

		const stored = JSON.parse(
			await readFile(join(configHome, "emdash", "auth.json"), "utf8"),
		) as Record<
			string,
			{ accessToken: string; expiresAt: string; customHeaders: typeof customHeaders }
		>;
		const saved = stored[resolveCredentialKey(baseUrl)]!;
		expect(saved.accessToken).toBe(`ec_oat_refreshed_${refreshCount}`);
		expect(new Date(saved.expiresAt).getTime()).toBeGreaterThan(Date.now());
		expect(saved.customHeaders).toEqual(customHeaders);
	});

	it("rejects the original invalid-token error when refresh fails", async () => {
		const configHome = await mkdtemp(join(tmpdir(), "emdash-client-factory-"));
		configHomes.push(configHome);
		vi.stubEnv("XDG_CONFIG_HOME", configHome);
		saveCredentials(baseUrl, {
			accessToken: initialToken,
			refreshToken,
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
		});

		const requests: Request[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const request = input instanceof Request ? input : new Request(input);
				requests.push(request);
				return invalidTokenResponse();
			}),
		);

		const client = createClientFromArgs({ url: baseUrl });
		await expect(client.collections()).rejects.toMatchObject({
			status: 401,
			code: "INVALID_TOKEN",
		});
		expect(requests).toHaveLength(2);
		expect(requests.filter((request) => request.url.endsWith("/oauth/token/refresh"))).toHaveLength(
			1,
		);
	});

	it.each([
		["explicit argument", { token: "ec_pat_argument" }, ""],
		["environment", {}, "ec_pat_environment"],
	])("does not refresh an %s token after 401", async (_source, args, envToken) => {
		const configHome = await mkdtemp(join(tmpdir(), "emdash-client-factory-"));
		configHomes.push(configHome);
		vi.stubEnv("XDG_CONFIG_HOME", configHome);
		vi.stubEnv("EMDASH_TOKEN", envToken);
		saveCredentials(baseUrl, {
			accessToken: initialToken,
			refreshToken,
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
		});
		const requests: Request[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const request = input instanceof Request ? input : new Request(input);
				requests.push(request);
				return invalidTokenResponse();
			}),
		);

		const client = createClientFromArgs({ url: baseUrl, ...args });
		await expect(client.collections()).rejects.toMatchObject({
			status: 401,
			code: "INVALID_TOKEN",
		});
		expect(requests).toHaveLength(1);
		expect(requests[0]?.headers.get("Authorization")).toBe(`Bearer ${args.token || envToken}`);
	});
});
