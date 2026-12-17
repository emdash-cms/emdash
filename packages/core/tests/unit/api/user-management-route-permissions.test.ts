import { Role, type RoleLevel } from "@emdash-cms/auth";
import type { APIRoute } from "astro";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as allowedDomain from "../../../src/astro/routes/api/admin/allowed-domains/[domain].js";
import * as allowedDomains from "../../../src/astro/routes/api/admin/allowed-domains/index.js";
import * as apiToken from "../../../src/astro/routes/api/admin/api-tokens/[id].js";
import * as apiTokens from "../../../src/astro/routes/api/admin/api-tokens/index.js";
import * as oauthClient from "../../../src/astro/routes/api/admin/oauth-clients/[id].js";
import * as oauthClients from "../../../src/astro/routes/api/admin/oauth-clients/index.js";
import * as disableUser from "../../../src/astro/routes/api/admin/users/[id]/disable.js";
import * as enableUser from "../../../src/astro/routes/api/admin/users/[id]/enable.js";
import * as user from "../../../src/astro/routes/api/admin/users/[id]/index.js";
import * as sendRecovery from "../../../src/astro/routes/api/admin/users/[id]/send-recovery.js";
import * as users from "../../../src/astro/routes/api/admin/users/index.js";
import * as invite from "../../../src/astro/routes/api/auth/invite/index.js";
import type { Database } from "../../../src/database/types.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

interface RouteCase {
	name: string;
	handler: APIRoute;
	method: string;
	path: string;
	params?: Record<string, string>;
	body?: unknown;
	/** What an Admin gets past the permission check: the list, or the route's own 400 or 404. */
	adminStatus: number;
}

const ROUTES: RouteCase[] = [
	{ name: "GET users", handler: users.GET, method: "GET", path: "admin/users", adminStatus: 200 },
	{
		name: "GET user",
		handler: user.GET,
		method: "GET",
		path: "admin/users/missing",
		params: { id: "missing" },
		adminStatus: 404,
	},
	{
		name: "PUT user",
		handler: user.PUT,
		method: "PUT",
		path: "admin/users/missing",
		params: { id: "missing" },
		body: { name: "Renamed" },
		adminStatus: 404,
	},
	{
		name: "disable user",
		handler: disableUser.POST,
		method: "POST",
		path: "admin/users/missing/disable",
		params: { id: "missing" },
		adminStatus: 404,
	},
	{
		name: "enable user",
		handler: enableUser.POST,
		method: "POST",
		path: "admin/users/missing/enable",
		params: { id: "missing" },
		adminStatus: 404,
	},
	{
		name: "send recovery link",
		handler: sendRecovery.POST,
		method: "POST",
		path: "admin/users/missing/send-recovery",
		params: { id: "missing" },
		adminStatus: 404,
	},
	{
		name: "create invite",
		handler: invite.POST,
		method: "POST",
		path: "auth/invite",
		body: {},
		adminStatus: 400,
	},
	{
		name: "GET allowed domains",
		handler: allowedDomains.GET,
		method: "GET",
		path: "admin/allowed-domains",
		adminStatus: 200,
	},
	{
		name: "POST allowed domain",
		handler: allowedDomains.POST,
		method: "POST",
		path: "admin/allowed-domains",
		body: {},
		adminStatus: 400,
	},
	{
		name: "PATCH allowed domain",
		handler: allowedDomain.PATCH,
		method: "PATCH",
		path: "admin/allowed-domains/example.com",
		params: { domain: "example.com" },
		body: { enabled: false },
		adminStatus: 404,
	},
	{
		name: "DELETE allowed domain",
		handler: allowedDomain.DELETE,
		method: "DELETE",
		path: "admin/allowed-domains/example.com",
		params: { domain: "example.com" },
		adminStatus: 404,
	},
	{
		name: "GET API tokens",
		handler: apiTokens.GET,
		method: "GET",
		path: "admin/api-tokens",
		adminStatus: 200,
	},
	{
		name: "POST API token",
		handler: apiTokens.POST,
		method: "POST",
		path: "admin/api-tokens",
		body: {},
		adminStatus: 400,
	},
	{
		name: "DELETE API token",
		handler: apiToken.DELETE,
		method: "DELETE",
		path: "admin/api-tokens/missing",
		params: { id: "missing" },
		adminStatus: 404,
	},
	{
		name: "GET OAuth clients",
		handler: oauthClients.GET,
		method: "GET",
		path: "admin/oauth-clients",
		adminStatus: 200,
	},
	{
		name: "POST OAuth client",
		handler: oauthClients.POST,
		method: "POST",
		path: "admin/oauth-clients",
		body: {},
		adminStatus: 400,
	},
	{
		name: "GET OAuth client",
		handler: oauthClient.GET,
		method: "GET",
		path: "admin/oauth-clients/missing",
		params: { id: "missing" },
		adminStatus: 404,
	},
	{
		name: "PUT OAuth client",
		handler: oauthClient.PUT,
		method: "PUT",
		path: "admin/oauth-clients/missing",
		params: { id: "missing" },
		body: { name: "Renamed" },
		adminStatus: 404,
	},
	{
		name: "DELETE OAuth client",
		handler: oauthClient.DELETE,
		method: "DELETE",
		path: "admin/oauth-clients/missing",
		params: { id: "missing" },
		adminStatus: 404,
	},
];

const BELOW_ADMIN = Object.entries(Role).filter(([, level]) => level < Role.ADMIN);

describe("user, invite, allowed domain, API token and OAuth client routes", () => {
	let db: Kysely<Database>;

	beforeAll(async () => {
		db = await setupTestDatabase();
	});

	afterAll(async () => {
		await teardownTestDatabase(db);
	});

	function call(route: RouteCase, role: RoleLevel) {
		const url = new URL(`/_emdash/api/${route.path}`, "https://site.example.com");
		const request = new Request(url, {
			method: route.method,
			headers: { "Content-Type": "application/json" },
			...(route.body === undefined ? {} : { body: JSON.stringify(route.body) }),
		});
		const context = {
			url,
			request,
			params: route.params ?? {},
			locals: {
				emdash: { db, config: { siteUrl: url.origin } },
				user: { id: "caller", role },
			},
		};
		return route.handler(context as unknown as Parameters<APIRoute>[0]);
	}

	describe.each(ROUTES)("$name", (route) => {
		it.each(BELOW_ADMIN)("refuses %s", async (_name, role) => {
			const response = await call(route, role);
			expect(response.status).toBe(403);
			await expect(response.json()).resolves.toMatchObject({ error: { code: "FORBIDDEN" } });
		});

		it("admits ADMIN", async () => {
			const response = await call(route, Role.ADMIN);
			expect(response.status).toBe(route.adminStatus);
		});
	});
});
