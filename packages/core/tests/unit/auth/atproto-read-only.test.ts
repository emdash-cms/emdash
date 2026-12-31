import { Role } from "@emdash-cms/auth";
import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as callback } from "../../../../auth-atproto/src/routes/callback.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import { failFirstInsertInto } from "../../utils/query-plugins.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

vi.mock("emdash/api/route-utils", () => import("../../../src/api/route-utils.js"));
vi.mock("../../../../auth-atproto/src/storage.js", () => ({
	getAtprotoStorage: async () => null,
}));
vi.mock("@emdash-cms/auth-atproto/oauth-client", () => ({
	getAtprotoOAuthClient: async () => ({
		callback: async (params: URLSearchParams) => ({ session: { did: params.get("code") } }),
	}),
	resolveAtprotoProfile: async (session: { did: string }) => ({
		displayName: session.did,
		handle: `${session.did.split(":").pop()}.example.com`,
	}),
}));

const CONFIG = {
	authProviders: [
		{ id: "atproto", config: { allowedDIDs: ["did:plc:linked", "did:plc:newcomer"] } },
	],
};

function redirect(url: string): Response {
	return new Response(null, { status: 302, headers: { Location: url } });
}

describe("AT Protocol callback while the site is read-only", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	async function freeze(): Promise<void> {
		await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, ${"{}"})`.execute(db);
	}

	async function signIn(did: string, database: Kysely<Database> = db) {
		const response = await callback({
			request: new Request(
				`http://localhost:4321/_emdash/api/auth/atproto/callback?code=${encodeURIComponent(did)}`,
			),
			locals: { emdash: { db: database, config: CONFIG } },
			session: { set: vi.fn(), regenerate: vi.fn(async () => {}) },
			redirect,
		} as unknown as Parameters<typeof callback>[0]);
		return response.headers.get("Location")?.split("&")[0];
	}

	async function linkedDids(): Promise<string[]> {
		const rows = await db
			.selectFrom("oauth_accounts")
			.select("provider_account_id")
			.orderBy("provider_account_id")
			.execute();
		return rows.map((row) => row.provider_account_id);
	}

	describe("after setup", () => {
		beforeEach(async () => {
			const adapter = createKyselyAdapter(db);
			const linked = await adapter.createUser({
				email: "linked@example.com",
				role: Role.EDITOR,
				emailVerified: true,
			});
			await adapter.createOAuthAccount({
				provider: "atproto",
				providerAccountId: "did:plc:linked",
				userId: linked.id,
			});
			await new OptionsRepository(db).set("emdash:setup_complete", true);
		});

		it("signs in a DID already linked to a user", async () => {
			await freeze();
			expect(await signIn("did:plc:linked")).toBe("/_emdash/admin");
		});

		it("doesn't sign up an allowed DID until the freeze ends", async () => {
			await freeze();
			expect(await signIn("did:plc:newcomer")).toBe("/_emdash/admin/login?error=site_read_only");
			expect(await linkedDids()).toEqual(["did:plc:linked"]);

			await db.deleteFrom("options").where("name", "=", READ_ONLY_OPTION).execute();
			expect(await signIn("did:plc:newcomer")).toBe("/_emdash/admin");
			expect(await linkedDids()).toEqual(["did:plc:linked", "did:plc:newcomer"]);
		});
	});

	it("doesn't link a first admin whose earlier account link failed", async () => {
		await new OptionsRepository(db).set("emdash:setup_state", { email: "owner@example.com" });
		const failingDb = db.withPlugin(failFirstInsertInto("oauth_accounts"));
		expect(await signIn("did:plc:linked", failingDb)).toBe(
			"/_emdash/admin/login?error=atproto_error",
		);
		await freeze();

		expect(await signIn("did:plc:linked")).toBe("/_emdash/admin/login?error=site_read_only");
		expect(await linkedDids()).toEqual([]);
	});
});
