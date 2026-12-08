import type { Kysely } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../../../src/database/types.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

const { authenticate } = vi.hoisted(() => ({
	authenticate: vi.fn(async (): Promise<never> => {
		throw new Error("no identity");
	}),
}));

vi.mock("virtual:emdash/auth", () => ({ authenticate }), { virtual: true });
vi.mock("virtual:emdash/config", () => ({ default: {} }), { virtual: true });
// What `astro build` generates, whatever NODE_ENV the build process had.
vi.mock("virtual:emdash/build", () => ({ buildTime: 0, devServer: false }));
vi.mock("../../../src/astro/session-user.js", () => ({
	resolveSessionUser: vi.fn(async () => null),
}));

let onRequest: typeof import("../../../src/astro/middleware/auth.js").onRequest;

beforeAll(async () => {
	// `NODE_ENV=test astro build` leaves import.meta.env.DEV true.
	vi.stubEnv("DEV", true);
	({ onRequest } = await import("../../../src/astro/middleware/auth.js"));
});

afterAll(() => {
	vi.unstubAllEnvs();
});

function createContext(db: Kysely<Database>, path: string, routePattern = "") {
	const locals = {
		emdash: {
			db,
			config: {
				auth: {
					type: "cloudflare-access",
					entrypoint: "@emdash-cms/cloudflare/auth",
					config: { teamDomain: "example.cloudflareaccess.com" },
				},
			},
			getPluginRouteMeta: vi.fn(() => ({ public: false })),
		},
	};
	const url = new URL(path, "https://example.com");
	return {
		request: new Request(url),
		url,
		locals,
		routePattern,
		isPrerendered: false,
		cookies: { get: vi.fn(() => ({ value: "session-id" })) },
		session: { get: vi.fn(async () => null), set: vi.fn() },
		redirect: vi.fn(),
	};
}

describe("external auth in build output with DEV set", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		authenticate.mockClear();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it.each([
		"/_emdash/api/content/posts",
		"/_emdash/api/plugins/ai-search/config",
		"/_emdash/api/typegen",
	])("asks the external provider to authenticate %s", async (path) => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		const next = vi.fn(async () => new Response("ok"));
		try {
			const response = await onRequest(createContext(db, path) as never, next);

			expect(authenticate).toHaveBeenCalledOnce();
			expect(response.status).toBe(401);
			expect(next).not.toHaveBeenCalled();
		} finally {
			consoleError.mockRestore();
		}
	});

	it.each(["/_emdash/api/content/posts", "/_emdash/admin/setup"])(
		"sends the admin Content-Security-Policy on %s",
		async (path) => {
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
			const next = vi.fn(async () => new Response("ok"));
			try {
				const response = await onRequest(createContext(db, path) as never, next);

				expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
			} finally {
				consoleError.mockRestore();
			}
		},
	);

	it.each([
		["at the site root", "/_emdash/oauth/authorize"],
		["under a non-root base", "/cms/_emdash/oauth/authorize"],
	])(
		"asks the external provider to authenticate the OAuth consent page %s",
		async (_case, path) => {
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
			const next = vi.fn(async () => new Response("consent page"));
			try {
				const response = await onRequest(
					createContext(db, path, "/_emdash/oauth/authorize") as never,
					next,
				);

				expect(authenticate).toHaveBeenCalledOnce();
				expect(response.status).toBe(401);
				expect(next).not.toHaveBeenCalled();
			} finally {
				consoleError.mockRestore();
			}
		},
	);
});
