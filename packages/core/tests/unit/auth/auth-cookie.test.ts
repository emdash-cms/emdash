import { describe, expect, it } from "vitest";

import {
	adoptUnprefixedSessionCookie,
	deleteAuthCookie,
	getAuthCookie,
	hostSessionCookieSettings,
	publicOriginIsHttps,
	resolveSessionCookie,
	setAuthCookie,
	type AuthCookie,
} from "../../../src/auth/auth-cookie.js";
import {
	cookieHeader,
	createAstroCookies,
	createAstroSession,
	parseSetCookies,
} from "../../utils/astro-cookies.js";

const COOKIE: AuthCookie = { name: "emdash_test", sameSite: "strict", unprefixedPath: "/_emdash/" };

async function jar(cookies: Record<string, string> = {}) {
	const headers = new Headers();
	if (Object.keys(cookies).length) headers.set("cookie", cookieHeader(cookies));
	return createAstroCookies(new Request("https://example.test/", { headers }));
}

describe("getAuthCookie", () => {
	it.each([
		["HTTPS", true, "new name only", { "__Host-emdash_test": "new" }, "new"],
		["HTTPS", true, "old name only", { emdash_test: "old" }, "old"],
		["HTTPS", true, "both names", { "__Host-emdash_test": "new", emdash_test: "old" }, "new"],
		["HTTPS", true, "neither name", {}, undefined],
		["HTTP", false, "new name only", { "__Host-emdash_test": "new" }, "new"],
		["HTTP", false, "old name only", { emdash_test: "old" }, "old"],
		["HTTP", false, "both names", { "__Host-emdash_test": "new", emdash_test: "old" }, "new"],
		["HTTP", false, "neither name", {}, undefined],
	])("on %s with %s reads %s", async (_scheme, secure, _case, cookies, expected) => {
		expect(getAuthCookie(await jar(cookies), COOKIE, secure)).toBe(expected);
	});
});

describe("setAuthCookie", () => {
	it.each([
		[
			"HTTPS",
			true,
			"__Host-emdash_test",
			{ path: "/", secure: true, httponly: true, samesite: "Strict", "max-age": "60" },
		],
		[
			"HTTP",
			false,
			"emdash_test",
			{ path: "/_emdash/", httponly: true, samesite: "Strict", "max-age": "60" },
		],
	])("on %s sets %s", async (_scheme, secure, name, attributes) => {
		const cookies = await jar();
		setAuthCookie(cookies, COOKIE, secure, "value", 60);

		const set = parseSetCookies(cookies.headers());
		expect([...set.keys()]).toEqual([name]);
		expect(set.get(name)).toEqual({ value: "value", attributes });
		expect(set.get(name)?.attributes.domain).toBeUndefined();
	});

	it("leaves out HttpOnly only for a cookie a script reads", async () => {
		const cookies = await jar();
		setAuthCookie(cookies, { ...COOKIE, httpOnly: false }, true, "value");

		expect(parseSetCookies(cookies.headers()).get("__Host-emdash_test")?.attributes).toEqual({
			path: "/",
			secure: true,
			samesite: "Strict",
		});
	});
});

describe("deleteAuthCookie", () => {
	it("clears the prefixed and the unprefixed cookie, each where it was set", async () => {
		const cookies = await jar({ "__Host-emdash_test": "new", emdash_test: "old" });
		deleteAuthCookie(cookies, COOKIE);

		const set = parseSetCookies(cookies.headers());
		expect(set.get("__Host-emdash_test")?.attributes).toMatchObject({ path: "/", secure: true });
		expect(set.get("emdash_test")?.attributes).toMatchObject({ path: "/_emdash/" });
		for (const cookie of set.values()) expect(cookie.attributes.expires).toBeDefined();
		expect(getAuthCookie(cookies, COOKIE, true)).toBeUndefined();
	});

	it("clears a cookie whose name already has the prefix with Secure", async () => {
		const prefixed: AuthCookie = { name: "__Host-custom_preview", sameSite: "lax" };
		const cookies = await jar({ "__Host-custom_preview": "token" });
		deleteAuthCookie(cookies, prefixed);

		const headers = [...cookies.headers()];
		expect(headers).toHaveLength(1);
		expect(parseSetCookies(headers).get("__Host-custom_preview")?.attributes).toMatchObject({
			path: "/",
			secure: true,
		});
	});
});

describe("hostSessionCookieSettings", () => {
	const renamed = { name: "__Host-astro-session", secure: true };
	it.each([
		["no session config", undefined, "build", renamed],
		[
			"a cookie object without a name",
			{ cookie: { sameSite: "strict" as const } },
			"build",
			renamed,
		],
		["a root path", { cookie: { path: "/" } }, "build", renamed],
		["astro dev", undefined, "dev", undefined],
		["disabled sessions", false as const, "build", undefined],
		["a string cookie name", { cookie: "custom" }, "build", undefined],
		["an object cookie name", { cookie: { name: "custom" } }, "build", undefined],
		["a cookie domain", { cookie: { domain: "example.test" } }, "build", undefined],
		["a narrower path", { cookie: { path: "/blog" } }, "build", undefined],
		["secure turned off", { cookie: { secure: false } }, "build", undefined],
	])("with %s", (_case, session, command, expected) => {
		expect(hostSessionCookieSettings(session, command)).toEqual(expected);
	});
});

