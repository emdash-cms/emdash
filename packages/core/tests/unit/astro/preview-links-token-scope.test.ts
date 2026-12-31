import { Role } from "@emdash-cms/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock("virtual:emdash/auth", () => ({ authenticate: vi.fn() }), { virtual: true });
vi.mock("virtual:emdash/config", () => ({ default: {} }), { virtual: true });

import { handleApiTokenCreate } from "../../../src/api/handlers/api-tokens.js";
import { onRequest as authMiddleware } from "../../../src/astro/middleware/auth.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

type AuthContext = Parameters<typeof authMiddleware>[0];

describe("preview links token scope", () => {
	let db: Awaited<ReturnType<typeof setupTestDatabase>>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		await db
			.insertInto("users")
			.values({
				id: "admin-1",
				email: "admin@example.com",
				name: "Admin",
				role: Role.ADMIN,
				email_verified: 1,
			})
			.execute();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	async function requestWithScopes(scopes: string[], method: string, path: string) {
		const token = await handleApiTokenCreate(db, "admin-1", { name: "test", scopes });
		if (!token.success) throw new Error(token.error.message);
		const request = new Request(`http://localhost${path}`, {
			method,
			headers: { Authorization: `Bearer ${token.data.token}`, "X-EmDash-Request": "1" },
		});
		const context = {
			params: {},
			request,
			url: new URL(request.url),
			locals: { emdash: { db } },
			redirect: vi.fn(),
			session: { get: vi.fn(), set: vi.fn(), destroy: vi.fn() },
		} as unknown as AuthContext;
		const next = vi.fn(async () => new Response("allowed"));
		return { response: await authMiddleware(context, next), next };
	}

	it("lets a content-write token extend and turn off one link", async () => {
		for (const method of ["PATCH", "DELETE"]) {
			const { response, next } = await requestWithScopes(
				["content:read", "content:write"],
				method,
				"/_emdash/api/preview-links/01JZ0000000000000000000000",
			);
			expect(response.status).toBe(200);
			expect(next).toHaveBeenCalledOnce();
		}
	});

	it("keeps turning off every link on the site behind settings:manage", async () => {
		const denied = await requestWithScopes(
			["content:read", "content:write"],
			"POST",
			"/_emdash/api/preview-links/revoke",
		);
		expect(denied.response.status).toBe(403);
		expect(denied.next).not.toHaveBeenCalled();

		const allowed = await requestWithScopes(
			["settings:manage"],
			"POST",
			"/_emdash/api/preview-links/revoke",
		);
		expect(allowed.response.status).toBe(200);
		expect(allowed.next).toHaveBeenCalledOnce();
	});

	it("lists the site's links for settings:read but not content:read", async () => {
		const allowed = await requestWithScopes(["settings:read"], "GET", "/_emdash/api/preview-links");
		expect(allowed.response.status).toBe(200);

		const denied = await requestWithScopes(["content:read"], "GET", "/_emdash/api/preview-links");
		expect(denied.response.status).toBe(403);
		expect(denied.next).not.toHaveBeenCalled();
	});
});
