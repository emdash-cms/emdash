import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { AuthDescriptor } from "../../../src/auth/types.js";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));
vi.mock("virtual:emdash/auth", () => ({ authenticate: vi.fn() }), { virtual: true });
vi.mock(
	"virtual:emdash/config",
	() => ({
		default: {
			authProviders: [
				{ id: "atproto", publicRoutes: ["/_emdash/api/auth/atproto/"] },
				{
					id: "x",
					publicRoutes: [
						"/_emdash/api/auth/x/login",
						"/_emdash/api/auth/x/callback",
						"/_emdash/api/auth/x/sync/",
					],
				},
			],
		},
	}),
	{ virtual: true },
);

let onRequest: typeof import("../../../src/astro/middleware/auth.js").onRequest;

beforeAll(async () => {
	vi.stubEnv("DEV", false);
	({ onRequest } = await import("../../../src/astro/middleware/auth.js"));
});

afterAll(() => {
	vi.unstubAllEnvs();
});

const externalAuth = {
	type: "cloudflare-access",
	entrypoint: "@emdash-cms/cloudflare/auth",
	config: { teamDomain: "example.cloudflareaccess.com" },
};

function createContext(path: string, auth?: AuthDescriptor) {
	const url = new URL(path, "https://example.com");
	return {
		request: new Request(url),
		url,
		locals: { emdash: { db: {}, config: { auth } } },
		session: { get: vi.fn(async () => null), set: vi.fn() },
		redirect: vi.fn(),
	};
}

const alternativeSignInRoutes = [
	"/_emdash/api/auth/oauth/github",
	"/_emdash/api/auth/oauth/github/callback?code=c&state=s",
	"/_emdash/api/auth/atproto/callback?code=c&state=s",
];
const signInRoutes = [
	...alternativeSignInRoutes,
	"/_emdash/api/auth/x/login",
	"/_emdash/api/auth/x/callback?code=c&state=s",
	"/_emdash/api/auth/x/sync/user",
];

const ownProviderAuth = { type: "x", entrypoint: "./auth.ts", config: {} };

describe("other sign-in routes under an external auth provider", () => {
	it.each([
		"/_emdash/api/auth/x/login",
		"/_emdash/api/auth/x/login/",
		"/_emdash/api/auth/x/callback?code=c&state=s",
		"/_emdash/api/auth/x/sync/",
		"/_emdash/api/auth/x/sync/user",
	])("allows anonymous access to the active provider's route %s", async (path) => {
		const next = vi.fn(async () => Response.redirect("https://identity.example.com/authorize"));

		const response = await onRequest(createContext(path, ownProviderAuth) as never, next);

		expect(response.status).toBe(302);
		expect(response.headers.get("Location")).toBe("https://identity.example.com/authorize");
		expect(next).toHaveBeenCalledOnce();
	});

	it.each(alternativeSignInRoutes)(
		"still refuses alternative route %s when the external provider has public routes",
		async (path) => {
			const next = vi.fn(async () => new Response("ok"));

			const response = await onRequest(createContext(path, ownProviderAuth) as never, next);

			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: { code: "NOT_SUPPORTED" } });
			expect(next).not.toHaveBeenCalled();
		},
	);

	it("preserves public-route CSRF checks for the active provider", async () => {
		const context = createContext("/_emdash/api/auth/x/sync/user", ownProviderAuth);
		context.request = new Request(context.url, {
			method: "POST",
			headers: { Origin: "https://attacker.example.com" },
		});
		const next = vi.fn(async () => new Response("ok"));

		const response = await onRequest(context as never, next);

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: { code: "CSRF_REJECTED" } });
		expect(next).not.toHaveBeenCalled();
	});

	it.each(signInRoutes)("refuses %s", async (path) => {
		const next = vi.fn(async () => new Response("ok"));

		const response = await onRequest(createContext(path, externalAuth) as never, next);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { code: "NOT_SUPPORTED" } });
		expect(next).not.toHaveBeenCalled();
	});

	it.each(signInRoutes)("serves %s when the site uses passkey auth", async (path) => {
		const next = vi.fn(async () => new Response("ok"));

		const response = await onRequest(createContext(path) as never, next);

		expect(response.status).toBe(200);
		expect(next).toHaveBeenCalledOnce();
	});
});
