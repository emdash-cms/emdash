import { describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: <T>(fn: T) => fn,
}));
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("virtual:emdash/config", () => ({
	default: { database: { config: { binding: "PLAYGROUND_DB" } } },
}));

import { onRequest } from "../../src/db/playground-middleware.js";

function createContext(request: Request) {
	const deleted: string[] = [];
	const context = {
		url: new URL(request.url),
		request,
		locals: {},
		cookies: {
			get: (name: string) =>
				name === "emdash_playground" ? { value: "session-token" } : undefined,
			set: () => undefined,
			delete: (name: string) => {
				deleted.push(name);
			},
		},
		redirect: (location: string) =>
			new Response(null, { status: 302, headers: { Location: location } }),
	};
	return { context, deleted };
}

async function run(request: Request) {
	const { context, deleted } = createContext(request);
	const next = vi.fn(async () => new Response("next"));
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal Astro context for the middleware
	const response = await (onRequest as (ctx: unknown, next: unknown) => Promise<Response>)(
		context,
		next,
	);
	return { response, deleted };
}

describe("playground reset endpoint", () => {
	it("keeps the session when reset is requested by navigation", async () => {
		const { response, deleted } = await run(
			new Request("https://playground.test/_playground/reset"),
		);

		expect(response.status).toBe(405);
		expect(deleted).toEqual([]);
	});

	it("keeps the session when a POST lacks the request header", async () => {
		const { response, deleted } = await run(
			new Request("https://playground.test/_playground/reset", { method: "POST" }),
		);

		expect(response.status).toBe(403);
		expect(deleted).toEqual([]);
	});

	it("clears the session for a POST with the request header", async () => {
		const { response, deleted } = await run(
			new Request("https://playground.test/_playground/reset", {
				method: "POST",
				headers: { "X-EmDash-Request": "1" },
			}),
		);

		expect(response.status).toBe(200);
		expect(deleted).toEqual(["__Host-emdash_playground", "emdash_playground"]);
	});
});
