import { Kysely } from "kysely";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	const session = {
		prepare: vi.fn(),
		batch: vi.fn(),
		getBookmark: vi.fn(() => "d1-bookmark-1"),
	};
	const binding = {
		prepare: vi.fn(),
		batch: vi.fn(),
		withSession: vi.fn(() => session),
	};
	return { session, binding };
});

vi.mock("cloudflare:workers", () => ({
	env: { DB: mocks.binding },
}));

import { createCoalescingDialect, createRequestScopedDb } from "../../src/db/d1.js";

const config = { binding: "DB", session: "auto" as const };

describe("D1 request scoping bookmark persistence", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.session.getBookmark.mockReturnValue("d1-bookmark-1");
		mocks.binding.withSession.mockReturnValue(mocks.session);
	});

	it("persists the bookmark for a request that started authenticated", () => {
		const cookies = { get: vi.fn(), set: vi.fn() };
		const scoped = createRequestScopedDb({
			config,
			isAuthenticated: true,
			isWrite: false,
			cookies,
			url: new URL("https://example.com/_emdash/admin"),
		});

		expect(scoped).not.toBeNull();
		scoped!.commit();
		expect(cookies.set).toHaveBeenCalledWith(
			"__em_d1_bookmark",
			"d1-bookmark-1",
			expect.objectContaining({ httpOnly: true, secure: true }),
		);
	});

	it("persists the bookmark when the request becomes authenticated mid-request", () => {
		const cookies = { get: vi.fn(), set: vi.fn() };
		const scoped = createRequestScopedDb({
			config,
			isAuthenticated: false,
			endedAuthenticated: () => true,
			isWrite: true,
			cookies,
			url: new URL("https://example.com/_emdash/api/auth/passkey/verify"),
		});

		expect(scoped).not.toBeNull();
		scoped!.commit();
		expect(cookies.set).toHaveBeenCalledWith(
			"__em_d1_bookmark",
			"d1-bookmark-1",
			expect.objectContaining({ httpOnly: true, secure: true }),
		);
	});

	it("persists nothing when the credential the request arrived with was never verified", () => {
		// Core sets isAuthenticated for any `Authorization: Bearer` header, before
		// anything resolves the token; endedAuthenticated reports the verified state.
		const cookies = { get: vi.fn(), set: vi.fn() };
		const scoped = createRequestScopedDb({
			config,
			isAuthenticated: true,
			endedAuthenticated: () => false,
			isWrite: true,
			cookies,
			url: new URL("https://example.com/_emdash/api/auth/magic-link/verify"),
		});

		expect(scoped).not.toBeNull();
		scoped!.commit();
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it("persists nothing for a request that stays anonymous", () => {
		const cookies = { get: vi.fn(), set: vi.fn() };
		const scoped = createRequestScopedDb({
			config,
			isAuthenticated: false,
			endedAuthenticated: () => false,
			isWrite: false,
			cookies,
			url: new URL("https://example.com/"),
		});

		expect(scoped).not.toBeNull();
		scoped!.commit();
		expect(cookies.set).not.toHaveBeenCalled();
	});
});

describe("D1 request scoping primary routing", () => {
	it("routes an anonymous request to the primary when required", () => {
		const cookies = { get: vi.fn(), set: vi.fn() };
		createRequestScopedDb({
			config,
			isAuthenticated: false,
			isWrite: false,
			requirePrimary: true,
			cookies,
			url: new URL("https://example.com/public"),
		});

		expect(mocks.binding.withSession).toHaveBeenCalledWith("first-primary");
	});

	it("ignores an authenticated request bookmark when primary is required", () => {
		const cookies = { get: vi.fn(() => ({ value: "d1-bookmark-1" })), set: vi.fn() };
		createRequestScopedDb({
			config,
			isAuthenticated: true,
			isWrite: false,
			requirePrimary: true,
			cookies,
			url: new URL("https://example.com/public"),
		});

		expect(mocks.binding.withSession).toHaveBeenCalledWith("first-primary");
	});
});

