import { Role, type RoleLevel } from "@emdash-cms/auth";
import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { injectCoreRoutes } from "../../../src/astro/integration/routes.js";
import { DELETE, GET, PUT } from "../../../src/astro/routes/api/admin/read-only.js";
import { EntryLockRepository } from "../../../src/database/repositories/entry-locks.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

type RouteContext = Parameters<typeof GET>[0];

const URL = "http://localhost/_emdash/api/admin/read-only";

function request(method: string, body?: string): Request {
	return new Request(URL, {
		method,
		headers:
			body === undefined ? {} : { "Content-Type": "application/json", "X-EmDash-Request": "1" },
		body,
	});
}

async function expectError(response: Response, status: number, code: string): Promise<void> {
	expect(response.status).toBe(status);
	const body = (await response.json()) as { error: { code: string } };
	expect(body.error.code).toBe(code);
}

async function data(response: Response) {
	expect(response.status).toBe(200);
	const body = (await response.json()) as { success: true; data: Record<string, unknown> };
	expect(body.success).toBe(true);
	return body.data;
}

it("registers the read-only route", () => {
	const routes: Array<{ pattern: string; entrypoint: string }> = [];
	injectCoreRoutes((route) => routes.push(route));
	expect(routes).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				pattern: "/_emdash/api/admin/read-only",
				entrypoint: expect.stringContaining("api/admin/read-only"),
			}),
		]),
	);
});

describeEachDialect("admin read-only route", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		await ctx.db
			.insertInto("users")
			.values({
				id: "admin-1",
				email: "admin@example.com",
				name: "Ada Admin",
				role: Role.ADMIN,
				email_verified: 1,
				avatar_url: null,
				data: null,
			})
			.execute();
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	function routeContext(
		req: Request,
		role: RoleLevel | null,
		tokenScopes?: string[],
	): RouteContext {
		return {
			request: req,
			locals: {
				emdash: { db: ctx.db, config: {} },
				user: role == null ? null : { id: "admin-1", role },
				tokenScopes,
			},
		} as unknown as RouteContext;
	}

	async function rowCount(): Promise<number> {
		const rows = await ctx.db
			.selectFrom("options")
			.select("name")
			.where("name", "=", READ_ONLY_OPTION)
			.execute();
		return rows.length;
	}

	it("requires an administrator, and the admin scope for a token", async () => {
		const calls = [
			() => GET(routeContext(request("GET"), null)),
			() => PUT(routeContext(request("PUT", "{}"), null)),
			() => DELETE(routeContext(request("DELETE"), null)),
		];
		for (const call of calls) await expectError(await call(), 401, "UNAUTHORIZED");

		for (const role of [Role.EDITOR, Role.AUTHOR]) {
			await expectError(await GET(routeContext(request("GET"), role)), 403, "FORBIDDEN");
			await expectError(await PUT(routeContext(request("PUT", "{}"), role)), 403, "FORBIDDEN");
			await expectError(await DELETE(routeContext(request("DELETE"), role)), 403, "FORBIDDEN");
		}

		const narrow = ["settings:manage", "content:write", "schema:write"];
		await expectError(
			await GET(routeContext(request("GET"), Role.ADMIN, narrow)),
			403,
			"INSUFFICIENT_SCOPE",
		);
		await expectError(
			await PUT(routeContext(request("PUT", "{}"), Role.ADMIN, narrow)),
			403,
			"INSUFFICIENT_SCOPE",
		);
		expect(await rowCount()).toBe(0);

		await ctx.db
			.insertInto("options")
			.values({ name: READ_ONLY_OPTION, value: JSON.stringify({ message: null }) })
			.execute();
		await expectError(
			await DELETE(routeContext(request("DELETE"), Role.ADMIN, narrow)),
			403,
			"INSUFFICIENT_SCOPE",
		);
		expect(await rowCount()).toBe(1);

		expect(
			(await data(await DELETE(routeContext(request("DELETE"), Role.ADMIN, ["admin"])))).enabled,
		).toBe(false);
		expect(
			(await data(await PUT(routeContext(request("PUT", "{}"), Role.ADMIN, ["admin"])))).enabled,
		).toBe(true);
	});

	it("rejects an invalid message", async () => {
		for (const body of [
			JSON.stringify({ message: "Frozen\u0007" }),
			JSON.stringify({ message: "x".repeat(501) }),
			JSON.stringify({ message: 42 }),
			"not json",
		]) {
			const response = await PUT(routeContext(request("PUT", body), Role.ADMIN));
			expect(response.status).toBe(400);
		}
		await expectError(
			await PUT(routeContext(request("PUT", JSON.stringify({ message: "a\u202Eb" })), Role.ADMIN)),
			400,
			"VALIDATION_ERROR",
		);
		expect(await rowCount()).toBe(0);
	});

	it("turns the mode on and off idempotently", async () => {
		const on = await data(await PUT(routeContext(request("PUT"), Role.ADMIN)));
		expect(on).toMatchObject({
			enabled: true,
			message: null,
			enabledBy: { id: "admin-1", name: "Ada Admin" },
			settled: true,
		});

		const message = "Moving to a new account.\nEditing reopens on the new site.";
		const again = await data(
			await PUT(routeContext(request("PUT", JSON.stringify({ message })), Role.ADMIN)),
		);
		expect(again).toMatchObject({ enabled: true, message, enabledAt: on.enabledAt, settled: true });
		const same = await data(
			await PUT(routeContext(request("PUT", JSON.stringify({ message })), Role.ADMIN)),
		);
		expect(same).toEqual(again);
		expect(await data(await GET(routeContext(request("GET"), Role.ADMIN)))).toEqual(again);
		expect(await rowCount()).toBe(1);

		const off = await data(await DELETE(routeContext(request("DELETE"), Role.ADMIN)));
		expect(off).toMatchObject({ enabled: false, message: null, enabledAt: null, enabledBy: null });
		expect(await data(await DELETE(routeContext(request("DELETE"), Role.ADMIN)))).toEqual(off);
		expect(await rowCount()).toBe(0);

		const audit = await ctx.db
			.selectFrom("audit_logs")
			.select("action")
			.where("resource_id", "=", READ_ONLY_OPTION)
			.execute();
		expect(audit.map((entry) => entry.action).toSorted()).toEqual([
			"site_read_only_disable",
			"site_read_only_enable",
			"site_read_only_enable",
		]);
	});

	it("lists open entries and leaves out a lease on a deleted entry", async () => {
		await sql`INSERT INTO ec_post (id, slug, title, locale) VALUES ('post-1', 'update', 'Quarterly product update', 'en')`.execute(
			ctx.db,
		);
		const locks = new EntryLockRepository(ctx.db);
		await locks.acquire({
			collection: "post",
			entryId: "post-1",
			userId: "admin-1",
			token: "t",
			leaseSeconds: 420,
		});
		await locks.acquire({
			collection: "post",
			entryId: "deleted",
			userId: "admin-1",
			token: "t",
			leaseSeconds: 420,
		});

		const status = await data(await GET(routeContext(request("GET"), Role.ADMIN)));
		expect(status.activeEditors).toEqual([
			{
				collection: "post",
				entryId: "post-1",
				locale: "en",
				title: "Quarterly product update",
				userId: "admin-1",
				userName: "Ada Admin",
				acquiredAt: expect.any(String),
			},
		]);
	});
});
