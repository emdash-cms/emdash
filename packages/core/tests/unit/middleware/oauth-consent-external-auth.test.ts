import type { Kysely } from "kysely";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../../../src/database/types.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const { authenticate } = vi.hoisted(() => ({ authenticate: vi.fn() }));

vi.mock("virtual:emdash/auth", () => ({ authenticate }));
vi.mock("virtual:emdash/config", () => ({ default: {} }));
vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

type AuthMiddlewareModule = typeof import("../../../src/astro/middleware/auth.js");

let onRequest: AuthMiddlewareModule["onRequest"];
let db: Kysely<Database>;

beforeAll(async () => {
	({ onRequest } = await import("../../../src/astro/middleware/auth.js"));
});

beforeEach(async () => {
	vi.stubEnv("DEV", false);
	authenticate.mockReset();
	db = await setupTestDatabase();
	await db
		.insertInto("users")
		.values({
			id: "editor-1",
			email: "editor@example.com",
			name: "Editor",
			role: 40,
			email_verified: 1,
		})
		.execute();
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await teardownTestDatabase(db);
});

const ACCESS = { type: "cloudflare-access", entrypoint: "test-auth" };

/**
 * A consent page request from a browser that holds the editor's EmDash session.
 * `base` is the site's Astro `base`, which Astro strips before matching the route.
 */
async function visitConsentPage(auth?: Record<string, unknown>, base = "") {
	const url = new URL(`${base}/_emdash/oauth/authorize?client_id=x`, "https://site.example.com");
	const locals: { emdash: unknown; user?: { role: number } } = {
		emdash: { db, config: { auth } },
	};
	const next = vi.fn(async () => new Response("consent page"));
	const response = await onRequest(
		{
			url,
			request: new Request(url),
			locals,
			routePattern: "/_emdash/oauth/authorize",
			isPrerendered: false,
			cookies: { get: vi.fn(() => ({ value: "session-id" })) },
			session: {
				get: vi.fn(async () => ({ id: "editor-1" })),
				set: vi.fn(),
				destroy: vi.fn(),
			},
		} as unknown as Parameters<AuthMiddlewareModule["onRequest"]>[0],
		next,
	);
	return { response, next, locals };
}

describe("OAuth consent page with an external auth provider", () => {
	it("refuses a session without the provider's identity", async () => {
		authenticate.mockRejectedValue(new Error("No Access JWT present"));
		vi.spyOn(console, "error").mockImplementation(() => {});

		const { response, next, locals } = await visitConsentPage({ ...ACCESS, config: {} });

		expect(response.status).toBe(401);
		expect(next).not.toHaveBeenCalled();
		expect(locals.user).toBeUndefined();
	});

	it("refuses a session without the provider's identity under a non-root base", async () => {
		authenticate.mockRejectedValue(new Error("No Access JWT present"));
		vi.spyOn(console, "error").mockImplementation(() => {});

		const { response, next, locals } = await visitConsentPage({ ...ACCESS, config: {} }, "/cms");

		expect(authenticate).toHaveBeenCalledOnce();
		expect(response.status).toBe(401);
		expect(next).not.toHaveBeenCalled();
		expect(locals.user).toBeUndefined();
	});

	it("uses the role the provider reports", async () => {
		authenticate.mockResolvedValue({ email: "editor@example.com", name: "Editor", role: 20 });
		vi.spyOn(console, "log").mockImplementation(() => {});

		const { next, locals } = await visitConsentPage({ ...ACCESS, config: { syncRoles: true } });

		expect(next).toHaveBeenCalled();
		expect(locals.user?.role).toBe(20);
		const row = await db
			.selectFrom("users")
			.select("role")
			.where("id", "=", "editor-1")
			.executeTakeFirstOrThrow();
		expect(row.role).toBe(20);
	});

	it("identifies the user by the session without an external provider", async () => {
		const { next, locals } = await visitConsentPage();

		expect(authenticate).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalled();
		expect(locals.user?.role).toBe(40);
	});
});
