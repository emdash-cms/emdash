import type { Kysely } from "kysely";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../../../src/database/types.js";
import { pluginResponse } from "../../../src/plugin-types.js";
import {
	pluginRouteResponseFromWire,
	pluginRouteResponseToWire,
} from "../../../src/plugins/route-wire.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const { authenticate, resolveApiToken } = vi.hoisted(() => ({
	authenticate: vi.fn(),
	resolveApiToken: vi.fn(),
}));

vi.mock("virtual:emdash/auth", () => ({ authenticate }));
vi.mock("virtual:emdash/config", () => ({ default: {} }));
vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));
vi.mock("../../../src/api/handlers/api-tokens.js", () => ({
	resolveApiToken,
	resolveOAuthToken: vi.fn(async () => null),
}));

type AuthMiddlewareModule = typeof import("../../../src/astro/middleware/auth.js");

let onRequest: AuthMiddlewareModule["onRequest"];
let db: Kysely<Database>;

beforeAll(async () => {
	({ onRequest } = await import("../../../src/astro/middleware/auth.js"));
});

beforeEach(async () => {
	vi.stubEnv("DEV", false);
	db = await setupTestDatabase();
	await db
		.insertInto("users")
		.values({
			id: "admin-1",
			email: "admin@site.example",
			name: "Admin",
			role: 50,
			email_verified: 1,
		})
		.execute();
	authenticate.mockReset().mockResolvedValue({ email: "admin@site.example", role: 50 });
	resolveApiToken.mockReset().mockResolvedValue({ userId: "admin-1", scopes: ["admin"] });
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await teardownTestDatabase(db);
});

const POLICY_HEADERS = {
	"content-security-policy": "sandbox; default-src 'none'",
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
};

async function policyResponse(): Promise<Response> {
	return pluginRouteResponseFromWire(
		await pluginRouteResponseToWire(
			pluginResponse({
				headers: { "content-type": "text/plain", "set-cookie": "plugin=1" },
				body: { kind: "text", value: "ok" },
			}),
		),
		"GET",
	);
}

const AUTH_MODES = {
	passkey: {},
	external: { auth: { type: "cloudflare-access", entrypoint: "test-auth", config: {} } },
};

const CALLERS = {
	anonymous: {},
	session: {},
	bearer: { Authorization: "Bearer ec_pat_example" },
};

const CASES = Object.entries(AUTH_MODES).flatMap(([authMode, config]) =>
	Object.entries(CALLERS).flatMap(([caller, headers]) =>
		[true, false].map((isPublic) => ({ authMode, config, caller, headers, isPublic })),
	),
);

describe("auth middleware on plugin route responses", () => {
	it.each(CASES)(
		"keeps the response policy's headers ($authMode, $caller, public: $isPublic)",
		async ({ config, caller, headers, isPublic }) => {
			const url = new URL("/_emdash/api/plugins/demo/file", "https://site.example");
			const next = vi.fn(policyResponse);
			const response = await onRequest(
				{
					url,
					request: new Request(url, { headers }),
					locals: {
						emdash: {
							db,
							config,
							getPluginRouteMeta: () => ({ public: isPublic, response: "raw" }),
						},
					},
					session: {
						get: vi.fn(async () => (caller === "session" ? { id: "admin-1" } : undefined)),
						set: vi.fn(),
						regenerate: vi.fn(),
						destroy: vi.fn(),
					},
					cookies: { get: vi.fn() },
				} as unknown as Parameters<AuthMiddlewareModule["onRequest"]>[0],
				next,
			);

			expect(next).toHaveBeenCalledOnce();
			expect(response.status).toBe(200);
			for (const [name, value] of Object.entries(POLICY_HEADERS)) {
				expect(response.headers.get(name), name).toBe(value);
			}
			expect(response.headers.get("set-cookie")).toBeNull();
		},
	);
});
