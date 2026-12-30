import { sql } from "kysely";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	const query = vi.fn().mockResolvedValue({ rows: [] });
	const batchQuery = vi.fn().mockResolvedValue([]);
	const stub = { query, batchQuery };
	const namespace = {
		idFromName: vi.fn(() => "emdash-id"),
		get: vi.fn(() => stub),
	};
	return { query, batchQuery, stub, namespace };
});

vi.mock("cloudflare:workers", () => ({
	DurableObject: class {
		ctx: unknown;

		constructor(ctx: unknown) {
			this.ctx = ctx;
		}
	},
	env: { DB_DO: mocks.namespace },
}));

import { createRequestScopedDb } from "../../src/db/do-sql.js";

describe("DO SQL request scoping", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.query.mockResolvedValue({ rows: [] });
		mocks.batchQuery.mockResolvedValue([]);
	});

	it("creates a primary-forced scope for a write when replica sessions are disabled", async () => {
		const cookies = { get: vi.fn(), set: vi.fn() };
		const scoped = createRequestScopedDb({
			config: { binding: "DB_DO", session: "disabled" },
			isAuthenticated: true,
			isWrite: true,
			cookies,
			url: new URL("https://example.com/_emdash/api/schema"),
		});

		expect(scoped).not.toBeNull();
		await sql`SELECT 1`.execute(scoped!.db);
		expect(mocks.query).toHaveBeenCalledWith("SELECT 1", [], { primary: true });
		scoped!.commit();
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it("persists the bookmark when the request becomes authenticated mid-request", async () => {
		mocks.query.mockResolvedValue({ rows: [], bookmark: "do-bookmark-1" });
		const cookies = { get: vi.fn(), set: vi.fn() };
		const scoped = createRequestScopedDb({
			config: { binding: "DB_DO", session: "auto" },
			isAuthenticated: false,
			endedAuthenticated: () => true,
			isWrite: true,
			cookies,
			url: new URL("https://example.com/_emdash/api/auth/passkey/verify"),
		});

		expect(scoped).not.toBeNull();
		await sql`UPDATE users SET name = 'x'`.execute(scoped!.db);
		scoped!.commit();
		expect(cookies.set).toHaveBeenCalledWith(
			"__em_do_bookmark",
			"do-bookmark-1",
			expect.objectContaining({ httpOnly: true, secure: true }),
		);
	});

	it("persists nothing when the credential the request arrived with was never verified", async () => {
		// Core sets isAuthenticated for any `Authorization: Bearer` header, before
		// anything resolves the token; endedAuthenticated reports the verified state.
		mocks.query.mockResolvedValue({ rows: [], bookmark: "do-bookmark-1" });
		const cookies = { get: vi.fn(), set: vi.fn() };
		const scoped = createRequestScopedDb({
			config: { binding: "DB_DO", session: "auto" },
			isAuthenticated: true,
			endedAuthenticated: () => false,
			isWrite: true,
			cookies,
			url: new URL("https://example.com/_emdash/api/auth/magic-link/verify"),
		});

		expect(scoped).not.toBeNull();
		await sql`UPDATE users SET name = 'x'`.execute(scoped!.db);
		scoped!.commit();
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it("persists nothing for a request that stays anonymous", async () => {
		mocks.query.mockResolvedValue({ rows: [], bookmark: "do-bookmark-1" });
		const cookies = { get: vi.fn(), set: vi.fn() };
		const scoped = createRequestScopedDb({
			config: { binding: "DB_DO", session: "auto" },
			isAuthenticated: false,
			endedAuthenticated: () => false,
			isWrite: true,
			cookies,
			url: new URL("https://example.com/comment"),
		});

		expect(scoped).not.toBeNull();
		await sql`UPDATE comments SET body = 'x'`.execute(scoped!.db);
		scoped!.commit();
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it.each(["auto", "disabled"] as const)(
		"routes an anonymous primary-required GET to the primary when sessions are %s",
		async (session) => {
			const cookies = { get: vi.fn(), set: vi.fn() };
			const scoped = createRequestScopedDb({
				config: { binding: "DB_DO", session },
				isAuthenticated: false,
				isWrite: false,
				requirePrimary: true,
				cookies,
				url: new URL("https://example.com/.well-known/oauth-authorization-server"),
			});

			expect(scoped).not.toBeNull();
			await sql`SELECT 1`.execute(scoped!.db);
			expect(mocks.query).toHaveBeenCalledWith("SELECT 1", [], { primary: true });
		},
	);

	it("keeps a required primary route primary when an authenticated bookmark is present", async () => {
		const cookies = {
			get: vi.fn(() => ({ value: "replica-bookmark" })),
			set: vi.fn(),
		};
		const scoped = createRequestScopedDb({
			config: { binding: "DB_DO", session: "auto" },
			isAuthenticated: true,
			isWrite: false,
			requirePrimary: true,
			cookies,
			url: new URL("https://example.com/.well-known/oauth-authorization-server"),
		});

		expect(scoped).not.toBeNull();
		await sql`SELECT 1`.execute(scoped!.db);
		expect(mocks.query).toHaveBeenCalledWith("SELECT 1", [], {
			bookmark: "replica-bookmark",
			primary: true,
		});
	});

	it("keeps anonymous reads on the singleton when replica sessions are disabled", () => {
		expect(
			createRequestScopedDb({
				config: { binding: "DB_DO", session: "disabled" },
				isAuthenticated: false,
				isWrite: false,
				cookies: { get: vi.fn(), set: vi.fn() },
				url: new URL("https://example.com/"),
			}),
		).toBeNull();
	});
});
