import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestServerContext } from "../server.js";
import { assertNodeVersion, createTestServer } from "../server.js";

let ctx: TestServerContext;

beforeAll(async () => {
	assertNodeVersion();
	ctx = await createTestServer({ port: 4625, env: { EMDASH_TEST_BASE: "/cms" } });
});

afterAll(async () => {
	await ctx?.cleanup();
});

function postSettings(headers: Record<string, string>) {
	return fetch(`${ctx.baseUrl}/cms/_emdash/api/settings`, {
		method: "POST",
		headers: { Cookie: ctx.sessionCookie, ...headers },
		body: JSON.stringify({ title: "Changed" }),
		redirect: "manual",
	});
}

describe("admin and API requests under an Astro base", () => {
	it("rejects a signed-in write without the request header", async () => {
		const response = await postSettings({ "Content-Type": "application/json" });
		expect(response.status).toBe(403);
	});

	it("rejects a signed-in cross-origin text/plain write", async () => {
		const response = await postSettings({
			"Content-Type": "text/plain",
			Origin: "https://other.example.com",
		});
		expect(response.status).toBe(403);
	});

	it("accepts a signed-in write with the request header", async () => {
		const response = await postSettings({
			"Content-Type": "application/json",
			"X-EmDash-Request": "1",
		});
		expect(response.status).toBe(200);
	});

	it("rejects anonymous API reads", async () => {
		const response = await fetch(`${ctx.baseUrl}/cms/_emdash/api/settings`);
		expect(response.status).toBe(401);
	});

	it("redirects an anonymous admin page to login", async () => {
		const response = await fetch(`${ctx.baseUrl}/cms/_emdash/admin`, { redirect: "manual" });
		expect(response.status).toBe(302);
		expect(response.headers.get("Location")).toContain("/_emdash/admin/login");
	});

	it("does not route a path that only starts with the base characters", async () => {
		const response = await postSettings({
			"Content-Type": "application/json",
			"X-EmDash-Request": "1",
		});
		expect(response.status).toBe(200);

		const lookalike = await fetch(`${ctx.baseUrl}/cms__emdash/api/settings`, {
			headers: { Cookie: ctx.sessionCookie },
		});
		expect(lookalike.status).toBe(404);
	});
});
