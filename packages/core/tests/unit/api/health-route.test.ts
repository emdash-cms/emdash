import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

vi.mock(
	"virtual:emdash/auth",
	() => ({
		authenticate: vi.fn(),
	}),
	{ virtual: true },
);

vi.mock(
	"virtual:emdash/config",
	() => ({
		default: {},
	}),
	{ virtual: true },
);

import { injectCoreRoutes } from "../../../src/astro/integration/routes.js";
import { GET } from "../../../src/astro/routes/api/health.js";

let authMiddleware: typeof import("../../../src/astro/middleware/auth.js").onRequest;

beforeAll(async () => {
	({ onRequest: authMiddleware } = await import("../../../src/astro/middleware/auth.js"));
});

describe("EmDash health endpoint", () => {
	it("reports registry availability without database access", async () => {
		const response = await GET({
			locals: {
				emdash: {
					config: { registry: "https://registry.example.com" },
				},
			},
		} as never);

		expect(response.status).toBe(200);
		expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		await expect(response.json()).resolves.toEqual({
			success: true,
			data: { product: "emdash", version: "dev", registry: true },
		});
	});

	it("reports the registry as disabled when the option is false", async () => {
		const response = await GET({
			locals: {
				emdash: {
					config: { registry: false },
				},
			},
		} as never);

		await expect(response.json()).resolves.toMatchObject({ data: { registry: false } });
	});

	it("is registered as a core route", () => {
		const routes: Array<{ pattern: string }> = [];
		injectCoreRoutes((route) => routes.push(route));

		expect(routes).toContainEqual(expect.objectContaining({ pattern: "/_emdash/api/health" }));
	});

	it("remains reachable without authentication", async () => {
		const url = new URL("https://site.example/_emdash/api/health");
		const next = vi.fn(() =>
			GET({
				locals: { emdash: { config: {} } },
			} as never),
		);
		const sessionGet = vi.fn();

		const response = await authMiddleware(
			{
				url,
				request: new Request(url),
				locals: { emdash: { config: {} } },
				session: { get: sessionGet },
			} as never,
			next,
		);

		expect(response.status).toBe(200);
		expect(next).toHaveBeenCalledOnce();
		expect(sessionGet).not.toHaveBeenCalled();
	});
});

describe("EmDash health endpoint deployment ID", () => {
	const VERSION_ID = "3f2a9c1e-5d47-4b0a-9c5e-1f2d3a4b5c6d";

	afterEach(() => {
		vi.doUnmock("virtual:emdash/env");
		vi.unstubAllEnvs();
		vi.resetModules();
	});

	async function healthData(workerEnv: Record<string, unknown> | undefined) {
		vi.resetModules();
		vi.doMock("virtual:emdash/env", () => ({ env: workerEnv }), { virtual: true });
		const { GET: health } = await import("../../../src/astro/routes/api/health.js");
		const response = await health({ locals: { emdash: { config: {} } } } as never);
		const body = (await response.json()) as { data: Record<string, unknown> };
		return body.data;
	}

	it("reports the Worker version ID from the version metadata binding on Cloudflare", async () => {
		const data = await healthData({
			CF_VERSION_METADATA: { id: VERSION_ID, tag: "", timestamp: "2026-11-28T09:00:00.000Z" },
		});

		expect(data.deploymentId).toBe(VERSION_ID);
	});

	it("reports EMDASH_DEPLOYMENT_ID on other platforms", async () => {
		vi.stubEnv("EMDASH_DEPLOYMENT_ID", "build-42");

		const data = await healthData(undefined);

		expect(data.deploymentId).toBe("build-42");
	});

	it.each([
		{ name: "another platform without the variable", workerEnv: undefined, variable: undefined },
		{ name: "another platform with an empty variable", workerEnv: undefined, variable: "" },
		{ name: "a Worker without the binding", workerEnv: {}, variable: "build-42" },
		{
			name: "a Worker whose version ID is empty",
			workerEnv: { CF_VERSION_METADATA: { id: "", tag: "", timestamp: "" } },
			variable: undefined,
		},
	])("leaves the field out on $name", async ({ workerEnv, variable }) => {
		if (variable !== undefined) vi.stubEnv("EMDASH_DEPLOYMENT_ID", variable);

		const data = await healthData(workerEnv);

		expect(data).toEqual({ product: "emdash", version: "dev", registry: false });
	});
});
