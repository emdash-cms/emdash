import { createInviteToken, Role } from "@emdash-cms/auth";
import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as start } from "../../../src/astro/routes/api/auth/oauth/[provider].js";
import { GET as callback } from "../../../src/astro/routes/api/auth/oauth/[provider]/callback.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const GITHUB_IDS: Record<string, number> = { linked: 1, existing: 2, newcomer: 3, invitee: 4 };
const TOKEN_PATTERN = /token=([a-zA-Z0-9_-]+)/;

function redirect(url: string): Response {
	return new Response(null, { status: 302, headers: { Location: url } });
}

describe("OAuth callback while the site is read-only", () => {
	let db: Kysely<Database>;
	let adminId: string;

	beforeEach(async () => {
		db = await setupTestDatabase();
		vi.stubEnv("EMDASH_OAUTH_GITHUB_CLIENT_ID", "client-id");
		vi.stubEnv("EMDASH_OAUTH_GITHUB_CLIENT_SECRET", "client-secret");
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = input instanceof Request ? input.url : String(input);
				if (url === "https://github.com/login/oauth/access_token") {
					const code = init?.body instanceof URLSearchParams ? init.body.get("code") : null;
					return Response.json({ access_token: code });
				}
				if (url === "https://api.github.com/user") {
					const login =
						new Headers(init?.headers).get("Authorization")?.replace("Bearer ", "") ?? "";
					return Response.json({
						id: GITHUB_IDS[login],
						login,
						name: login,
						email: `${login}@example.com`,
						avatar_url: `https://avatars.example.com/${login}.png`,
					});
				}
				throw new Error(`Unexpected fetch: ${url}`);
			}),
		);
		vi.spyOn(console, "error").mockImplementation(() => {});

		const adapter = createKyselyAdapter(db);
		const admin = await adapter.createUser({
			email: "admin@example.com",
			role: Role.ADMIN,
			emailVerified: true,
		});
		adminId = admin.id;
		const linked = await adapter.createUser({
			email: "linked@example.com",
			role: Role.EDITOR,
			emailVerified: true,
		});
		await adapter.createOAuthAccount({
			provider: "github",
			providerAccountId: String(GITHUB_IDS.linked),
			userId: linked.id,
		});
		await adapter.createUser({
			email: "existing@example.com",
			role: Role.AUTHOR,
			emailVerified: true,
		});
		await db
			.insertInto("allowed_domains")
			.values({ domain: "example.com", default_role: Role.CONTRIBUTOR, enabled: 1 })
			.execute();
		await new OptionsRepository(db).set("emdash:setup_complete", true);
	});

	afterEach(async () => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	async function freeze(): Promise<void> {
		await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, ${"{}"})`.execute(db);
	}

	async function signIn(login: string, inviteToken?: string): Promise<string | undefined> {
		const locals = { emdash: { db, config: {} } };
		const jar = new Map<string, string>();
		const cookies = {
			get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
			set: (name: string, value: string) => jar.set(name, value),
			delete: (name: string) => jar.delete(name),
		};
		const query = inviteToken ? `?invite=${inviteToken}` : "";
		const started = await start({
			params: { provider: "github" },
			request: new Request(`http://localhost:4321/_emdash/api/auth/oauth/github${query}`),
			locals,
			cookies,
			redirect,
		} as unknown as Parameters<typeof start>[0]);
		const state = new URL(started.headers.get("Location") ?? "").searchParams.get("state");
		const response = await callback({
			params: { provider: "github" },
			request: new Request(
				`http://localhost:4321/_emdash/api/auth/oauth/github/callback?code=${login}&state=${state}`,
			),
			locals,
			cookies,
			session: { set: vi.fn(), regenerate: vi.fn(async () => {}) },
			redirect,
		} as unknown as Parameters<typeof callback>[0]);
		return response.headers.get("Location")?.split("&")[0];
	}

	async function invite(email: string): Promise<string> {
		const { url } = await createInviteToken(
			{ baseUrl: "https://example.com/_emdash" },
			createKyselyAdapter(db),
			email,
			Role.AUTHOR,
			adminId,
		);
		const token = url.match(TOKEN_PATTERN)?.[1];
		if (!token) throw new Error("no invite token");
		return token;
	}

	async function accounts(): Promise<string[]> {
		const rows = await db
			.selectFrom("oauth_accounts")
			.select("provider_account_id")
			.orderBy("provider_account_id")
			.execute();
		return rows.map((row) => row.provider_account_id);
	}

	it("signs in an account already linked to the provider", async () => {
		await freeze();
		expect(await signIn("linked")).toBe("/_emdash/admin");
	});

	it("doesn't link the provider account to an existing user with the same email", async () => {
		await freeze();
		expect(await signIn("existing")).toBe("/_emdash/admin/login?error=site_read_only");
		expect(await accounts()).toEqual(["1"]);
	});

	it("doesn't sign up a new user from an allowed domain", async () => {
		await freeze();
		expect(await signIn("newcomer")).toBe("/_emdash/admin/login?error=site_read_only");
		const emails = await db.selectFrom("users").select("email").execute();
		expect(emails.map((row) => row.email)).not.toContain("newcomer@example.com");
	});

	it("doesn't complete an invite, and leaves it usable after the freeze", async () => {
		const token = await invite("invitee@example.com");
		await freeze();
		expect(await signIn("invitee", token)).toBe("/_emdash/admin/login?error=site_read_only");
		expect(await accounts()).toEqual(["1"]);

		await db.deleteFrom("options").where("name", "=", READ_ONLY_OPTION).execute();
		expect(await signIn("invitee", token)).toBe("/_emdash/admin");
		expect(await accounts()).toEqual(["1", "4"]);
	});

	it("links and signs up as before when the site isn't read-only", async () => {
		expect(await signIn("existing")).toBe("/_emdash/admin");
		expect(await signIn("newcomer")).toBe("/_emdash/admin");
		expect(await accounts()).toEqual(["1", "2", "3"]);
	});
});
