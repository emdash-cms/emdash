// Only the exchange with the PDS is stubbed; the database is real.

import type { APIContext } from "astro";
import { runMigrations } from "emdash/db";
import { createDialect } from "emdash/db/sqlite";
import { runSetup } from "emdash/internal/setup";
import { Kysely } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@emdash-cms/auth-atproto/oauth-client", () => ({
	getAtprotoOAuthClient: async () => ({
		callback: async () => ({ session: { did: "did:plc:visitor" } }),
	}),
	resolveAtprotoProfile: async () => ({ displayName: "Visitor", handle: "visitor.example.com" }),
}));

import { GET as callback } from "../src/routes/callback.js";

type SetupDatabase = Parameters<typeof runSetup>[0];

let db: SetupDatabase;

beforeEach(async () => {
	db = new Kysely({ dialect: createDialect({ url: ":memory:" }) });
	await runMigrations(db);
});

afterEach(async () => {
	await db.destroy();
});

it("refuses a first sign-in on a site whose setup ran before its first request", async () => {
	await runSetup(db, {
		site: {
			seed: { version: "1", collections: [] },
			siteUrl: "http://localhost:4321",
			title: "Site",
			includeContent: false,
			externalAuth: false,
		},
		admin: { email: "admin@example.com" },
	});
	vi.spyOn(console, "error").mockImplementation(() => {});

	const response = await callback({
		request: new Request(
			"http://localhost:4321/_emdash/api/auth/atproto/callback?code=auth-code&state=state&iss=https%3A%2F%2Fpds.example.com",
		),
		locals: { emdash: { db, config: {} } },
		session: { set: vi.fn(), regenerate: vi.fn(async () => {}) },
		redirect: (url: string) => new Response(null, { status: 302, headers: { Location: url } }),
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub
	} as unknown as APIContext);

	expect(response.headers.get("Location")).toContain(
		"/_emdash/admin/login?error=signup_not_allowed",
	);
	expect(await db.selectFrom("users").select(["email", "role"]).execute()).toEqual([
		{ email: "admin@example.com", role: 50 },
	]);
	expect(await db.selectFrom("oauth_accounts").select("user_id").execute()).toEqual([]);
});
