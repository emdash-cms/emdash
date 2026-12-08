import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("virtual:emdash/auth", () => ({ authenticate: vi.fn() }));
vi.mock("virtual:emdash/config", () => ({ default: {} }));
vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));
vi.mock("@emdash-cms/auth", () => ({
	TOKEN_PREFIXES: {},
	generatePrefixedToken: vi.fn(),
	hashPrefixedToken: vi.fn(),
	VALID_SCOPES: [],
	validateScopes: vi.fn(),
	hasScope: vi.fn(() => false),
	computeS256Challenge: vi.fn(),
	Role: { ADMIN: 50 },
}));
vi.mock("@emdash-cms/auth/adapters/kysely", () => ({
	createKyselyAdapter: vi.fn(() => ({ getUserById: vi.fn(), getUserByEmail: vi.fn() })),
}));

import { _forgetSiteUrlSetting, rememberSiteUrlSetting } from "../../../src/api/site-origin.js";

type AuthMiddlewareModule = typeof import("../../../src/astro/middleware/auth.js");

let onRequest: AuthMiddlewareModule["onRequest"];

beforeAll(async () => {
	({ onRequest } = await import("../../../src/astro/middleware/auth.js"));
});

const CANONICAL = "https://site.example.com";
const OTHER_HOST = "https://other-host.example.net";

async function run(
	pathname: string,
	init: { method?: string; headers?: HeadersInit },
	siteUrl?: string,
) {
	const url = new URL(pathname, OTHER_HOST);
	return onRequest(
		{
			url,
			request: new Request(url, {
				method: init.method ?? "GET",
				headers: init.headers,
				body: init.method === "POST" ? "{}" : undefined,
			}),
			locals: { emdash: { db: {}, config: siteUrl ? { siteUrl } : {} } },
			session: { get: vi.fn().mockResolvedValue(null), set: vi.fn(), destroy: vi.fn() },
			redirect: (location: string) =>
				new Response(null, { status: 302, headers: { Location: location } }),
		} as Parameters<AuthMiddlewareModule["onRequest"]>[0],
		vi.fn(async () => new Response("ok")),
	);
}

const responses = [
	{
		name: "MCP discovery challenge without credentials",
		run: (siteUrl?: string) =>
			run(
				"/_emdash/api/mcp",
				{ method: "POST", headers: { "Content-Type": "application/json" } },
				siteUrl,
			),
		url: (response: Response) =>
			/resource_metadata="([^"]+)"/.exec(response.headers.get("WWW-Authenticate") ?? "")?.[1],
	},
	{
		name: "MCP discovery challenge for an invalid token",
		run: (siteUrl?: string) =>
			run(
				"/_emdash/api/mcp",
				{
					method: "POST",
					headers: { Authorization: "Bearer invalid", "Content-Type": "application/json" },
				},
				siteUrl,
			),
		url: (response: Response) =>
			/resource_metadata="([^"]+)"/.exec(response.headers.get("WWW-Authenticate") ?? "")?.[1],
	},
	{
		name: "admin sign-in redirect",
		run: (siteUrl?: string) => run("/_emdash/admin/content", {}, siteUrl),
		url: (response: Response) => response.headers.get("Location") ?? undefined,
	},
];

describe("auth middleware site origin", () => {
	beforeEach(() => _forgetSiteUrlSetting());
	afterEach(() => _forgetSiteUrlSetting());

	describe.each([
		{ name: "a configured siteUrl", siteUrl: CANONICAL, remembered: undefined },
		{ name: "a stored Site URL", siteUrl: undefined, remembered: CANONICAL },
	])("on a site with $name", ({ siteUrl, remembered }) => {
		it.each(responses)("$name names the canonical origin", async (surface) => {
			if (remembered) rememberSiteUrlSetting(remembered);
			const url = surface.url(await surface.run(siteUrl));
			expect(url).toBeDefined();
			expect(new URL(url!).origin).toBe(CANONICAL);
		});
	});

	it.each(responses)("$name follows the request host when no origin is known", async (surface) => {
		const url = surface.url(await surface.run());
		expect(new URL(url!).origin).toBe(OTHER_HOST);
	});
});

const THIRD_PARTY = "https://elsewhere.example.org";

describe("auth middleware Origin check", () => {
	beforeEach(() => _forgetSiteUrlSetting());
	afterEach(() => _forgetSiteUrlSetting());

	const routes = [
		{ name: "public API route", pathname: "/_emdash/api/auth/login" },
		{ name: "plugin route", pathname: "/_emdash/api/plugins/example/action" },
	];

	describe.each([
		{
			name: "no known origin",
			siteUrl: undefined,
			remembered: undefined,
			accepted: [OTHER_HOST],
			refused: [CANONICAL, THIRD_PARTY],
		},
		{
			name: "a configured siteUrl on another host",
			siteUrl: CANONICAL,
			remembered: undefined,
			accepted: [OTHER_HOST, CANONICAL],
			refused: [THIRD_PARTY],
		},
		{
			name: "a stored Site URL on another host",
			siteUrl: undefined,
			remembered: CANONICAL,
			accepted: [OTHER_HOST],
			refused: [CANONICAL, THIRD_PARTY],
		},
	])("on a site with $name", ({ siteUrl, remembered, accepted, refused }) => {
		describe.each(routes)("$name", ({ pathname }) => {
			const send = (origin: string) => {
				if (remembered) rememberSiteUrlSetting(remembered);
				return run(
					pathname,
					{ method: "POST", headers: { Origin: origin, "Content-Type": "application/json" } },
					siteUrl,
				);
			};

			it.each(accepted)("accepts Origin %s", async (origin) => {
				expect((await send(origin)).status).not.toBe(403);
			});

			it.each(refused)("refuses Origin %s", async (origin) => {
				const response = await send(origin);
				expect(response.status).toBe(403);
				expect(await response.json()).toMatchObject({ error: { code: "CSRF_REJECTED" } });
			});
		});
	});
});
