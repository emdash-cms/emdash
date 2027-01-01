/**
 * Every auth-bearing cookie a core route sets is `__Host-` prefixed on HTTPS,
 * and the route that reads it still accepts a browser holding it under its
 * old, unprefixed name. The WordPress import cookies are the exception: the
 * import wizard's script reads them, so they keep their `/_emdash/` path.
 */

import { Role } from "@emdash-cms/auth";
import { createKyselyAdapter, type AuthTables } from "@emdash-cms/auth/adapters/kysely";
import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@emdash-cms/auth/passkey", async (importOriginal) => ({
	...(await importOriginal<typeof import("@emdash-cms/auth/passkey")>()),
	verifyRegistrationResponse: vi.fn(async () => ({
		credentialId: "credential-id",
		publicKey: new Uint8Array([1, 2, 3, 4]),
		algorithm: -7,
		counter: 0,
		deviceType: "singleDevice" as const,
		backedUp: false,
		transports: [],
	})),
}));

import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import {
	cookieHeader,
	createAstroCookies,
	parseSetCookies,
	type SetCookie,
} from "../../utils/astro-cookies.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const ORIGIN = "https://cms.example.com";

function redirect(location: string): Response {
	return new Response(null, { status: 302, headers: { Location: location } });
}

async function routeContext(
	db: Kysely<Database>,
	request: Request,
	extra: Record<string, unknown> = {},
) {
	const cookies = await createAstroCookies(request);
	const context = {
		params: {},
		url: new URL(request.url),
		request,
		cookies,
		redirect,
		session: { set: vi.fn(), regenerate: vi.fn(async () => {}) },
		locals: { emdash: { db, config: {} } },
		...extra,
	};
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the parts of an Astro context the routes read
	return { context: context as unknown as APIContext, cookies };
}

function withCookies(url: string, cookies: Record<string, string>, init: RequestInit = {}) {
	const headers = new Headers(init.headers);
	if (Object.keys(cookies).length) headers.set("cookie", cookieHeader(cookies));
	return new Request(url, { ...init, headers });
}

/** A cookie a route issued, and a way to present it to the route that reads it. */
interface Issued {
	name: string;
	value: string;
	set: SetCookie | undefined;
	accepts(cookies: Record<string, string>): Promise<boolean>;
}

interface Surface {
	name: string;
	httpOnly: boolean;
	sameSite: "Lax" | "Strict";
	issue(db: Kysely<Database>): Promise<Issued>;
}

const SURFACES: Surface[] = [
	{
		name: "OAuth state",
		httpOnly: true,
		sameSite: "Lax",
		async issue(db) {
			vi.resetModules();
			vi.doMock("virtual:emdash/env", () => ({
				env: {
					EMDASH_OAUTH_GITHUB_CLIENT_ID: "client-id",
					EMDASH_OAUTH_GITHUB_CLIENT_SECRET: "client-secret",
				},
			}));
			const { GET: start } = await import("../../../src/astro/routes/api/auth/oauth/[provider].js");
			const { GET: callback } =
				await import("../../../src/astro/routes/api/auth/oauth/[provider]/callback.js");

			const started = await routeContext(
				db,
				new Request(`${ORIGIN}/_emdash/api/auth/oauth/github`),
				{ params: { provider: "github" } },
			);
			const response = await start(started.context);
			const state = new URL(response.headers.get("Location") ?? "").searchParams.get("state")!;
			const name = `emdash_oauth_state_${state.slice(0, 16)}`;
			return {
				name,
				value: state,
				set: parseSetCookies(started.cookies.headers()).get(`__Host-${name}`),
				async accepts(cookies) {
					const finished = await routeContext(
						db,
						withCookies(
							`${ORIGIN}/_emdash/api/auth/oauth/github/callback?code=code&state=${state}`,
							cookies,
						),
						{ params: { provider: "github" } },
					);
					const location = (await callback(finished.context)).headers.get("Location");
					return location === "/_emdash/admin";
				},
			};
		},
	},
	{
		name: "setup nonce",
		httpOnly: true,
		sameSite: "Strict",
		async issue(db) {
			const { POST: postAdmin } = await import("../../../src/astro/routes/api/setup/admin.js");
			const { POST: postVerify } =
				await import("../../../src/astro/routes/api/setup/admin-verify.js");

			const started = await routeContext(
				db,
				new Request(`${ORIGIN}/_emdash/api/setup/admin`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ email: "admin@example.com", name: "Admin" }),
				}),
			);
			expect((await postAdmin(started.context)).status).toBe(200);
			const set = parseSetCookies(started.cookies.headers()).get("__Host-emdash_setup_nonce");
			return {
				name: "emdash_setup_nonce",
				value: set?.value ?? "",
				set,
				async accepts(cookies) {
					const finished = await routeContext(
						db,
						withCookies(`${ORIGIN}/_emdash/api/setup/admin/verify`, cookies, {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({
								credential: {
									id: "credential-id",
									rawId: "credential-id",
									type: "public-key",
									response: { clientDataJSON: "AA", attestationObject: "AA" },
								},
							}),
						}),
					);
					return (await postVerify(finished.context)).status === 200;
				},
			};
		},
	},
];

