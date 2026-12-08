import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));
vi.mock("virtual:emdash/auth", () => ({ authenticate: vi.fn() }), { virtual: true });
vi.mock(
	"virtual:emdash/config",
	() => ({
		default: { authProviders: [{ id: "atproto", publicRoutes: ["/_emdash/api/auth/atproto/"] }] },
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

function createContext(path: string, auth?: typeof externalAuth) {
	const url = new URL(path, "https://example.com");
	return {
		request: new Request(url),
		url,
		locals: { emdash: { db: {}, config: { auth } } },
		session: { get: vi.fn(async () => null), set: vi.fn() },
		redirect: vi.fn(),
	};
}

const signInRoutes = [
	"/_emdash/api/auth/oauth/github",
	"/_emdash/api/auth/oauth/github/callback?code=c&state=s",
	"/_emdash/api/auth/atproto/callback?code=c&state=s",
];

describe("other sign-in routes under an external auth provider", () => {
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
