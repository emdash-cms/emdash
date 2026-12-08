import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
import type { Kysely } from "kysely";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { clearSetupComplete } from "../../../src/api/setup-state.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

vi.mock("virtual:emdash/config", () => ({ default: {} }));
vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

type SetupMiddleware = (
	context: unknown,
	next: () => Promise<Response>,
) => Promise<Response> | Response;

let setupOnRequest: SetupMiddleware;
let getSetupStatus: (context: unknown) => Promise<Response>;

beforeAll(async () => {
	({ onRequest: setupOnRequest } = (await import("../../../src/astro/middleware/setup.js")) as {
		onRequest: SetupMiddleware;
	});
	({ GET: getSetupStatus } = (await import("../../../src/astro/routes/api/setup/status.js")) as {
		GET: (context: unknown) => Promise<Response>;
	});
});

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const SETUP_ONLY_PATHS = [
	"/_emdash/api/setup",
	"/_emdash/api/setup/",
	"/_emdash/api/setup/admin",
	"/_emdash/api/setup/admin/verify",
];
const STILL_REACHABLE_PATHS = [
	"/_emdash/api/setup/status",
	"/_emdash/api/setup/dev-bypass",
	"/_emdash/api/setup/dev-reset",
];

describeEachDialect("setup routes after setup", (dialect) => {
	let ctx: DialectTestContext;
	let db: Kysely<Database>;

	function context(pathname: string, method = "GET") {
		const url = new URL(`http://localhost${pathname}`);
		return {
			url,
			request: new Request(url, { method }),
			locals: { emdash: { db, config: {} } },
			redirect: (location: string) =>
				new Response(null, { status: 302, headers: { Location: location } }),
		};
	}

	async function run(pathname: string, method = "GET") {
		const next = vi.fn(async () => new Response("route"));
		const response = await setupOnRequest(context(pathname, method), next);
		return { response, next };
	}

	async function completeSetup() {
		await new OptionsRepository(db).set("emdash:setup_complete", true);
		await createKyselyAdapter(db).createUser({
			email: "admin@example.com",
			name: "Admin",
			role: 50,
			emailVerified: true,
		});
	}

	beforeEach(async () => {
		clearSetupComplete();
		ctx = await setupForDialect(dialect);
		db = ctx.db;
	});

	afterEach(async () => {
		clearSetupComplete();
		await teardownForDialect(ctx);
	});

	it("passes setup requests to the routes while setup is in progress", async () => {
		await run("/_emdash/admin");
		for (const pathname of SETUP_ONLY_PATHS) {
			const { next } = await run(pathname, "POST");
			expect(next, pathname).toHaveBeenCalledOnce();
		}
	});

	it("answers 404 for every method once an admin page has seen setup complete", async () => {
		await completeSetup();
		const admin = await run("/_emdash/admin");
		expect(admin.next).toHaveBeenCalledOnce();

		for (const pathname of SETUP_ONLY_PATHS) {
			for (const method of METHODS) {
				const { response, next } = await run(pathname, method);
				expect(response.status, `${method} ${pathname}`).toBe(404);
				expect(next).not.toHaveBeenCalled();
			}
		}
	});

	it("answers 404 once the setup status check has seen setup complete", async () => {
		await completeSetup();
		const status = await getSetupStatus(context("/_emdash/api/setup/status"));
		expect(await status.json()).toMatchObject({ data: { needsSetup: false } });

		const { response } = await run("/_emdash/api/setup", "POST");
		expect(response.status).toBe(404);
	});

	it("keeps the status probe and development routes reachable after setup", async () => {
		await completeSetup();
		await run("/_emdash/admin");

		for (const pathname of STILL_REACHABLE_PATHS) {
			const { next } = await run(pathname);
			expect(next, pathname).toHaveBeenCalledOnce();
		}
	});

	it("keeps the admin step reachable when setup is flagged complete with no users", async () => {
		await new OptionsRepository(db).set("emdash:setup_complete", true);
		await run("/_emdash/admin");
		await getSetupStatus(context("/_emdash/api/setup/status"));

		const { next } = await run("/_emdash/api/setup/admin", "POST");
		expect(next).toHaveBeenCalledOnce();
	});

	it("reopens the setup routes when a later check finds no users", async () => {
		await completeSetup();
		await run("/_emdash/admin");
		expect((await run("/_emdash/api/setup/admin", "POST")).response.status).toBe(404);

		await db.deleteFrom("users").execute();
		const admin = await run("/_emdash/admin");
		expect(admin.response.status).toBe(302);

		const { next } = await run("/_emdash/api/setup/admin", "POST");
		expect(next).toHaveBeenCalledOnce();
	});

	it("answers 404 without a database query", async () => {
		await completeSetup();
		await run("/_emdash/admin");

		const { next, response } = await setupWithoutDb("/_emdash/api/setup", "POST");
		expect(response.status).toBe(404);
		expect(next).not.toHaveBeenCalled();
	});

	async function setupWithoutDb(pathname: string, method: string) {
		const next = vi.fn(async () => new Response("route"));
		const request = { ...context(pathname, method), locals: {} };
		const response = await setupOnRequest(request, next);
		return { response, next };
	}
});