describe("auth cookies set by core routes", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = input instanceof Request ? input.url : String(input);
				if (url === "https://github.com/login/oauth/access_token") {
					return Response.json({ access_token: "access-token" });
				}
				if (url === "https://api.github.com/user") {
					return Response.json({
						id: 1,
						login: "member",
						name: "Member",
						email: "member@example.com",
						avatar_url: "https://avatars.githubusercontent.com/u/1",
					});
				}
				throw new Error(`Unexpected fetch: ${url}`);
			}),
		);
	});

	afterEach(async () => {
		vi.unstubAllGlobals();
		vi.doUnmock("virtual:emdash/env");
		vi.resetModules();
		await teardownTestDatabase(db);
	});

	async function signInMember() {
		await new OptionsRepository(db).set("emdash:setup_complete", true);
		await createKyselyAdapter(db as unknown as Kysely<AuthTables>).createUser({
			email: "member@example.com",
			role: Role.CONTRIBUTOR,
			emailVerified: true,
		});
	}

	it.each(SURFACES)("sets the $name cookie under __Host- on HTTPS", async (surface) => {
		const issued = await surface.issue(db);

		expect(issued.set?.value).toBeTruthy();
		expect(issued.set?.attributes).toMatchObject({
			path: "/",
			secure: true,
			samesite: surface.sameSite,
		});
		expect(issued.set?.attributes.domain).toBeUndefined();
		expect(issued.set?.attributes.httponly).toBe(surface.httpOnly ? true : undefined);
	});

	it.each(SURFACES)("accepts the $name cookie under its old name only", async (surface) => {
		if (surface.name === "OAuth state") await signInMember();
		const issued = await surface.issue(db);

		expect(await issued.accepts({})).toBe(false);
		expect(await issued.accepts({ [issued.name]: issued.value })).toBe(true);
	});
});

describe("WordPress import cookies", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("keep their names and the /_emdash/ path, readable by the import wizard", async () => {
		const { GET } =
			await import("../../../src/astro/routes/api/import/wordpress-plugin/callback.js");
		const callbackUrl = `${ORIGIN}/_emdash/api/import/wordpress-plugin/callback?state=abc&site_url=https%3A%2F%2Fwp.test&user_login=admin&password=app-password`;
		const locals = { emdash: { db, config: {} }, user: { id: "user-1", role: Role.ADMIN } };
		const started = await routeContext(
			db,
			withCookies(callbackUrl, { emdash_wp_auth_state: "abc" }),
			{ locals },
		);

		const response = await GET(started.context);

		expect(response.headers.get("Location")).toBe("/_emdash/admin/import/wordpress?auth=success");
		const set = parseSetCookies(started.cookies.headers());
		expect([...set.keys()].toSorted()).toEqual(["emdash_wp_auth", "emdash_wp_auth_state"]);
		expect(set.get("emdash_wp_auth")?.attributes).toEqual({
			path: "/_emdash/",
			"max-age": "300",
			secure: true,
			samesite: "Lax",
		});
	});
});