describe("D1 request scoping query concurrency", () => {
	/** Statements the session received in its first round trip, while that trip is still pending. */
	async function firstRoundTrip(coalesce: boolean) {
		const trips: string[][] = [];
		let release!: () => void;
		const pending = new Promise<void>((resolve) => (release = resolve));
		const result = { success: true, results: [], meta: { changes: 0, last_row_id: 0 } };
		const statement = (sql: string) => {
			const stmt = {
				sql,
				bind: () => stmt,
				all: async () => {
					trips.push([sql]);
					await pending;
					return result;
				},
			};
			return stmt;
		};
		const session = {
			prepare: statement,
			batch: async (stmts: { sql: string }[]) => {
				trips.push(stmts.map((s) => s.sql));
				await pending;
				return stmts.map(() => result);
			},
			getBookmark: () => null,
		};
		mocks.binding.withSession.mockReturnValue(session as never);

		const scoped = createRequestScopedDb({
			config: { ...config, coalesce },
			isAuthenticated: false,
			isWrite: false,
			cookies: { get: vi.fn(), set: vi.fn() },
			url: new URL("https://example.com/"),
		})!;
		const reads = Promise.all([
			scoped.db.selectFrom("a").selectAll().execute(),
			scoped.db.selectFrom("b").selectAll().execute(),
		]);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const first = trips[0]?.length ?? 0;
		release();
		await reads;
		return { scoped, first };
	}

	it.each([false, true])(
		"reports multiple connections exactly when concurrent reads share a round trip (coalesce: %s)",
		async (coalesce) => {
			const { scoped, first } = await firstRoundTrip(coalesce);
			expect(first).toBeGreaterThan(0);
			expect(scoped.db.getExecutor().adapter.supportsMultipleConnections).toBe(first > 1);
		},
	);
});

describe("createCoalescingDialect", () => {
	const SESSION_GUARD_KEY = Symbol.for("emdash:d1-session-guard");
	const emptyResult = { success: true, results: [], meta: { changes: 0, last_row_id: 0 } };

	function makeStatement(sql: string) {
		const stmt = {
			sql,
			bind: () => stmt,
			all: vi.fn(async () => emptyResult),
		};
		return stmt;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		delete (globalThis as Record<symbol, unknown>)[SESSION_GUARD_KEY];
		mocks.binding.prepare.mockImplementation(makeStatement);
		mocks.binding.batch.mockImplementation(async (stmts: unknown[]) =>
			stmts.map(() => emptyResult),
		);
		mocks.session.prepare.mockImplementation(makeStatement);
		mocks.session.batch.mockImplementation(async (stmts: unknown[]) =>
			stmts.map(() => emptyResult),
		);
		mocks.binding.withSession.mockReturnValue(mocks.session);
	});

	it('uses a "first-unconstrained" session when session is "auto"', async () => {
		const db = new Kysely<Record<string, Record<string, unknown>>>({
			dialect: createCoalescingDialect({ binding: "DB", session: "auto" }),
		});
		await Promise.all([
			db.selectFrom("a").selectAll().execute(),
			db.selectFrom("b").selectAll().execute(),
		]);

		expect(mocks.binding.withSession).toHaveBeenCalledWith("first-unconstrained");
		expect(mocks.session.batch).toHaveBeenCalledTimes(1);
		expect(mocks.binding.batch).not.toHaveBeenCalled();
	});

	it('uses a "first-primary" session when session is "primary-first"', async () => {
		const db = new Kysely<Record<string, Record<string, unknown>>>({
			dialect: createCoalescingDialect({ binding: "DB", session: "primary-first" }),
		});
		await db.selectFrom("a").selectAll().execute();

		expect(mocks.binding.withSession).toHaveBeenCalledWith("first-primary");
		expect(mocks.session.prepare).toHaveBeenCalled();
		expect(mocks.binding.prepare).not.toHaveBeenCalled();
	});

	it.each([{ session: "disabled" as const }, {}])(
		"uses the raw binding without withSession when session is %o",
		async (sessionOpt) => {
			const db = new Kysely<Record<string, Record<string, unknown>>>({
				dialect: createCoalescingDialect({ binding: "DB", ...sessionOpt }),
			});
			await db.selectFrom("a").selectAll().execute();

			expect(mocks.binding.withSession).not.toHaveBeenCalled();
			expect(mocks.binding.prepare).toHaveBeenCalled();
		},
	);

	it("falls back to the raw binding when withSession is unavailable", async () => {
		const originalWithSession = mocks.binding.withSession;
		Reflect.set(mocks.binding, "withSession", undefined);
		try {
			const db = new Kysely<Record<string, Record<string, unknown>>>({
				dialect: createCoalescingDialect({ binding: "DB", session: "auto" }),
			});
			await db.selectFrom("a").selectAll().execute();

			expect(mocks.binding.prepare).toHaveBeenCalled();
			expect(mocks.session.prepare).not.toHaveBeenCalled();
		} finally {
			mocks.binding.withSession = originalWithSession;
		}
	});

	it("falls back to the raw binding when the session guard is broken", async () => {
		(globalThis as Record<symbol, unknown>)[SESSION_GUARD_KEY] = {
			isBroken: () => true,
			wrap: vi.fn(),
		};

		const db = new Kysely<Record<string, Record<string, unknown>>>({
			dialect: createCoalescingDialect({ binding: "DB", session: "auto" }),
		});
		await db.selectFrom("a").selectAll().execute();

		expect(mocks.binding.withSession).not.toHaveBeenCalled();
		expect(mocks.binding.prepare).toHaveBeenCalled();
	});
});