describe("resolveSessionCookie", () => {
	it("carries over the unprefixed cookie only when EmDash renamed it", () => {
		const renamed = { cookie: { name: "__Host-astro-session", secure: true, maxAge: 600 } };
		expect(resolveSessionCookie(renamed, true)).toEqual({
			name: "__Host-astro-session",
			carryOver: { from: "astro-session", maxAge: 600 },
		});
		expect(resolveSessionCookie(renamed, false)).toEqual({ name: "__Host-astro-session" });
		expect(resolveSessionCookie({ cookie: { name: "custom" } }, true)).toEqual({ name: "custom" });
		expect(resolveSessionCookie(undefined, false)).toEqual({ name: "astro-session" });
	});
});

describe("adoptUnprefixedSessionCookie", () => {
	const NAME = "__Host-astro-session";
	const CARRY_OVER = { from: "astro-session" };
	const OLD_ID = "3b241101-e2bb-4255-8caf-4136c566a962";
	const NEW_ID = "6fa459ea-ee8a-4ca4-894e-db77e160355e";

	it("keeps a signed-in session that only the old cookie names", async () => {
		const storage = new Map<string, string>();
		const before = await createAstroSession({ cookies: await jar(), storage });
		before.set("user", { id: "user-1" });
		await before.persist();
		const oldId = before.sessionID!;
		expect(storage.has(oldId)).toBe(true);

		const cookies = await jar({ "astro-session": oldId });
		expect(adoptUnprefixedSessionCookie(cookies, NAME, CARRY_OVER)).toBe(oldId);
		const session = await createAstroSession({
			cookies,
			cookie: { name: NAME, secure: true },
			storage,
		});

		expect(await session.get("user")).toEqual({ id: "user-1" });
		const set = parseSetCookies(cookies.headers());
		expect([...set.keys()]).toEqual([NAME]);
		expect(set.get(NAME)).toEqual({
			value: oldId,
			attributes: { path: "/", secure: true, httponly: true, samesite: "Lax" },
		});
	});

	it("leaves the old cookie, so the previous version still finds the session", async () => {
		const storage = new Map<string, string>();
		const before = await createAstroSession({ cookies: await jar(), storage });
		before.set("user", { id: "user-1" });
		await before.persist();
		const oldId = before.sessionID!;

		const upgraded = await jar({ "astro-session": oldId });
		adoptUnprefixedSessionCookie(upgraded, NAME, CARRY_OVER);
		const set = parseSetCookies(upgraded.headers());
		expect(set.has("astro-session")).toBe(false);
		const held = { "astro-session": oldId, [NAME]: set.get(NAME)!.value };

		const rolledBack = await createAstroSession({ cookies: await jar(held), storage });
		expect(await rolledBack.get("user")).toEqual({ id: "user-1" });
	});

	it("does nothing when the browser holds both cookies", async () => {
		const cookies = await jar({ [NAME]: NEW_ID, "astro-session": OLD_ID });

		expect(adoptUnprefixedSessionCookie(cookies, NAME, CARRY_OVER)).toBeUndefined();
		expect(cookies.get(NAME)?.value).toBe(NEW_ID);
		expect([...cookies.headers()]).toEqual([]);
	});

	it.each([
		["the browser holds neither cookie", {}, CARRY_OVER],
		["EmDash did not rename the cookie", { "astro-session": OLD_ID }, undefined],
	])("does nothing when %s", async (_case, held, carryOver) => {
		const cookies = await jar(held);

		expect(adoptUnprefixedSessionCookie(cookies, NAME, carryOver)).toBeUndefined();
		expect([...cookies.headers()]).toEqual([]);
	});

	it("gives a new id at sign-in to a session it carried over", async () => {
		const cookies = await jar({ "astro-session": OLD_ID });
		adoptUnprefixedSessionCookie(cookies, NAME, CARRY_OVER);
		const session = await createAstroSession({
			cookies,
			cookie: { name: NAME, secure: true },
			storage: new Map(),
		});

		await session.regenerate();
		session.set("user", { id: "user-1" });

		expect(session.sessionID).not.toBe(OLD_ID);
		expect(cookies.get(NAME)?.value).toBe(session.sessionID);
	});
});

describe("publicOriginIsHttps", () => {
	it.each([
		{ request: "http://localhost:4321/", siteUrl: undefined, expected: false },
		{ request: "https://example.com/", siteUrl: undefined, expected: true },
		{ request: "http://internal:8080/", siteUrl: "https://example.com", expected: true },
		{ request: "https://example.com/", siteUrl: "http://localhost:4321", expected: false },
	])("request $request with siteUrl $siteUrl → $expected", ({ request, siteUrl, expected }) => {
		expect(publicOriginIsHttps(new URL(request), siteUrl ? { siteUrl } : {})).toBe(expected);
	});
});
