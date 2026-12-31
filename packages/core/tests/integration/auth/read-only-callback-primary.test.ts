import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Role } from "@emdash-cms/auth";
import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { GET as atprotoCallback } from "../../../../auth-atproto/src/routes/callback.js";
import { GET as oauthStart } from "../../../src/astro/routes/api/auth/oauth/[provider].js";
import { GET as oauthCallback } from "../../../src/astro/routes/api/auth/oauth/[provider]/callback.js";
import { runMigrations } from "../../../src/database/migrations/runner.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database as DatabaseSchema } from "../../../src/database/types.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { runWithContext } from "../../../src/request-context.js";
import { freezeSite } from "../../utils/read-only.js";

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
	authProviders: [{ id: "atproto", config: { allowedDIDs: ["did:plc:newcomer"] } }],
};

function redirect(url: string): Response {
	return new Response(null, { status: 302, headers: { Location: url } });
}

function openDb(path: string): Kysely<DatabaseSchema> {
	return new Kysely<DatabaseSchema>({
		dialect: new SqliteDialect({ database: new Database(path) }),
	});
}

/**
 * The request's scoped db reads a replica that hasn't seen the freeze yet,
 * as a D1 session on an anonymous GET can.
 */
describe("sign-in callbacks read read-only mode on the primary database", () => {
	let directory: string;
	let primary: Kysely<DatabaseSchema>;
	let replica: Kysely<DatabaseSchema>;
	let runtime: EmDashRuntime;

	beforeEach(async () => {
		directory = mkdtempSync(join(tmpdir(), "emdash-read-only-callback-"));
		const primaryPath = join(directory, "primary.db");
		const replicaPath = join(directory, "replica.db");
		const setup = openDb(primaryPath);
		await runMigrations(setup);
		await setup
			.insertInto("allowed_domains")
			.values({ domain: "example.com", default_role: Role.CONTRIBUTOR, enabled: 1 })
			.execute();
		await new OptionsRepository(setup).set("emdash:setup_complete", true);
		await setup.destroy();
		copyFileSync(primaryPath, replicaPath);

		primary = openDb(primaryPath);
		replica = openDb(replicaPath);
		await freezeSite(primary);
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.stubEnv("EMDASH_OAUTH_GITHUB_CLIENT_ID", "client-id");
		vi.stubEnv("EMDASH_OAUTH_GITHUB_CLIENT_SECRET", "client-secret");
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = input instanceof Request ? input.url : String(input);
				if (url === "https://github.com/login/oauth/access_token") {
					return Response.json({ access_token: "token" });
				}
				if (url === "https://api.github.com/user") {
					return Response.json({
						id: 3,
						login: "newcomer",
						name: "Newcomer",
						email: "newcomer@example.com",
						avatar_url: "https://avatars.example.com/newcomer.png",
					});
				}
				throw new Error(`Unexpected fetch: ${url}`);
			}),
		);

		runtime = await EmDashRuntime.create({
			config: {
				database: {
					entrypoint: `test-read-only-callback-${randomUUID()}`,
					config: {},
					type: "sqlite",
				},
			},
			plugins: [],
			createDialect: () => new SqliteDialect({ database: new Database(primaryPath) }),
			createStorage: null,
			sandboxEnabled: false,
			sandboxedPluginEntries: [],
			createSandboxRunner: null,
		});
	});

	afterEach(async () => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		await runtime.stopCron();
		await runtime.db.destroy();
		await primary.destroy();
		await replica.destroy();
		rmSync(directory, { recursive: true, force: true });
	});

	function inRequest<T>(fn: () => Promise<T>): Promise<T> {
		return runWithContext({ editMode: false, db: replica }, fn);
	}

	function locals() {
		return {
			emdash: {
				get db() {
					return runtime.db;
				},
				config: CONFIG,
				isSiteReadOnlyOnPrimary: runtime.isSiteReadOnlyOnPrimary.bind(runtime),
			},
		};
	}

	async function userEmails(): Promise<string[]> {
		const rows = await replica.selectFrom("users").select("email").orderBy("email").execute();
		return rows.map((row) => row.email);
	}

	it("refuses an OAuth sign-up", async () => {
		const location = await inRequest(async () => {
			const requestLocals = locals();
			const jar = new Map<string, string>();
			const cookies = {
				get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
				set: (name: string, value: string) => jar.set(name, value),
				delete: (name: string) => jar.delete(name),
			};
			const started = await oauthStart({
				params: { provider: "github" },
				request: new Request("http://localhost:4321/_emdash/api/auth/oauth/github"),
				locals: requestLocals,
				cookies,
				redirect,
			} as unknown as Parameters<typeof oauthStart>[0]);
			const state = new URL(started.headers.get("Location") ?? "").searchParams.get("state");
			const response = await oauthCallback({
				params: { provider: "github" },
				request: new Request(
					`http://localhost:4321/_emdash/api/auth/oauth/github/callback?code=newcomer&state=${state}`,
				),
				locals: requestLocals,
				cookies,
				session: { set: vi.fn(), regenerate: vi.fn(async () => {}) },
				redirect,
			} as unknown as Parameters<typeof oauthCallback>[0]);
			return response.headers.get("Location")?.split("&")[0];
		});

		expect(location).toBe("/_emdash/admin/login?error=site_read_only");
		expect(await userEmails()).toEqual([]);
	});

	it("refuses an AT Protocol sign-up", async () => {
		const location = await inRequest(async () => {
			const response = await atprotoCallback({
				request: new Request(
					"http://localhost:4321/_emdash/api/auth/atproto/callback?code=did%3Aplc%3Anewcomer",
				),
				locals: locals(),
				session: { set: vi.fn(), regenerate: vi.fn(async () => {}) },
				redirect,
			} as unknown as Parameters<typeof atprotoCallback>[0]);
			return response.headers.get("Location")?.split("&")[0];
		});

		expect(location).toBe("/_emdash/admin/login?error=site_read_only");
		expect(await createKyselyAdapter(replica).getOAuthAccount("atproto", "did:plc:newcomer")).toBe(
			null,
		);
	});
});
